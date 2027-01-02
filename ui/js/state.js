'use strict';
/* What the results page knows: the result that is open, the marks, the filters, and what a run would do.
   Which files belong together and which is best come from grouping.js and autoselect.js. */
const SCAN = { files: [], pairs: [], same: [], clips: [], level: Grouping.DEFAULT, checks: null, file: null };
const DEST = { remove: 'trash', removeTo: '', keep: 'stay', keepTo: '', by: null, tree: false, protect: [] };
const S = {
  level: Grouping.DEFAULT, folders: true, open: [], per: 50, page: 0, where: '', families: new Map(),
  f: null, sort: 'together', size: 2, details: false, panel: true,
  picked: new Set(), aside: [], ignored: [], known: null,
  off: new Set(), grid: false, pair: null,
  batch: null, before: null, portion: [], sheets: [[]], dest: { ...DEST, protect: [] },
  runs: [], trash: { count: 0, bytes: 0 }, lastRun: null, next: null,
};
/* What belongs to one result: chosen and saved with it, see choices() */
const freshChoices = () => ({ marks: {}, own: {}, ruled: {}, rule: '', locked: new Set(), out: [], done: [], left: [], history: [] });
Object.assign(S, freshChoices());
const emptyFilter = () => ({ kinds: new Set(), from: null, to: null, count: new Set(), text: '', state: null,
  min: null, max: null, unit: 'MB', sizeMode: 'any', types: new Set(), typeMode: 'any', heavy: false, times: 1.5, known: 'show', where: null, only: null, lost: false, damaged: 'show' });
S.f = emptyFilter();
const copyFilter = f => ({ ...f, kinds: new Set(f.kinds), count: new Set(f.count), types: new Set(f.types) });

/* Every file of the result by its path. A file can also be in a group that no slider changes, so there may be more of one */
const fileAt = new Map();
const EXTRA = new Map();             // files that are shown but not in this result: found by Search, in the trash
const fileOf = p => fileAt.get(p)?.[0] || EXTRA.get(p) || { path: p };
const fixedGroups = () => SCAN.fixed || SCAN.groups || [];
function indexFiles() {
  fileAt.clear(); _dirs = null;
  const put = f => { fileAt.has(f.path) ? fileAt.get(f.path).push(f) : fileAt.set(f.path, [f]); };
  SCAN.files.forEach(put);
  for (const g of fixedGroups()) { g.source_info = { ...g.source_info, path: g.source }; g.alsoLike ||= []; g.clips ||= []; g.isFixed = true; put(g.source_info); g.matches.forEach(put); }
  S.rev = (S.rev || 0) + 1;
}
/* Out of the results: cleaned up, gone from the disk or ignored */
function setOut(list, out) {
  for (const p of list) for (const f of fileAt.get(p) || []) if (out) f.out = true; else delete f.out;
  S.rev++; _pool = null;
}
/* small: in rows and lists, wall: on the results page, full: to compare. at: a moment in a video */
const imgOf = (p, size = 'small', at = 0) => '/api/thumbnail?size=' + size + (at ? '&at=' + at : '') + '&v=' + (fileOf(p).md5 || '') + '&path=' + encodeURIComponent(p);
const cutAt = p => Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
const base = p => p.slice(cutAt(p) + 1);
const folder = p => p.slice(0, Math.max(0, cutAt(p)));
const plainPath = p => p.toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '');
const inFolder = (p, dir) => (plainPath(p) + '/').startsWith(plainPath(dir) + '/');
/* Of a GIF an older scan doesn't know how long it is */
const unmeasured = f => f.quality === undefined || !!f.quality && f.quality.lasts === undefined && /\.gif$/i.test(f.path);
const isVideo = p => /\.(mp4|mov|avi|mkv|wmv|flv|webm|m4v|mpe?g|3gp|3g2|m?ts|m2ts|vob|ogv|mxf|f4v)$/i.test(p);
const n = (k, one, many) => k.toLocaleString('en') + ' ' + (k === 1 ? one : many || one + 's');
const mb = b => b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : b < 1073741824 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1073741824).toFixed(1) + ' GB';

/* ── groups ── */
let _groups = null, _key = '';
function groups() {
  const key = [S.level, JSON.stringify(SCAN.checks || 0), S.rev].join('|');
  if (key !== _key) { SCAN.known = S.known; _groups = Grouping.groupsAt(SCAN, S.level); _groups.forEach(g => { g.files = null; g.least = undefined; }); _key = key; }
  return _groups;
}
function filesOf(g) {
  return g.files || (g.files = [{ ...g.source_info, path: g.source, isSource: true }, ...g.matches]);
}
const paths = g => filesOf(g).map(f => f.path);
const isClip = g => g.confidenceLabel === 'clip';
const isSame = g => g.confidenceLabel === 'certain';
const kindOf = g => isClip(g) ? 'clip' : isSame(g) ? 'same' : g.isOne ? 'one' : 'alike';
const shares = m => m.map(Grouping.percent).filter(x => x !== null);
const least = g => g.least ??= leastOf(g), leastOf = g => { const a = shares(g.matches); return a.length ? Math.min(...a) : 100; };
const most = g => { const a = shares(g.matches); return a.length ? Math.max(...a) : 100; };
const canMark = g => Grouping.canRegroup(SCAN) && !g.isFixed && filesOf(g).every(f => f.md5);      // marks go by what is in a file
const touched = g => filesOf(g).some(f => S.marks[f.path]);
const markOf = p => S.marks[p] || 'keep';
const keyOf = list => list.slice().sort().join('|');

