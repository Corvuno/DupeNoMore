'use strict';
/**
 * Updating at the next start, with launch.js as it is and a small app under it that only says its version.
 * On Windows it goes through start.bat, as the user does.
 */
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { makeUpdate } = require('../../tools/make-update');

const ROOT = path.join(__dirname, '../..'), WINDOWS = process.platform === 'win32';
jest.setTimeout(90000);

const SERVER = `const http = require('http'), fs = require('fs'), v = require('../package.json').version;
http.createServer((q, r) => {
  if (q.url === '/api/version') return r.end(JSON.stringify({ version: v }));
  r.end(); setTimeout(() => process.exit(q.url === '/crash' ? 7 : 0), 50);
}).listen(process.env.PORT, '127.0.0.1');`;

let dir, app, port = 18900 + Math.floor(Math.random() * 500), running = [];
const at = (...p) => path.join(app, ...p), wait = ms => new Promise(r => setTimeout(r, ms));
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

function program(where, version, server = SERVER) {
  put(path.join(where, 'package.json'), JSON.stringify({ name: 'x', version, dependencies: {} }));
  for (const [f, text] of [['package-lock.json', '{}'], ['ui/index.html', version], ['src/server.js', server], ['src/only-' + version + '.js', '']]) put(path.join(where, f), text);
  for (const f of ['launch.js', 'start.bat']) fs.copyFileSync(path.join(ROOT, f), path.join(where, f));
}
function waiting(version, server, change) {
  const from = path.join(dir, 'made-' + version); program(from, version, server); change?.(from);
  fs.mkdirSync(at('update'), { recursive: true }); makeUpdate(from, at('update', 'DupeNoMore.update'));
}
function start(env = {}) {
  const [cmd, args] = WINDOWS ? ['cmd', ['/c', 'start.bat']] : [process.execPath, ['launch.js']];
  const p = spawn(cmd, args, { cwd: app, stdio: ['ignore', 'pipe', 'pipe'], detached: !WINDOWS, env: { ...process.env, PORT: port, DNM_NO_BROWSER: '1', DNM_TRIAL_MS: '6000', ...env } });
  p.said = ''; p.stdout.on('data', d => p.said += d); p.stderr.on('data', d => p.said += d);
  p.over = new Promise(r => p.on('exit', r)); running.push(p); return p;
}
async function stop(p) {
  if (p.exitCode !== null || p.signalCode) return;
  if (WINDOWS) spawn('taskkill', ['/pid', p.pid, '/t', '/f']); else try { process.kill(-p.pid, 'SIGKILL'); } catch {}
  await p.over; await wait(300);
}
const now = () => fetch(`http://127.0.0.1:${port}/api/version`).then(r => r.json()).then(r => r.version, () => null);
const ask = what => fetch(`http://127.0.0.1:${port}/${what}`).catch(() => {});
async function until(what, ms = 30000) { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await what()) return; throw new Error('waited too long: ' + what + '\n' + running.at(-1)?.said); }
const answers = version => until(async () => await now() === version);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-update-')); app = path.join(dir, 'My app'); port++;
  program(app, '1'); put(at('node_modules', 'heic-decode', 'package.json'), '{}');
  for (const f of ['data/folders.json', 'data/.trash/a.jpg', 'data/checkpoints/s.json', 'scans/r.json', 'ffmpeg.exe']) put(at(f), 'mine');
});
afterEach(async () => {
  for (const p of running.splice(0)) await stop(p);
  for (const f of ['data/folders.json', 'data/.trash/a.jpg', 'data/checkpoints/s.json', 'scans/r.json', 'ffmpeg.exe']) expect(fs.readFileSync(at(f), 'utf8')).toBe('mine');
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('a waiting version goes in at the start, whole, and the old one is kept', async () => {
  waiting('2'); start(); await answers('2');
  await until(() => !fs.existsSync(at('update', 'DupeNoMore.update')) && !fs.existsSync(at('update', 'state.json')));
  expect(fs.existsSync(at('src', 'only-1.js'))).toBe(false);
  expect(fs.existsSync(at('update', 'previous', 'src', 'only-1.js'))).toBe(true);
  expect(fs.readFileSync(at('start.bat'), 'latin1')).toMatch(/\r\n/);
});

test('it goes in on Restart, not after a crash', async () => {
  start(); await answers('1');
  waiting('2');
  await ask('crash'); await until(async () => !await now()); await answers('1');
  await ask('restart'); await answers('2');
});

test('a half copied update is left out', async () => {
  waiting('2'); const f = at('update', 'DupeNoMore.update'); fs.truncateSync(f, fs.statSync(f).size >> 1);
  start(); await answers('1');
  waiting('3'); await ask('restart'); await answers('3');
});

test.each([
  ['ends at once', 'process.exit(1)'],
  ['never answers', 'setInterval(() => {}, 1000)'],
])('a version that %s is taken out again, once', async (_, server) => {
  waiting('2', server); const p = start(); await answers('1');
  expect(fs.existsSync(at('src', 'only-1.js'))).toBe(true); expect(fs.existsSync(at('src', 'only-2.js'))).toBe(false);
  expect(fs.existsSync(at('update', 'DupeNoMore.failed'))).toBe(true);
  await ask('restart'); await until(() => /Restarting/.test(p.said)); await wait(1500); await answers('1');
  expect(p.said.match(/Updating from/g)).toHaveLength(1);
});

test('a version whose starter is broken never goes in', async () => {
  waiting('2', SERVER, d => put(path.join(d, 'launch.js'), 'this is no program')); start(); await answers('1');
  expect(fs.existsSync(at('update', 'DupeNoMore.failed'))).toBe(true);
});

test('a swap that lost its power halfway is undone', async () => {
  // src is gone, package.json is of the new one, ui was not reached yet
  const old = at('update', 'previous'); fs.mkdirSync(old, { recursive: true });
  fs.renameSync(at('src'), path.join(old, 'src')); fs.copyFileSync(at('package.json'), path.join(old, 'package.json'));
  put(at('package.json'), JSON.stringify({ version: '2' })); put(at('docs', 'new.md'), '');
  put(at('update', 'state.json'), JSON.stringify({ step: 'swap', from: '1', version: '2', parts: ['src', 'ui', 'docs', 'package.json'], had: ['src', 'ui', 'package.json'] }));
  start(); await answers('1');
  expect(fs.existsSync(at('ui', 'index.html'))).toBe(true); expect(fs.existsSync(at('docs'))).toBe(false);
});

test('an undo that lost its power halfway goes on, and mixes no versions', async () => {
  waiting('2', 'setInterval(() => {}, 1000)'); const p = start({ DNM_TRIAL_MS: '60000' });
  const state = () => { try { return JSON.parse(fs.readFileSync(at('update', 'state.json'), 'utf8')); } catch { return {}; } };
  await until(() => state().step === 'trial'); const was = state(); await stop(p);
  // As undo() leaves it after its first part: src is back, package.json is still of the new one
  fs.writeFileSync(at('update', 'state.json'), JSON.stringify({ ...was, step: 'undo' }));
  fs.rmSync(at('src'), { recursive: true }); fs.renameSync(at('update', 'previous', 'src'), at('src'));
  fs.rmSync(at('update', 'DupeNoMore.update'));
  start(); await answers('1'); expect(fs.readFileSync(at('ui', 'index.html'), 'utf8')).toBe('1');
});

test('a version that never answers is given up after two starts', async () => {
  waiting('2', 'setInterval(() => {}, 1000)');
  for (let i = 0; i < 2; i++) { const p = start({ DNM_TRIAL_MS: '60000' }); await until(() => { try { const s = JSON.parse(fs.readFileSync(at('update', 'state.json'), 'utf8')); return s.step === 'trial' && !!s.again === !!i; } catch { return false; } }); await wait(500); await stop(p); }
  start({ DNM_TRIAL_MS: '60000' }); await answers('1');
});

test('nothing is swapped while another window runs from the same folder', async () => {
  const main = start(); await answers('1');
  const other = port + 1000, beside = start({ PORT: other }), there = () => fetch(`http://127.0.0.1:${other}/api/version`).then(r => r.json()).then(r => r.version, () => null);
  await until(async () => await there() === '1');
  waiting('2'); await ask('restart'); await until(() => /Restarting/.test(main.said)); await wait(1500); await answers('1');
  await stop(main); await wait(1000); const again = start(); await answers('1');
  await stop(beside); await wait(1000); await ask('restart'); await until(() => /Restarting/.test(again.said)); await answers('2');
});

test('a second start changes nothing under the app that runs', async () => {
  start(); await answers('1');
  waiting('2'); const second = start(); expect(await second.over).toBe(0);
  expect(second.said).toMatch(/already running/); expect(await now()).toBe('1'); expect(fs.existsSync(at('src', 'only-1.js'))).toBe(true);
});

test('an update can only bring files of the program', async () => {
  waiting('2'); const f = at('update', 'DupeNoMore.update'), made = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
  for (const name of ['data/folders.json', 'src/../data/folders.json']) {
    fs.writeFileSync(f, zlib.gzipSync(JSON.stringify({ ...made, files: { ...made.files, [name]: '' } })));
    expect(() => require('../../launch').readPackage(f)).toThrow(/does not belong/);
  }
});
