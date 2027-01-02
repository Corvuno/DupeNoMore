'use strict';
/** Damaged files: recognised as the rest of a whole one, shown with it, and never the one that is kept. */
const fs = require('fs'), os = require('os'), path = require('path'), sharp = require('sharp');
const { Matcher } = require('../../src/core/matcher');
const { packResult } = require('../../src/core/results');
const G = require('../../ui/js/grouping');
const A = require('../../ui/js/autoselect');
const { pair } = require('../helpers/pairs');

const pathsOf = g => [g.source, ...g.matches.map(m => m.path)];

describe('finding them', () => {
  let dir, matcher, found, files;
  const at = n => path.join(dir, n);
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-damaged-'));
    const noise = async seed => {
      let x = seed; const raw = Buffer.from(Array.from({ length: 400 * 300 * 3 }, () => (x = x * 16807 % 2147483647) & 255));
      return sharp(raw, { raw: { width: 400, height: 300, channels: 3 } }).blur(2).jpeg({ quality: 95 }).toBuffer();
    };
    const [one, two, three] = [await noise(7), await noise(99), await noise(1234)];
    const write = { 'whole.jpg': one, 'rest.jpg': one.subarray(5000), 'rest again.jpg': one.subarray(5000), 'less.jpg': one.subarray(9001), 'other.jpg': two, 'alone.jpg': three.subarray(6000),
      // The same end, but something else before it
      'looks like it.jpg': Buffer.concat([Buffer.alloc(9000, 7), one.subarray(-5000)]), 'zeros.jpg': Buffer.alloc(20000) };
    for (const [n, b] of Object.entries(write)) fs.writeFileSync(at(n), b);
    files = Object.keys(write).map(n => ({ path: at(n), mtime: 1, size: write[n].length, video: false }));
    matcher = new Matcher({ cores: 2 });
    const facts = new Map();
    await matcher.read(files, null, (f, x) => facts.set(f.path, x));
    files.forEach(f => { f.md5 = facts.get(f.path).md5; });
    found = { ...await matcher.compare(), ...await matcher.remains(null) };
  }, 60000);
  afterAll(() => { matcher.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  test('a file without its start is the rest of the whole one, by every byte it has left', () => {
    expect(found.rests).toEqual([[at('less.jpg'), at('whole.jpg'), 9001], [at('rest.jpg'), at('whole.jpg'), 5000]]);
    expect(found.unopened.map(p => path.basename(p)).sort()).toEqual(['alone.jpg', 'less.jpg', 'looks like it.jpg', 'rest again.jpg', 'rest.jpg', 'zeros.jpg']);
  });

  test('they are in one group with the whole one, and the others in a list of their own', () => {
    const r = packResult(files, found), [g, ...more] = G.groupsAt(r, 0.9), names = list => list.map(p => path.basename(p)).sort();
    expect(more).toEqual([]);
    expect(path.basename(g.source)).toBe('whole.jpg');
    expect(names(pathsOf(g))).toEqual(['less.jpg', 'rest again.jpg', 'rest.jpg', 'whole.jpg']);
    expect(g.matches.map(m => m.lost).sort()).toEqual([5000, 5000, 9001]);
    expect(names(G.lost(r).flat().map(f => f.path))).toEqual(['alone.jpg', 'looks like it.jpg', 'zeros.jpg']);
  });
});

// The damaged file comes first in the folders; 1 is the whole one, 2 is another copy of it, 3 something else
const make = () => ({
  files: ['bad', 'whole', 'copy', 'other'].map((n, i) => ({ path: '/' + n + '.jpg', md5: n, size: 100 - i, quality: i ? { worth: 10, colour: 20 } : null, ...(i ? { width: 100, height: 100 } : { unopened: true }) })),
  same: [], clips: [], pairs: [pair(1, 2, 0.95)], rests: [[0, 1, 48180]],
});

test('a damaged file goes along with its whole one and is never the first', () => {
  const [g, ...more] = G.groupsAt(make(), 0.9);
  expect(more).toEqual([]);
  expect(pathsOf(g).sort()).toEqual(['/bad.jpg', '/copy.jpg', '/whole.jpg']);
  expect(g.source).toBe('/whole.jpg');
  expect(g.matches.find(m => m.path === '/bad.jpg')).toMatchObject({ md5_match: false, lost: 48180, score: 0.99 });
  // Not when only byte for byte copies are asked for
  expect(G.groupsAt(make(), 1)).toEqual([]);
});