/* ── the folders that were scanned. A folder in one of them belongs to it ── */
let _dirs = null;
function dirs() {
  if (!_dirs) { const list = [...new Set((SCAN.scanConfig?.folders || []).filter(f => f?.active !== false).map(f => f?.path || f).filter(p => typeof p === 'string'))]; _dirs = { list, near: list.map(d => [plainPath(d) + '/', d]).sort((a, b) => b[0].length - a[0].length), at: new Map() }; }
  return _dirs.list;
}
/* The scanned folder a file is in: the nearest one, when one scanned folder lies in another */
function dirOf(p) {
  dirs(); let d = _dirs.at.get(p); if (d === undefined) { const x = plainPath(p); _dirs.at.set(p, d = _dirs.near.find(([start]) => x.startsWith(start))?.[1] || ''); } return d;
}
const dirsOf = g => [...new Set(paths(g).map(dirOf))];
/* Its short name: the last part, with the one above it when two are called the same */
function dirName(d) {
  const part = (x, k) => x.split(/[\\/]/).filter(Boolean).slice(-k).join(x.includes('\\') ? '\\' : '/'), same = dirs().filter(x => x !== d);
  for (let k = 1; k < 9; k++) if (!same.some(x => part(x, k).toLowerCase() === part(d, k).toLowerCase())) return part(d, k) || d; return d;
}

/* Everything of this scan that is still to do, worked out once per change */
let _pool = null, _all = null, _home = null;
const homeOf = p => { if (!_home || _home.of !== _pool) { _home = new Map(); pool().forEach(g => paths(g).forEach(x => _home.set(x, g))); _home.of = _pool; } return _home.get(p); };
function pool() {
  if (_pool) return _pool;
  _all = everything(); return _pool = S.off.size ? within(_all, p => !S.off.has(dirOf(p))) : _all;
}
/* With the folders that are off as well */
const inAll = () => { pool(); return _all; };
/* Only the files in some folders. A group without any is not there; one with a single file left is, and it knows how many
   it has elsewhere (away). full: the group as it is in all folders */
const doneLists = () => { const at = new Map(); S.done.forEach((d, i) => d.forEach(p => at.has(p) ? at.get(p).push(i) : at.set(p, [i]))); return at; };
function within(list, sees, done = doneLists()) {
  const now = new Map(), out = [];
  for (const g of list) {
    const files = filesOf(g), stay = files.filter(f => sees(f.path)), near = g.alsoLike.length + g.clips.length; if (!stay.length) continue;
    let v = g; const away = files.length - stay.length;
    if (away && done.get(stay[0].path)?.some(i => stay.every(f => done.get(f.path)?.includes(i)))) continue;      // dealt with here, the rest is for another time
    if (away || near) v = { ...g, full: g, away };
    if (away) Object.assign(v, { source: stay[0].path, source_info: stay[0], matches: stay.slice(1), files: null, least: undefined }, stay.length < 2 ? { isOne: true, confidenceLabel: 'one' } : {});
    now.set(g.source, v); out.push(v);
  }
  for (const v of out) if (v.full) {
    const mine = new Set(paths(v)), link = x => ({ ...x, group: x.group && now.get(x.group)?.source });
    v.alsoLike = v.alsoLike.filter(x => sees(x.path)).map(x => ({ ...link(x), like: mine.has(x.like) ? x.like : v.source }));
    v.clips = v.clips.filter(x => sees(x.path)).map(x => ({ ...link(x), of: mine.has(x.of) ? x.of : v.source }));
  }
  return out;
}
/* Files that can't be opened and have no whole copy here: a list of their own, never between the groups */
const lostOnes = () => SCAN.live ? Grouping.lost(SCAN) : [];
const lostGroups = () => Grouping.toDo(lostOnes().map(([f, ...same]) => ({ id: 'lost' + f.path, source: f.path, source_info: f, matches: same.map(x => ({ ...x, md5_match: true, score: 1 })), alsoLike: [], clips: [], confidenceLabel: 'one', isOne: true, lost: true })), paths, { aside: S.aside.map(a => a.paths), out: S.out.map(o => o.paths), done: S.done });
function everything() {
  if (S.f.lost) return lostGroups();
  const list = Grouping.toDo(groups(), paths, { aside: S.aside.map(a => a.paths), out: S.out.map(o => o.paths), done: S.done });
  // What is left of a group when the rest was ignored or is gone from the disk
  const inGroup = S.left.length ? new Set(groups().flatMap(paths)) : null;
  for (const p of S.left) if (p && !inGroup.has(p) && fileAt.has(p) && !fileOf(p).out) { const f = { ...fileOf(p), path: p, isSource: true }; list.push({ id: 'one' + p, source: p, source_info: f, files: [f], matches: [], alsoLike: [], clips: [], confidenceLabel: 'one', isOne: true }); }
  return list;
}
/* Take files out of the results, and remember which groups that leaves with one file, or with none */
function dropFiles(gone) {
  const g0 = new Set(gone), hit = inAll().filter(g => paths(g).some(p => g0.has(p)));
  setOut(gone, true); gone.forEach(p => S.picked.delete(p));
  hit.filter(g => !g.lost).forEach(g => { const rest = paths(g).filter(p => !g0.has(p)); if (rest.length < 2) S.left.push(rest[0] || null); }); _pool = null;
}
/* Groups with one file left, or none. Of some the other files are only in folders that are off */
const isAway = g => !!g.isOne && !!g.away;
const gone = () => S.f.lost ? 0 : pool().filter(g => g.isOne && !g.away).length + S.left.filter(p => !p).length;
const leftOver = () => S.f.lost ? 0 : gone() + pool().filter(isAway).length;
/* Takes them out; with all, also those with files in folders that are off, as a whole. Gives the way back */
function clearLeft(all) {
  const left = S.left, more = all ? pool().filter(isAway).map(g => ({ paths: paths(wholeOf(g)) })) : [];
  S.left = left.filter(p => p && S.off.has(dirOf(p))); S.out.unshift(...more);
  return () => { S.left = left; S.out = S.out.filter(o => !more.includes(o)); };
}
/* Which folders are on. What a rule keeps is worked out again over the files that are there now, and a picked file goes
   out of hand with its folder */
