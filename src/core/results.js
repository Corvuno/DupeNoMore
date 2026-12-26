'use strict';
const fs = require('fs');
const path = require('path');
const Grouping = require('../../ui/js/grouping');
const relations = require('./relations');
const { getDataDir } = require('./config');

function getResultFiles(scansDir) {
  if (!fs.existsSync(scansDir)) return [];
  return fs.readdirSync(scansDir)
    .filter(f => f.endsWith('.json') && (f.startsWith('duplicates_') || f.startsWith('imported_') || f.startsWith('interim_') || f.startsWith('filescan_')))
    .map(f => {
      const full = path.join(scansDir, f);
      let groupCount = 0, scannedAt = null, scanType = 'images', settingsSummary = '';
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        groupCount = parsed.groupCount || parsed.groups?.length || 0;
        scannedAt = parsed.scannedAt || null;
        scanType = parsed.scanType || 'images';
        settingsSummary = scanType === 'files' ? 'file scan' : `${(parsed.totalFiles || 0).toLocaleString('en-GB')} files`;
      } catch {}
      return { filename: f, path: full, groupCount, scannedAt, scanType, settingsSummary };
    })
    .sort((a, b) => (b.filename || '').localeCompare(a.filename || ''));
}

// ── What a scan saves ────────────────────────────────────────────────────────
// Not groups, but the files that look like another one and what the checks found for each
// pair, so the groups can be made for any strictness later. See ui/js/grouping.js.
// marked: files the user said belong together, which stay in also when nothing resembles them.
function packResult(files, { same, pairs, clips = [], seconds = new Map(), marked = [] }, level = Grouping.DEFAULT) {
  // Pairs too unlike for the loosest level are not kept: there are many and they'd never show
  const useful = pairs.filter(([, , ...found]) => Grouping.scoreOf([0, 0, ...found]) >= Grouping.FLOOR - Grouping.SLACK);
  const parts = clips.filter(([, , ...found]) => Grouping.clipScore([0, 0, ...found]) >= Grouping.FLOOR);
  const used = new Set([...same, ...useful, ...parts].flatMap(([a, b]) => [a, b]).concat(marked));
  const kept = files.filter(f => used.has(f.path));       // in folder order: the first of a group is the one to keep
  const at = new Map(kept.map((f, i) => [f.path, i]));
  const result = {
    level,
    files: kept.map(f => seconds.get(f.path) ? { ...fileFacts(f), seconds: Math.round(seconds.get(f.path) * 10) / 10 } : fileFacts(f)),
    same: same.map(([a, b]) => [at.get(a), at.get(b)]),
    pairs: useful.map(([a, b, ...found]) => [at.get(a), at.get(b), ...found]),
    clips: parts.map(([clip, long, ...found]) => [at.get(clip), at.get(long), ...found])
  };
  result.groupCount = Grouping.countAt(result, level).groups;
  return result;
}

function fileFacts(f) {
  const w = f.width || 0, h = f.height || 0;
  return {
    path: f.path, md5: f.md5, size: f.size, size_fmt: fmtSize(f.size), width: w, height: h,
    megapixels: Math.round(w * h / 100000) / 10,
    mtime_fmt: f.mtime ? new Date(f.mtime).toISOString().split('T')[0] : null,
    exif_date: f.exif_date || null
  };
}

function fmtSize(b) {
  if (!b) return '0 B';
  if (b < 1024)    return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(2) + ' MB';
}

/** A saved result, with its groups at the given level (or the level it was last viewed at). */
function loadResult(filePath, level) {
  const result = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (Grouping.canRegroup(result)) {
    result.known = relations.between(relations.load(getDataDir()), result.files);
    result.level = Grouping.clamp(level ?? result.level);
    result.groups = Grouping.groupsAt(result, result.level);
    result.groupCount = result.groups.length;
  }
  result.groups = result.groups || [];       // a format this version can't regroup: it asks for a new scan
  return result;
}

// The groups follow from the files, the pairs and the user's marks, so they are not written next to them
function saveResult(filePath, result) {
  const { groups, known, ...rest } = result;
  fs.writeFileSync(filePath, JSON.stringify(Grouping.canRegroup(result) ? rest : result));
}

/** Remember where the slider was left. */
function saveLevel(filePath, level) {
  const result = loadResult(filePath, level);
  if (!Grouping.canRegroup(result)) throw new Error('This older result has fixed groups');
  saveResult(filePath, result);
  return { level: result.level, groupCount: result.groupCount };
}

/** Files that clean-up took away stay out of a result the slider can regroup. */
function markGone(filePath, paths) {
  const result = loadResult(filePath);
  if (!Grouping.canRegroup(result)) return;
  for (const f of result.files) if (paths.has(f.path)) f.out = true;
  result.groupCount = Grouping.countAt(result, result.level).groups;
  saveResult(filePath, result);
}

