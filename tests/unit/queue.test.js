'use strict';
/** Scans that wait for their turn run one after another with nobody there, and never behind the user's back. */
const fs = require('fs'), os = require('os'), path = require('path');

let dir, settings, lowered;
beforeEach(() => { settings = {}; lowered = []; dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-queue-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); jest.resetModules(); });

const open = () => {
  jest.resetModules();
  jest.doMock('../../src/core/config', () => ({ ...jest.requireActual('../../src/core/config'), getScansDir: () => path.join(dir, 'scans'), getDataDir: () => dir, load: () => ({ settings }), saveApp: s => { settings = s; } }));
  jest.doMock('../../src/core/background', () => ({ setBackground: async on => { lowered.push(on); return true; } }));
  const m = require('../../src/core/scanManager');
  m.restore();
  return m;
};
const folder = name => { const at = path.join(dir, name); fs.mkdirSync(at); for (const f of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(at, f), name); return at; };
const scan = at => ({ folders: [{ path: at, active: true, recursive: true }], filters: {}, settings: {}, scan: { scanType: 'files', fileScanOptions: { useMd5: true } } });
const until = async ok => { for (let t = Date.now(); !ok(); await new Promise(r => setTimeout(r, 5))) if (Date.now() - t > 10000) throw new Error('took too long'); };
const status = (m, ...ids) => ids.map(id => m.get(id)?.status || (m.queue().waiting.some(w => w.id === id) ? 'waiting' : 'gone'));

/** A first scan that is paused, so it stays where it is, and two that wait behind it. */
async function three(m) {
  const at = ['one', 'two', 'three'].map(folder), ids = [];
  for (const [i, p] of at.entries()) { ids.push((await m.add(scan(p))).id); if (!i) m.pause(ids[0]); }
  return { at, ids };
}

test('one after another, each with a result of its own', async () => {
  const m = open(), { ids } = await three(m);
  await new Promise(r => setTimeout(r, 50));
  expect(status(m, ...ids)).toEqual(['paused', 'waiting', 'waiting']);        // a pause holds the queue too
  m.resume(ids[0]);
  await until(() => status(m, ...ids).every(s => s === 'done'));
  expect(new Set(ids.map(id => path.basename(m.get(id).resultFile))).size).toBe(3);
  expect(fs.readdirSync(path.join(dir, 'scans')).filter(f => f.startsWith('duplicates_'))).toHaveLength(3);
  // The newest result comes first, also when they were made within the same second
  const { getResultFiles } = require('../../src/core/results');
  expect(getResultFiles(path.join(dir, 'scans')).map(r => r.filename)).toEqual(ids.map(id => path.basename(m.get(id).resultFile)).reverse());
  const began = ids.map(id => m.get(id));
  expect(began[1].startedAt).toBeGreaterThanOrEqual(began[0].finishedAt);
  expect(began[2].startedAt).toBeGreaterThanOrEqual(began[1].finishedAt);
});

test('a scan whose folder is away fails with the reason, the next one runs, and it can go on later', async () => {
  let m = open();
  const { at, ids } = await three(m);
  fs.renameSync(at[1], at[1] + '-away');
  m.resume(ids[0]);
  await until(() => status(m, ids[2])[0] === 'done');
  expect(m.get(ids[1])).toMatchObject({ status: 'error', canContinue: true, error: expect.stringContaining("can't be found") });
  // The reason is still there when the app was closed since
  expect(m.get(ids[1])).toMatchObject({ inLine: true });
  m = open();
  expect(m.get(ids[1])).toMatchObject({ status: 'error', canContinue: true, inLine: true, error: expect.stringContaining("can't be found") });
  fs.renameSync(at[1] + '-away', at[1]);
  await m.add(scan(at[1]), ids[1]);
  await until(() => status(m, ids[1])[0] === 'done');
  expect(m.get(ids[1]).groupCount).toBe(1);
});

test('stopping to continue later holds the queue until that scan goes on', async () => {
  const m = open(), { at, ids } = await three(m);
  m.abort(ids[0]);
  await new Promise(r => setTimeout(r, 50));
  expect(status(m, ...ids)).toEqual(['aborted', 'waiting', 'waiting']);
  expect(m.queue().held).toBe(true);
  await m.add(scan(at[0]), ids[0]);
  await until(() => status(m, ...ids).every(s => s === 'done'));
});

test('discarding the scan, or starting the queue without it, lets the next one start', async () => {
  let m = open(), { ids } = await three(m);
  m.abort(ids[0]); m.dismiss(ids[0]);
  await until(() => status(m, ids[1], ids[2]).every(s => s === 'done'));
  fs.rmSync(dir, { recursive: true }); fs.mkdirSync(dir);
  m = open(); ({ ids } = await three(m));
  m.abort(ids[0]); m.startQueue();
  await until(() => status(m, ids[1], ids[2]).every(s => s === 'done'));
  expect(m.get(ids[0]).canContinue).toBe(true);
});