function setOff(off, stay) { S.off = new Set([...off].filter(d => dirs().includes(d))); S.picked = new Set([...S.picked].filter(p => !S.off.has(dirOf(p)))); if (!stay) S.pair = null; _pool = null; firstMarks(); }

const inCount = { '1': k => k < 2, '2': k => k === 2, '3-5': k => k > 2 && k < 6, '6+': k => k > 5 };
const states = {
  open: ['Nothing selected', g => !touched(g), 'None'],
  marked: ['Something selected', g => touched(g), 'Any'],
  all: ['All kept', g => filesOf(g).every(f => S.marks[f.path] === 'keep')],
  none: ['All removed', g => filesOf(g).every(f => S.marks[f.path] === 'remove')],
  multi: ['Multiple kept', g => filesOf(g).filter(f => S.marks[f.path] === 'keep').length > 1],
};
const heavier = (g, times) => { const a = filesOf(g), px = f => (f.width || 0) * (f.height || 0);
  return a.some(x => a.some(y => px(x) < px(y) * 0.95 && x.size > y.size * times)); };

/* The match filter goes by file, not by group: a file outside the percentages is left out, and the rest of its group
   stays. A file's match is with the first one of its group. Files that are not like the first but are like each
   other go on as a group of their own, so nothing alike enough disappears. whole: the group as it is without the filter */
let _cut = { of: null };
function cut(list, { from, to, damaged, lost }) {
  const hide = damaged === 'hide' && !lost, byMatch = from !== null || to !== null; if (!hide && !byMatch) return list;
  const id = from + ' ' + to + ' ' + hide + ' ' + S.rev; if (_cut.of === list && _cut.id === id) return _cut.list;
  const view = SCAN.live ? Grouping.viewer(SCAN) : null, seen = hide ? list.flatMap(soundOnly) : list;
  return (_cut = { of: list, id, list: byMatch ? seen.flatMap(g => cutGroup(g, from ?? 0, to ?? 100, view)) : seen }).list;
}
/* A group without its damaged files. With fewer than two others there is nothing left to compare */
const hasDamaged = g => filesOf(g).some(f => f.unopened);
function soundOnly(g) {
  if (!hasDamaged(g)) return [g];
  const stay = filesOf(g).filter(f => !f.unopened); if (stay.length < 2) return [];
  return [{ ...g, source: stay[0].path, source_info: stay[0], matches: stay.slice(1), whole: g, files: null, least: undefined }];
}
function cutGroup(g, from, to, view) {
  const inside = m => { const k = Grouping.percent(m); return k !== null && k >= from && k <= to; };
  const all = filesOf(g), out = [];
  // Files that were put in by hand have no percentage. They stay with the first one
  const put = (source_info, matches, more) => { out.push({ ...g, source: source_info.path, source_info, matches, whole: g.whole || g, files: null, least: undefined, ...more }); };
  const near = g.matches.filter(inside), by = g.matches.filter(m => Grouping.percent(m) === null);
  if (near.length && near.length + by.length === g.matches.length) return [g];
  if (near.length) put(all[0], g.matches.filter(m => near.includes(m) || by.includes(m)));
  if (!view || g.isFixed || isClip(g)) return out;
  const rest = all.slice(near.length ? 0 : 1).filter(f => !near.includes(f) && !(near.length && (f.isSource || by.includes(f))));
  if (rest.length < 2) return out;
  const beside = new Map(rest.map(own => [own, rest.filter(f => f !== own).map(f => ({ f, seen: view(own, f) })).filter(x => x.seen && inside(x.seen))]));
  for (;;) {
    const [own, like] = [...beside].reduce((a, b) => b[1].length > a[1].length ? b : a, [null, []]); if (!own) break;
    const bare = ({ isSource, md5_match, score, found, overlap, differs, like: l, byHand, ...f }) => f;
    put(bare(own), like.map(x => ({ ...bare(x.f), ...x.seen })).sort((x, y) => y.score - x.score), { id: g.id + ' ' + out.length });
    const taken = new Set([own, ...like.map(x => x.f)]); taken.forEach(f => beside.delete(f));
    for (const [f, list] of beside) beside.set(f, list.filter(x => !taken.has(x.f)));
  }
  return out;
}
const wholeOf = g => { const w = g.whole || g; return w.full || w; };
const leftOut = g => g.whole ? filesOf(g.whole).length - filesOf(g).length : 0;
/* All groups of a list that pass, cut to the files that do */
const passing = (all, f) => cut(all, f).filter(g => passes(g, f));

