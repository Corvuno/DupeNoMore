'use strict';
/** Saved results the slider can regroup: filters, clean-up and the scan memory. */
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const { pair } = require('../helpers/pairs');

let dir, results, actions, cache;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-live-'));
  jest.resetModules();
  jest.doMock('../../src/core/config', () => ({ ...jest.requireActual('../../src/core/config'), getDataDir: () => path.join(dir, 'data') }));
  results = require('../../src/core/results');
  actions = require('../../src/core/actions');
  cache   = require('../../src/core/hashCache');
});
afterEach(() => { cache.close(); fs.rmSync(dir, { recursive: true, force: true }); jest.resetModules(); });

// a and b are the same bytes, c looks like them, d and e look like each other
function scan() {
  const files = ['a', 'b', 'c', 'd', 'e'].map(n => {
    const p = path.join(dir, n + '.jpg');
    fs.writeFileSync(p, n);
    return { path: p, md5: n === 'b' ? 'a' : n, size: 1, mtime: 1 };
  });
  const [a, b, c, d, e] = files.map(f => f.path);
  const saved = path.join(dir, 'duplicates_1.json');
  fs.writeFileSync(saved, JSON.stringify({ version: '2.0.0', ...results.packResult(files, { same: [[a, b]], pairs: [pair(a, c, 0.93), pair(d, e, 0.7)] }) }));
  return { saved, a, b, c, d, e };
}
const there = p => fs.existsSync(p);
const run = (saved, spec) => actions.executeActions(saved, {
  actions: { certain: 'recycle_removed', probable: 'recycle_removed', uncertain: 'recycle_removed' }, ...spec });

test('the level is remembered with the result', () => {
  const { saved } = scan();
  expect(results.loadResult(saved).groups).toHaveLength(1);
  expect(results.saveView(saved, { level: 0.6, groupCount: 2 })).toMatchObject({ level: 0.6, groupCount: 2 });
  expect(results.loadResult(saved).groups).toHaveLength(2);
  expect(results.getResultFiles(dir)[0].groupCount).toBe(2);
  expect(results.loadResult(saved, { level: 1 }).groups).toHaveLength(1);
});

test('clean-up acts on the groups as the checks were set on screen', async () => {
  const { saved, a, b, c, d, e } = scan();
  const selections = { [a]: 'keep', [b]: 'keep', [c]: 'remove', [d]: 'keep', [e]: 'keep' };
  const checks = { on: [false, false, false, true], need: [90, 85, 50, 99], agree: 1 };       // a and c are 98 alike in color
  await run(saved, { level: 0.9, checks, selections });
  expect([a, b, c, d, e].map(there)).toEqual([true, true, true, true, true]);
  await run(saved, { level: 0.9, selections });
  expect(there(c)).toBe(false);
});

test('the settings are remembered with the result and go when it is deleted', () => {
  const { saved } = scan();
  results.saveView(saved, { level: 0.9, checks: { agree: 2 }, groupCount: 1 });
  expect(results.loadResult(saved).checks).toMatchObject({ agree: 2 });
  results.deleteResult(saved);
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'views.json'), 'utf8'))).toEqual({});
});

test('clean-up acts on the groups at the level that was on screen', async () => {
  const { saved, a, b, c, d, e } = scan();
  const selections = { [a]: 'keep', [b]: 'remove', [c]: 'remove', [d]: 'keep', [e]: 'remove' };
  await run(saved, { level: 1, selections });
  expect([a, b, c, d, e].map(there)).toEqual([true, false, true, true, true]);
  await run(saved, { level: 0.6, selections });
  expect([a, c, d, e].map(there)).toEqual([true, false, true, false]);
});

test('groups that were not on the page (ignored ones) are never touched', async () => {
  const { saved, a, b, c, d, e } = scan();
  await run(saved, { level: 0.6, groups: [d], selections: { [d]: 'keep', [e]: 'remove' } });
  expect([a, b, c, d, e].map(there)).toEqual([true, true, true, true, false]);
});

test('a skipped group stays skipped at every level', async () => {
  const { saved, a, b, c, d, e } = scan();
  const selections = { [a]: 'keep', [b]: 'remove', [c]: 'remove', [d]: 'keep', [e]: 'remove' };
  await run(saved, { level: 0.6, selections, deselectedGroups: [b] });     // unticked where b was in another group
  expect([a, b, c, d, e].map(there)).toEqual([true, true, true, true, false]);
});

test('what clean-up took away does not come back in the result', async () => {
  const { saved, a, b, c } = scan();
  await run(saved, { level: 1, selections: { [a]: 'remove', [b]: 'keep' } });
  const groups = results.loadResult(saved, { level: 0.9 }).groups;
  expect(groups.map(g => [g.source, ...g.matches.map(m => m.path)].sort())).toEqual([[b, c]]);
  await run(saved, { level: 0.9, groups: [b], selections: { [b]: 'keep', [c]: 'remove' } });
  expect(there(c)).toBe(false);
});

