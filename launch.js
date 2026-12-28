'use strict';
/**
 * Starts the app and keeps it running. start.bat runs this.
 *
 * A new version waits as update/DupeNoMore.update (made by tools/make-update.js) and goes in when
 * the app is started, or restarted in Settings; not when it comes back after a crash. The old
 * program is kept in update/previous. When the new one doesn't start, the old one is put back.
 * update/state.json says how far a swap was, so one that broke off halfway is undone at the next
 * start. Only what is in PARTS is ever touched: never data, scans, the trash or ffmpeg.
 *
 * This file has to work on its own: src can be missing while a swap is undone.
 */
const fs   = require('fs');
const net  = require('net');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const PARTS = ['src', 'ui', 'docs', 'package.json', 'package-lock.json', 'README.md', 'LICENSE', 'start.bat', 'start-beside.bat', 'launch.js'];
const NEEDED = ['src/server.js', 'ui/index.html', 'package.json', 'package-lock.json', 'launch.js', 'start.bat'];

const APP     = __dirname;
const UPDATE  = path.join(APP, 'update');
const PACKAGE = path.join(UPDATE, 'DupeNoMore.update');
const FAILED  = path.join(UPDATE, 'DupeNoMore.failed');
const STATE   = path.join(UPDATE, 'state.json');
const NEXT    = path.join(UPDATE, 'next');
const OLD     = path.join(UPDATE, 'previous');
const PORT    = process.env.PORT || 8888;
const PAGE    = `http://localhost:${PORT}`;
const TRIAL   = Number(process.env.DNM_TRIAL_MS) || 180000;     // a new version has to answer within this

const wait   = ms => new Promise(r => setTimeout(r, ms));
const remove = p => fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
const versionIn = dir => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version; } catch { return null; } };

function say(text) {
  console.log('  ' + text);
  try { fs.mkdirSync(UPDATE, { recursive: true }); fs.appendFileSync(path.join(UPDATE, 'log.txt'), `${new Date().toISOString()} ${text}\n`); } catch {}
}

/** The file is there whole or not at all, also when the power goes. */
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file + '.new', 'w');
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  move(file + '.new', file);
}

