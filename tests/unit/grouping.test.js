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
  expect(G.groupsAt(old, 0.6)).toEqual(old.groups);
  expect(G.percent(old.groups[0].matches[0])).toBe(88);
  expect(G.groupsAt({ ...basic(), fixed: old.groups }, 1)).toHaveLength(2);
});

describe('the check settings', () => {
  const rule = r => G.tidy(r), only = (...i) => ({ on: [0, 1, 2, 3].map(k => i.includes(k)), agree: i.length });
  // c and d look alike as a whole and in color, e and f only in color
  const mixed = () => result([C, D, 97, 40, 20, 98, 100, 100, 0, 0], [E, F, 60, 10, 5, 97, 100, 100, 0, 0]);

  test('one check alone, and checks together', () => {
    expect(paths(G.groupsAt(mixed(), 0.9))).toEqual(['/a/b']);
    expect(paths(G.groupsAt({ ...mixed(), checks: rule(only(3)) }, 0.9)).sort()).toEqual(['/a/b', '/c/d', '/e/f']);
    expect(paths(G.groupsAt({ ...mixed(), checks: rule(only(0, 3)) }, 0.9)).sort()).toEqual(['/a/b', '/c/d']);
    expect(paths(G.groupsAt({ ...mixed(), checks: rule(only(0, 1)) }, 0.9))).toEqual(['/a/b']);
  });

  test('how many must agree, and the number of one check', () => {
    const r = mixed();
    expect(paths(G.groupsAt({ ...r, checks: rule({ agree: 2 }) }, 0.9)).sort()).toEqual(['/a/b', '/c/d']);
    expect(paths(G.groupsAt({ ...r, checks: rule({ agree: 2, need: [98, 85, 50, 95] }) }, 0.9))).toEqual(['/a/b']);
    expect(paths(G.groupsAt({ ...r, checks: rule({ need: [90, 40, 50, 95] }) }, 0.9)).sort()).toEqual(['/a/b', '/c/d']);
    // and back: nothing sticks to the pairs
    expect(paths(G.groupsAt(r, 0.9))).toEqual(['/a/b']);
  });

  test('a check that must agree is never outvoted', () => {
    const r = mixed(), must = (...i) => [0, 1, 2, 3].map(k => i.includes(k));
    // c and d agree on look and colors, but hardly have a matching spot
    expect(paths(G.groupsAt({ ...r, checks: rule({ agree: 2, must: must(0) }) }, 0.9)).sort()).toEqual(['/a/b', '/c/d']);
    expect(paths(G.groupsAt({ ...r, checks: rule({ agree: 2, must: must(0, 2) }) }, 0.9))).toEqual(['/a/b']);
    // the one that must agree is not enough by itself: the others still count
    expect(G.scoreOf([0, 1, 98, 0, 0, 0, 100, 100, 0, 0], rule({ agree: 2, must: must(0) }))).toBeLessThan(G.FLOOR);
    // and it never lets in what the same settings without it keep out
    for (const p of [[97, 40, 20, 98], [60, 90, 70, 97], [92, 86, 40, 99], [100, 30, 55, 91]]) for (let i = 0; i < 4; i++) {
      const pair = [0, 1, ...p, 100, 100, 0, 0];
      expect(G.scoreOf(pair, rule({ agree: 2, must: must(i) }))).toBeLessThanOrEqual(G.scoreOf(pair, rule({ agree: 2 })));
    }
  });

  test('a look at one check leaves the rest as it was set', () => {
    const set = { on: [true, false, true, true], must: [true, false, false, false], agree: 2 }, look = rule({ ...set, only: 3 });
    expect(paths(G.groupsAt({ ...mixed(), checks: look }, 0.9))).toEqual(paths(G.groupsAt({ ...mixed(), checks: rule(only(3)) }, 0.9)));
    expect(G.tidy({ ...look, only: null })).toEqual(rule(set));
    expect(G.isStandard({ only: 1 })).toBe(false);
    expect(G.tidy({ only: 7 })).toEqual(G.STANDARD);
  });

  test('when a check that must agree can\'t tell, all the others must', () => {
    const r = rule({ agree: 2, must: [false, false, true, false] }), plain = (...x) => [0, 1, x[0], x[1], G.UNKNOWN, x[2], 100, 100, 0, 0];
    expect(G.scoreOf(plain(95, 90, 98), r)).toBeGreaterThanOrEqual(0.9);
    expect(G.scoreOf(plain(95, 20, 98), r)).toBeLessThan(G.FLOOR);
    expect(G.scoreOf(plain(95, 20, 98), rule({ agree: 2 }))).toBeGreaterThanOrEqual(0.9);
  });

  test('a check counts exactly when it reaches the number on screen, at every level', () => {
    for (let i = 0; i < 4; i++) for (const level of [0.55, 0.6, 0.75, 0.9, 0.97, 0.99]) for (let found = 0; found <= 100; found++) {
      const p = [0, 1, 0, 0, 0, 0, 100, 100, 0, 0]; p[2 + i] = found;
      const r = rule(only(i));
      expect([i, level, found, G.scoreOf(p, r) >= level - 1e-9]).toEqual([i, level, found, found >= G.numberAt(r, i, level)]);
    }
  });

  test('a number set at one level moves along with the level', () => {
    const r = rule({ need: [G.needFor(70, 0.75), 85, 50, 95] });
    expect(G.numberAt(r, 0, 0.75)).toBe(70);
    expect(G.numberAt(r, 0, 0.9)).toBe(85);
  });

  test('saved settings that make no sense are put right', () => {
    expect(G.tidy({ on: [false, false, false, false], agree: 9, need: ['x'] })).toEqual({ ...G.STANDARD, agree: 4 });
    expect(G.tidy({ ...only(1), agree: 3 }).agree).toBe(1);
    // as many agree as there are that must, and one that is off can't be asked to
    expect(G.tidy({ agree: 1, must: [true, false, true, false] })).toMatchObject({ agree: 2, must: [true, false, true, false] });
    expect(G.tidy({ ...only(1, 3), must: [true, true, false, false] }).must).toEqual([false, true, false, false]);
    expect(G.isStandard({ must: [true, false, false, false] })).toBe(false);
    expect(G.isStandard({ on: [true, true, true, true], need: [90, 85, 50, 95], agree: 3 })).toBe(true);   // saved before there was a must
    expect(G.isStandard(undefined)).toBe(true);
    expect(G.isStandard({ agree: 2 })).toBe(false);
  });

  test('the counts follow the settings too', () => {
    expect(G.countAt({ ...mixed(), checks: rule(only(3)) }, 0.9)).toEqual({ groups: 3, files: 6 });
  });
});
