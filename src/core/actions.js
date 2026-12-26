'use strict';
const fs   = require('fs');
const path = require('path');
const configMgr = require('../core/config');
const { loadResult, markGone } = require('./results');
const relations = require('./relations');
const Grouping = require('../../ui/js/grouping');
const { pictures } = require('../../ui/js/autoselect');

// ── Persistent undo log ──────────────────────────────────────────────────────
// The app auto-restarts on crash, so an in-memory undo log would be lost while
// files sit in trash — making recovery impossible. Persist it to disk (write-
// ahead: every operation is appended before/as it happens) and reload on start.
let undoLog = [];
function undoLogPath() { return path.join(configMgr.getDataDir(), 'undo_log.json'); }
function loadUndoLog() {
  try { undoLog = JSON.parse(fs.readFileSync(undoLogPath(), 'utf8')); }
  catch { undoLog = []; }
}
function persistUndoLog() {
  try {
    fs.mkdirSync(configMgr.getDataDir(), { recursive: true });
    fs.writeFileSync(undoLogPath(), JSON.stringify(undoLog, null, 2));
  } catch (e) { /* best effort — never block an action on log write */ }
}
function recordUndo(entry) { undoLog.push(entry); persistUndoLog(); }
loadUndoLog();

// A copy started with start-beside.bat only looks: it runs next to another version, on the
// same pictures, and must never touch them. Every change to a user's file passes here first.
const LOOK_ONLY = process.env.DNM_LOOK_ONLY === '1';
function mayChangeFiles() {
  if (LOOK_ONLY) throw new Error('This copy only looks. It never moves, renames or deletes your files.');
}

// fs.renameSync fails with EXDEV when src and dest are on different drives.
// Fall back to copy + delete in that case.
function safeMoveSync(src, dest) {
  mayChangeFiles();
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if (err.code === 'EXDEV') {
      // Cross-device: copy then delete
      fs.copyFileSync(src, dest);
      fs.unlinkSync(src);
    } else {
      throw err;
    }
  }
}

// The path itself, or the first numbered one that is free. taken: paths a dry run already gave away.
function freePath(dest, taken) {
  const ext = path.extname(dest), base = dest.slice(0, dest.length - ext.length);
  let free = dest;
  for (let n = 2; fs.existsSync(free) || taken?.has(free); n++) free = `${base} (${n})${ext}`;
  taken?.add(free);
  return free;
}

function recycleFile(filePath) {
  // Move to app trash folder — instant (rename), undoable, no PowerShell overhead.
  // User can empty the trash folder manually from Settings.
  const trashDir = getAppTrashDir();
  if (!fs.existsSync(trashDir)) fs.mkdirSync(trashDir, { recursive: true });

  const dest = freePath(path.join(trashDir, path.basename(filePath)));
  safeMoveSync(filePath, dest);
  recordUndo({ action: 'recycle', from: filePath, to: dest, ts: Date.now() });
  return dest;
}

function getAppTrashDir() {
  const configMgr = require('./config');
  return path.join(configMgr.getDataDir(), '.trash');
}

function getTrashStats() {
  const trashDir = getAppTrashDir();
  if (!fs.existsSync(trashDir)) return { count: 0, sizeBytes: 0 };
  const files = fs.readdirSync(trashDir);
  let sizeBytes = 0;
  for (const f of files) {
    try { sizeBytes += fs.statSync(path.join(trashDir, f)).size; } catch {}
  }
  return { count: files.length, sizeBytes };
}

function emptyTrash() {
  mayChangeFiles();
  const trashDir = getAppTrashDir();
  if (!fs.existsSync(trashDir)) return { deleted: 0 };
  const files = fs.readdirSync(trashDir);
  let deleted = 0;
  for (const f of files) {
    try { fs.unlinkSync(path.join(trashDir, f)); deleted++; } catch {}
  }
  return { deleted };
}

