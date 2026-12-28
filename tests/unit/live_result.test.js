'use strict';
/** Saved results the slider can regroup: filters, clean-up and the scan memory. */
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const { pair } = require('../helpers/pairs');

let dir, results, cache;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-live-'));
  jest.resetModules();
  jest.doMock('../../src/core/config', () => ({ ...jest.requireActual('../../src/core/config'), getDataDir: () => path.join(dir, 'data') }));
  results = require('../../src/core/results');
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
test('the level is remembered with the result', () => {
  const { saved } = scan();
  expect(results.loadResult(saved).groups).toHaveLength(1);
  expect(results.saveView(saved, { level: 0.6, groupCount: 2 })).toMatchObject({ level: 0.6, groupCount: 2 });
  expect(results.loadResult(saved).groups).toHaveLength(2);
  expect(results.getResultFiles(dir)[0].groupCount).toBe(2);
  expect(results.loadResult(saved, { level: 1 }).groups).toHaveLength(1);
});

test('the settings are remembered with the result and go when it is deleted', () => {
  const { saved } = scan();
  results.saveView(saved, { level: 0.9, checks: { agree: 2 }, groupCount: 1 });
  expect(results.loadResult(saved).checks).toMatchObject({ agree: 2 });
  results.deleteResult(saved);
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'views.json'), 'utf8'))).toEqual({});
});

test('files that are gone from the disk are out of the result at every level', async () => {
  const { saved, a, b, c } = scan();
  fs.unlinkSync(a);
  expect(await results.dropMissing(saved)).toEqual([a]);
  for (const level of [0.55, 0.9]) expect(results.loadResult(saved, { level }).groups.map(g => [g.source, ...g.matches.map(m => m.path)].sort())).toContainEqual([b, c]);
});

test('what was cleaned up and chosen in the results so far holds in the later ones', () => {
  const { saved, b, c } = scan(), later = path.join(dir, 'duplicates_2.json'), data = path.join(dir, 'data');
  fs.copyFileSync(saved, later);
  results.markGone(saved, new Set([b]));
  results.saveView(saved, { level: 0.6, groupCount: 2 });
  results.saveChoices(data, 'duplicates_1.json', { marks: { [c]: 'keep' } });
  results.replaceResult(saved, later, data);
  expect(fs.existsSync(saved)).toBe(false);
  const now = results.loadResult(later);
  expect(now.level).toBe(0.6);
  expect(now.groups.flatMap(g => [g.source, ...g.matches.map(m => m.path)])).not.toContain(b);
  expect(results.loadChoices(data, 'duplicates_2.json')).toEqual({ marks: { [c]: 'keep' } });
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
