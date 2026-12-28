'use strict';
/**
 * Everything that moves, renames or deletes a user's file.
 *
 * A run does exactly what the results page showed: it gets every file with what happens to it,
 * and decides nothing itself. Runs are remembered in runs.json, written before the first file
 * moves, so also after a crash a run can be undone as a whole.
 */
const fs   = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const configMgr = require('./config');
const { loadResult, markGone, bringBack, renameIn, loadChoices, restoreChoices } = require('./results');
const relations = require('./relations');
const { readJSON, writeJSON } = require('./safeFile');
const Grouping = require('../../ui/js/grouping');
const { pictures } = require('../../ui/js/autoselect');

// A copy started with start-beside.bat only looks: it runs next to another version, on the
// same pictures, and must never touch them. Every change to a user's file passes here first.
const LOOK_ONLY = process.env.DNM_LOOK_ONLY === '1';
function mayChangeFiles() {
  if (LOOK_ONLY) throw new Error('This copy only looks. It never moves, renames or deletes your files.');
}

const inData   = name => path.join(configMgr.getDataDir(), name);
const trashDir = () => inData('.trash');
const there    = p => { try { fs.accessSync(p); return true; } catch { return false; } };

// ── The runs ─────────────────────────────────────────────────────────────────
// { id, ts, result, before, files: [{ how, from, to, size }] }. before: what was chosen in the
// result when it started, so undoing brings that back too.
function loadRuns() {
  const runs = readJSON(inData('runs.json'), null);
  if (runs) return runs;
  // Versions before 2.8 kept one line per file. What was done in one go goes together
  const out = [];
  for (const { action, from, to, ts } of readJSON(inData('undo_log.json'), [])) {
    let run = out[out.length - 1];
    if (!run || ts - run.last > 5000) out.push(run = { id: 'old-' + out.length, ts, files: [] });
    run.last = ts;
    run.files.push({ how: { recycle: 'trash' }[action] || action, from, to });
  }
  return out;
}
const saveRuns = runs => writeJSON(inData('runs.json'), runs);

/** Runs, latest first, for the page. can: how many of its files can be brought back. open: whether it is of that result. */
function listRuns(isOpen = () => false) {
  return loadRuns().map(({ before, last, files, ...run }) => {
    const count = how => files.filter(f => f.how === how).length;
    return { ...run, open: !!run.result && isOpen(run.result), count: { rename: count('rename'), trash: count('trash'), move: count('move'), sort: count('sort'), delete: count('delete') },
      can: files.filter(f => f.to && there(f.to)).length };
  }).reverse();
}

/** Every line of every run, to keep as a text file. */
function runsAsText() {
  const words = { trash: 'to the trash', move: 'moved', sort: 'moved, kept', delete: 'deleted permanently', rename: 'renamed' };
  return ['DupeNoMore, what was done with files', ''].concat(loadRuns().flatMap(run => [
    new Date(run.ts).toISOString().replace('T', ' ').slice(0, 19),
    ...run.files.map(f => `  ${f.from}  ${words[f.how] || f.how}${f.to ? ': ' + f.to : ''}`), ''])).join('\r\n');
}

// ── Moving ───────────────────────────────────────────────────────────────────
function move(from, to) {
  mayChangeFiles();
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(from, to); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    // Another drive. The copy goes first and whole, and keeps its date
    const { atime, mtime } = fs.statSync(from);
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.utimesSync(to, atime, mtime);
    fs.unlinkSync(from);
  }
}

// The path itself, or the first numbered one that is free. taken: paths this run already gave away.
function freePath(dest, taken) {
  const ext = path.extname(dest), base = dest.slice(0, dest.length - ext.length), used = p => taken.has(p.toLowerCase()) || there(p);
  let free = dest;
  for (let n = 2; used(free); n++) free = `${base} (${n})${ext}`;
  taken.add(free.toLowerCase());
  return free;
}
// tree: the folders a file was in come along, from the drive on
function placeIn(dir, file, tree, taken) {
  return freePath(path.join(dir, tree ? path.relative(path.parse(file).root, file) : path.basename(file)), taken);
}