function deleteResult(filePath) {
  if (!fs.existsSync(filePath)) throw new Error('File not found');
  fs.unlinkSync(filePath);
}

// Take groups out of a saved result. In a result the slider can regroup, taking a
// group out means taking its files out, so they don't come back at another level.
function filterGroups(filePath, filterType, filterValue) {
  const result = loadResult(filePath);
  const before = result.groups;
  const live = Grouping.canRegroup(result);
  const out = new Set();                       // files to take out of a live result
  let missingFiles = 0;

  if (filterType === 'missing') {
    // Re-check the disk: drop files that were moved or deleted outside the app since the
    // scan. When the file to keep is gone, the next one takes its place.
    const gone = p => { try { return !fs.existsSync(p); } catch { return true; } };
    if (live) for (const f of result.files) if (!f.out && gone(f.path)) out.add(f.path);
    const fix = groups => groups.map(g => {
      const matches = g.matches.filter(m => !gone(m.path));
      if (!gone(g.source)) return { ...g, matches };
      const { path: source, distances, md5_match, score, ...info } = matches.shift() || {};
      return { ...g, source, source_info: { ...g.source_info, ...info }, matches };
    }).filter(g => g.source && g.matches.length);
    for (const g of before) missingFiles += [g.source, ...(g.matches || []).map(m => m.path)].filter(gone).length;
    if (live) result.fixed = fix(result.fixed || []); else result.groups = fix(before.map(g => ({ ...g, matches: g.matches || [] })));
  } else {
    const best = g => Math.max(0, ...(g.matches || []).map(m => Grouping.percent(m) ?? 0));
    const [lo, hi] = filterType === 'match_pct_range'
      ? String(filterValue).split(/[-–]/).map((v, i) => parseFloat(v) || (i ? 100 : 0))
      : [parseFloat(filterValue) || 0, parseFloat(filterValue) || 0];
    const unwanted = {
      folder:          g => [g.source, ...(g.matches || []).map(m => m.path)].some(p => p.startsWith(filterValue)),
      singletons:      g => !g.matches?.length && g.confidenceLabel !== 'clip',
      empty:           g => !g.matches?.length && g.confidenceLabel !== 'clip',
      match_pct_below: g => best(g) < lo && !g.matches?.every(m => m.byHand),      // joined by a mark: never measured
      match_pct_above: g => best(g) > lo,
      match_pct_range: g => best(g) >= lo && best(g) <= hi
    }[filterType] || (() => false);
    if (live) {
      const own = new Set(result.files.map(f => f.path)), fixed = new Set(result.fixed || []);
      for (const g of before) if (!fixed.has(g) && unwanted(g)) for (const p of [g.source, ...g.matches.map(m => m.path)]) if (own.has(p)) out.add(p);
      result.fixed = (result.fixed || []).filter(g => !unwanted(g));
    } else result.groups = before.filter(g => !unwanted(g));
  }

  if (live) {
    for (const f of result.files) if (out.has(f.path)) f.out = true;
    result.groups = Grouping.groupsAt(result, result.level);
  }
  result.groupCount = result.groups.length;
  saveResult(filePath, result);
  return { removed: before.length - result.groups.length, remaining: result.groups.length, missingFiles };
}

// Save/load selection overrides
function saveOverrides(dataDir, resultFile, overrides) {
  const overridesPath = path.join(dataDir, 'overrides.json');
  let all = {};
  try { all = JSON.parse(fs.readFileSync(overridesPath, 'utf8')); } catch {}
  all[resultFile] = overrides;
  fs.writeFileSync(overridesPath, JSON.stringify(all, null, 2));
}

function loadOverrides(dataDir, resultFile) {
  const overridesPath = path.join(dataDir, 'overrides.json');
  try {
    const all = JSON.parse(fs.readFileSync(overridesPath, 'utf8'));
    return all[resultFile] || {};
  } catch { return {}; }
}

// Save/load the groups the user deselected in the review screen (by group source path)
function saveDeselectedGroups(dataDir, resultFile, sources) {
  const p = path.join(dataDir, 'deselected-groups.json');
  let all = {};
  try { all = JSON.parse(fs.readFileSync(p, 'utf8')); } catch {}
  const list = Array.isArray(sources) ? sources.filter(s => typeof s === 'string') : [];
  if (list.length) all[resultFile] = list; else delete all[resultFile];
  fs.writeFileSync(p, JSON.stringify(all, null, 2));
}

function loadDeselectedGroups(dataDir, resultFile) {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(dataDir, 'deselected-groups.json'), 'utf8'));
    return Array.isArray(all[resultFile]) ? all[resultFile] : [];
  } catch { return []; }
}

module.exports = { packResult, getResultFiles, loadResult, saveLevel, markGone, deleteResult, filterGroups, saveOverrides, loadOverrides, saveDeselectedGroups, loadDeselectedGroups };