/** On Windows a virus scanner or an open folder can hold on to something for a moment. */
function move(from, to) {
  for (let left = 25; ; left--) {
    try { return fs.renameSync(from, to); }
    catch (e) {
      if (!left || !/EPERM|EACCES|EBUSY/.test(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}

// ── The package ──────────────────────────────────────────────────────────────

/** { version, files: { path: Buffer } }. Throws when it is not whole. */
function readPackage(file) {
  const { version, files } = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
  const out = {};
  for (const [name, data] of Object.entries(files)) {
    const steps = name.split('/');
    if (!PARTS.includes(steps[0]) || steps.some(s => !s || s === '.' || s === '..' || /[\\:]/.test(s))) throw new Error('it holds a file that does not belong in it: ' + name);
    out[name] = Buffer.from(data, 'base64');
  }
  for (const name of NEEDED) if (!out[name]) throw new Error(name + ' is missing from it');
  if (!version || JSON.parse(out['package.json']).version !== version) throw new Error('its version is not clear');
  return { version, files: out };
}

const isInstalled = files => Object.entries(files).every(([name, data]) => { try { return fs.readFileSync(path.join(APP, name)).equals(data); } catch { return false; } });

function npm(dir, what) {
  return spawnSync(`npm ${what} --omit=dev --no-audit --no-fund`, { cwd: dir, shell: true, stdio: 'inherit' }).status === 0;
}

// ── Swapping ─────────────────────────────────────────────────────────────────

/** Puts everything of update/previous back. Can break off anywhere and be done again. */
function undo(state) {
  const { parts, had } = state;
  write(STATE, JSON.stringify({ ...state, step: 'undo' }));      // half undone is no trial any more
  for (const part of parts) {
    const now = path.join(APP, part), old = path.join(OLD, part);
    if (!had.includes(part)) remove(now);
    else if (!fs.existsSync(old)) continue;                      // never moved, or already back
    else if (fs.statSync(old).isDirectory()) { remove(now); move(old, now); }
    else write(now, fs.readFileSync(old));
  }
  remove(STATE);
}

/** Puts a waiting version in. Gives what serve() has to prove, or null when nothing changed. */
function takeUpdate() {
  if (!fs.existsSync(PACKAGE)) return null;
  const from = versionIn(APP);
  let made;
  try { made = readPackage(PACKAGE); }
  catch (e) { say(`The update can't be used and was left out: ${e.message}. Version ${from} starts.`); return null; }
  const { version, files } = made;
  if (isInstalled(files)) { remove(PACKAGE); return null; }

  say(`Updating from ${from} to ${version}...`);
  try {
    remove(NEXT);
    for (const [name, data] of Object.entries(files)) write(path.join(NEXT, name), data);
    // The next start hangs on this file, so it has to run before it goes in
    if (spawnSync(process.execPath, [path.join(NEXT, 'launch.js'), '--check']).status !== 0) throw new Error('its starter does not run');
    const needs = file => JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).dependencies);
    if (needs(path.join(NEXT, 'package.json')) !== needs(path.join(APP, 'package.json')) && !npm(NEXT, 'ci')) {
      say(`The packages the update needs could not be fetched. Version ${from} starts, and the update is tried again next time.`);
      return null;
    }
    remove(OLD); fs.mkdirSync(OLD, { recursive: true });
  } catch (e) { refuse(version, e.message); return null; }

  const parts = [...PARTS, 'node_modules'].filter(p => fs.existsSync(path.join(NEXT, p)));
  const state = { step: 'swap', from, version, parts, had: parts.filter(p => fs.existsSync(path.join(APP, p))) };
  write(STATE, JSON.stringify(state));
  try {
    for (const part of parts) {
      const now = path.join(APP, part), next = path.join(NEXT, part);
      if (state.had.includes(part)) {
        if (fs.statSync(now).isDirectory()) move(now, path.join(OLD, part));
        else write(path.join(OLD, part), fs.readFileSync(now));      // a file is never away, not even for a moment
      }
      move(next, now);
    }
    state.step = 'trial';
    write(STATE, JSON.stringify(state));
    return state;
  } catch (e) {
    undo(state);
    say(`The update could not be put in: ${e.message}. Version ${from} starts, and the update is tried again next time.`);
    return null;
  }
}

/** Is this version still the one that waits? A newer one can have been put there meanwhile. */
const waits = version => { try { return readPackage(PACKAGE).version === version; } catch { return false; } };
function refuse(version, why) {
  if (waits(version)) { remove(FAILED); move(PACKAGE, FAILED); }
  say(`Version ${version} was not put in: ${why}. The old version stays.`);
}

/** A swap or an undo that broke off is undone; a new version that never got to answer is tried once more. */
function lookBack() {
  let state;
  try { state = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return null; }
  if (state.step === 'trial' && !state.again) { state.again = true; write(STATE, JSON.stringify(state)); return state; }
  if (state.step === 'trial') { undo(state); refuse(state.version, 'it did not start twice'); return null; }
  say('An update broke off halfway. The old version is put back.');
  undo(state);
  return null;
}

// ── Running ──────────────────────────────────────────────────────────────────

/** The version that answers at our address, or null. */
async function answering() {
  try { return (await (await fetch(`http://127.0.0.1:${PORT}/api/version`, { signal: AbortSignal.timeout(5000) })).json()).version || null; }
  catch { return null; }
}

function openPage() {
  if (process.platform === 'win32' && !process.env.DNM_NO_BROWSER) spawn('cmd', ['/c', 'start', '', PAGE], { stdio: 'ignore' }).unref();
}

let closing = false, opened = false, app = null;

/** Runs the app until it ends and gives its exit code. For a new version (trial) also whether it started. */
async function serve(trial) {
  app = spawn(process.execPath, [path.join('src', 'server.js')], { cwd: APP, stdio: 'inherit' });
  let code = null;
  const ended = new Promise(r => { app.on('exit', c => r(code = c ?? 1)); app.on('error', () => r(code = 1)); });
  const until = Date.now() + TRIAL;
  let started = false;
  while (code === null && !started) {
    await Promise.race([ended, wait(300)]);
    const version = code === null ? await answering() : null;
    started = !!version && (!trial || version === trial.version);
    if (!started && trial && Date.now() > until) { app.kill(); await ended; }
  }
  if (started && trial) {
    remove(NEXT);
    if (waits(trial.version)) remove(PACKAGE);
    remove(STATE);
    say(`Version ${trial.version} is in. The old one is kept in update\\previous.`);
  }
  if (started && !opened) { opened = true; openPage(); }
  return { started, code: await ended };
}

/**
 * Several starters can run in one folder, each at its own address (start-beside.bat). The first one
 * holds the claim and the others stay connected to it, so it knows when it is alone: only then are
 * files swapped. When it ends, one of the others takes over. Gives the address of the first one, or
 * null when that is this one.
 */
let holds = false;
const guests = new Set();
const alone = () => holds && !guests.size;
function claim() {
  const id = 'dupenomore-' + crypto.createHash('md5').update(APP.toLowerCase()).digest('hex');
  const name = process.platform === 'win32' ? '\\\\.\\pipe\\' + id : '\0' + id;
  return new Promise(resolve => {
    const mine = net.createServer(s => {
      guests.add(s); s.unref();
      s.on('error', () => {}).on('close', () => guests.delete(s)).resume();
      s.write(String(PORT));
    });
    mine.on('error', () => {
      const first = net.connect(name);
      first.on('error', () => {}).on('data', d => { first.unref(); resolve(String(d)); }).on('close', () => { resolve('unknown'); setTimeout(claim, 200).unref(); });
    });
    mine.listen(name, () => { holds = true; mine.unref(); resolve(null); });
  });
}

async function main() {
  process.chdir(APP);
  const other = await claim();
  if (other === String(PORT) || await answering()) {
    console.log('  DupeNoMore is already running. Opening its page...');
    if (fs.existsSync(PACKAGE)) console.log('  An update is waiting. It goes in when you close the app and start it again.');
    for (let i = 0; i < 60 && !await answering(); i++) await wait(1000);
    openPage();
    return 0;
  }

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { closing = true; if (signal === 'SIGTERM') app?.kill(); });   // the others reach the app by themselves
  let trial = alone() ? lookBack() || takeUpdate() : null;
  if (!fs.existsSync(path.join(APP, 'node_modules', 'heic-decode', 'package.json'))) {
    console.log('  Installing packages (first start, about 30 seconds)...');
    if (!npm(APP, 'install')) { console.log('  The packages could not be fetched. Check your internet connection and try again.'); return 1; }
  }

  for (;;) {
    const { started, code } = await serve(trial);
    if (closing) return 0;                                       // a trial cut short is done again next time
    if (trial && !started) {
      undo(trial);
      refuse(trial.version, 'it does not start');
      trial = null;
      continue;
    }
    trial = null;
    if (code === 0) { console.log('\n  Restarting...'); if (alone()) trial = takeUpdate(); }
    else { console.log('\n  The app stopped. It starts again in 3 seconds.\n  Close this window to stop it for good.'); await wait(3000); }
    if (closing) return 0;
  }
}

if (require.main === module && !process.argv.includes('--check')) {
  main().then(code => process.exit(code), e => { say('Starting failed: ' + e.message); process.exit(1); });
}

module.exports = { PARTS, NEEDED, readPackage };
