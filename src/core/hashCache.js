'use strict';
/**
 * What earlier scans learned about each file, so unchanged files are not read again.
 *
 *   hash_cache.db     one row per file: size, date, exact-copy code, dimensions,
 *                     and where its fingerprints are kept
 *   fingerprints.bin  the fingerprints themselves, one record after another. Too big
 *                     for the database, which is rewritten as a whole on every save.
 *
 * A record starts with the file's exact-copy code (16 bytes), which is checked on
 * reading, so a database and a fingerprint file that don't belong together do no harm.
 */
const path = require('path');
const fs = require('fs');
const { writeSafely } = require('./safeFile');
const { getDataDir, getCacheDir } = require('./config');
const { VIEW_BYTES, FINGERPRINT_VERSION } = require('./fingerprint');
const { QUALITY_VERSION } = require('./quality');

const WASM_PATH = path.join(__dirname, '../../node_modules/sql.js/dist/sql-wasm.wasm');
const HEAD = 16;

let db = null, dirty = false, bin = null, binEnd = 0, timer = null, ready = null, hooked = false;
const cacheDir = () => getCacheDir() || getDataDir();
const timelinesDir = () => path.join(cacheDir(), 'timelines');      // of videos, see clips.js
const dbPath  = () => path.join(cacheDir(), 'hash_cache.db');
const binPath = () => path.join(cacheDir(), 'fingerprints.bin');

async function init() {
  try {
    const SQL = await require('sql.js')({ locateFile: () => WASM_PATH });
    fs.mkdirSync(cacheDir(), { recursive: true });
    db = fs.existsSync(dbPath()) ? new SQL.Database(fs.readFileSync(dbPath())) : new SQL.Database();
    // Hashes of the matching method before version 2 are of no use any more
    db.run('DROP TABLE IF EXISTS file_hashes');
    db.run(`CREATE TABLE IF NOT EXISTS files (
      path TEXT PRIMARY KEY, mtime INTEGER NOT NULL, size INTEGER NOT NULL, md5 TEXT,
      width INTEGER, height INTEGER, exif_date TEXT, version INTEGER, views INTEGER, offset INTEGER
    )`);
    db.run('CREATE INDEX IF NOT EXISTS files_md5 ON files (md5)');
    db.run('CREATE TABLE IF NOT EXISTS quality (md5 TEXT PRIMARY KEY, version INTEGER, found TEXT)');
    db.run('CREATE TABLE IF NOT EXISTS tails (md5 TEXT PRIMARY KEY, tail TEXT)');
    bin = fs.openSync(binPath(), fs.constants.O_RDWR | fs.constants.O_CREAT);
    binEnd = fs.fstatSync(bin).size;
    timer = setInterval(flush, 5000);
    timer.unref();
    if (!hooked) {
      hooked = true;
      process.on('exit', flush);
      process.on('SIGINT', () => { flush(); process.exit(0); });
    }
  } catch (e) {
    console.warn('[hash_cache] Init failed, running without cache:', e.message);
    db = null;
  }
}

function ensureInit() { return ready || (ready = init()); }

function flush() {
  if (!db || !dirty) return;
  try {
    fs.fsyncSync(bin);                           // the fingerprints first: the database points to them
    writeSafely(dbPath(), Buffer.from(db.export()));
    dirty = false;
  } catch (e) { console.warn('[hash_cache] Save failed:', e.message); }
}

function row(sql, args) {
  const stmt = db.prepare(sql);
  try { stmt.bind(args); return stmt.step() ? stmt.getAsObject() : null; } finally { stmt.free(); }
}

/** Facts about an unchanged file, with its fingerprints copied into `into` (a Buffer). Null when unknown. */
function get(file, mtime, size, into) {
  if (!db) return null;
  try {
    const r = row('SELECT * FROM files WHERE path=? AND mtime=? AND size=? AND version=?', [file, mtime, size, FINGERPRINT_VERSION]);
    if (!r) return null;
    if (r.views > 0) {
      const bytes = r.views * VIEW_BYTES, head = Buffer.alloc(HEAD);
      if (!into || into.length < bytes) return null;
      if (fs.readSync(bin, head, 0, HEAD, r.offset) !== HEAD || head.toString('hex') !== r.md5) return null;
      if (fs.readSync(bin, into, 0, bytes, r.offset + HEAD) !== bytes) return null;
    }
    return { md5: r.md5, width: r.width || 0, height: r.height || 0, exif_date: r.exif_date, views: r.views };
  } catch { return null; }
}

/**
 * Remember a file. facts: { md5, width, height, exif_date, views }, prints: the fingerprints as one Buffer.
 * views 0: nothing in it could be shown; -1: the same, but ffmpeg was not there to try.
 */