test('the queue is still there after the app closed, waits for Continue, and then all of it runs', async () => {
  let m = open();
  const { at, ids } = await three(m);
  m.order([ids[2], ids[1]]);
  m = open();                                 // as after a crash: nothing was told to stop
  expect(m.queue().waiting.map(w => w.id)).toEqual([ids[2], ids[1]]);
  await new Promise(r => setTimeout(r, 50));
  expect(status(m, ...ids)).toEqual(['interrupted', 'waiting', 'waiting']);
  await m.add(scan(at[0]), ids[0]);
  await until(() => status(m, ...ids).every(s => s === 'done'));
  expect(m.get(ids[2]).startedAt).toBeLessThanOrEqual(m.get(ids[1]).startedAt);
  expect(open().queue()).toMatchObject({ held: false, waiting: [] });
});

/** As if the app went down while the first scan was running; `as` changes what was saved then. */
async function crash(as = {}, mark = {}) {
  const { ids } = await three(open()), q = path.join(dir, 'queue.json'), c = path.join(dir, 'checkpoints', ids[0] + '.json');
  const change = (file, more) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...more }));
  change(q, { going: ids[0], ...as }); change(c, mark);
  const m = open(), began = [];
  m.on('scan:started', ({ id }) => began.push(id));
  m.carryOn();
  return { m, ids, began };
}

test('after a crash the queue goes on by itself, and the scan that was running comes last', async () => {
  const { m, ids, began } = await crash();
  await until(() => status(m, ...ids).every(s => s === 'done'));
  expect(began).toEqual([ids[1], ids[2], ids[0]]);
});

test('a scan that gets no further than at the crash before is left with its reason, and the others still run', async () => {
  const { m, ids, began } = await crash({}, { progress: { phase: 'hash', percent: 40 }, crashedAt: { phase: 'hash', percent: 40 } });
  await until(() => status(m, ids[1], ids[2]).every(s => s === 'done'));
  expect(began).toEqual([ids[1], ids[2]]);
  expect(m.get(ids[0])).toMatchObject({ status: 'error', canContinue: true, error: expect.stringContaining('twice') });
});

test('nothing goes on by itself when the app was closed, the scan was paused, or the user started the app', async () => {
  for (const as of [{ going: null }, { starter: -1 }]) {
    const { m, ids, began } = await crash(as);
    await new Promise(r => setTimeout(r, 50));
    expect(began).toEqual([]); expect(status(m, ...ids)).toEqual(['interrupted', 'waiting', 'waiting']);
    fs.rmSync(dir, { recursive: true }); fs.mkdirSync(dir);
  }
  const m = open(), saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8')).going;
  const { ids } = await three(m);
  expect(saved()).toBe(null);
  m.resume(ids[0]); expect(saved()).toBe(ids[0]);
  m.closing(); expect(saved()).toBe(null);
});

test('a waiting scan keeps its own settings, can be removed, and an unfinished one can wait too', async () => {
  const m = open(), { at, ids } = await three(m), config = scan(folder('four'));
  const four = (await m.add(config)).id;
  expect(m.queue().waiting.at(-1).folders).toEqual([path.join(dir, 'four')]);
  m.unqueue(ids[1]);
  m.abort(ids[0]);
  const other = (await m.add(scan(at[2]))).id;      // the user starts another one meanwhile, which leaves the queue alone
  await until(() => status(m, other)[0] === 'done');
  await new Promise(r => setTimeout(r, 50));
  expect(status(m, ids[2], four)).toEqual(['waiting', 'waiting']);
  m.pause((await m.add(scan(at[2]))).id);
  expect(await m.add(scan(at[0]), ids[0])).toEqual({ id: ids[0], queued: true });
  expect(m.queue()).toMatchObject({ held: false, waiting: [{}, {}, { id: ids[0], goesOn: true }] });
  m.resume(m.getAll().find(s => s.status === 'paused').id);
  await until(() => status(m, ids[0], ids[2], four).every(s => s === 'done'));
  expect(status(m, ids[1])).toEqual(['gone']);
});

test('a waiting scan can go first: the one going on steps aside and goes on right after it', async () => {
  const m = open(), { at, ids } = await three(m), began = [];
  m.on('scan:started', ({ id }) => began.push(id));
  m.startNow(ids[2]);
  await until(() => status(m, ...ids).every(s => s === 'done'));
  expect(began).toEqual([ids[2], ids[0], ids[1]]);
  expect(m.get(ids[0]).groupCount).toBe(1);
  // A new scan can do the same, without standing in the queue first
  const long = (await m.add(scan(at[0]))).id;
  m.pause(long); began.length = 0;
  const quick = await m.add(scan(at[1]), null, true);
  expect(quick.queued).toBe(false);
  await until(() => status(m, long, quick.id).every(s => s === 'done'));
  expect(began).toEqual([quick.id, long]);
});

test('a scan that stepped aside is still in the queue after a crash', async () => {
  let m = open();
  const { ids } = await three(m);
  m.startNow(ids[1]); m.pause(ids[1]);
  m = open();
  expect(m.queue()).toMatchObject({ held: true, waiting: [{ id: ids[0], goesOn: true }, { id: ids[2] }] });
});

test('in the background the priority is lowered while a scan goes on, and back to normal after the last one', async () => {
  let m = open();
  m.setBackground(true);
  const { ids } = await three(m);
  await until(() => lowered.length);
  m.resume(ids[0]);
  await until(() => status(m, ...ids).every(s => s === 'done') && lowered.length > 1);
  expect(lowered).toEqual([true, false]);
  expect(open().queue().background).toBe(true);
});
