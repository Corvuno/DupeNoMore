'use strict';
/**
 * Keeps what the user said pictures are to each other, across scans: duplicates, variants
 * or not related. How marks work is in ui/js/relations.js. The app never makes one itself.
 */
const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');
const Relations = require('../../ui/js/relations');

const fileOf = dataDir => path.join(dataDir, 'relations.json');

/** { marks, same, paths: { code: where that file was last seen } } */
function load(dataDir) {
  let text;
  try { text = fs.readFileSync(fileOf(dataDir), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return { marks: [], same: {}, paths: {} }; throw e; }
  try { return { marks: [], same: {}, paths: {}, ...JSON.parse(text) }; }
  catch (e) {
    // Put a damaged file aside, or the next save would wipe it for good
    console.warn('[relations] could not be read, kept as relations.damaged.json:', e.message);
    fs.renameSync(fileOf(dataDir), path.join(dataDir, 'relations.damaged.json'));
    return { marks: [], same: {}, paths: {} };
  }
}

function save(dataDir, known) {
  // Marks that later ones cover completely say nothing any more. A 'none' only matters over an earlier mark.
  const decides = new Map();
  known.marks.forEach((m, k) => { for (const [x, y] of Relations.pairsOf(m, known.same)) decides.set(x < y ? x + ' ' + y : y + ' ' + x, k); });
  const needed = new Set(decides.values()), covered = new Set();
  known.marks = known.marks.filter((m, k) => {
    if (!needed.has(k)) return false;
    const pairs = [...Relations.pairsOf(m, known.same)].map(([x, y]) => x < y ? x + ' ' + y : y + ' ' + x);
    if (m.kind === 'none') return pairs.some(p => covered.has(p));
    pairs.forEach(p => covered.add(p));
    return true;
  });
  const used = new Set(known.marks.flatMap(m => [...m.a, ...(m.b || [])]));
  const stands = new Set([...used].map(c => Relations.follow(known.same, c)));
  known.same = Object.fromEntries(Object.entries(known.same).filter(([c]) => stands.has(Relations.follow(known.same, c))));
  known.paths = Object.fromEntries(Object.entries(known.paths).filter(([c]) => stands.has(Relations.follow(known.same, c))));
  fs.mkdirSync(dataDir, { recursive: true });
  // Write next to it and swap, so a crash halfway leaves the old one whole
  fs.writeFileSync(fileOf(dataDir) + '.new', JSON.stringify(known));
  fs.renameSync(fileOf(dataDir) + '.new', fileOf(dataDir));
  return known;
}

/** Mark files: each of `a` with each other, or with each of `b`. Files are { code, path }. */
function mark(dataDir, kind, a, b) {
  if (!Relations.KINDS.includes(kind)) throw new Error('Unknown mark: ' + kind);
  const known = load(dataDir), codes = files => [...new Set(files.map(f => f.code))];
  const m = { id: crypto.randomUUID(), kind, date: new Date().toISOString().slice(0, 10), a: codes(a) };
  if (b) m.b = codes(b);
  if ([...a, ...(b || [])].some(f => !f.code)) throw new Error('Only pictures and videos from an image scan can be marked');
  if (Relations.pairsOf(m, known.same).next().done) throw new Error('These are the same picture');
  known.marks.push(m);
  for (const f of [...a, ...(b || [])]) known.paths[f.code] = f.path;
  return save(dataDir, known);
}

function forget(dataDir, id) {
  const known = load(dataDir);
  known.marks = known.marks.filter(m => m.id !== id);
  return save(dataDir, known);
}

/** Pairs of files { code, path }: `kept` stays where `gone` was cleaned up as the same picture: it follows the marks of `gone`. */
function takeOver(dataDir, pairs) {
  const known = load(dataDir), near = Relations.index(known);
  if (!near) return;
  let changed = false;
  for (const { gone, kept } of pairs) {
    const from = Relations.follow(known.same, gone.code), to = Relations.follow(known.same, kept.code);
    if (from === to || !near.has(from) || near.get(from).get(to)) continue;
    known.same[to] = from;
    known.paths[kept.code] = kept.path;
    changed = true;
  }
  if (changed) save(dataDir, known);
}

/** The marks between the files of one result, as Grouping reads them; null when there are none. */
function between(known, files) {
  const here = new Set(files.filter(f => f.md5).map(f => Relations.follow(known.same, f.md5)));
  const present = codes => codes.filter(c => here.has(Relations.follow(known.same, c)));
  const marks = known.marks.map(m => ({ ...m, a: present(m.a), ...(m.b ? { b: present(m.b) } : {}) }))
    .filter(m => !Relations.pairsOf(m, known.same).next().done);
  return marks.length ? { marks, same: known.same } : null;
}

/** Of these files, the paths of those the user said belong to another one of them. */
function belonging(dataDir, files) {
  const known = load(dataDir), near = Relations.index(between(known, files));
  if (!near) return [];
  const codeOf = f => f.md5 && Relations.follow(known.same, f.md5);
  return files.filter(f => [...(near.get(codeOf(f))?.values() || [])].some(m => m.kind === 'duplicate' || m.kind === 'variant')).map(f => f.path);
}

module.exports = { load, mark, forget, takeOver, between, belonging };
