'use strict';
/** Choosing on the results page: rules, your own marks and locks lie on top of each other (ui/js/state.js). */
const fs = require('fs');
const path = require('path');
const { pair } = require('../helpers/pairs');

// The page loads these as plain scripts that share their names
const source = ['relations', 'grouping', 'autoselect', 'reviewFilters', 'names', 'state'].map(n => fs.readFileSync(path.join(__dirname, '../../ui/js', n + '.js'), 'utf8').replace("'use strict';", '')).join('\n');
const page = () => new Function('module', source + '\nreturn { S, SCAN, indexFiles, refilter, pool, setMark, lock, markRule, markBest, keepThese, meant, stepBack, remember, plan, passes, emptyFilter, choices, takeChoices, dropFiles, firstMarks, paths, wholeOf, leftOut, viewOnly, leaveOnly, setOff, setOut, leftOver, gone, clearLeft, pairs, takePair, leavePair };')(undefined);

// a to d are one group; a is the largest, d the newest
const sizes = { a: 40, b: 30, c: 20, d: 10 };
let ui, g;
beforeEach(() => {
  ui = page();
  const files = Object.keys(sizes).map((n, i) => ({ path: '/' + (n < 'c' ? 'one' : 'two') + '/' + n + '.jpg', md5: n, size: sizes[n], mtime: 1000 + i }));
  Object.assign(ui.SCAN, { files, pairs: [0, 1, 2, 3].flatMap(i => [0, 1, 2, 3].filter(j => j > i).map(j => pair(i, j, 0.98))), same: [], clips: [] });
  ui.indexFiles(); ui.refilter(); [g] = ui.pool();
});
const [A, B, C, D] = ['/one/a.jpg', '/one/b.jpg', '/two/c.jpg', '/two/d.jpg'];
const marks = () => [A, B, C, D].map(p => ({ keep: 'K', remove: 'R' })[ui.S.marks[p]] || '-').join('');
const LARGEST = 'r0', NEWEST = 'r2';

test('a rule keeps one file per group and sets the rest to remove; the next rule replaces it', () => {
  ui.markRule([g], LARGEST); expect(marks()).toBe('KRRR');
  ui.markRule([g], NEWEST);  expect(marks()).toBe('RRRK');
});

test('a rule leaves alone what you set yourself, and it makes no difference which came first', () => {
  ui.setMark(C, 'keep'); ui.markRule([g], LARGEST); expect(marks()).toBe('KRKR');
  ui.setMark(C, null);
  ui.S.marks = {}; ui.S.own = {}; ui.S.ruled = {};
  ui.markRule([g], LARGEST); ui.setMark(C, 'keep'); expect(marks()).toBe('KRKR');
});

test('taking away what is kept never keeps another by itself', () => {
  ui.markRule([g], LARGEST); ui.setMark(A, 'remove'); expect(marks()).toBe('RRRR');
  ui.firstMarks(); expect(marks()).toBe('RRRR');
  ui.markRule([g], LARGEST); expect(marks()).toBe('RKRR');
  ui.setMark(B, null); ui.firstMarks(); expect(marks()).toBe('R-RR');
});

test('what you take away stays so after saving, and when the group falls apart', () => {
  ui.markRule([g], LARGEST); ui.setMark(A, 'remove');
  Object.assign(ui.S, ui.takeChoices(JSON.parse(JSON.stringify(ui.choices()))));
  ui.SCAN.live = true; ui.SCAN.pairs = [pair(0, 1, 0.98), pair(2, 3, 0.98)]; ui.S.rev++; ui.refilter(); ui.firstMarks();
  expect(marks()).toBe('RRRR');
});

test('Keep on a folder keeps only the files in it, whether a rule came before or after', () => {
  ui.markRule([g], LARGEST); ui.keepThese([C]); expect(marks()).toBe('RRKR');
  ui.firstMarks(); expect(marks()).toBe('RRKR');
  Object.assign(ui.S, ui.takeChoices(JSON.parse(JSON.stringify(ui.choices()))));
  ui.markRule([g], NEWEST); expect(marks()).toBe('RRKR');
  ui.setMark(A, 'keep'); ui.firstMarks(); expect(marks()).toBe('KRKR');      // one more by hand stays
  Object.assign(ui.S, { marks: {}, own: {}, ruled: {} });
  ui.markRule([g], LARGEST); ui.lock(A); ui.keepThese([C]); expect(marks()).toBe('KRKR');      // locked and your own stay
});