const TESTS = {
  kinds: (g, f) => !f.kinds.size || f.kinds.has(kindOf(g)),
  count: (g, f) => !f.count.size || [...f.count].some(c => inCount[c](filesOf(g).length)),
  text: (g, f) => !f.text.trim() || paths(g).some(p => fits(p, f.text)),
  state: (g, f) => !f.state || states[f.state][1](g),
  size: (g, f) => { const m = f.unit === 'MB' ? 1048576 : 1024; return ReviewFilters.groupPasses(filesOf(g), { name: '', types: new Set(), sizeMin: f.min === null ? null : f.min * m, sizeMax: f.max === null ? null : f.max * m, sizeMode: f.sizeMode }); },
  types: (g, f) => ReviewFilters.groupPasses(filesOf(g), { name: '', sizeMin: null, sizeMax: null, types: f.types, typeMode: f.typeMode }),
  heavy: (g, f) => !f.heavy || heavier(g, f.times),
  where: (g, f) => !f.where || (!g.isOne && (f.where === 'same') === (dirsOf(g).length < 2)),
  only: (g, f) => !f.only || f.only.has(wholeOf(g).source),
  damaged: (g, f) => f.damaged !== 'only' || f.lost || hasDamaged(g),
  known: (g, f) => f.known === 'show' || (f.known === 'only') === !!g.variants,
};
/* A part of the name or of the folder, * and ? work */
const fits = (p, text) => ReviewFilters.nameMatches(p, text) || p.toLowerCase().includes(text.trim().toLowerCase())
  || (/[*?]/.test(text) && ReviewFilters.pathMatches(p, text.trim()));
/* The files that are meant by a folder or a name. A whole folder is that folder alone, not the ones in it */
function meant(list, text) {
  const w = text.trim(), dir = plainPath(w); if (!w) return list;
  const isFolder = !/[*?]/.test(w) && list.some(p => inFolder(folder(p), w));
  return list.filter(p => isFolder ? plainPath(folder(p)) === dir : fits(p, w));
}
const passes = (g, f, but) => Object.keys(TESTS).every(k => k === but || TESTS[k](g, f));

const SORTS = {
  together: ['Similar groups together', (a, b) => newest(b) - newest(a)],
  default: ['Largest groups first', (a, b) => filesOf(b).length - filesOf(a).length || least(b) - least(a)],
  close: ['Highest match first', (a, b) => least(b) - least(a)],
  far: ['Lowest match first', (a, b) => least(a) - least(b)],
  space: ['Most space saved first', (a, b) => spare(b) - spare(a)],
  open: ['Not selected first', (a, b) => touched(a) - touched(b)],
  name: ['By name', (a, b) => base(a.source).localeCompare(base(b.source))],
};
const madeOn = f => f.mtime ? +new Date(f.mtime) : f.mtime_fmt ? Date.parse(f.mtime_fmt) : 0;
const newest = g => Math.max(...filesOf(g).map(madeOn));
const spare = g => { const a = filesOf(g).map(f => f.size || 0); return a.reduce((x, y) => x + y, 0) - Math.max(...a); };

/* The portion is made when a filter changes, not when a mark does: nothing jumps away under your hand */
function refilter() {
  _pool = null; const all = pool(), cmp = SORTS[S.sort][1];
  families(all);
  const list = passing(all, S.f).sort(cmp);
  if (S.sort === 'together') {          // a family stands where its largest group would stand
    const at = new Map(); list.forEach((g, i) => { if (!at.has(g.fam ?? g)) at.set(g.fam ?? g, i); });
    const place = new Map(list.map((g, i) => [g, at.get(g.fam ?? g) * 1e6 + i])); list.sort((a, b) => place.get(a) - place.get(b));
  }
  if (S.off.size) list.sort((a, b) => isAway(a) - isAway(b));       // what is left of groups with files in folders that are off comes last
  S.portion = list; S.sheets = sheetsOf(list); S.page = Math.max(0, Math.min(S.page, S.sheets.length - 1));
}
/* Groups that hold pictures like those in another one: a set that got scattered */
function families(all) {
  const at = new Map(all.map((g, i) => [g.source, i])), up = all.map((g, i) => i), root = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  all.forEach((g, i) => { for (const x of [...g.alsoLike, ...g.clips]) { const j = at.get(x.group); if (j !== undefined) up[root(i)] = root(j); } });
  const sets = new Map(); all.forEach((g, i) => { const r = root(i); if (!sets.has(r)) sets.set(r, []); sets.get(r).push(g); });
  S.families = new Map(); sets.forEach((set, r) => set.forEach(g => { g.fam = set.length > 1 ? r : null; if (set.length > 1) S.families.set(r, set); }));
}
/* Pages of whole groups. A family stays on one page when it fits on one */
function sheetsOf(list) {
  if (!S.per || list.length <= S.per) return [list];
  const out = [[]], add = set => { let page = out[out.length - 1]; if (page.length && page.length + set.length > S.per) out.push(page = []); for (const g of set) { if (page.length >= S.per) out.push(page = []); page.push(g); } };
  for (let i = 0; i < list.length;) { let j = i + 1; if (S.sort === 'together' && list[i].fam !== null) while (j < list.length && list[j].fam === list[i].fam) j++; add(list.slice(i, j)); i = j; }
  return out;
}
/* The groups on screen now */
const onPage = () => S.batch ? shown() : S.sheets[S.page] || [];
const pageOf = source => S.sheets.findIndex(p => p.some(g => g.source === source));

