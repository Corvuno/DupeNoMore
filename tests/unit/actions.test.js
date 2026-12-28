'use strict';
/** Runs: files go where the page said, nothing else is touched, and a run can be undone. */
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const { pair } = require('../helpers/pairs');

let dir, actions, results;
const load = () => {
  jest.resetModules();
  jest.doMock('../../src/core/config', () => ({ ...jest.requireActual('../../src/core/config'), getDataDir: () => path.join(dir, 'data') }));
  actions = require('../../src/core/actions');
  results = require('../../src/core/results');
};
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-act-')); load(); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); jest.restoreAllMocks(); jest.resetModules(); });

const there = p => fs.existsSync(p), read = p => fs.readFileSync(p, 'utf8');
/** A scan in which all given files are one group. Returns the result file and the paths. */
function scan(...names) {
  const files = names.map((n, i) => {
    const p = path.join(dir, n);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, n);
    return { path: p, md5: n, size: i + 1, mtime: 1 };
  });
  const p = files.map(f => f.path), pairs = p.flatMap((a, i) => p.slice(i + 1).map(b => pair(a, b, 0.98)));
  const file = path.join(dir, 'duplicates_1.json');
  fs.writeFileSync(file, JSON.stringify(results.packResult(files, { same: [], pairs })));
  return { file, p };
}
const one = (p, ...how) => ({ groups: [p.map((path, i) => ({ path, how: how[i] }))] });
const undo = (id, file) => actions.undoRun(id, () => file);

describe('run', () => {
  test('every file goes where it was sent, and the rest stays', async () => {
    const { file, p } = scan('a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg');
    const out = path.join(dir, 'out'), kept = path.join(dir, 'kept');
    const r = await actions.run(file, { ...one(p, 'stay', 'trash', 'move', 'delete', 'sort'), removeTo: out, keepTo: kept });
    expect(p.map(there)).toEqual([true, false, false, false, false]);
    expect(fs.readdirSync(out)).toEqual(['c.jpg']);
    expect(fs.readdirSync(kept)).toEqual(['e.jpg']);
    expect(actions.listTrash()).toMatchObject([{ from: p[1] }]);
    expect(r).toMatchObject({ missing: [], errors: [] });
    expect(actions.listRuns()).toMatchObject([{ id: r.id, count: { trash: 1, move: 1, delete: 1, sort: 1 }, can: 3 }]);
    expect(actions.runsAsText()).toContain('deleted permanently');
  });

  test('locked files are never touched, whatever the page asks', async () => {
    const { file, p } = scan('a.jpg', 'b.jpg');
    results.saveChoices(path.join(dir, 'data'), 'duplicates_1.json', { marks: {}, locked: [p[1]] });
    const r = await actions.run(file, one(p, 'stay', 'delete'));
    expect(there(p[1])).toBe(true);
    expect(r).toMatchObject({ id: null, done: [], errors: [{ path: p[1], reason: 'locked' }] });
    expect(actions.listRuns()).toEqual([]);
  });

  test('when the file that stays is gone from the disk, the others of its group stay too', async () => {
    const { file, p } = scan('a.jpg', 'b.jpg', 'c.jpg');
    fs.unlinkSync(p[0]);
    const r = await actions.run(file, one(p, 'stay', 'trash', 'delete'));
    expect(p.map(there)).toEqual([false, true, true]);
    expect(r).toMatchObject({ id: null, done: [], errors: [{ path: p[1] }, { path: p[2] }] });
    // Removing all of them on purpose is something else
    expect((await actions.run(file, one(p, 'trash', 'trash', 'trash'))).done).toHaveLength(2);
  });

  test('without a folder, or with a file from elsewhere, nothing happens at all', async () => {
    const { file, p } = scan('a.jpg', 'b.jpg'), other = path.join(dir, 'other.txt');
    fs.writeFileSync(other, 'x');
    await expect(actions.run(file, one(p, 'trash', 'move'))).rejects.toThrow('Choose the folder');
    await expect(actions.run(file, one(p, 'trash', 'sort'))).rejects.toThrow('Choose the folder');
    await expect(actions.run(file, one([...p, other], 'trash', 'trash', 'delete'))).rejects.toThrow('not in this scan');
    expect([...p, other].map(there)).toEqual([true, true, true]);
  });

  test('files with one name don\'t overwrite each other, in a folder or in the trash', async () => {
    const { file, p } = scan('1/x.jpg', '2/x.jpg', '3/x.jpg', '4/x.jpg'), out = path.join(dir, 'out');
    fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'x.jpg'), 'was there');
    await actions.run(file, { ...one(p, 'move', 'move', 'trash', 'trash'), removeTo: out });
    expect(fs.readdirSync(out).map(n => read(path.join(out, n))).sort()).toEqual(['1/x.jpg', '2/x.jpg', 'was there']);
    expect(actions.listTrash().map(f => read(f.path)).sort()).toEqual(['3/x.jpg', '4/x.jpg']);
  });

  test('the folder structure comes along when asked', async () => {
    const { file, p } = scan('one/a.jpg', 'two/a.jpg'), out = path.join(dir, 'out');
    await actions.run(file, { ...one(p, 'stay', 'move'), removeTo: out, tree: true });
    expect(there(path.join(out, path.relative(path.parse(p[1]).root, p[1])))).toBe(true);
  });

  test('a file that is gone already is told apart, and leaves the result too', async () => {
    const { file, p } = scan('a.jpg', 'b.jpg', 'c.jpg');
    fs.unlinkSync(p[1]);
    expect(await actions.run(file, one(p, 'stay', 'trash', 'trash'))).toMatchObject({ missing: [p[1]], errors: [], done: [{ from: p[2] }] });
    expect(results.loadResult(file).groups).toEqual([]);
  });

  test('to another drive: a whole copy first, with its own date, then the original goes', async () => {
    const { file, p } = scan('a.jpg', 'b.jpg'), out = path.join(dir, 'out'), real = fs.renameSync, day = new Date('2020-05-01');
    fs.utimesSync(p[1], day, day);
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (from === p[1]) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); return real(from, to); });
    await actions.run(file, { ...one(p, 'stay', 'move'), removeTo: out });
    expect(there(p[1])).toBe(false);
    expect(read(path.join(out, 'b.jpg'))).toBe('b.jpg');
    expect(fs.statSync(path.join(out, 'b.jpg')).mtime).toEqual(day);
  });
});

