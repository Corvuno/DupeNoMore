'use strict';
/**
 * Folders that are not in the scan but seem to hold copies of what is, for the New scan page.
 * Only names are read, so this is a hint and never a match: the scan decides by the pictures.
 * Looked through are folders the app knows (earlier scans, the list) and the ones next to the chosen.
 */
const fs = require('fs');
const path = require('path');
const { isExcluded, isSystemDir, passes } = require('./collector');
const { getActiveExtensions } = require('./fileTypes');

const LEAST = 10;              // fewer copies than this are not worth a remark
const MOST_OF_IT = 0.9;        // one subfolder with this share of the copies is named instead of the whole folder
const PATIENCE = { one: 20000, all: 90000 };     // ms for one folder, and for all of them
const TELLING = 12;            // a name with so many digits (a date and time, a long number) belongs to one picture

const COPY = [/\s*\(\d+\)$/, /\s*-\s*copy$/i, /[_\s-]copy$/i, /^copy of\s+/i, /~\d+$/];
const MOMENT = /(?<!\d)((?:19|20)\d\d)[-_. ]?([01]\d)[-_. ]?([0-3]\d)[-_. T]*(?:at )?([0-2]\d)[-_.:h ]?([0-5]\d)[-_.:m ]?([0-5]\d)/i;

/**
 * What a file name says: { key, telling }. Names with one key are the same but for copy marks, type and
 * the way a date is written. A telling one is enough by itself; IMG_0001 is not, so there the size counts too.
 */
function nameKey(file) {
  let name = path.parse(file).name.trim(), before;
  do { before = name; for (const c of COPY) name = name.replace(c, '').trim(); } while (name !== before);
  const at = MOMENT.exec(name);
  // What follows the time tells the pictures of a burst apart
  if (at) return { key: at.slice(1).join('') + '/' + (name.slice(at.index + at[0].length).match(/\d+/g) || []).join('-'), telling: true };
  return { key: name.toLowerCase(), telling: (name.match(/\d/g) || []).length >= TELLING };
}

const CASE = process.platform === 'win32' ? p => p.toLowerCase() : p => p;
const plain = dir => CASE(path.resolve(dir));
/** Whether dir is parent or somewhere in it. Both plain. */
const within = (dir, parent) => dir === parent || dir.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
const statOf = file => fs.promises.stat(file).catch(() => null);

let turn = 0;
/** End the search that is going on; it then resolves to null. */
const stop = () => { turn++; };
/**
 * picked: [{ path, recursive }], the folders of the scan; known: paths of other folders the app knows;
 * never: folders to stay out of, such as the trash of the app.
 * Resolves to { folders: [{ path, copies, cut }, …] most copies first, unfinished: [path, …] }: the folders
 * that took too long to go through, so they (cut) may hold more. Null when a newer question came in meanwhile.
 */
async function leftOut(picked, known, filters = {}, { never = [], patience = PATIENCE } = {}) {
  const mine = ++turn, old = () => mine !== turn;
  const types = getActiveExtensions({ filters }), chosen = picked.map(f => ({ dir: plain(f.path), deep: f.recursive !== false }));
  const closed = never.map(plain);
  const inScan = dir => chosen.some(c => c.deep ? within(dir, c.dir) : dir === c.dir);

  /** The files of interest and the folders in dir. */
  async function list(dir) {
    const files = [], dirs = [];
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!isSystemDir(full, true) && !closed.includes(plain(full)) && !isExcluded(full, filters.excludePatterns, true)) dirs.push(full); }
      else if (e.isFile() && types.has(path.extname(e.name).slice(1).toLowerCase()) && !isExcluded(full, filters.excludePatterns)) files.push(full);
    }
    return { files, dirs };
  }

  const names = new Map(), visited = new Set();
  const learn = async (dir, deep) => {
    if (old() || visited.has(plain(dir))) return;
    visited.add(plain(dir));
    const { files, dirs } = await list(dir);
    for (const f of files) { const { key } = nameKey(f); if (!names.has(key)) names.set(key, []); names.get(key).push(f); }
    if (deep) for (const d of dirs) await learn(d, true);
  };
  // The deep ones first: a folder that is chosen twice is then gone through with its subfolders
  for (const f of [...picked].sort((a, b) => (b.recursive !== false) - (a.recursive !== false))) await learn(f.path, f.recursive !== false);

  const sizes = new Map();
  const isCopy = async file => {
    const { key, telling } = nameKey(file), same = names.get(key), stat = same && await statOf(file);
    if (!stat || !passes(stat, filters)) return false;      // the scan would not read it either
    if (telling) return true;
    if (!sizes.has(key)) sizes.set(key, new Set((await Promise.all(same.map(statOf))).map(s => s?.size)));
    return stat.size > 0 && sizes.get(key).has(stat.size);
  };

  const done = new Map();      // a folder can come by on its own and again inside another one
  /** How many copies dir holds that are not in the scan, with the same for every folder in it. */
  async function search(dir, until) {
    const node = { path: dir, copies: 0, inside: [], cut: false }, at = plain(dir);
    if (done.has(at)) return done.get(at);
    if (inScan(at) || closed.some(c => within(at, c))) return node;
    if (old() || Date.now() > until) { node.cut = true; return node; }
    const { files, dirs } = await list(dir);
    for (const f of files) if (await isCopy(f)) node.copies++;
    for (const d of dirs) {
      const sub = await search(d, until);
      node.copies += sub.copies; node.cut ||= sub.cut; node.inside.push(sub);
    }
    if (!node.cut) done.set(at, node);
    return node;
  }
  /** The folders to name: never one that holds a chosen folder, and as small as tells the story. */
  function name(node) {
    if (node.copies < LEAST) return [];
    if (chosen.some(c => within(c.dir, plain(node.path)))) return node.inside.flatMap(name);
    const most = node.inside.find(s => s.copies >= node.copies * MOST_OF_IT);
    return most ? name(most) : [{ path: node.path, copies: node.copies, cut: node.cut }];
  }
  /** Without those that are in another one of the list. */
  const outer = (all, pathOf) => all.filter((x, i) => !all.some((y, k) => {
    const a = plain(pathOf(x)), b = plain(pathOf(y));
    return a === b ? k < i : within(a, b);
  }));

  // Next to a chosen folder, and in one that is chosen without its subfolders
  const around = new Set(picked.flatMap(f => [path.dirname(path.resolve(f.path)), ...(f.recursive === false ? [path.resolve(f.path)] : [])]));
  const beside = [];
  for (const dir of around) beside.push(...(await list(dir)).dirs);
  const end = Date.now() + patience.all, folders = [], unfinished = [];
  if (names.size) for (const dir of [...known, ...beside]) {
    if (old()) return null;
    const node = await search(path.resolve(dir), Math.min(end, Date.now() + patience.one));
    folders.push(...name(node));
    if (node.cut) unfinished.push(node.path);
  }
  return old() ? null : { folders: outer(folders, f => f.path).sort((a, b) => b.copies - a.copies), unfinished: outer(unfinished, p => p) };
}

module.exports = { leftOut, nameKey, stop };
