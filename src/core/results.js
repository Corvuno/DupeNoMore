'use strict';
const fs = require('fs');
const path = require('path');
const Grouping = require('../../ui/js/grouping');
const relations = require('./relations');
const { readJSON, writeJSON } = require('./safeFile');
const { isGone } = require('./disk');
const { getDataDir } = require('./config');

// The lines of the result list, kept until a file changes: reading a large result takes a moment
const listed = new Map();
function summary(full) {
  const changed = fs.statSync(full).mtimeMs;
  if (listed.get(full)?.changed === changed) return listed.get(full);
  const line = { changed, groupCount: 0, scannedAt: null, totalFiles: 0, folders: [], deep: [], kind: null, partial: false, sample: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
    line.groupCount = parsed.groupCount || parsed.groups?.length || 0;
    line.scannedAt = parsed.scannedAt || null;
    line.totalFiles = parsed.totalFiles || 0;
    const looked = (parsed.scanConfig?.folders || []).filter(f => f?.active !== false && typeof (f?.path || f) === 'string');
    line.folders = looked.map(f => f.path || f);
    line.deep = looked.map(f => f.recursive !== false);
    line.kind = kindOf(parsed.scanConfig);
    line.partial = parsed.readFiles !== undefined;      // only results so far have it
    // A few pictures from all over it, to know a scan by
    const shown = (parsed.files || []).filter(f => f.width && !f.seconds && !f.out);
    line.sample = shown.filter((f, i) => i % Math.ceil(shown.length / 24) === 0).map(f => ({ path: f.path, md5: f.md5 }));
  } catch {}
  listed.set(full, line);
  return line;
}

// What a scan looked for, to tell whether another one looked for the same: the kind of scan and the rules for files
function kindOf(config) {
  if (!config?.filters) return null;
  const { readAgain, onlyNew, dateType, extensions = [], excludePatterns = [], ...rules } = config.filters;
  const all = { ...rules, onlyNew: !!onlyNew, dateType: rules.dateFrom || rules.dateTo ? dateType : null, extensions: [...extensions].sort(), excludePatterns: [...excludePatterns].sort() };
  const type = config.scan?.scanType || 'images';
  return JSON.stringify([type, type === 'images' ? null : config.scan.fileScanOptions || null, Object.keys(all).sort().map(k => [k, all[k]])]);
}

function getResultFiles(scansDir) {
  if (!fs.existsSync(scansDir)) return [];
  const views = readViews(scansDir);
  return fs.readdirSync(scansDir)
    .filter(f => f.endsWith('.json') && (f.startsWith('duplicates_') || f.startsWith('imported_') || f.startsWith('filescan_')))
    .map(f => {
      const full = path.join(scansDir, f), { changed, ...line } = summary(full);
      return { filename: f, path: full, ...line, groupCount: views[f]?.groupCount ?? line.groupCount, opened: views[f]?.opened || null };
    })
    .sort((a, b) => (b.filename || '').localeCompare(a.filename || ''));
}

// ── How a result was last viewed ─────────────────────────────────────────────
// Its level and check settings, in a small file of their own next to the results, because
// they change with every move of a slider and a result can be large.
const viewsPath = dir => path.join(dir, 'views.json');
function readViews(dir) {
  return readJSON(viewsPath(dir), {});
}
function writeView(filePath, view) {
  const dir = path.dirname(filePath), views = readViews(dir), name = path.basename(filePath);
  if (view) views[name] = { opened: views[name]?.opened, ...view }; else if (views[name]) delete views[name]; else return;
  writeJSON(viewsPath(dir), views, 2);
}

/** When a result was last opened. Kept with the views: looking never writes to a result. */
function markOpened(filePath) {
  if (!fs.existsSync(filePath)) return;
  writeView(filePath, { ...readViews(path.dirname(filePath))[path.basename(filePath)], opened: Date.now() });
}

// ── What a scan saves ────────────────────────────────────────────────────────
// Not groups, but the files that look like another one and what the checks found for each
// pair, so the groups can be made for any strictness later. See ui/js/grouping.js.
// marked: files the user said belong together, which stay in also when nothing resembles them.
// unopened: files that can't be opened, and rests: [such a file, the whole one it is the rest of, bytes missing at its start].
function packResult(files, { same, pairs, clips = [], seconds = new Map(), marked = [], unopened = [], rests = [] }, level = Grouping.DEFAULT) {
  const parts = clips.filter(([, , ...found]) => Grouping.clipScore([0, 0, ...found]) >= Grouping.FLOOR);
  const used = new Set([...same, ...pairs, ...parts].flatMap(([a, b]) => [a, b]).concat(marked, unopened, rests.flatMap(r => r.slice(0, 2)))), bad = new Set(unopened);
  const kept = files.filter(f => used.has(f.path));       // in folder order: the first of a group is the one to keep
  const at = new Map(kept.map((f, i) => [f.path, i]));
  const result = {
    level,
    files: kept.map(f => seconds.get(f.path) ? { ...fileFacts(f), seconds: Math.round(seconds.get(f.path) * 10) / 10 } : fileFacts(f)),
    same: same.map(([a, b]) => [at.get(a), at.get(b)]),
    pairs: pairs.map(([a, b, ...found]) => [at.get(a), at.get(b), ...found]),
    rests: rests.map(([a, b, lost]) => [at.get(a), at.get(b), lost]),
    clips: parts.map(([clip, long, ...found]) => [at.get(clip), at.get(long), ...found])
  };
  result.files.forEach(f => { if (bad.has(f.path)) { f.unopened = true; f.quality = null; } });
  result.groupCount = Grouping.countAt(result, level).groups;
  return result;
}

