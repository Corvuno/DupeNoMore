'use strict';
/** What the user marked: how it is kept, how it changes the groups, and what clean-up does with it. */
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const G = require('../../ui/js/grouping');
const A = require('../../ui/js/autoselect');
const { pair } = require('../helpers/pairs');

let dir, data, results, actions, relations, ignoreList;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-rel-'));
  data = path.join(dir, 'data');
  jest.resetModules();
  jest.doMock('../../src/core/config', () => ({ ...jest.requireActual('../../src/core/config'), getDataDir: () => data }));
  relations = require('../../src/core/relations');
  ignoreList = require('../../src/core/ignoreList');
  results = require('../../src/core/results');
  actions = require('../../src/core/actions');
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); jest.resetModules(); });

const f = n => ({ code: n, path: '/' + n });
const names = [...'abcdefg'];
// Files a to g, each its own picture unless said otherwise in same
const scan = (pairs, same = []) => ({ files: names.map((n, i) => ({ path: '/' + n, md5: same.find(([, y]) => y === i) ? names[same.find(([, y]) => y === i)[0]] : n, size: i + 1 })), same, pairs });
const at = (r, level = 0.9) => { r.known = relations.between(relations.load(data), r.files); return G.groupsAt(r, level); };
const show = groups => groups.map(g => [g.source, ...g.matches.map(m => m.path)].sort().join('')).sort();
const files = g => [{ ...g.source_info, path: g.source }, ...g.matches];
const pictures = g => Object.fromEntries(files(g).map(x => [x.path, x.picture]));
const [a, b, c, d] = [0, 1, 2, 3];

test('not related: never in one group again, at any level, nor pointed out as alike', () => {
  const r = scan([pair(a, b, 0.97), pair(a, c, 0.96), pair(b, c, 0.95)]);
  expect(show(at(r))).toEqual(['/a/b/c']);
  relations.mark(data, 'unrelated', [f('c')], [f('a'), f('b')]);
  for (const level of [0.55, 0.9]) {
    expect(show(at(r, level))).toEqual(['/a/b']);
    expect(at(r, level)[0].alsoLike).toEqual([]);
  }
});

test('variants belong together at every level, also when nothing was found', () => {
  relations.mark(data, 'variant', [f('a'), f('b')]);
  const r = scan([]);
  for (const level of [0.55, 1]) expect(show(at(r, level))).toEqual(['/a/b']);
  const [g] = at(r);
  expect(g).toMatchObject({ variants: 2, settled: true, confidenceLabel: 'uncertain' });
  expect(G.countAt(r, 0.9)).toEqual({ groups: 1, files: 2 });
});

test('a mark does not push out what was found: a copy of one variant still shows, and is not settled', () => {
  relations.mark(data, 'variant', [f('a'), f('b')]);
  const [g] = at(scan([pair(a, c, 0.91)]));         // c is like a, never compared with b
  expect(show([g])).toEqual(['/a/b/c']);
  expect(g.settled).toBe(false);
  const n = pictures(g);
  expect(n['/a']).toBe(n['/c']);
  expect(n['/a']).not.toBe(n['/b']);
});

test('variants are marked by picking some: the best stays per variant', () => {
  const r = scan([pair(a, b, 0.97), pair(c, d, 0.97), pair(a, c, 0.93), pair(a, d, 0.93), pair(b, c, 0.93), pair(b, d, 0.93), pair(a, 4, 0.94), pair(b, 4, 0.94), pair(c, 4, 0.92), pair(d, 4, 0.92)]);
  expect(at(r)[0].variants).toBeUndefined();
  relations.mark(data, 'variant', [f('c'), f('d')], [f('a'), f('b'), f('e')]);
  const [g] = at(r), marks = A.keepBest(files(g));
  expect(files(g)).toHaveLength(5);
  expect(g.variants).toBe(2);
  expect(Object.keys(marks).filter(p => marks[p] === 'keep').sort()).toEqual(['/d', '/e']);
});

test('a mark never pushes out a file that was found alike', () => {
  const r = scan([pair(a, c, 0.9), pair(b, c, 0.9), pair(b, d, 0.8)]);
  expect(show(at(r, 0.55))).toEqual(['/a/c', '/b/d']);
  relations.mark(data, 'variant', [f('a'), f('b')]);
  expect(show(at(r, 0.55))).toEqual(['/a/b/c/d']);
});