/* After regrouping the same files, or a batch of picked pictures as one group */
function shown() {
  if (!S.batch) return S.portion;
  const files = S.batch.filter(p => !fileOf(p).out).map((path, i) => ({ ...fileOf(path), path, isSource: i === 0 }));
  return files.length ? [{ id: 'batch', source: files[0].path, source_info: files[0], matches: files.slice(1), files, alsoLike: [], clips: [], confidenceLabel: 'batch', isBatch: true }] : [];
}

/* ── marks: a rule (Best, Largest file) lies underneath, what you set yourself lies on top ── */
const marksNow = () => ({ marks: { ...S.marks }, own: { ...S.own }, ruled: { ...S.ruled }, rule: S.rule });
function remember() { S.history.push(JSON.stringify([marksNow(), [...S.locked], [...S.off]])); if (S.history.length > 200) S.history.shift(); }
function stepBack() { const was = S.history.pop(); if (!was) return false; const [m, l, off] = JSON.parse(was); Object.assign(S, m); S.locked = new Set(l);
  if (String(off) !== String([...S.off])) firstMarks();      // other folders were on then: a kept file can be out of sight now
  return true; }
/* Your own mark, or no mark: on this file alone, and a rule that was used before never changes it.
   A locked file is kept, whatever is tried around it */
function setMark(p, m) {
  if (S.locked.has(p)) return;
  if (m !== 'keep' && S.marks[p] === 'keep') endRule(p);
  S.own[p] = 1; if (m) S.marks[p] = m; else delete S.marks[p];
}
const isSameRule = r => r.startsWith('same');
/* You took away the last file that was kept: the rule is over for these files, so it never picks another by itself */
function endRule(p) {
  const r = S.ruled[p], g = homeOf(p); if (!r) return;
  const rest = [...(g ? paths(g) : []), ...(S.batch || [])].filter(x => x !== p && S.ruled[x] === r && (!isSameRule(r) || fileOf(x).md5 === fileOf(p).md5));
  if (!rest.some(x => S.marks[x] === 'keep')) [p, ...rest].forEach(x => { delete S.ruled[x]; });
}
/* Keep by folder or name: these are the ones to keep, so what a rule keeps beside them makes way, used before or after.
   Keep on one file only adds that file */
function keepThese(list) {
  const these = new Set(list), cutOff = S.portion.filter(g => g.whole && paths(g).some(p => these.has(p))), inCut = new Set(cutOff.flatMap(paths));
  // Files that the match filter leaves out are not touched
  const homes = new Set(S.batch ? shown() : [...cutOff, ...list.filter(p => !inCut.has(p)).map(homeOf)]);
  list.forEach(p => { setMark(p, 'keep'); if (!S.locked.has(p)) S.own[p] = 'only'; });
  for (const g of homes) if (g) { giveWay(g, f => these.has(f.path)); settle(g); }
}
/* A + behind a rule: it keeps nothing beside the files you chose by folder or name. Identical copies only make way for a copy of the same */
function giveWay(g, yours) {
  for (const set of AutoSelect.pictures(filesOf(g))) {
    const chosen = set.filter(yours); if (!chosen.length) continue;
    for (const f of set) { const r = S.ruled[f.path]; if (r && !r.endsWith('+') && (!isSameRule(r) || chosen.some(x => x.md5 === f.md5))) S.ruled[f.path] = r + '+'; }
  }
}
function lock(p) { setMark(p, 'keep'); S.locked.add(p); }
const byRule = (p, m) => { if (!S.locked.has(p) && !S.own[p]) S.marks[p] = m; };
/* The rule, with your own marks as they are now. It goes over the
   files it was used on together. Groups that meet at a looser setting each hold on to the file they kept */