test('Keep on a folder takes the place of the copy that was kept from the start', () => {
  ui.SCAN.files.forEach(f => { f.md5 = 'x'; }); ui.SCAN.pairs = []; ui.SCAN.same = [[0, 1], [0, 2], [0, 3]];
  ui.indexFiles(); ui.refilter(); ui.firstMarks(); expect(marks()).toBe('KRRR');
  ui.keepThese([C]); expect(marks()).toBe('RRKR'); ui.firstMarks(); expect(marks()).toBe('RRKR');
});

test('a folder means that folder alone; wildcards work in folders and names', () => {
  const W = 'I:\\Backup\\Draw', list = [W + '\\a.jpg', W + '\\Selection\\b.jpg', W + '\\Selection\\Old\\c.jpg', 'I:\\Other\\selected\\d.jpg', 'I:\\Other\\my selected.jpg'];
  const hit = text => ui.meant(list, text).map(p => list.indexOf(p)).join('');
  expect(hit(W)).toBe('0'); expect(hit(W.toLowerCase() + '\\')).toBe('0'); expect(hit(W + '\\Selection')).toBe('1');
  expect(hit('I:\\Backup')).toBe('');                 // a folder with only folders in it
  expect(hit('*selected')).toBe('34'); expect(hit('*\\Sel*on')).toBe('1'); expect(hit('I:\\B?ckup\\Draw')).toBe('0');
  expect(hit('Draw\\*')).toBe('012'); expect(hit('Draw\\*.jpg')).toBe('012'); expect(hit('\\?.jpg')).toBe('0123');
  expect(hit('Backup\\Dr')).toBe('012'); expect(hit('')).toBe('01234');
});

test('of identical files the one with a name that says something is kept', () => {
  const files = [['508384582_18512679442_4648530_n', 1], ["innadunas - you don't have a soul", 2], ['3f2a9b8c7d6e5f4a3b2c', 3]].map(([s, mtime]) => ({ path: 'I:\\x\\' + s + '.jpg', md5: 'x', size: 5, mtime }));
  Object.assign(ui.SCAN, { files, pairs: [], same: [[0, 1], [0, 2]] }); ui.indexFiles(); ui.refilter(); [g] = ui.pool();
  const keeps = () => files.filter(f => ui.S.marks[f.path] === 'keep').map(f => files.indexOf(f));
  ui.firstMarks(); expect(keeps()).toEqual([1]);
  Object.assign(ui.S, { marks: {}, own: {}, ruled: {} }); ui.markBest([g]); expect(keeps()).toEqual([1]);
});

test('marks on folders add up', () => {
  [A, B].forEach(p => ui.setMark(p, 'keep')); [C, D].forEach(p => ui.setMark(p, 'remove'));
  expect(marks()).toBe('KKRR');
});

test('a locked file is kept through every rule and button', () => {
  ui.lock(D);
  ui.markRule([g], LARGEST); ui.setMark(D, 'remove'); ui.setMark(D, null); ui.markBest([g]);
  expect(ui.S.marks[D]).toBe('keep');
  expect(ui.plan([g]).remove.map(f => f.path)).not.toContain(D);
});

test('undo goes back one step, locks included', () => {
  ui.markRule([g], LARGEST); ui.remember(); ui.lock(D);
  expect(ui.stepBack()).toBe(true);
  expect(marks()).toBe('KRRR'); expect(ui.S.locked.size).toBe(0);
});

test('Best keeps one of a group, and a run without marks does nothing', () => {
  expect(ui.plan([g])).toMatchObject({ acts: 0, untouched: 1 });
  ui.markBest([g]); expect(marks().split('K')).toHaveLength(2);
  expect(ui.plan([g]).acts).toBe(3);
});

test('a protected folder holds back what is marked for removal', () => {
  ui.S.dest.protect = [{ type: 'folder', value: '/two' }];
  ui.markRule([g], LARGEST);
  expect(ui.plan([g])).toMatchObject({ remove: [{ path: B }], protect: [{ path: C }, { path: D }] });
});

test('the filters on what is selected', () => {
  const shows = state => ui.passes(g, { ...ui.emptyFilter(), state });
  expect(['open', 'marked', 'all', 'none', 'multi'].map(shows)).toEqual([true, false, false, false, false]);
  [A, B, C, D].forEach(p => ui.setMark(p, 'keep')); expect(['all', 'none', 'multi'].map(shows)).toEqual([true, false, true]);
  [A, B, C, D].forEach(p => ui.setMark(p, 'remove')); expect(['all', 'none', 'multi'].map(shows)).toEqual([false, true, false]);
});

