'use strict';
/**
 * What is needed to go on with a scan that was stopped, crashed or lost its power.
 * In data/checkpoints, per scan:
 *
 *   {id}.json         what it scans and how far it was; small, rewritten every few seconds
 *   {id}.files.json   the files it found, written once
 *   {id}.steps        what was worked out so far, one finished step after another (Steps)
 *   {id}.busy         the files being opened, so one that brings the app down can be told (Busy)
 *
 * What was read of pictures is not here but in the hash cache, where any scan can use it.
 */
const fs     = require('fs');
const path   = require('path');
const v8     = require('v8');
const crypto = require('crypto');
const { writeJSON } = require('./safeFile');

const ENDS = ['.json', '.files.json', '.steps', '.busy'];

function getCheckpointDir(dataDir) {
  const dir = path.join(dataDir, 'checkpoints');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const fileOf = (dataDir, scanId, end) => path.join(getCheckpointDir(dataDir), path.basename(scanId) + end);
const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

const saveCheckpoint = (dataDir, scanId, data) => writeJSON(fileOf(dataDir, scanId, '.json'), data);
const loadCheckpoint = (dataDir, scanId) => read(fileOf(dataDir, scanId, '.json'));
const saveFiles = (dataDir, scanId, files) => writeJSON(fileOf(dataDir, scanId, '.files.json'), files);
// Older versions kept the files in the checkpoint itself
const loadFiles = (dataDir, scanId) => read(fileOf(dataDir, scanId, '.files.json')) || loadCheckpoint(dataDir, scanId)?.files || null;

function deleteCheckpoint(dataDir, scanId) {
  for (const end of ENDS) try { fs.rmSync(fileOf(dataDir, scanId, end), { force: true }); } catch {}
}

/** Every scan that can be continued, latest first. */
function listCheckpoints(dataDir) {
  const dir = getCheckpointDir(dataDir);
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.json') && !f.endsWith('.files.json'))
    .map(f => {
      const data = read(path.join(dir, f));
      if (!data) return null;
      const { files, ...rest } = data;
      return { ...rest, scanId: f.slice(0, -'.json'.length), fileCount: data.fileCount || files?.length || 0 };
    })
    .filter(Boolean)
    .sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
}

/**
 * The finished steps of a scan. do(name, work) gives what `work` found, or what it found
 * before the scan broke off. A name must say everything the outcome depends on.
 * A record is: length (4 bytes), check (4 bytes), name and outcome. A last one that was cut
 * off halfway is dropped.
 */
class Steps {
  constructor(dataDir, scanId) {
    const file = fileOf(dataDir, scanId, '.steps');
    this.known = new Map();
    this.fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT);
    this.end = 0;
    const size = fs.fstatSync(this.fd).size, head = Buffer.alloc(8);
    while (this.end + 8 <= size) {
      fs.readSync(this.fd, head, 0, 8, this.end);
      const length = head.readUInt32LE(0);
      if (!length || this.end + 8 + length > size) break;
      const body = Buffer.alloc(length);
      fs.readSync(this.fd, body, 0, length, this.end + 8);
      if (!check(body).equals(head.subarray(4))) break;
      const [name, found] = v8.deserialize(body);
      this.known.set(name, found);
      this.end += 8 + length;
    }
    fs.ftruncateSync(this.fd, this.end);
    this.saved = Date.now();
  }
  async do(name, work) {
    if (this.known.has(name)) { const found = this.known.get(name); this.known.delete(name); return found; }
    const found = await work();
    if (this.fd === null) return found;
    const body = v8.serialize([name, found]), head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    const record = Buffer.concat([head, check(body), body]);
    try {
      fs.writeSync(this.fd, record, 0, record.length, this.end);
      this.end += record.length;
      // A crash of the app leaves what was written; only a power cut needs it on the disk
      if (Date.now() - this.saved > 5000) { fs.fsyncSync(this.fd); this.saved = Date.now(); }
    } catch (e) {
      console.warn('[checkpoint] Could not save a step:', e.message);      // the scan itself can go on
      this.close();
    }
    return found;
  }
  close() { if (this.fd !== null) { try { fs.closeSync(this.fd); } catch {} this.fd = null; } }
}
const check = body => crypto.createHash('md5').update(body).digest().subarray(0, 4);

/**
 * Which files were being opened when the app went down. Several are open at once, so after a
 * crash each of them is under suspicion and is opened by itself. One that is there again when
 * the app goes down a second time is the cause, and is left out from then on.
 */
class Busy {
  constructor(dataDir, scanId) {
    this.file = fileOf(dataDir, scanId, '.busy');
    this.suspects = new Set(); this.blamed = new Set();
    const open = new Set();
    let text = ''; try { text = fs.readFileSync(this.file, 'utf8'); } catch {}
    for (const line of text.split('\n')) {
      const what = line[0], name = line.slice(1);
      if (what === '+') open.add(name);
      else if (what === '-') { open.delete(name); this.suspects.delete(name); }
      else if (what === '?') this.suspects.add(name);
      else if (what === '!') this.blamed.add(name);
      else if (what === '.') open.clear();                      // ended calmly
    }
    for (const name of open) if (this.suspects.delete(name)) this.blamed.add(name); else this.suspects.add(name);
    fs.writeFileSync(this.file, [...this.blamed].map(n => '!' + n + '\n').join('') + [...this.suspects].map(n => '?' + n + '\n').join(''));
    this.fd = fs.openSync(this.file, 'a');
  }
  _say(line) { if (this.fd !== null) try { fs.writeSync(this.fd, line + '\n'); } catch {} }
  start(name) { this._say('+' + name); }
  done(name)  { this.suspects.delete(name); this._say('-' + name); }
  /** The app is closing on purpose, so nothing that is open now is to blame. */
  calm()  { this._say('.'); }
  close() { if (this.fd !== null) { try { fs.closeSync(this.fd); } catch {} this.fd = null; } }
}

module.exports = { saveCheckpoint, loadCheckpoint, saveFiles, loadFiles, deleteCheckpoint, listCheckpoints, getCheckpointDir, Steps, Busy };