function settle(g) {
  if (isClip(g)) return;
  for (const set of AutoSelect.pictures(filesOf(g))) {
    const gone = f => S.own[f.path] && S.marks[f.path] === 'remove', mine = f => S.own[f.path] && S.marks[f.path] === 'keep', parts = new Map();
    for (const f of set) { const r = S.ruled[f.path], key = r && isSameRule(r) ? r + f.md5 : r; if (r) parts.set(key, [...(parts.get(key) || []), f]); }
    for (const on of parts.values()) {
      const r = S.ruled[on[0].path], pick = PICK[r.split(/[:+]/)[0]], free = on.filter(f => !gone(f));
      let stay = pick(on); if (r.endsWith('+') && (isSameRule(r) ? on : set).some(mine)) stay = null; else if (gone(stay)) stay = set.some(mine) || !free.length ? null : pick(free);
      on.forEach(f => byRule(f.path, f === stay ? 'keep' : 'remove'));
    }
  }
}
let _turn = Date.now();
function markRule(list, id) {
  S.rule = id;
  for (const g of list) if (!isClip(g) && !g.isOne) {
    const turn = id + ':' + (++_turn).toString(36);
    paths(g).forEach(p => { S.ruled[p] = turn; if (!S.marks[p]) delete S.own[p]; });
    giveWay(g, f => S.own[f.path] === 'only' && S.marks[f.path] === 'keep'); settle(g);
  }
}
function markBest(list) {
  list.flatMap(paths).forEach(p => { if (!S.marks[p]) delete S.own[p]; });
  const out = AutoSelect.marks(list, groups().concat(list.filter(g => g.isBatch)), S.marks, filesOf); markRule(list, 'best');
  // Clips, and copies of a clip whose longer video stays, go by the app's own rule
  for (const g of list) if (!g.isOne) for (const set of isClip(g) ? [filesOf(g)] : AutoSelect.pictures(filesOf(g)))
    if (isClip(g) || !set.some(f => out[f.path] === 'keep')) set.forEach(f => { delete S.ruled[f.path]; byRule(f.path, out[f.path] || 'keep'); });
}
const top1 = value => set => set.reduce((a, b) => value(b) > value(a) ? b : a);
const day = madeOn, taken = f => f.exif_date ? +new Date(f.exif_date) : null;
const RULES = [
  ['Largest file', top1(f => f.size || 0)], ['Most pixels', top1(f => (f.width || 0) * (f.height || 0))],
  ['Newest file', top1(day)], ['Oldest file', top1(f => -day(f))],
  ['Photo taken last', top1(f => taken(f) ?? -1)], ['Photo taken first', top1(f => -(taken(f) ?? 9e15))],
  ['From the folder highest in the list', top1(f => -(f.folderIndex ?? 99))], ['Shortest name', top1(f => -base(f.path).length)],
];
const PICK = { best: set => AutoSelect.best(set), same: set => AutoSelect.named(set, set[0]), ...Object.fromEntries(RULES.map(([, f], i) => ['r' + i, set => f(AutoSelect.sound(set))])) };
/* Byte for byte copies are settled from the start. After regrouping every rule goes again over what it was used on: a
   group that fell apart could be left without a file to keep */
function firstMarks() {
  for (const g of S.off.size ? within(groups(), p => !S.off.has(dirOf(p))) : groups()) {
    if (isSame(g) && !g.isFixed && paths(g).some(p => !S.marks[p] && !S.own[p])) paths(g).forEach(p => { S.ruled[p] ??= 'same'; });
    if (paths(g).some(p => S.ruled[p])) settle(g);
  }
}

/* What is saved with the result, and the way back */
const choices = () => ({ marks: S.marks, own: Object.keys(S.own), only: Object.keys(S.own).filter(p => S.own[p] === 'only'), ruled: S.ruled, rule: S.rule, locked: [...S.locked], out: S.out.map(o => o.paths), done: S.done, left: S.left });
const takeChoices = c => ({ ...freshChoices(), marks: c.marks || {}, own: Object.fromEntries([...(c.own || []).map(p => [p, 1]), ...(c.only || []).map(p => [p, 'only'])]), ruled: c.ruled || {}, rule: c.rule || '', locked: new Set(c.locked), out: (c.out || []).map(paths => ({ paths })), done: c.done || [], left: c.left || [] });

/* ── what a run does ── */
const isProtected = f => S.dest.protect.some(r => r.value && (r.type === 'folder' ? inFolder(f.path, r.value) : r.type === 'elsewhere' ? !inFolder(f.path, r.value)
  : r.type === 'name' ? ReviewFilters.nameMatches(f.path, r.value) : r.type === 'below' ? (f.size || 0) < Number(r.value) * 1048576 : (f.size || 0) > Number(r.value) * 1048576));
/* Locked and protected files are never touched: not removed, and not moved along with the kept ones either */
const staysPut = f => S.locked.has(f.path) || isProtected(f);
/* A clip is safe to remove while its longer video, or a copy of that, stays */
const longerStays = (g, p) => g.clips.some(c => c.longer && c.files.includes(p) && (homeOf(c.path) ? paths(homeOf(c.path)) : [c.path]).some(x => markOf(x) !== 'remove'));
function plan(list) {
  const out = { remove: [], stay: [], protect: [], none: [], untouched: 0, groups: list, by: { same: 0, alike: 0, clip: 0 } };
  for (const g of list) {
    const files = filesOf(g), go = files.filter(f => markOf(f.path) === 'remove'), real = go.filter(f => !isProtected(f)), gone = new Set(real);
    if (!touched(g)) out.untouched++;
    out.protect.push(...go.filter(f => !gone.has(f)));
    real.forEach(f => { out.remove.push({ ...f, how: howFor(g) }); });
    if (go.length) out.by[kindFor(g)] += real.length;
    // Keeping only a damaged file is keeping nothing
    const good = files.some(f => !f.unopened) ? files.filter(f => !f.unopened) : files;
    if (real.length && good.every(f => gone.has(f)) && !files.every(f => longerStays(g, f.path))) out.none.push(g);
    out.stay.push(...files.filter(f => !gone.has(f)));
  }
  out.bytes = out.remove.reduce((a, f) => a + (f.size || 0), 0);
  out.acts = out.remove.filter(f => f.how !== 'nothing').length + (S.dest.keep === 'move' ? out.stay.filter(f => !staysPut(f)).length : 0);
  return out;
}
const noneWords = list => list.some(g => filesOf(g).some(f => f.unopened && markOf(f.path) !== 'remove')) ? 'No undamaged file kept' : 'All files removed';
const kindFor = g => g.isBatch || g.isOne ? 'alike' : kindOf(g);
const howFor = g => S.dest.by ? S.dest.by[kindFor(g)] : S.dest.remove;