test('choices come back as they were saved', () => {
  ui.markRule([g], LARGEST); ui.setMark(B, 'keep'); ui.lock(C);
  const back = ui.takeChoices(JSON.parse(JSON.stringify(ui.choices())));
  expect(back.marks).toEqual(ui.S.marks); expect(back.own).toEqual(ui.S.own); expect([...back.locked]).toEqual([C]);
});

test('a group that keeps one file after the others are gone stays in sight, to be cleaned up', () => {
  ui.dropFiles([A, B, C]);
  expect(ui.leftOver()).toBe(1);
  expect(ui.pool().map(x => x.source)).toEqual([D]);
});

test('removing a clip is no reason to warn while a copy of its longer video stays', () => {
  const v = (n, seconds) => ({ path: '/' + n + '.mp4', md5: n, size: 10 * seconds, mtime: 1, seconds });
  Object.assign(ui.SCAN, { files: [v('film', 3600), v('film2', 3500), v('clip', 20)], pairs: [pair(0, 1, 0.95)], clips: [[...pair(2, 0, 0.95), 750, 20]] });
  ui.indexFiles(); ui.refilter();
  const all = ui.pool();
  ui.markBest(all);
  expect(ui.S.marks['/clip.mp4']).toBe('remove');
  expect(ui.plan(all).none).toEqual([]);
  ['/film.mp4', '/film2.mp4'].forEach(p => ui.setMark(p, 'remove'));
  expect(ui.plan(all).none).toHaveLength(2);
});

describe('after regrouping', () => {
  // a and b are alike, c and d are, and at a looser setting all four
  const at = level => { ui.S.level = level; ui.S.rev++; ui.refilter(); ui.firstMarks(); return ui.pool(); };
  beforeEach(() => {
    ui.SCAN.live = true;
    ui.SCAN.pairs = [pair(0, 1, 0.98), pair(2, 3, 0.98), pair(0, 2, 0.8), pair(0, 3, 0.8), pair(1, 2, 0.8), pair(1, 3, 0.8)];
    ui.indexFiles();
  });

  test('a file that a rule kept is still kept when two groups become one', () => {
    ui.markRule(at(0.95), LARGEST); expect(marks()).toBe('KRKR');
    expect(at(0.7)).toHaveLength(1); expect(marks()).toBe('KRKR');
    ui.setMark(D, 'keep'); expect(marks()).toBe('KRKK');
  });

  test('a group that falls apart keeps a file in every part, and one again when it is back together', () => {
    ui.markRule(at(0.7), LARGEST); expect(marks()).toBe('KRRR');
    expect(at(0.95)).toHaveLength(2); expect(marks()).toBe('KRKR');
    at(0.7); expect(marks()).toBe('KRRR');
  });
});

test('identical copies that you unselect stay that way, until you use a rule', () => {
  ui.SCAN.files.forEach(f => { f.md5 = 'x'; }); ui.SCAN.pairs = []; ui.SCAN.same = [[0, 1], [0, 2], [0, 3]];
  ui.indexFiles(); ui.S.rev++; ui.refilter(); [g] = ui.pool();
  ui.firstMarks(); expect(marks()).toBe('KRRR');
  [A, B, C, D].forEach(p => ui.setMark(p, null));
  Object.assign(ui.S, ui.takeChoices(JSON.parse(JSON.stringify(ui.choices()))));
  ui.firstMarks(); expect(marks()).toBe('----');
  ui.markRule([g], NEWEST); expect(marks()).toBe('RRRK');
});