// Where a file ends up in targetDir; a dry run shows the same place the real run uses
function movedPath(filePath, targetDir, reproduceStructure, taken) {
  let dest;
  if (reproduceStructure) {
    // Preserve folder structure relative to the drive root
    const root = path.parse(filePath).root || filePath[0] + ':\\';
    const rel  = path.relative(root, filePath);
    dest = path.join(targetDir, rel);
  } else {
    // Flat — just put the file directly in targetDir
    dest = path.join(targetDir, path.basename(filePath));
  }

  return freePath(dest, taken);
}

function moveFile(filePath, targetDir, reproduceStructure) {
  const dest = movedPath(filePath, targetDir, reproduceStructure);
  const destDir = path.dirname(dest);
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
  safeMoveSync(filePath, dest);
  recordUndo({ action: 'move', from: filePath, to: dest, ts: Date.now() });
  return dest;
}

function deleteFile(filePath) {
  mayChangeFiles();
  fs.unlinkSync(filePath);
  recordUndo({ action: 'delete', from: filePath, to: null, ts: Date.now() });
}

function undo(logIndex) {
  const entry = undoLog[logIndex];
  if (!entry) throw new Error('No undo entry at index ' + logIndex);
  if (entry.action === 'delete') throw new Error('Delete is irreversible');
  if (!entry.to) throw new Error('Cannot undo — file is in Recycle Bin (restore manually)');
  if (!fs.existsSync(entry.to)) throw new Error('File no longer at undo location: ' + entry.to);
  const destDir = path.dirname(entry.from);
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
  safeMoveSync(entry.to, entry.from);
  undoLog.splice(logIndex, 1);
  persistUndoLog();
  return entry.from;
}

function getUndoLog() { return [...undoLog]; }

// US-071: Check if a file matches deselect filters (should be skipped regardless of selection)
function isDeselectFiltered(filePath, deselectFilters) {
  if (!deselectFilters || !deselectFilters.length) return false;
  for (const filter of deselectFilters) {
    const { type, mode, value } = filter;
    if (type === 'folder') {
      const inFolder = filePath.startsWith(value) ||
        filePath.split('\\').join('/').startsWith(value.split('\\').join('/'));
      if (mode === 'in'     && inFolder)  return true;
      if (mode === 'not_in' && !inFolder) return true;
    }
    if (type === 'name') {
      const base = filePath.split(/[\/]/).pop() || '';
      try {
        const re = new RegExp(value.replace(/[.+^${}()|[\]]/g,'\$&').replace(/\*/g,'.*'), 'i');
        if (re.test(base)) return true;
      } catch {}
    }
    if (type === 'size' && typeof filter.sizeKB === 'number') {
      try {
        const stat = require('fs').statSync(filePath);
        const kb = stat.size / 1024;
        if (filter.sizeMode === 'above' && kb > filter.sizeKB) return true;
        if (filter.sizeMode === 'below' && kb < filter.sizeKB) return true;
      } catch {}
    }
  }
  return false;
}

// Choices that follow the keep and remove marks; every other one picks the file to keep itself
const BY_MARKS = ['execute_selected', 'recycle_removed', 'move_removed', 'delete_permanent'];

// The saved result only knows the day, and copies are often made on the same one
function changedAt(file) {
  try { return fs.statSync(file.path).mtimeMs; } catch { return file.mtime || 0; }
}

function pickWinner(allFiles, strategy) {
  if (strategy === 'keep_largest')
    return allFiles.reduce((a,b) => (b.size||0) > (a.size||0) ? b : a);
  if (strategy === 'keep_highest_res')
    return allFiles.reduce((a,b) => ((b.width||0)*(b.height||0)) > ((a.width||0)*(a.height||0)) ? b : a);
  if (strategy === 'keep_newest_file' || strategy === 'keep_newest')
    return allFiles.reduce((a,b) => changedAt(b) > changedAt(a) ? b : a);
  if (strategy === 'keep_oldest_file' || strategy === 'keep_oldest')
    return allFiles.reduce((a,b) => changedAt(b) < changedAt(a) ? b : a);
  if (strategy === 'keep_newest_exif')
    return allFiles.reduce((a,b) => (b.exif_date||'') > (a.exif_date||'') ? b : a);
  if (strategy === 'keep_oldest_exif')
    // A file without a date is not the oldest
    return allFiles.reduce((a,b) => b.exif_date && (!a.exif_date || b.exif_date < a.exif_date) ? b : a);
  if (strategy === 'keep_reference')
    return allFiles.find(f => f.isSource) || allFiles[0];
  if (strategy === 'keep_shortest_name') {
    const base = p => (p||'').split(/[\\/]/).pop();
    return allFiles.reduce((a,b) => base(b.path).length < base(a.path).length ? b : a);
  }
  return null;
}