/* What a run did, in words. count: { trash, move, sort, delete } */
function runWords(count, dest = {}) {
  const bits = [];
  if (count.trash) bits.push(n(count.trash, 'file') + ' to the trash');
  if (count.move) bits.push(n(count.move, 'file') + ' to ' + (dest.removeTo || 'a folder'));
  if (count.delete) bits.push(n(count.delete, 'file') + ' deleted permanently');
  if (count.sort) bits.push(n(count.sort, 'kept file') + ' to ' + (dest.keepTo || 'a folder'));
  if (count.rename) bits.push(n(count.rename, 'file') + ' renamed');
  return bits.join(', ') || 'no files moved';
}
const lastRun = () => { S.lastRun = S.runs.find(r => r.open) || null; };

/* The groups as they stand, sent to the app, which moves exactly those files */
async function run(list) {
  const moves = S.dest.keep === 'move', all = list.filter(g => moves || touched(g));
  const howOf = (g, f) => markOf(f.path) === 'remove' && !isProtected(f) ? howFor(g).replace('nothing', 'stay') : moves && !staysPut(f) ? 'sort' : 'stay';
  const sent = all.map(g => filesOf(g).map(f => ({ path: f.path, how: howOf(g, f) }))), waiting = new Set(all.filter(g => howFor(g) === 'nothing' && filesOf(g).some(f => markOf(f.path) === 'remove')));
  return sendRun(sent, { ...S.dest }, new Set(all.filter(g => !waiting.has(g)).map(g => keyOf(paths(g)))), new Set([...waiting].flatMap(paths)));
}
/* settled: the groups (by key) that are done with after this. waiting: the files whose marks wait for a later run */
async function sendRun(sent, dest, settled, waiting = new Set()) {
  await Saver.now();
  const r = await API.run(SCAN.file, { groups: sent, removeTo: dest.removeTo, keepTo: dest.keepTo, tree: dest.tree, before: { ...choices(), groups: sent.map(g => g.map(f => f.path)) } });
  const wrong = new Set(r.errors.map(e => e.path)), gone = [...r.done.map(f => f.from), ...r.missing];
  setOut(gone, true);
  for (const g of sent) { const list = g.map(f => f.path); if (settled.has(keyOf(list)) && !list.some(p => wrong.has(p))) S.done.push(list); }
  // What stays starts clean: at a looser setting it can meet other files, as a new question
  if (r.done.length) sent.flat().forEach(({ path: p }) => { if (!S.locked.has(p) && !wrong.has(p) && !waiting.has(p)) { delete S.marks[p]; delete S.own[p]; delete S.ruled[p]; } });
  S.rule = ''; S.batch = null; S.dest.keep = 'stay';      // moving what stays is for one run, never by accident for the next
  S.picked.clear(); S.history = [];
  await loadRuns();
  S.next = nextPortion(); refilter(); Saver.soon();
  const count = { trash: 0, move: 0, sort: 0, delete: 0 }; r.done.forEach(f => { count[f.how]++; });
  return { ...r, text: runWords(count, dest), fixed: !r.done.some(f => f.to) };
}
async function loadRuns() { [S.runs, S.trash] = await Promise.all([API.runs(SCAN.file), API.get('/storage').then(s => s.trash)]); lastRun(); }
async function undoRun(id) {
  await Saver.now();
  const r = await API.undoRun(id, SCAN.file); await loadRuns();
  if (!r.open) return r;
  setOut(r.back.filter(p => !S.ignored.includes(p)), false);
  if (r.names.length) renamed(r.names);
  Object.assign(S, takeChoices(r.chosen)); SCAN.rev = r.chosen.rev; firstMarks();      // as they were, where nothing else was chosen since
  S.next = null; refilter(); Saver.soon();
  return r;
}
/* A file got another name: everything that is known of it goes along */
function renamed(done) {
  const to = new Map(done.map(f => [f.from, f.to])), of = p => to.get(p) || p, keys = o => Object.fromEntries(Object.entries(o).map(([p, v]) => [of(p), v]));
  for (const [from, name] of to) for (const f of fileAt.get(from) || []) f.path = name;
  fixedGroups().forEach(g => { g.source = of(g.source); });
  for (const k of ['marks', 'own', 'ruled']) S[k] = keys(S[k]);
  S.locked = new Set([...S.locked].map(of)); S.picked = new Set([...S.picked].map(of)); S.batch = S.batch && S.batch.map(of); S.history = [];
  S.done = S.done.map(d => d.map(of)); S.left = S.left.map(p => p && of(p)); for (const list of [S.out, S.aside]) list.forEach(o => { o.paths = o.paths.map(of); });
  indexFiles(); refilter(); Saver.soon();
}