describe('the match filter goes by file', () => {
  // a is the first. b and c are close to it, d is further away
  const open = pairs => {
    Object.assign(ui.SCAN, { pairs, live: true }); ui.S.level = 0.8; ui.S.rev++; ui.refilter();
  };
  const shown = (from, to = null) => { ui.S.f = { ...ui.emptyFilter(), from, to }; ui.refilter(); return ui.S.portion.map(x => ui.paths(x)); };
  const apart = [pair(0, 1, 0.97), pair(0, 2, 0.95), pair(0, 3, 0.85), pair(1, 2, 0.95), pair(1, 3, 0.85), pair(2, 3, 0.85)];

  test('a file outside the percentages is left out, and its group stays', () => {
    open(apart);
    expect(shown(null)).toEqual([[A, B, C, D]]);
    expect(shown(90)).toEqual([[A, B, C]]);
    expect(ui.leftOut(ui.S.portion[0])).toBe(1); expect(ui.paths(ui.wholeOf(ui.S.portion[0]))).toEqual([A, B, C, D]);
    expect(shown(80, 89)).toEqual([[A, D]]);
    expect(shown(98)).toEqual([]);
    expect(shown(80)).toEqual([[A, B, C, D]]); expect(ui.leftOut(ui.S.portion[0])).toBe(0);
  });

  test('files that are like each other but not like the first are still shown', () => {
    open([pair(0, 1, 0.97), pair(0, 2, 0.85), pair(0, 3, 0.85), pair(1, 2, 0.85), pair(1, 3, 0.85), pair(2, 3, 0.98)]);
    expect(shown(90).sort()).toEqual([[A, B], [C, D]]);
    expect(ui.S.portion.find(x => x.source === C).matches[0].score).toBeCloseTo(0.98);
  });

  test('a rule and a run take only the files that are shown', () => {
    open(apart); shown(90);
    ui.markRule(ui.S.portion, LARGEST); expect(marks()).toBe('KRR-');
    expect(ui.plan(ui.S.portion).remove.map(f => f.path)).toEqual([B, C]);
    shown(null); ui.setMark(D, 'remove'); shown(90);
    expect(ui.plan(ui.S.portion).remove.map(f => f.path)).toEqual([B, C]);
  });

  test('keeping by folder or name leaves alone what is not shown', () => {
    open(apart); ui.markRule(ui.pool(), NEWEST); expect(marks()).toBe('RRRK');
    shown(90); ui.keepThese([A]); expect(ui.S.marks[D]).toBe('keep'); expect(ui.S.marks[A]).toBe('keep');
  });

  test('the other filters look at what is left of a group', () => {
    open(apart); ui.S.f = { ...ui.emptyFilter(), from: 90, count: new Set(['3-5']) }; ui.refilter(); expect(ui.S.portion).toHaveLength(1);
    ui.S.f.count = new Set(['2']); ui.refilter(); expect(ui.S.portion).toHaveLength(0);
  });
});

test('after only the similar groups, the filters are as they were', () => {
  ui.S.f.text = 'one'; ui.S.f.count.add('3-5'); ui.refilter();
  ui.viewOnly([g], g); expect(ui.S.f.text).toBe(''); expect(ui.S.portion).toEqual([g]);
  ui.S.f.heavy = true; ui.viewOnly([g], g);                        // once more from there: still back to the start
  expect(ui.leaveOnly()).toBe(g);
  expect([ui.S.f.only, ui.S.f.text, [...ui.S.f.count], ui.S.f.heavy]).toEqual([null, 'one', ['3-5'], false]);
});

test('similar groups left open by an older version: only that filter goes', () => {
  ui.S.f.only = new Set(['gone']); ui.S.f.text = 'one'; ui.refilter(); expect(ui.S.portion).toEqual([]);
  ui.leaveOnly(); expect(ui.S.portion).toEqual([g]); expect(ui.S.f.text).toBe('one');
});