async function executeActions(resultFile, actionSpec, dryRun = false) {
  if (!dryRun) mayChangeFiles();
  const result = loadResult(resultFile, actionSpec.level), { groups } = result;      // the groups as the user saw them
  const log    = [];
  const stats  = { recycled: 0, moved: 0, deleted: 0, kept: 0, skipped: 0, errors: 0 };

  const { actions, removeTarget, keepTarget, reproduceStructure, selections, locked, deselectFilters, deselectedGroups } = actionSpec;
  if (Object.values(actions).includes('move_removed') && !removeTarget) throw new Error('Choose the folder to move removed files to first');
  const taken = new Set();       // where a dry run would put files, so two of one name don't get one place
  const lockedSet = new Set(locked || []);
  // Files of the groups the user unticked in the review screen. A group with any of them
  // is left untouched (not removed, not moved), at whatever level it was unticked.
  const deselectedSet = new Set(deselectedGroups || []);

  // Groups the user was looking at. Ignored groups are not among them and must be left alone.
  const onPage = Array.isArray(actionSpec.groups) ? new Set(actionSpec.groups) : null;
  const chosen = groups.filter(g => !onPage || onPage.has(g.source));

  // Groups without any mark: only byte-for-byte copies go, whatever merely looks alike stays
  const effectiveSelections = { ...(selections || {}) };
  for (const group of chosen) {
    const allF = [
      { path: group.source },
      ...(group.matches || []).map(m => ({ path: m.path }))
    ];
    if (!allF.some(f => effectiveSelections[f.path])) {
      effectiveSelections[group.source] = 'keep';
      (group.matches || []).forEach(m => { effectiveSelections[m.path] = m.md5_match ? 'remove' : 'keep'; });
    }
  }

  for (const group of chosen) {
    const paths = [group.source, ...(group.matches || []).map(m => m.path)];
    if (paths.some(p => deselectedSet.has(p))) {
      for (const p of paths) {
        log.push({ file: p, action: 'skipped', reason: 'group deselected', ts: Date.now() });
        stats.skipped++;
      }
      continue;
    }
    const conf     = group.confidenceLabel || 'certain';
    let strategy   = actions[conf] || 'keep_in_place';
    // A clip is no copy of its longer video: only what the user marked by hand may go there
    if (conf === 'clip' && !BY_MARKS.includes(strategy)) strategy = 'keep_in_place';

    const si       = group.source_info || {};
    const allFiles = [
      { path: group.source,   isSource: true,  size: si.size, width: si.width,  height: si.height,  mtime: parseMtime(si.mtime_fmt),    exif_date: si.exif_date, md5: si.md5, picture: si.picture },
      ...(group.matches||[]).map(m => ({
        path: m.path,         isSource: false, size: m.size,  width: m.width,   height: m.height,   mtime: parseMtime(m.mtime_fmt),     exif_date: m.exif_date, md5: m.md5, picture: m.picture
      }))
    ];

    let winners = null;
    if (strategy !== 'keep_in_place' && !BY_MARKS.includes(strategy)) {
      // A file that is gone from disk can't be the one to keep, or the others would all go too
      const present = allFiles.filter(f => fs.existsSync(f.path));
      // Variants the user marked are pictures of their own: one of each stays
      if (present.length) winners = new Set(pictures(present).map(p => pickWinner(p, strategy)?.path));
    }

    for (const file of allFiles) {
      if (lockedSet.has(file.path)) {
        log.push({ file: file.path, action: 'skipped', reason: 'locked', ts: Date.now() });
        stats.skipped++;
        continue;
      }
      // US-071: deselect filters protect files from removal regardless of selection
      if (isDeselectFiltered(file.path, deselectFilters)) {
        log.push({ file: file.path, action: 'skipped', reason: 'deselect filter', ts: Date.now() });
        stats.skipped++;
        continue;
      }
      if (!fs.existsSync(file.path)) {
        log.push({ file: file.path, action: 'skipped', reason: 'not found on disk', ts: Date.now() });
        stats.skipped++;
        continue;
      }

      let isKeep;
      if (strategy === 'keep_in_place') {
        isKeep = true;
      } else if (BY_MARKS.includes(strategy)) {
        isKeep = (effectiveSelections[file.path] || 'keep') === 'keep';
      } else if (winners) {
        isKeep = winners.has(file.path);
      } else {
        isKeep = true;
      }

      try {
        if (isKeep) {
          if (keepTarget) {
            const dest = dryRun ? movedPath(file.path, keepTarget, reproduceStructure, taken) : moveFile(file.path, keepTarget, reproduceStructure);
            log.push({ file: file.path, action: 'move_keep', dest, ts: Date.now() });
            stats.moved++;
          } else {
            log.push({ file: file.path, action: 'kept', ts: Date.now() });
            stats.kept++;
          }
        } else {
          if (strategy === 'delete_permanent') {
            if (!dryRun) deleteFile(file.path);
            log.push({ file: file.path, action: 'delete', ts: Date.now() });
            stats.deleted++;
          } else if (removeTarget && strategy !== 'recycle_removed') {
            const dest = dryRun
              ? movedPath(file.path, removeTarget, reproduceStructure, taken)
              : moveFile(file.path, removeTarget, !!reproduceStructure);
            log.push({ file: file.path, action: 'move_remove', dest, ts: Date.now() });
            stats.moved++;
          } else {
            if (!dryRun) await recycleFile(file.path);
            log.push({ file: file.path, action: 'recycle', ts: Date.now() });
            stats.recycled++;
          }
        }
      } catch (e) {
        log.push({ file: file.path, action: 'error', reason: e.message, ts: Date.now() });
        stats.errors++;
      }
    }
  }

  if (!dryRun) {
    const gone = log.filter(l => ['move_remove', 'recycle', 'delete'].includes(l.action) || l.reason === 'not found on disk');
    passMarksOn(result, chosen, log);
    if (gone.length) markGone(resultFile, new Set(gone.map(l => l.file)));
  }
  return { stats, log, dryRun };
}