test('clips of one video marked as not related get groups of their own', () => {
  const clip = (x, y) => [...pair(x, y, 0.95), 0, 10, 0], r = { ...scan([]), clips: [clip(a, c), clip(b, c)] };
  expect(show(at(r))).toEqual(['/a/b/c']);
  relations.mark(data, 'unrelated', [f('a'), f('b')]);
  for (const g of at(r)) expect(files(g).map(x => x.path)).not.toEqual(expect.arrayContaining(['/a', '/b']));
});

test('auto-select keeps the only file of a variant, also when it is a clip', () => {
  const g = { source: '/x', picture: 1, confidenceLabel: 'uncertain', clips: [{ longer: true, path: '/film', files: ['/c'] }] };
  const of = x => x === g ? [{ path: '/x', picture: 1 }, { path: '/c', picture: 2 }] : [];
  expect(A.marks([g], [g], {}, of)).toEqual({ '/x': 'keep', '/c': 'keep' });
});

test('files only together through a third are never taken for one picture', () => {
  relations.mark(data, 'variant', [f('a'), f('b')]);
  relations.mark(data, 'variant', [f('b'), f('c')]);
  expect(at(scan([]))[0]).toMatchObject({ variants: 3, settled: true });
});

test('the same picture saved differently takes over the marks', () => {
  relations.mark(data, 'unrelated', [f('a')], [f('b')]);
  const r = scan([pair(a, c, 0.98), pair(b, c, 0.92)]);
  expect(show(at(r))).toEqual(['/a/c']);
  expect(at(r)[0].alsoLike).toEqual([]);
});

test('the last mark counts, and taking it away brings back what the finding says', () => {
  const r = scan([pair(a, b, 0.97), pair(a, c, 0.96), pair(b, c, 0.95)]);
  relations.mark(data, 'variant', [f('a'), f('b')]);
  relations.mark(data, 'unrelated', [f('a'), f('b'), f('c')]);
  expect(relations.load(data).marks).toHaveLength(1);
  expect(at(r)).toEqual([]);
  relations.mark(data, 'none', [f('a'), f('b')]);
  expect(show(at(r))).toEqual(['/a/b']);
  relations.mark(data, 'none', [f('a'), f('b'), f('c')]);
  expect(relations.load(data)).toEqual({ marks: [], same: {}, paths: {} });
  expect(show(at(r))).toEqual(['/a/b/c']);
});

test('one mark can be forgotten on its own', () => {
  relations.mark(data, 'variant', [f('a'), f('b')]);
  relations.mark(data, 'duplicate', [f('c'), f('d')]);
  relations.forget(data, relations.load(data).marks[0].id);
  expect(relations.load(data).marks.map(m => m.kind)).toEqual(['duplicate']);
});

test('a duplicate that stays takes over the other marks, and can be marked apart again later', () => {
  relations.mark(data, 'variant', [f('a'), f('b')]);
  relations.mark(data, 'duplicate', [f('a'), f('c')]);
  relations.takeOver(data, [{ gone: f('a'), kept: f('c') }]);
  const later = () => ({ files: scan([]).files.filter(x => x.path === '/b' || x.path === '/c'), same: [], pairs: [] });
  expect(at(later())[0]).toMatchObject({ variants: 2 });
  relations.mark(data, 'variant', [f('a'), f('c')]);      // a was brought back
  expect(at(scan([]))[0]).toMatchObject({ variants: 3 });
  expect(at(later())[0]).toMatchObject({ variants: 2 });
});

test('marking a picture with only itself, or a file without a code, is refused', () => {
  expect(() => relations.mark(data, 'variant', [f('a'), f('a')])).toThrow('same picture');
  expect(() => relations.mark(data, 'variant', [f('a'), { path: '/x' }])).toThrow('image scan');
});

test('a scan keeps marked files that resemble nothing, wherever they are now', () => {
  relations.mark(data, 'variant', [f('a'), f('b')]);
  const moved = names.map(n => ({ path: '/elsewhere/' + n + '2.jpg', md5: n, size: 1 }));
  const packed = results.packResult(moved, { same: [], pairs: [], marked: relations.belonging(data, moved) });
  expect(packed.files.map(x => x.md5)).toEqual(['a', 'b']);
  expect(show(at(packed))).toEqual(['/elsewhere/a2.jpg/elsewhere/b2.jpg']);
});