describe('undoing a run', () => {
  test('brings back the files, the groups and what was chosen, also after a restart', async () => {
    const { file, p } = scan('a.jpg', 'b.jpg', 'c.jpg'), before = { marks: { [p[1]]: 'remove' }, own: [p[1]], ruled: {}, groups: [p] };
    results.saveChoices(path.join(dir, 'data'), 'duplicates_1.json', { marks: {}, own: [], locked: [], done: [p], rev: 3 });
    const { id } = await actions.run(file, { ...one(p, 'sort', 'trash', 'move'), removeTo: path.join(dir, 'out'), keepTo: path.join(dir, 'kept'), before });
    expect(p.map(there)).toEqual([false, false, false]);
    load();
    expect(await undo(id, file)).toMatchObject({ back: p, failed: [], chosen: { rev: 4 } });
    expect(results.loadChoices(path.join(dir, 'data'), 'duplicates_1.json')).toMatchObject({ marks: before.marks, own: [p[1]], done: [] });
    expect(p.map(read)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(results.loadResult(file).groups[0].matches).toHaveLength(2);
    expect(actions.listRuns()).toEqual([]);
  });

  test('never puts a file over another, and what could not come back can be tried again', async () => {
    const { file, p } = scan('a.jpg', 'b.jpg', 'c.jpg');
    const { id } = await actions.run(file, one(p, 'stay', 'trash', 'delete'));
    fs.writeFileSync(p[1], 'new');
    expect((await undo(id, file)).failed).toMatchObject([{ path: p[1], reason: 'another file has its place now' }, { path: p[2], reason: 'deleted permanently' }]);
    expect(read(p[1])).toBe('new');
    fs.unlinkSync(p[1]);
    expect((await undo(id, file)).back).toEqual([p[1]]);
    expect(read(p[1])).toBe('b.jpg');
  });

  test('works for what a version before 2.8 did', async () => {
    const from = path.join(dir, 'a.jpg'), to = path.join(dir, 'data', '.trash', 'a.jpg');
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, 'a');
    fs.writeFileSync(path.join(dir, 'data', 'undo_log.json'), JSON.stringify([{ action: 'recycle', from, to, ts: 1 }]));
    const [run] = actions.listRuns();
    expect(run).toMatchObject({ count: { trash: 1 }, can: 1 });
    expect((await undo(run.id, null)).back).toEqual([from]);
    expect(there(from)).toBe(true);
  });
});