// Where the same picture was cleaned up and another file of it stays, that one goes on with
// what the user marked, or cleaning up would lose the mark
function passMarksOn(result, groups, log) {
  if (!Grouping.canRegroup(result)) return;
  const done = new Map(log.map(l => [l.file, l])), pairs = [];
  for (const g of groups) for (const files of pictures([{ ...g.source_info, path: g.source }, ...(g.matches || [])])) {
    const stays = files.filter(f => ['kept', 'move_keep'].includes(done.get(f.path)?.action));
    for (const f of files) {
      if (!['recycle', 'move_remove', 'delete'].includes(done.get(f.path)?.action) || stays.some(k => k.md5 === f.md5)) continue;
      const like = k => Grouping.likeness(result, f.path, k.path) ?? 0;
      const kept = [...stays].sort((x, y) => like(y) - like(x))[0];
      if (kept && f.md5 && kept.md5 && like(kept) >= Grouping.DEFAULT) pairs.push({ gone: { code: f.md5 }, kept: { code: kept.md5, path: done.get(kept.path).dest || kept.path } });
    }
  }
  if (pairs.length) relations.takeOver(configMgr.getDataDir(), pairs);
}

function parseMtime(s) {
  try { return s ? new Date(s).getTime() : 0; } catch { return 0; }
}

module.exports = { LOOK_ONLY, mayChangeFiles, executeActions, recycleFile, moveFile, deleteFile, undo, getUndoLog, getTrashStats, emptyTrash, getAppTrashDir };