describe('clean-up', () => {
  // a1 and a2 are one picture, b1 and b2 its variant
  function saved() {
    const list = ['a1', 'a2', 'b1', 'b2'].map((n, i) => {
      const p = path.join(dir, n + '.jpg');
      fs.writeFileSync(p, 'x'.repeat(i + 1));
      return { path: p, md5: n, size: i + 1, mtime: 1 };
    });
    const file = path.join(dir, 'duplicates_1.json');
    fs.writeFileSync(file, JSON.stringify(results.packResult(list, { same: [], pairs: [pair(0, 1, 0.98), pair(2, 3, 0.98), pair(0, 2, 0.93), pair(0, 3, 0.93), pair(1, 2, 0.93), pair(1, 3, 0.93)].map(([x, y, ...rest]) => [list[x].path, list[y].path, ...rest]) })));
    const [a1, a2, b1, b2] = list.map(x => ({ code: x.md5, path: x.path }));
    relations.mark(data, 'variant', [b1, b2], [a1, a2]);
    return { file, a1, a2, b1, b2, all: [a1, a2, b1, b2] };
  }

  test('a choice that keeps one file keeps one per variant', async () => {
    const { file, all } = saved();
    await actions.executeActions(file, { level: 0.9, actions: { certain: 'keep_largest', probable: 'keep_largest', uncertain: 'keep_largest' } });
    expect(all.map(x => fs.existsSync(x.path))).toEqual([false, true, false, true]);
  });

  test('what stays goes on with the marks of what was removed', async () => {
    const { file, a1, a2, b1, b2 } = saved();
    // Only a1 and b1 are marked; then a1 is cleaned up and a2 stays
    for (const m of relations.load(data).marks) relations.forget(data, m.id);
    relations.mark(data, 'variant', [a1], [b1]);
    await actions.executeActions(file, { level: 0.9, actions: { certain: 'recycle_removed', probable: 'recycle_removed', uncertain: 'recycle_removed' }, selections: { [a1.path]: 'remove', [a2.path]: 'keep', [b1.path]: 'keep', [b2.path]: 'keep' } });
    const later = { files: [{ path: '/n/a2', md5: 'a2' }, { path: '/n/b1', md5: 'b1' }], same: [], pairs: [] };
    expect(at(later)[0]).toMatchObject({ variants: 2, settled: true });
  });
});

test('a group set aside is found again after its files moved, also one from an older version', () => {
  const old = path.join(dir, 'old.jpg'), now = path.join(dir, 'sub', 'old.jpg'), copy = path.join(dir, 'copy.jpg');
  fs.writeFileSync(old, 'x'); fs.writeFileSync(copy, 'x');
  fs.mkdirSync(data); fs.writeFileSync(path.join(data, 'ignore.json'), JSON.stringify([{ paths: [old, '/gone'], date: '2026-01-01' }]));
  const seen = [[old, 'x'], [copy, 'x']], cache = { codeOf: p => seen.find(s => s[0] === p)?.[1] || null, pathsOf: k => seen.filter(s => s[1] === k).map(s => s[0]) };
  expect(ignoreList.current(data, cache)[0].paths).toEqual([old, '/gone']);     // a copy elsewhere is not the file set aside
  fs.mkdirSync(path.dirname(now)); fs.renameSync(old, now); seen.push([now, 'x']);
  expect(ignoreList.current(data, cache)[0].paths).toEqual([now, '/gone']);
  expect(ignoreList.load(data)[0].paths).toEqual([now, '/gone']);
});

test('two copies set aside together stay two files after moving', () => {
  const was = ['a', 'b'].map(n => path.join(dir, n, 'i.jpg')), now = ['b', 'a'].map(n => path.join(dir, 'new', n, 'i.jpg'));
  now.forEach(p => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); });
  ignoreList.add(data, [{ paths: was, codes: ['x', 'x'] }]);
  expect(ignoreList.current(data, { codeOf: () => null, pathsOf: () => now })[0].paths).toEqual([now[1], now[0]]);
});