test('a copy that only looks refuses every change to files', async () => {
  const { saved, a, b } = scan();
  process.env.DNM_LOOK_ONLY = '1';
  jest.resetModules();
  const only = require('../../src/core/actions');
  delete process.env.DNM_LOOK_ONLY;
  await expect(only.executeActions(saved, { actions: { certain: 'recycle_removed' }, level: 1, selections: { [a]: 'keep', [b]: 'remove' } })).rejects.toThrow('only looks');
  for (const change of [() => only.recycleFile(a), () => only.deleteFile(a), () => only.moveFile(a, dir), () => only.emptyTrash()]) expect(change).toThrow('only looks');
  expect([a, b].map(there)).toEqual([true, true]);
});

test('without marks only byte-for-byte copies are removed', async () => {
  const { saved, a, b, c, d, e } = scan();
  await run(saved, { level: 0.6 });
  expect([a, b, c, d, e].map(there)).toEqual([true, false, true, true, true]);
});

test('missing files are dropped and groups filtered out stay out at every level', () => {
  const { saved, a, c } = scan();
  fs.unlinkSync(a);
  expect(results.filterGroups(saved, 'missing')).toEqual({ removed: 0, remaining: 1, missingFiles: 1 });
  expect(results.loadResult(saved).groups[0].source).not.toBe(a);
  results.saveView(saved, { level: 0.6 });
  expect(results.filterGroups(saved, 'match_pct_below', 80)).toMatchObject({ removed: 1, remaining: 1 });
  expect(results.loadResult(saved, { level: 0.55 }).groups).toHaveLength(1);
  expect(results.loadResult(saved, { level: 0.55 }).groups[0].matches.map(m => m.path)).toEqual([c]);
});

test('taking out a folder needs a folder', () => {
  const { saved } = scan();
  expect(() => results.filterGroups(saved, 'folder', '')).toThrow('No folder');
  expect(results.loadResult(saved).groups).toHaveLength(1);
});

test('locks and what the user marked are remembered per result', () => {
  results.saveReviewed(dir, 'one.json', { locked: ['a'], decided: ['a', 'b'] });
  results.saveReviewed(dir, 'two.json', { locked: [], decided: ['c'] });
  expect(results.loadReviewed(dir, 'one.json')).toEqual({ locked: ['a'], decided: ['a', 'b'] });
  results.saveReviewed(dir, 'one.json', { locked: [], decided: [] });
  expect(results.loadReviewed(dir, 'one.json')).toEqual({ locked: [], decided: [] });
  expect(results.loadReviewed(dir, 'two.json').decided).toEqual(['c']);
});

describe('scan memory', () => {
  const { VIEW_BYTES } = require('../../src/core/fingerprint');
  const md5 = 'ab'.repeat(16), facts = { md5, width: 4, height: 3, exif_date: null, views: 1 };
  const print = n => Buffer.alloc(VIEW_BYTES, n);

  test('gives back what was stored, also after a restart, and nothing for a changed file', async () => {
    await cache.ensureInit();
    cache.set('/x.jpg', 5, 9, facts, print(7));
    cache.close();
    await cache.ensureInit();
    const into = Buffer.alloc(VIEW_BYTES);
    expect(cache.get('/x.jpg', 5, 9, into)).toMatchObject(facts);
    expect(into.equals(print(7))).toBe(true);
    expect(cache.get('/x.jpg', 6, 9, into)).toBeNull();
  });

  test('fingerprints that belong to another file are not used', async () => {
    await cache.ensureInit();
    cache.set('/x.jpg', 5, 9, facts, print(7));
    cache.close();
    fs.writeFileSync(path.join(dir, 'data', 'fingerprints.bin'), Buffer.alloc(VIEW_BYTES * 2));
    await cache.ensureInit();
    expect(cache.get('/x.jpg', 5, 9, Buffer.alloc(VIEW_BYTES))).toBeNull();
  });

  test('stale fingerprints are cleared out and clearing works without a restart', async () => {
    await cache.ensureInit();
    for (let i = 0; i < 5; i++) cache.set('/x.jpg', i, 9, facts, print(i));
    cache.set('/y.jpg', 1, 1, facts, print(9));
    expect(cache.compact(0)).toBe(true);
    expect(cache.stats()).toEqual({ count: 2, bytes: 2 * (VIEW_BYTES + 16) });
    const into = Buffer.alloc(VIEW_BYTES);
    cache.get('/x.jpg', 4, 9, into);
    expect(into[0]).toBe(4);
    await cache.clear();
    expect(cache.stats().count).toBe(0);
    cache.set('/z.jpg', 1, 1, facts, print(1));
    expect(cache.stats().count).toBe(1);
  });
});