describe('folders that are off', () => {
  // a and b are in /one, c and d in /two; e and f are another group, in /one/deep and /three
  const open = () => {
    ui = page();
    const files = ['/one/a', '/one/b', '/two/c', '/two/d', '/one/deep/e', '/three/f'].map((p, i) => ({ path: p + '.jpg', md5: 'm' + i, size: 100 - i, mtime: 1000 + i }));
    Object.assign(ui.SCAN, { files, pairs: [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3], [4, 5]].map(([i, j]) => pair(i, j, 0.98)), same: [], clips: [], scanConfig: { folders: ['/one', '/two', '/three'].map(path => ({ path, active: true })) } });
    ui.indexFiles(); ui.refilter();
  };
  const seen = () => ui.S.portion.map(g => [g.source, ...g.matches.map(m => m.path)].map(p => p.slice(-5, -4)).join('') + (g.away ? '+' + g.away : ''));
  const off = (...d) => { ui.setOff(d); ui.refilter(); };
  beforeEach(open);

  test('their files are out of the results, and a group with one file left says how many it has there', () => {
    expect(seen().sort()).toEqual(['abcd', 'ef']);
    off('/two'); expect(seen().sort()).toEqual(['ab+2', 'ef']);
    off('/one'); expect(seen()).toEqual(['cd+2', 'f+1']);              // one file left comes last
    off('/one', '/three'); expect(seen()).toEqual(['cd+2']);           // nothing in the folders that are on: not there
    off(); expect(seen().sort()).toEqual(['abcd', 'ef']);
  });

  test('a folder in a scanned folder belongs to it', () => {
    ui.S.f.where = 'diff'; ui.refilter(); expect(seen().sort()).toEqual(['abcd', 'ef']);
    off('/two', '/three'); expect(seen()).toEqual([]);
    ui.S.f.where = 'same'; ui.refilter(); expect(seen()).toEqual(['ab+2']);
  });

  test('a rule and a run only know the files that are there, and each scope keeps one', () => {
    ui.markRule(ui.pool(), LARGEST); expect([ui.S.marks[A], ui.S.marks['/two/c.jpg']]).toEqual(['keep', 'remove']);
    off('/one'); expect([ui.S.marks['/two/c.jpg'], ui.S.marks['/two/d.jpg'], ui.S.marks['/three/f.jpg']]).toEqual(['keep', 'remove', 'keep']);
    expect(ui.plan(ui.S.portion).remove.map(f => f.path)).toEqual(['/two/d.jpg']);
    off(); expect([ui.S.marks[A], ui.S.marks['/two/c.jpg']]).toEqual(['keep', 'remove']);
  });

  test('one-file groups: all go, or only those without files in folders that are off', () => {
    ui.dropFiles([A, '/one/b.jpg', '/two/c.jpg']); off('/three'); expect(ui.leftOver()).toBe(2); expect(ui.gone()).toBe(1);
    let back = ui.clearLeft(false); ui.refilter(); expect(seen()).toEqual(['e+1']); back(); ui.refilter(); expect(ui.leftOver()).toBe(2);
    back = ui.clearLeft(true); off(); expect(seen()).toEqual([]);      // taken out as a whole
    back(); ui.refilter(); expect(seen().sort()).toEqual(['d', 'ef']);
  });

  test('files that are gone from the disk are noticed in folders that are off too', () => {
    off('/three'); ui.dropFiles(['/three/f.jpg']); off(); expect(seen().sort()).toEqual(['abcd', 'e']);
  });

  test('what a run finished in these folders is done here, and comes back with the other folders', () => {
    off('/one'); ui.setMark('/two/d.jpg', 'remove'); ui.setOut?.(['/two/d.jpg'], true); ui.S.done.push(['/two/c.jpg', '/two/d.jpg']); ui.refilter();
    expect(seen()).toEqual(['f+1']); off(); expect(seen().sort()).toEqual(['abc', 'ef']);
  });

  test('a picked file goes out of hand with its folder', () => {
    ui.S.picked.add(A); ui.S.picked.add('/two/c.jpg'); off('/one'); expect([...ui.S.picked]).toEqual(['/two/c.jpg']);
  });

  test('undo never leaves a group with its kept file out of sight', () => {
    ui.markRule(ui.pool(), LARGEST); ui.remember(); ui.setMark('/two/d.jpg', 'remove');
    off('/one'); ui.stepBack(); expect([ui.S.marks['/two/c.jpg'], ui.S.marks['/two/d.jpg']]).toEqual(['keep', 'remove']);
    off(); expect([ui.S.marks[A], ui.S.marks['/two/c.jpg']]).toEqual(['keep', 'remove']);
  });

  test('two folders against each other, and the way back', () => {
    const all = ui.pairs().map(x => [x.a, x.b, x.list.length]); expect(all).toEqual([['/one', '/one', 1], ['/one', '/two', 1], ['/one', '/three', 1], ['/two', '/two', 1]]);
    ui.S.f.text = 'e'; off('/two'); const [x] = ui.pairs().filter(x => x.b === '/three');
    ui.takePair(x); expect(seen()).toEqual(['ef']); expect([...ui.S.off]).toEqual(['/two']);
    ui.takePair({ a: '/one', b: '/one' }); expect(seen()).toEqual(['ab+2']);
    ui.leavePair(); expect([[...ui.S.off], ui.S.f.text, ui.S.f.where, ui.S.pair]).toEqual([['/two'], 'e', null, null]);
  });
});
