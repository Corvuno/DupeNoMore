'use strict';
const G = require('../../ui/js/grouping');

const files = [..."abcdef"].map((n, i) => ({ path: '/' + n, md5: n === 'b' ? 'a' : n, size: i + 1 }));
const result = () => ({
  files: files.map(f => ({ ...f })),
  tree: [[0, 1, 1], [2, 3, 0.96], [0, 2, 0.8], [4, 5, 0.6]]
});
const paths = groups => groups.map(g => [g.source, ...g.matches.map(m => m.path)].join(''));

test('a looser level joins groups, a stricter one splits them again', () => {
  const r = result();
  expect(paths(G.groupsAt(r, 1))).toEqual(['/a/b']);
  expect(paths(G.groupsAt(r, 0.95))).toEqual(['/a/b', '/c/d']);
  expect(paths(G.groupsAt(r, 0.75))).toEqual(['/a/b/c/d']);
  expect(paths(G.groupsAt(r, 0.55))).toEqual(['/a/b/c/d', '/e/f']);
  expect(paths(G.groupsAt(r, 0.95))).toEqual(['/a/b', '/c/d']);
});

test('the counts shown while dragging are those of the groups', () => {
  const r = result();
  for (const level of [1, 0.95, 0.75, 0.55]) {
    const g = G.groupsAt(r, level);
    expect(G.countAt(r, level)).toEqual({ groups: g.length, files: g.reduce((n, x) => n + 1 + x.matches.length, 0) });
  }
});

test('each file carries how sure its place in the group is, and only exact copies are certain', () => {
  const [g] = G.groupsAt(result(), 0.75);
  expect(g.matches.map(m => [m.path, m.score, m.md5_match])).toEqual([['/b', 1, true], ['/c', 0.8, false], ['/d', 0.8, false]]);
  expect(g.confidenceLabel).toBe('uncertain');
  expect(G.groupsAt(result(), 0.95).map(x => x.confidenceLabel)).toEqual(['certain', 'probable']);
  expect(G.percent({ score: 0.9999 })).toBe(99);
  expect(G.percent({ md5_match: true })).toBe(100);
});

test('files taken out stay out at every level; the next file takes over as the one to keep', () => {
  const r = result();
  r.files[0].out = true;
  expect(paths(G.groupsAt(r, 1))).toEqual([]);
  expect(paths(G.groupsAt(r, 0.75))).toEqual(['/b/c/d']);
});

test('results from before the slider and file scans keep their own groups', () => {
  const old = { groups: [{ source: '/a', matches: [{ path: '/b', distances: { dhash: 8 } }] }] };
  expect(G.canRegroup(old)).toBe(false);
  expect(G.groupsAt(old, 0.6)).toBe(old.groups);
  expect(G.percent(old.groups[0].matches[0])).toBe(88);
  const both = { ...result(), fixed: old.groups };
  expect(G.groupsAt(both, 1)).toHaveLength(2);
});