test('without its whole one it is among those without a good copy', () => {
  const r = make();
  expect(G.lost(r)).toEqual([]);
  r.files[1].out = true;
  expect(G.lost(r).map(l => l.map(f => f.path))).toEqual([['/bad.jpg']]);
  r.files[0].out = true;
  expect(G.lost(r)).toEqual([]);
});

test('Best never keeps the damaged one, and still weighs the others', () => {
  const [g] = G.groupsAt(make(), 0.9), files = [{ ...g.source_info, path: g.source, isSource: true }, ...g.matches];
  expect(A.keepBest(files)['/bad.jpg']).toBe('remove');
  expect(Object.values(A.keepBest(files)).filter(m => m === 'keep')).toHaveLength(1);
});

describe('on the results page', () => {
  const source = ['relations', 'grouping', 'autoselect', 'reviewFilters', 'names', 'state'].map(n => fs.readFileSync(path.join(__dirname, '../../ui/js', n + '.js'), 'utf8').replace("'use strict';", '')).join('\n');
  const ui = new Function('module', source + '\nreturn { S, SCAN, indexFiles, refilter, pool, setMark, markRule, plan, paths, leftOver, lostGroups, dropFiles, noneWords, leftOut, active };')(undefined);
  beforeEach(() => {
    const r = make(); r.files.push({ path: '/alone.jpg', md5: 'alone', size: 5, unopened: true, quality: null });
    Object.assign(ui.SCAN, r, { live: true }); ui.S.marks = {}; ui.S.own = {}; ui.S.ruled = {}; ui.S.left = []; ui.S.f.lost = false; ui.S.f.damaged = 'show'; ui.S.f.from = null; ui.indexFiles(); ui.refilter();
  });

  test('no rule keeps the damaged one, also when it is the largest file', () => {
    const [g] = ui.pool(); ui.markRule([g], 'r0');
    expect(ui.S.marks).toEqual({ '/bad.jpg': 'remove', '/whole.jpg': 'keep', '/copy.jpg': 'remove' });
  });

  test('keeping only the damaged one counts as keeping nothing', () => {
    const [g] = ui.pool(); ui.setMark('/whole.jpg', 'remove'); ui.setMark('/copy.jpg', 'remove');
    expect(ui.plan([g]).none).toEqual([g]); expect(ui.noneWords([g])).toBe('No undamaged file kept');
    ui.setMark('/copy.jpg', 'keep'); expect(ui.plan([g]).none).toEqual([]);
  });

  test('those without a good copy are only shown when asked for, and leave no empty group behind', () => {
    expect(ui.pool().flatMap(ui.paths)).not.toContain('/alone.jpg');
    expect(ui.lostGroups().map(ui.paths)).toEqual([['/alone.jpg']]);
    ui.S.f.lost = true; ui.refilter(); expect(ui.pool().flatMap(ui.paths)).toEqual(['/alone.jpg']); expect(ui.leftOver()).toBe(0);
    ui.dropFiles(['/alone.jpg']); ui.S.f.lost = false; ui.refilter(); expect(ui.leftOver()).toBe(0);
  });

  const shown = f => { Object.assign(ui.S.f, f); ui.refilter(); return ui.S.portion.map(ui.paths); };
  test('damaged ones can be hidden, and a run leaves them alone then', () => {
    expect(shown({ damaged: 'hide' })).toEqual([['/whole.jpg', '/copy.jpg']]);
    expect(ui.leftOut(ui.S.portion[0])).toBe(1); expect(ui.active().map(a => a[0])).toEqual(['Damaged images: hidden']);
    ui.setMark('/bad.jpg', 'remove'); ui.setMark('/copy.jpg', 'remove');
    expect(ui.plan(ui.S.portion).remove.map(f => f.path)).toEqual(['/copy.jpg']);
    expect(ui.leftOut((shown({ from: 50 }), ui.S.portion[0]))).toBe(1);       // together with the match filter
    ui.SCAN.files[2].out = true; ui.indexFiles(); ui.S.rev++; expect(shown({ from: null })).toEqual([]);         // nothing left to compare
  });

  test('or only the groups with one are shown, and the list of those without a good copy stays as it is', () => {
    expect(shown({ damaged: 'only' })).toHaveLength(1);
    expect(shown({ lost: true })).toEqual([['/alone.jpg']]); expect(shown({ damaged: 'hide' })).toEqual([['/alone.jpg']]);
  });
});