/* ── the next portion ── */
const STRETCHES = [[95, 100], [90, 94], [85, 89], [80, 84], [0, 79]];
const stretchName = ([a, b]) => a === 0 ? 'Match below 80%' : a + ' to ' + Math.min(b, 99) + '% match';
function ready() {
  const all = pool(), out = [], put = (name, change, list) => { if (list.length) out.push({ name, change, list }); };
  put('Identical files', { kinds: new Set(['same']) }, all.filter(isSame));
  const alike = all.filter(g => kindOf(g) === 'alike');
  STRETCHES.forEach(s => put(stretchName(s), { kinds: new Set(['alike']), from: s[0] || null, to: s[1] }, cut(alike, { from: s[0] || null, to: s[1] })));
  put('Clips', { kinds: new Set(['clip']) }, all.filter(isClip));
  return out;
}
/* Same filters, one step on: a lower stretch, or the next number of files */
function nextPortion() {
  _pool = null; const f = S.f, all = pool(), tryOut = (name, change) => { const g = { ...f, ...change }; const list = passing(all, g); return list.length ? { name, change, list, onTop: true } : null; };
  if (f.from !== null || f.to !== null) {
    const width = Math.max(4, (f.to ?? 100) - (f.from ?? 0));
    for (let to = (f.from ?? 1) - 1; to >= 40; to -= width + 1) { const hit = tryOut((Math.max(0, to - width)) + ' to ' + to + '% match', { from: Math.max(0, to - width), to }); if (hit) return hit; }
  }
  if (f.count.size === 1) { const order = ['2', '3-5', '6+'], at = order.indexOf([...f.count][0]);
    for (const c of [...order.slice(at + 1), ...order.slice(0, at)]) { const hit = tryOut(COUNT_NAMES[c] + ' per group', { count: new Set([c]) }); if (hit) return hit; } }
  return ready()[0] || null;
}
const COUNT_NAMES = { '1': '0 or 1 file', '2': '2 files', '3-5': '3 to 5 files', '6+': '6 or more files' };
function takePortion(p) { S.f = p.onTop ? { ...S.f, ...p.change } : { ...emptyFilter(), ...p.change }; S.batch = null; S.next = null; refilter(); }

/* Only the groups that resemble each other, and the way back to the filters as they were */
function viewOnly(list, from) {
  if (!S.f.only) S.before = { f: copyFilter(S.f), group: from.source };
  S.f = { ...emptyFilter(), only: new Set(list.map(g => wholeOf(g).source)) }; S.batch = null; S.page = 0; refilter();
}
function leaveOnly() {
  const was = S.before; S.before = null; S.f = was ? was.f : { ...S.f, only: null }; refilter();
  const at = was ? pageOf(was.group) : -1; S.page = Math.max(0, at); return at < 0 ? null : onPage().find(g => g.source === was.group);
}

/* ── folders against each other: which two hold the same pictures. Each group counts once for every two it is in ── */
function pairs() {
  const off = S.pair ? new Set(S.pair.from.off) : S.off, list = dirs().filter(d => !off.has(d)), at = new Map(list.map((d, i) => [d, i])), out = new Map(), done = doneLists();
  for (const g of inAll()) {
    const has = new Map(); for (const p of paths(g)) { const i = at.get(dirOf(p)); if (i !== undefined) has.set(i, (has.get(i) || 0) + 1); }
    const here = [...has.keys()].sort((a, b) => a - b);
    here.forEach((i, k) => here.slice(k).forEach(j => {
      if (i === j && has.get(i) < 2) return; const a = list[i], b = list[j];
      if (!within([g], p => { const d = dirOf(p); return d === a || d === b; }, done).length) return;
      const key = i + ' ' + j; if (!out.has(key)) out.set(key, { a, b, list: [] }); out.get(key).list.push(g);
    }));
  }
  return [...out.values()].sort((x, y) => y.list.length - x.list.length || dirs().indexOf(x.a) - dirs().indexOf(y.a));
}
/* One pair: only those two folders, and the groups that are in both. from: the folders and filters as they were */
function takePair({ a, b }) {
  const from = S.pair?.from || { off: [...S.off], f: copyFilter(S.f) };
  setOff(dirs().filter(d => d !== a && d !== b), true); S.pair = { a, b, from };
  S.f = { ...emptyFilter(), where: a === b ? 'same' : 'diff' }; S.batch = null; S.next = null; S.page = 0; refilter();
}
function leavePair() { const was = S.pair.from; S.f = copyFilter(was.f); setOff(was.off); S.batch = null; S.page = 0; refilter(); }

/* The filters that are on, as [words, how to take it off] */
function active() {
  const f = S.f, out = [], put = (words, off) => out.push([words, off]);
  if (f.kinds.size) put([...f.kinds].map(k => ({ same: 'Identical files', alike: 'Similar', clip: 'Clips' })[k]).join(', '), () => f.kinds.clear());
  if (f.lost) put("Can't be opened", () => { f.lost = false; });
  if (f.damaged !== 'show' && !f.lost) put('Damaged images: ' + (f.damaged === 'only' ? 'only' : 'hidden'), () => { f.damaged = 'show'; });
  if (f.from !== null || f.to !== null) put((f.from ?? 0) + ' to ' + (f.to ?? 100) + '% match', () => { f.from = f.to = null; });
  if (f.count.size) put([...f.count].map(c => COUNT_NAMES[c]).join(', '), () => f.count.clear());
  if (f.text.trim()) put('“' + f.text.trim() + '”', () => { f.text = ''; });
  if (f.state) put(states[f.state][0], () => { f.state = null; });
  if (f.min !== null || f.max !== null) put((f.min ?? 0) + (f.max === null ? ' ' + f.unit + ' and up' : ' to ' + f.max + ' ' + f.unit), () => { f.min = f.max = null; });
  if (f.types.size) put([...f.types].join(', ').toUpperCase(), () => f.types.clear());
  if (f.heavy) put('Fewer pixels, larger file', () => { f.heavy = false; });
  if (f.where) put(f.where === 'same' ? 'Same folder' : 'Different folders', () => { f.where = null; });
  if (f.only) put('Similar groups', () => { f.only = null; });
  if (f.known !== 'show') put('Known variants: ' + (f.known === 'only' ? 'only' : 'hidden'), () => { f.known = 'show'; });
  return out;
}