function fileFacts(f) {
  const w = f.width || 0, h = f.height || 0;
  return {
    path: f.path, md5: f.md5, size: f.size, size_fmt: fmtSize(f.size), width: w, height: h,
    megapixels: Math.round(w * h / 100000) / 10,
    mtime: f.mtime || null, mtime_fmt: f.mtime ? new Date(f.mtime).toISOString().split('T')[0] : null,
    exif_date: f.exif_date || null, folderIndex: f.folderIndex ?? 0, quality: f.quality      // null when it can't be measured, missing when nobody tried
  };
}

function fmtSize(b) {
  if (!b) return '0 B';
  if (b < 1024)    return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(2) + ' MB';
}

/**
 * A saved result, with its groups at the given level and check settings, or as it was last viewed.
 * view: { level, checks }, see STANDARD in ui/js/grouping.js.
 */
function loadResult(filePath, { level, checks } = {}) {
  const result = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (Grouping.canRegroup(result)) {
    result.known = relations.between(relations.load(getDataDir()), result.files);
    const last = readViews(path.dirname(filePath))[path.basename(filePath)] || {};
    result.level = Grouping.clamp(level ?? last.level ?? result.level);
    result.checks = Grouping.tidy(checks ?? last.checks);
    result.groups = Grouping.groupsAt(result, result.level);
    result.groupCount = result.groups.length;
  }
  result.groups = result.groups || [];       // a format this version can't regroup: it asks for a new scan
  return result;
}

// The groups follow from the files, the pairs and the user's marks, so they are not written next to them
function saveResult(filePath, result) {
  const { groups, known, level, checks, ...rest } = result, live = Grouping.canRegroup(result);
  writeJSON(filePath, live ? rest : result);
  if (live) writeView(filePath, { level, checks, groupCount: result.groupCount });
}

/** Remember how a result was last viewed. groupCount is for the list of results. */
function saveView(filePath, { level, checks, groupCount }) {
  if (!fs.existsSync(filePath)) throw new Error('File not found');
  const view = { level: Grouping.clamp(level), checks: Grouping.tidy(checks), groupCount: Number(groupCount) || 0 };
  writeView(filePath, view);
  return view;
}

/** Add what was measured of pictures (Map of path to quality) to a saved result. */
function saveQuality(filePath, found) {
  const result = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  for (const f of result.files || []) if (found.has(f.path)) f.quality = found.get(f.path);
  writeJSON(filePath, result);
}

// Groups of a file scan or an older version: they are what they are, no slider changes them
const fixedGroups = result => (Grouping.canRegroup(result) ? result.fixed : result.groups) || [];
const everyFile = result => [...(result.files || []), ...fixedGroups(result).flatMap(g => [g.source_info ||= {}, ...(g.matches || [])].map(f => { if (f === g.source_info) f.path = g.source; return f; }))];

function setOut(filePath, paths, out) {
  const result = loadResult(filePath);
  for (const f of everyFile(result)) if (paths.has(f.path)) { if (out) f.out = true; else delete f.out; }
  result.groupCount = Grouping.countAt(result, result.level).groups;
  saveResult(filePath, result);
  return result.groupCount;
}
/** Files that clean-up took away stay out of the groups; bringBack is for when that is undone. */
const markGone  = (filePath, paths) => setOut(filePath, paths, true);
const bringBack = (filePath, paths) => setOut(filePath, paths, false);

function deleteResult(filePath) {
  if (!fs.existsSync(filePath)) throw new Error('File not found');
  fs.unlinkSync(filePath);
  writeView(filePath, null);
}

/** Which files of a result are no longer on the disk. away: drives that are not connected. */
async function findMissing(filePath) {
  const result = loadResult(filePath), all = [...new Set(everyFile(result).filter(f => !f.out).map(f => f.path))], gone = new Set();
  for (let i = 0; i < all.length; i += 64) await Promise.all(all.slice(i, i + 64).map(async p => { if (await isGone(p)) gone.add(p); }));
  // A drive that isn't connected would look as if everything on it was deleted
  const away = [...new Set([...gone].map(p => path.parse(p).root))].filter(root => !fs.existsSync(root));
  return { gone: [...gone], away };
}
/** Files moved or deleted outside the app since the scan stay out of the result from now on. Returns them. */
async function dropMissing(filePath) {
  const { gone, away } = await findMissing(filePath);
  if (away.length) throw new Error(`${away[0]} can't be found. Is the drive connected?`);
  if (gone.length) markGone(filePath, new Set(gone));
  return gone;
}