describe('renaming', () => {
  test('gives the name on the disk and in the result, and never takes that of another file', () => {
    const { file, p } = scan('a.jpg', 'b.jpg', 'c.jpg'), to = path.join(dir, 'Sunset.jpg');
    expect(actions.rename(file, [{ path: p[0], name: 'Sunset.jpg' }, { path: p[1], name: 'c.jpg' }])).toEqual({ id: expect.any(String), done: [{ from: p[0], to }], errors: [{ path: p[1], reason: 'another file has that name' }] });
    expect([to, p[1], p[2]].map(there)).toEqual([true, true, true]);
    const [g] = results.loadResult(file).groups;
    expect([g.source, ...g.matches.map(m => m.path)].sort()).toEqual([to, p[1], p[2]].sort());
  });
  test('can be undone, and what is chosen for the file goes along', async () => {
    const { file, p } = scan('a.jpg', 'b.jpg'), to = path.join(dir, 'Sunset.jpg'), data = path.join(dir, 'data');
    const { id } = actions.rename(file, [{ path: p[0], name: 'Sunset.jpg' }]);
    results.saveChoices(data, 'duplicates_1.json', { marks: { [to]: 'keep' }, locked: [to] });
    expect(actions.listRuns(name => name === 'duplicates_1.json')).toMatchObject([{ id, open: true, count: { rename: 1 }, can: 1 }]);
    expect(await undo(id, file)).toMatchObject({ back: [p[0]], names: [{ from: to, to: p[0] }] });
    expect(there(p[0])).toBe(true);
    expect(results.loadChoices(data, 'duplicates_1.json')).toMatchObject({ marks: { [p[0]]: 'keep' }, locked: [p[0]] });
    expect(results.loadResult(file).groups[0].source_info.out).toBeUndefined();
  });
  test('a name can\'t lead to another folder', () => {
    const { file, p } = scan('a.jpg', 'b.jpg');
    expect(actions.rename(file, [{ path: p[0], name: '../x.jpg' }]).done[0].to).toBe(path.join(dir, '.._x.jpg'));
  });
});

test('emptying the trash deletes what is in it, and that run can no longer be undone', async () => {
  const { file, p } = scan('a.jpg', 'b.jpg');
  const { id } = await actions.run(file, one(p, 'stay', 'trash'));
  expect(actions.emptyTrash()).toEqual({ deleted: 1 });
  expect(actions.listRuns()[0].can).toBe(0);
  expect((await undo(id, file)).back).toEqual([]);
});

test('a copy that only looks refuses every change to files', async () => {
  const { file, p } = scan('a.jpg', 'b.jpg');
  process.env.DNM_LOOK_ONLY = '1';
  try { load(); } finally { delete process.env.DNM_LOOK_ONLY; }
  await expect(actions.run(file, one(p, 'stay', 'trash'))).rejects.toThrow('only looks');
  await expect(undo('x', file)).rejects.toThrow('only looks');
  expect(() => actions.rename(file, [{ path: p[0], name: 'x.jpg' }])).toThrow('only looks');
  expect(() => actions.emptyTrash()).toThrow('only looks');
  expect(p.map(there)).toEqual([true, true]);
});

test('two pages with the same result can not overwrite each other unseen', () => {
  const data = path.join(dir, 'data'), save = (by, rev, marks) => results.saveChoicesOf(data, 'r.json', { marks, rev, by });
  expect(save('one', 0, {})).toBe(1);
  expect(save('one', 0, { a: 'keep' })).toBe(2);      // its own earlier save was still on the way
  expect(save('two', 1, {})).toBe(null);
  expect(results.loadChoices(data, 'r.json').marks).toEqual({ a: 'keep' });
  expect(save('two', 2, { b: 'keep' })).toBe(3);
  expect(save('one', 2, {})).toBe(null);
});