/**
 * Do what was chosen. spec: { groups: [[{ path, how }, …], …], removeTo, keepTo, tree, before }.
 * how: 'trash', 'move' (to removeTo), 'delete', 'sort' (stays wanted, goes to keepTo) or 'stay'.
 * Resolves to { id, done: [{ from, to, how }], missing: [path], errors: [{ path, reason }] }.
 */
async function run(resultFile, spec) {
  mayChangeFiles();
  const result = loadResult(resultFile), name = path.basename(resultFile);
  const files = spec.groups.flat(), known = new Map((result.files || []).map(f => [f.path, f]));
  for (const g of result.groups) for (const f of [{ ...g.source_info, path: g.source }, ...(g.matches || [])]) if (!known.has(f.path)) known.set(f.path, f);
  if (files.some(f => f.how === 'move') && !spec.removeTo) throw new Error('Choose the folder for removed files first');
  if (files.some(f => f.how === 'sort') && !spec.keepTo) throw new Error('Choose the folder for kept files first');
  if (files.some(f => !known.has(f.path))) throw new Error('Some of these files are not in this scan. Reload the page and try again');

  const locked = new Set(loadChoices(configMgr.getDataDir(), name).locked), taken = new Set(), missing = [], errors = [], todo = [];
  // The file that has to stay was moved or deleted outside the app: then the others of its group stay too
  const alone = new Set();
  for (const g of spec.groups) {
    const go = g.filter(f => ['trash', 'move', 'delete'].includes(f.how)), stay = g.filter(f => !go.includes(f));
    if (go.length && stay.length && !stay.some(f => there(f.path))) go.forEach(f => alone.add(f));
  }
  for (const file of files) {
    const { path: from, how } = file;
    if (!['trash', 'move', 'delete', 'sort'].includes(how)) continue;
    if (locked.has(from)) { errors.push({ path: from, reason: 'locked' }); continue; }
    if (!there(from)) { missing.push(from); continue; }
    if (alone.has(file)) { errors.push({ path: from, reason: 'the file to keep in its group is not found on disk' }); continue; }
    const dir = { trash: trashDir(), move: spec.removeTo, sort: spec.keepTo }[how];
    todo.push({ how, from, to: dir ? placeIn(dir, from, spec.tree && how !== 'trash', taken) : null, size: known.get(from).size || 0 });
  }

  const entry = { id: randomUUID(), ts: Date.now(), result: name, before: spec.before || null, removeTo: spec.removeTo, keepTo: spec.keepTo, files: todo };
  if (todo.length) saveRuns([...loadRuns(), entry]);
  const done = [];
  for (const f of todo) {
    try { if (f.how === 'delete') { mayChangeFiles(); fs.unlinkSync(f.from); } else move(f.from, f.to); done.push(f); }
    catch (e) { errors.push({ path: f.from, reason: e.message }); }
    if (done.length % 20 === 0) await new Promise(setImmediate);       // the app keeps answering meanwhile
  }
  if (todo.length) { const runs = loadRuns(), at = runs.findIndex(r => r.id === entry.id); if (done.length) runs[at].files = done; else runs.splice(at, 1); saveRuns(runs); }

  passMarksOn(result, spec.groups, known, new Map(done.map(f => [f.from, f])));
  if (done.length || missing.length) markGone(resultFile, new Set([...done.map(f => f.from), ...missing]));
  return { id: done.length ? entry.id : null, done, missing, errors };
}

// Where the same picture was cleaned up and another file of it stays, that one goes on with
// what the user marked, or cleaning up would lose the mark
function passMarksOn(result, groups, known, done) {
  if (!Grouping.canRegroup(result)) return;
  const gone = f => ['trash', 'move', 'delete'].includes(done.get(f.path)?.how), pairs = [];
  const picture = new Map(result.groups.flatMap(g => [[g.source, g.source_info.picture], ...g.matches.map(m => [m.path, m.picture])]));
  for (const g of groups) for (const files of pictures(g.map(f => ({ ...known.get(f.path), picture: picture.get(f.path) })))) {
    const stays = files.filter(f => !gone(f));
    for (const f of files) {
      if (!gone(f) || stays.some(k => k.md5 === f.md5)) continue;
      const like = k => Grouping.likeness(result, f.path, k.path) ?? 0;
      const kept = [...stays].sort((x, y) => like(y) - like(x))[0];
      if (kept && f.md5 && kept.md5 && like(kept) >= Grouping.DEFAULT) pairs.push({ gone: { code: f.md5 }, kept: { code: kept.md5, path: done.get(kept.path)?.to || kept.path } });
    }
  }
  if (pairs.length) relations.takeOver(configMgr.getDataDir(), pairs);
}

