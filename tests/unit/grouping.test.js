'use strict';
const G = require('../../ui/js/grouping');
const { pair } = require('../helpers/pairs');

// Files a..h; a and b are the same bytes
const files = [...'abcdefgh'].map((n, i) => ({ path: '/' + n, md5: n === 'b' ? 'a' : n, size: i + 1 }));
const [A, B, C, D, E, F] = [0, 1, 2, 3, 4, 5];
const result = (...pairs) => ({ files: files.map(f => ({ ...f })), same: [[A, B]], pairs });
const basic = () => result(pair(C, D, 0.96), pair(A, C, 0.8), pair(A, D, 0.78), pair(E, F, 0.6));
const paths = groups => groups.map(g => [g.source, ...g.matches.map(m => m.path)].sort().join(''));

test('a looser level joins groups, a stricter one splits them again', () => {
  const r = basic();
  expect(paths(G.groupsAt(r, 1))).toEqual(['/a/b']);
  expect(paths(G.groupsAt(r, 0.95))).toEqual(['/a/b', '/c/d']);
  expect(paths(G.groupsAt(r, 0.75))).toEqual(['/a/b/c/d']);
  expect(paths(G.groupsAt(r, 0.55))).toEqual(['/a/b/c/d', '/e/f']);
  expect(paths(G.groupsAt(r, 0.95))).toEqual(['/a/b', '/c/d']);
});

test('a row of lookalikes never grows into one group: everyone must be like everyone', () => {
  // c–d, d–e, e–f are alike, c and e are not
  const r = result(pair(C, D, 0.97), pair(D, E, 0.95), pair(E, F, 0.96));
  expect(paths(G.groupsAt(r, 0.9))).toEqual(['/a/b', '/c/d', '/e/f']);
});

test('a file that also fits another group is pointed out there, with the group it is in', () => {
  const r = result(pair(C, D, 0.97), pair(D, E, 0.95), pair(E, F, 0.96));
  const [, cd, ef] = G.groupsAt(r, 0.9);
  expect(cd.alsoLike).toEqual([{ path: '/e', like: '/d', group: '/e' }]);
  expect(ef.alsoLike).toEqual([{ path: '/d', like: '/e', group: '/c' }]);
  const lone = G.groupsAt(result(pair(C, D, 0.97), pair(D, E, 0.95)), 0.9)[1];
  expect(lone.alsoLike).toEqual([{ path: '/e', like: '/d', group: null }]);
});

test('one badly saved copy does not split a set that hangs together', () => {
  const r = result(pair(C, D, 0.97), pair(C, E, 0.92), pair(D, E, 0.84));
  expect(paths(G.groupsAt(r, 0.9))).toEqual(['/a/b', '/c/d/e']);
});

test('the order of the files does not change who is together', () => {
  const make = order => {
    const at = i => order.indexOf(i), base = [[C, D, 0.97], [D, E, 0.95], [E, F, 0.95], [A, F, 0.93], [A, C, 0.9]];
    const r = { files: order.map(i => ({ ...files[i] })), same: [[at(A), at(B)].sort((x, y) => x - y)], pairs: base.map(([a, b, s]) => pair(at(a), at(b), s)) };
    if (r.files[r.same[0][0]].path === '/b') r.pairs = base.map(([a, b, s]) => pair(at(a === A ? B : a), at(b), s));
    return paths(G.groupsAt(r, 0.9)).sort();
  };
  const first = make([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(make([7, 6, 5, 4, 3, 2, 1, 0])).toEqual(first);
  expect(make([3, 0, 5, 1, 7, 2, 4, 6])).toEqual(first);
});

test('one check alone never makes a high score', () => {
  expect(G.scoreOf([0, 1, 100, 0, 0, 0, 100, 100, 0, 0])).toBeLessThan(G.FLOOR);
  expect(G.scoreOf([0, 1, 100, 100, 0, 0, 100, 100, 0, 0])).toBeLessThan(G.FLOOR);
  expect(G.scoreOf([0, 1, 100, 20, G.UNKNOWN, 100, 100, 100, 0, 0])).toBeLessThan(G.FLOOR);   // a plain picture
  expect(G.scoreOf([0, 1, 100, 100, 100, 100, 100, 100, 0, 0])).toBe(0.99);
});

test('the counts shown while dragging are those of the groups', () => {
  const r = basic();
  for (const level of [1, 0.95, 0.75, 0.55]) {
    const g = G.groupsAt(r, level);
    expect(G.countAt(r, level)).toEqual({ groups: g.length, files: g.reduce((n, x) => n + 1 + x.matches.length, 0) });
  }
});

test('each file carries how alike it is, and only exact copies are certain', () => {
  const [g] = G.groupsAt(basic(), 0.75);
  expect(g.matches.map(m => [m.path, m.score, m.md5_match])).toEqual([['/b', 1, true], ['/c', 0.8, false], ['/d', 0.78, false]]);
  expect(g.confidenceLabel).toBe('uncertain');
  expect(G.groupsAt(basic(), 0.95).map(x => x.confidenceLabel)).toEqual(['certain', 'probable']);
  expect(G.percent({ score: 0.9999 })).toBe(99);
  expect(G.percent({ md5_match: true })).toBe(100);
});

test('files taken out stay out at every level; the next file takes over as the one to keep', () => {
  const r = basic();
  r.files[A].out = true;
  expect(paths(G.groupsAt(r, 1))).toEqual([]);
  expect(paths(G.groupsAt(r, 0.75))).toEqual(['/b/c/d']);
});

test('results from before the slider and file scans keep their own groups', () => {
  const old = { groups: [{ source: '/a', matches: [{ path: '/b', distances: { dhash: 8 } }] }] };
  expect(G.canRegroup(old)).toBe(false);
  expect(G.groupsAt(old, 0.6)).toBe(old.groups);
  expect(G.percent(old.groups[0].matches[0])).toBe(88);
  expect(G.groupsAt({ ...basic(), fixed: old.groups }, 1)).toHaveLength(2);
});