/** Files that got another name. names: Map of old path to new path. */
function renameIn(filePath, names) {
  const result = loadResult(filePath);
  for (const f of everyFile(result)) if (names.has(f.path)) f.path = names.get(f.path);
  for (const g of fixedGroups(result)) if (names.has(g.source)) g.source = names.get(g.source);
  saveResult(filePath, result);
}

// ── What was chosen on the results page ──────────────────────────────────────
// A file of its own per result, because it changes with every choice: { marks, own, ruled, rule,
// locked, out, done, left }, see ui/js/state.js.
const choicesPath = (dataDir, resultFile) => path.join(dataDir, 'choices', path.basename(resultFile));

// Never take a save without choices for "none"
const mustHold = chosen => { if (!chosen?.marks || typeof chosen.marks !== 'object') throw new Error('No choices given'); };
function saveChoices(dataDir, resultFile, chosen) {
  mustHold(chosen);
  writeJSON(choicesPath(dataDir, resultFile), chosen);
}
/** The same for a page (by) that knows version rev. When another one saved since, null; else the new version. */
function saveChoicesOf(dataDir, resultFile, { rev = 0, by, ...chosen }) {
  mustHold(chosen);
  const now = loadChoices(dataDir, resultFile), at = now.rev || 0;
  if (at !== rev && (!by || now.by !== by)) return null;
  saveChoices(dataDir, resultFile, { ...chosen, rev: at + 1, by });
  return at + 1;
}
/**
 * After a run is undone. before: what was chosen when it started. That holds again for its files,
 * where nothing else was chosen since. names: Map of paths that changed. Returns the choices.
 */
function restoreChoices(dataDir, resultFile, before, names) {
  const c = loadChoices(dataDir, resultFile), own = new Set(c.own), done = new Set((before?.groups || []).map(keyOf));
  c.ruled ||= {};
  for (const p of (before?.groups || []).flat()) if (!c.marks[p] && !own.has(p)) {
    if (before.marks[p]) c.marks[p] = before.marks[p];
    if (before.own?.includes(p)) own.add(p);
    if (before.only?.includes(p)) c.only = [...(c.only || []), p];
    if (before.ruled?.[p]) c.ruled[p] = before.ruled[p];
  }
  c.own = [...own]; c.done = (c.done || []).filter(g => !done.has(keyOf(g)));
  const now = { ...renameChoices(c, names), rev: (c.rev || 0) + 1, by: null };
  saveChoices(dataDir, resultFile, now);
  return now;
}
const keyOf = paths => [...paths].sort().join('|');
function renameChoices(c, names) {
  const of = p => names.get(p) || p, keys = o => Object.fromEntries(Object.entries(o || {}).map(([p, v]) => [of(p), v])), lists = a => (a || []).map(g => g.map(of));
  return names.size ? { ...c, marks: keys(c.marks), ruled: keys(c.ruled), own: (c.own || []).map(of), only: (c.only || []).map(of), locked: (c.locked || []).map(of), out: lists(c.out), done: lists(c.done), left: (c.left || []).map(p => p && of(p)) } : c;
}
function loadChoices(dataDir, resultFile) {
  const now = readJSON(choicesPath(dataDir, resultFile), null);
  if (now) return now;
  // Versions before 2.8 kept these in three files for all results together
  const old = name => readJSON(path.join(dataDir, name), {})[resultFile];
  const { locked = [], decided = [] } = old('reviewed.json') || {};
  return { marks: old('overrides.json') || {}, own: decided, locked, skipped: old('deselected-groups.json') || [] };
}
function deleteChoices(dataDir, resultFile) { fs.rmSync(choicesPath(dataDir, resultFile), { force: true }); }

/**
 * The results so far of a scan are replaced by later ones: what was chosen and cleaned up meanwhile holds.
 * name: where the later ones have to end up, when that is not where they are.
 */
function replaceResult(from, to, dataDir, name = to) {
  const was = loadResult(from), view = readViews(path.dirname(from))[path.basename(from)];
  const gone = new Set(everyFile(was).filter(f => f.out).map(f => f.path));
  if (gone.size) markGone(to, gone);
  if (view) writeView(to, { ...view, groupCount: Grouping.countAt(loadResult(to, view), view.level).groups });
  if (name !== to) { fs.renameSync(to, name); writeView(to, null); if (view) writeView(name, view); return; }
  const chosen = readJSON(choicesPath(dataDir, from), null);
  if (chosen) saveChoices(dataDir, to, chosen);
  deleteResult(from); deleteChoices(dataDir, from);
}

module.exports = { packResult, saveQuality, getResultFiles, loadResult, saveView, readViews, writeView, markOpened, everyFile, choicesPath, markGone, bringBack, findMissing, dropMissing, renameIn, replaceResult, deleteResult, saveChoices, saveChoicesOf, restoreChoices, loadChoices, deleteChoices };
