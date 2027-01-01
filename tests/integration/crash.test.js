'use strict';
/** The app is really killed during a scan, and its starter brings it back with nobody there. On Windows through start.bat. */
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '../..'), WINDOWS = process.platform === 'win32';
jest.setTimeout(90000);

const port = 19500 + Math.floor(Math.random() * 400), wait = ms => new Promise(r => setTimeout(r, ms));
let dir, app, starter, said = '';
const call = (what, body) => fetch(`http://127.0.0.1:${port}/api/${what}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const scans = () => call('scans').catch(() => []);
async function until(ok) {
  for (const end = Date.now() + 40000; Date.now() < end; await wait(50)) { const list = await scans(); if (ok(list)) return list; }
  throw new Error('waited too long: ' + JSON.stringify((await scans()).map(s => [s.folders, s.status, s.progress, s.error])) + said);
}
const before = (file, text) => fs.writeFileSync(file, text + fs.readFileSync(file, 'utf8'));

/** Starts a scan of a new folder with this many pictures, the last two the same. */
async function scan(name, many) {
  const at = path.join(dir, name); fs.mkdirSync(at);
  for (let i = 0; i < many; i++) {
    const seed = Math.min(i, many - 2), data = Buffer.from(Array.from({ length: 64 * 64 * 3 }, (_, k) => (Math.sin(k * (seed + 1)) + 1) * 127));
    await sharp(data, { raw: { width: 64, height: 64, channels: 3 } }).resize(200).jpeg().toFile(path.join(at, i + '.jpg'));
  }
  await call('config', { folders: [{ path: at, active: true, recursive: true }], filters: { minSizeKB: 0 } });
  return (await call('scans/start', {})).id;
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-crash-')); app = path.join(dir, 'app');
  for (const f of ['src', 'ui', 'package.json', 'package-lock.json', 'launch.js', 'start.bat']) fs.cpSync(path.join(ROOT, f), path.join(app, f), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'), 'junction');
  before(path.join(app, 'src/server.js'), `require('fs').writeFileSync(require('path').join(__dirname, '../pid'), String(process.pid));\n`);
  // Every picture takes a while, so the scan is still going on when the app is killed
  before(path.join(app, 'src/core/readWorker.js'), `{ const on = process.on.bind(process); process.on = (e, f) => on(e, e === 'message' ? (...a) => setTimeout(f, 300, ...a) : f); }\n`);
  starter = spawn(...(WINDOWS ? ['cmd', ['/c', 'start.bat']] : [process.execPath, ['launch.js']]), { cwd: app, stdio: ['ignore', 'pipe', 'pipe'], detached: !WINDOWS, env: { ...process.env, PORT: port, DNM_NO_BROWSER: '1', DNM_NO_TOKEN: '1' } });
  for (const s of [starter.stdout, starter.stderr]) s.on('data', d => { said += d; });
  for (let i = 0; i < 300 && !await call('version').catch(() => null); i++) await wait(100);
});
afterEach(async () => {
  const over = new Promise(r => starter.on('exit', r));
  if (WINDOWS) spawn('taskkill', ['/pid', starter.pid, '/t', '/f']); else process.kill(-starter.pid, 'SIGKILL');
  await over; await wait(500);
  fs.rmSync(path.join(app, 'node_modules'));           // the link, not what it leads to
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('the scan that waited runs, and then the one that was going on, from where it was', async () => {
  const large = await scan('large', 120), small = await scan('small', 3);
  await until(list => list.find(s => s.id === large)?.progress.current > 20);
  process.kill(Number(fs.readFileSync(path.join(app, 'pid'), 'utf8')), 'SIGKILL');
  const done = await until(list => list.length === 2 && list.every(s => s.status === 'done'));
  const [l, s] = [large, small].map(id => done.find(x => x.id === id));
  expect(s.startedAt).toBeLessThan(l.startedAt);
  expect([s.groupCount, l.groupCount]).toEqual([1, 1]);
  expect(JSON.stringify(l.log)).toMatch(/stopped unexpectedly/);
  expect(JSON.stringify(l.log)).toMatch(/already known/);
});