function set(file, mtime, size, facts, prints) {
  if (!db) return;
  try {
    const offset = binEnd;
    if (facts.views > 0) {
      fs.writeSync(bin, Buffer.from(facts.md5, 'hex'), 0, HEAD, offset);
      fs.writeSync(bin, prints, 0, prints.length, offset + HEAD);
      binEnd = offset + HEAD + prints.length;
    }
    db.run('INSERT OR REPLACE INTO files (path,mtime,size,md5,width,height,exif_date,version,views,offset) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [file, mtime, size, facts.md5, facts.width || 0, facts.height || 0, facts.exif_date || null, FINGERPRINT_VERSION, facts.views || 0, offset]);
    dirty = true;
  } catch (e) { console.warn('[hash_cache] set error:', e.message); }
}

/** What was measured of a picture (quality.js), by its exact-copy code. Null when unknown. */
function getQuality(md5) {
  if (!db) return null;
  try { return JSON.parse(row('SELECT found FROM quality WHERE md5=? AND version=?', [md5, QUALITY_VERSION])?.found || 'null'); } catch { return null; }
}
function setQuality(md5, found) {
  if (!db) return;
  try { db.run('INSERT OR REPLACE INTO quality (md5,version,found) VALUES (?,?,?)', [md5, QUALITY_VERSION, JSON.stringify(found)]); dirty = true; }
  catch (e) { console.warn('[hash_cache] quality error:', e.message); }
}

/** The code of the last piece of a file (remains.js), by its exact-copy code: '' when that piece says nothing, null when unknown. */
function getTail(md5) { try { return db ? row('SELECT tail FROM tails WHERE md5=?', [md5])?.tail ?? null : null; } catch { return null; } }
function setTail(md5, tail) {
  if (!db) return;
  try { db.run('INSERT OR REPLACE INTO tails (md5,tail) VALUES (?,?)', [md5, tail]); dirty = true; }
  catch (e) { console.warn('[hash_cache] tail error:', e.message); }
}

/** Drop fingerprints that no row points to any more, once they take up most of the file. */
function compact(least = 200 * 1024 * 1024) {
  if (!db) return false;
  const used = row(`SELECT COALESCE(SUM(${HEAD} + views * ${VIEW_BYTES}), 0) AS bytes FROM files WHERE views > 0`, []).bytes;
  if (binEnd < least || binEnd < used * 2) return false;
  const rows = db.exec('SELECT path, offset, views FROM files WHERE views > 0 ORDER BY offset')[0]?.values || [];
  const tmp = binPath() + '.new', out = fs.openSync(tmp, 'w+');
  let end = 0;
  db.run('BEGIN');
  for (const [file, offset, views] of rows) {
    const rec = Buffer.alloc(HEAD + views * VIEW_BYTES);
    fs.readSync(bin, rec, 0, rec.length, offset);
    fs.writeSync(out, rec, 0, rec.length, end);
    db.run('UPDATE files SET offset=? WHERE path=?', [end, file]);
    end += rec.length;
  }
  db.run('COMMIT');
  fs.closeSync(bin); fs.closeSync(out);
  fs.renameSync(tmp, binPath());
  bin = fs.openSync(binPath(), 'r+'); binEnd = end; dirty = true;
  flush();
  return true;
}

function close() {
  flush();
  clearInterval(timer);
  if (bin !== null) { try { fs.closeSync(bin); } catch {} bin = null; }
  if (db) { try { db.close(); } catch {} db = null; }
  ready = null; dirty = false;
}

/** Forget everything and start afresh. */
async function clear() {
  close();
  for (const p of [dbPath(), binPath()]) fs.rmSync(p, { force: true });
  fs.rmSync(timelinesDir(), { recursive: true, force: true });
  await ensureInit();
}

/** Forget what was read of these files, so that they are read again. */
function forget(files) {
  if (!db) return;
  db.run('BEGIN');
  for (const file of files) {
    db.run('DELETE FROM quality WHERE md5 IN (SELECT md5 FROM files WHERE path=?)', [file]);
    db.run('DELETE FROM files WHERE path=?', [file]);
  }
  db.run('COMMIT');
  dirty = true;
  flush();
}

/** The exact-copy code of a file that needs no reading any more, see get(). Null when it does. */
const knows = (file, mtime, size) => (db && row('SELECT md5 FROM files WHERE path=? AND mtime=? AND size=? AND version=? AND views>=0', [file, mtime, size, FINGERPRINT_VERSION])?.md5) || null;

/** Whether an earlier scan read this file as it is now. */
const has = (file, mtime, size) => !!db && !!row('SELECT 1 AS yes FROM files WHERE path=? AND mtime=? AND size=?', [file, mtime, size]);

/** Keep the cache in another folder from now on. save: makes the new folder the one cacheDir() gives. */
async function moveTo(dir, save) {
  close();
  const from = [dbPath(), binPath(), timelinesDir()];
  fs.mkdirSync(dir, { recursive: true });
  for (const p of from) if (fs.existsSync(p)) fs.cpSync(p, path.join(dir, path.basename(p)), { recursive: true });
  save();
  for (const p of from) fs.rmSync(p, { recursive: true, force: true });
  await ensureInit();
}

/** The exact-copy code a scan found for this file, and every place where a scan saw a code. */
const codeOf  = file => (db && row('SELECT md5 FROM files WHERE path=?', [file])?.md5) || null;
const pathsOf = md5 => {
  const out = [];
  if (!db) return out;
  const stmt = db.prepare('SELECT path FROM files WHERE md5=?');
  try { stmt.bind([md5]); while (stmt.step()) out.push(stmt.get()[0]); } finally { stmt.free(); }
  return out;
};

function stats() {
  if (!db) return { count: 0, bytes: 0 };
  return { count: row('SELECT COUNT(*) AS n FROM files', []).n, bytes: binEnd };
}

module.exports = { has, knows, moveTo, timelinesDir, ensureInit, get, set, getQuality, setQuality, getTail, setTail, compact, forget, clear, close, stats, codeOf, pathsOf };