/**
 * Bring back what a run moved or renamed. resultFileOf: gives the file of a result by name, or null.
 * Resolves to { result, back: [path], names: [{ from, to }], failed: [{ path, reason }], chosen }.
 * chosen: what is chosen in the result now, with what was chosen before the run.
 */
async function undoRun(id, resultFileOf) {
  mayChangeFiles();
  const runs = loadRuns(), at = runs.findIndex(r => r.id === id), entry = runs[at];
  if (!entry) throw new Error('This run is not in the history any more');
  const back = [], failed = [], left = [], names = [];
  for (const f of entry.files) {
    const fail = reason => { failed.push({ path: f.from, reason }); if (f.to && there(f.to)) left.push(f); };
    if (!f.to) fail('deleted permanently');
    else if (!there(f.to)) { if (there(f.from)) back.push(f.from); else fail('no longer in ' + path.dirname(f.to)); }
    else if (there(f.from)) fail('another file has its place now');
    else try { move(f.to, f.from); back.push(f.from); if (f.how === 'rename') names.push({ from: f.to, to: f.from }); } catch (e) { fail(e.message); }
    if (back.length % 20 === 0) await new Promise(setImmediate);
  }
  if (left.length) entry.files = left; else runs.splice(at, 1);
  saveRuns(runs);
  const file = entry.result && resultFileOf(entry.result);
  let chosen = null;
  if (file) {
    const to = new Map(names.map(f => [f.from, f.to]));
    if (names.length) renameIn(file, to);
    if (back.length > names.length) bringBack(file, new Set(back));
    chosen = restoreChoices(configMgr.getDataDir(), path.basename(file), back.length ? entry.before : null, to);
  }
  return { result: file ? path.basename(file) : null, back, names, failed, chosen };
}

/** Give files another name in the folder they are in. list: [{ path, name }]. */
function rename(resultFile, list) {
  mayChangeFiles();
  const done = [], errors = [];
  for (const { path: from, name } of list) {
    const to = path.join(path.dirname(from), String(name).replace(/[/\\:*?"<>|]/g, '_'));
    // Only the capitals change: on Windows the "other" file that is there is the file itself
    const same = to.toLowerCase() === from.toLowerCase();
    if (!there(from)) errors.push({ path: from, reason: 'not found on disk' });
    else if (!same && there(to)) errors.push({ path: from, reason: 'another file has that name' });
    else try { fs.renameSync(from, to); done.push({ from, to }); } catch (e) { errors.push({ path: from, reason: e.message }); }
  }
  if (done.length && resultFile) renameIn(resultFile, new Map(done.map(f => [f.from, f.to])));
  const id = done.length ? randomUUID() : null;
  if (id) saveRuns([...loadRuns(), { id, ts: Date.now(), result: resultFile ? path.basename(resultFile) : null, files: done.map(f => ({ how: 'rename', ...f })) }]);
  return { id, done, errors };
}

// ── The app's own trash ──────────────────────────────────────────────────────
function listTrash() {
  if (!there(trashDir())) return [];
  const from = new Map(loadRuns().flatMap(r => r.files.filter(f => f.how === 'trash').map(f => [f.to, f.from])));
  return fs.readdirSync(trashDir()).map(name => {
    const file = path.join(trashDir(), name);
    try { return { path: file, from: from.get(file) || null, size: fs.statSync(file).size }; } catch { return null; }
  }).filter(Boolean);
}
function emptyTrash() {
  mayChangeFiles();
  let deleted = 0;
  for (const f of listTrash()) try { fs.unlinkSync(f.path); deleted++; } catch {}
  return { deleted };
}

module.exports = { LOOK_ONLY, mayChangeFiles, run, undoRun, listRuns, runsAsText, rename, listTrash, emptyTrash, trashDir };
