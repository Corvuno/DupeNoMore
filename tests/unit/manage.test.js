'use strict';
/* Managing scans: what is left of each, which were scanned again, and deleting with a way back. */
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const { packResult, saveChoices, loadChoices, loadResult, saveView, getResultFiles } = require('../../src/core/results');
const { check } = require('../../src/core/scanCheck');
const deleted = require('../../src/core/deleted');
const Earlier = require('../../ui/js/earlier');

let tmp, scans, data, pics;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-man-'));
  [scans, data, pics] = ['scans', 'data', 'pics'].map(d => { const dir = path.join(tmp, d); fs.mkdirSync(dir); return dir; });
});
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(tmp, { recursive: true, force: true }); });

// Two groups: a and b are the same bytes, c and d too
function scan(name, names = ['a', 'b', 'c', 'd']) {
  const files = names.map((x, i) => { const p = path.join(pics, x + '.jpg'); fs.writeFileSync(p, x); return { path: p, md5: 'md5' + Math.floor(i / 2), width: 10, height: 10, size: 1 }; });
  const file = path.join(scans, name);
  fs.writeFileSync(file, JSON.stringify({ scannedAt: '2026-12-01T10:00:00.000Z', scanConfig: { folders: [{ path: pics }], filters: {} }, ...packResult(files, { same: [[files[0], files[1]], [files[2], files[3]]].map(g => g.map(f => f.path)), pairs: [] }) }));
  return { file, files: files.map(f => f.path) };
}
const NAME = 'duplicates_2026-12-01T10-00-00.json';

describe('what is left of a scan', () => {
  test('all files there: every group is left', async () => {
    scan(NAME);
    expect((await check(scans, data))[NAME]).toMatchObject({ files: 4, missing: 0, away: [], total: 2, left: 2 });
  });
  test('all files gone: nothing is left, and no result is changed by looking', async () => {
    const { file, files } = scan(NAME), before = fs.readFileSync(file, 'utf8');
    files.forEach(p => fs.rmSync(p));
    expect((await check(scans, data))[NAME]).toMatchObject({ missing: 4, away: [], total: 2, left: 0 });
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(fs.readdirSync(scans)).toEqual([NAME]);
  });
  test('a group with one file left is not one to do; ignored, done and removed groups neither', async () => {
    const { files } = scan(NAME);
    fs.rmSync(files[0]);
    expect((await check(scans, data))[NAME]).toMatchObject({ missing: 1, total: 2, left: 1 });
    saveChoices(data, NAME, { marks: { [files[2]]: 'keep', [files[3]]: 'remove' }, own: [files[2]], ruled: { [files[3]]: 'same' }, done: [[files[2], files[3]]] });
    expect((await check(scans, data))[NAME]).toMatchObject({ left: 0, selected: 1 });
    saveChoices(data, NAME, { marks: {} });
    expect((await check(scans, data, [{ paths: [files[2], files[3]] }]))[NAME].left).toBe(0);
  });
  test('a drive that is not connected loses nothing', async () => {
    const { files } = scan(NAME), root = path.parse(files[0]).root, exists = fs.existsSync;
    files.forEach(p => fs.rmSync(p));
    jest.spyOn(fs, 'existsSync').mockImplementation(p => p !== root && exists(p));
    expect((await check(scans, data))[NAME]).toMatchObject({ missing: 0, away: [root], left: 2 });
  });
});

describe('scanned again', () => {
  const scanOf = (id, at, dirs, more = {}) => ({ id, at, dirs, deep: dirs.map(() => true), kind: 'pictures', ...more });
  const ids = list => [...Earlier.again(list).keys()].sort();

  test('A and B, later A+B: both are, A+B is not', () => {
    expect(ids([scanOf('a', 1, ['D:\\A']), scanOf('b', 2, ['D:\\B']), scanOf('ab', 3, ['d:/a/', 'D:\\B'])])).toEqual(['a', 'b']);
  });
  test('A+B then A+C: neither is', () => {
    expect(ids([scanOf('ab', 1, ['D:\\A', 'D:\\B']), scanOf('ac', 2, ['D:\\A', 'D:\\C'])])).toEqual([]);
  });
  test('a folder inside counts, one that only starts the same does not', () => {
    expect(ids([scanOf('in', 1, ['D:\\Art\\New']), scanOf('two', 2, ['D:\\Art2']), scanOf('art', 3, ['D:\\Art'])])).toEqual(['in']);
  });
  test('other files, a scan stopped early, or folders without their subfolders replace nothing', () => {
    expect(ids([scanOf('a', 1, ['D:\\A']), scanOf('v', 2, ['D:\\A'], { kind: 'videos' })])).toEqual([]);
    expect(ids([scanOf('a', 1, ['D:\\A']), scanOf('p', 2, ['D:\\A'], { partial: true })])).toEqual([]);
    expect(ids([scanOf('a', 1, ['D:\\A']), scanOf('flat', 2, ['D:\\A'], { deep: [false] })])).toEqual([]);
  });
});

describe('delete and bring back', () => {
  test('a result comes back with its selection and level', () => {
    const { file, files } = scan(NAME);
    saveChoices(data, NAME, { marks: { [files[1]]: 'remove' }, own: [files[1]], rev: 3 });
    saveView(file, { level: 0.75, checks: null, groupCount: 2 });
    const before = [fs.readFileSync(file, 'utf8'), loadChoices(data, NAME), loadResult(file).level];

    const key = deleted.removeResult(scans, data, NAME);
    expect(getResultFiles(scans)).toEqual([]);
    expect(fs.existsSync(path.join(data, 'choices', NAME))).toBe(false);
    expect(deleted.list(scans, data)).toMatchObject([{ key, groups: 2, unfinished: false }]);

    deleted.restore(scans, data, key);
    expect([fs.readFileSync(file, 'utf8'), loadChoices(data, NAME), loadResult(file).level]).toEqual(before);
    expect(deleted.list(scans, data)).toEqual([]);
  });
  test('an unfinished scan comes back with its progress', () => {
    const progress = path.join(data, 'checkpoints');
    fs.mkdirSync(progress);
    for (const end of ['.json', '.files.json', '.steps']) fs.writeFileSync(path.join(progress, 'x' + end), end);
    const key = deleted.keepScan(scans, data, { id: 'x', startedAt: 0, folders: [pics], found: 0 });
    expect(deleted.list(scans, data)).toEqual([]);       // not deleted while the original is there
    fs.rmSync(progress, { recursive: true });
    expect(deleted.list(scans, data)).toMatchObject([{ key, unfinished: true }]);
    expect(deleted.restore(scans, data, key)).toEqual({ scan: 'x' });
    expect(fs.readFileSync(path.join(progress, 'x.steps'), 'utf8')).toBe('.steps');
  });
  test('kept 30 days, or until deleted permanently', () => {
    scan(NAME);
    const key = deleted.removeResult(scans, data, NAME), month = 30 * 864e5;
    deleted.purge(scans, month);
    expect(deleted.list(scans, data)).toHaveLength(1);
    const meta = path.join(scans, 'deleted', key, 'meta.json');
    fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta)), deletedAt: Date.now() - month - 1 }));
    deleted.purge(scans, month);
    expect(deleted.list(scans, data)).toEqual([]);
  });
});
