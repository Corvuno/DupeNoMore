'use strict';
/**
 * What is left of every saved result: which files are still on the disk and how many groups are still to do.
 * It only tells. No result is changed by it.
 */
const fs   = require('fs');
const path = require('path');
const Grouping = require('../../ui/js/grouping');
const { getResultFiles, loadResult, readViews, everyFile, loadChoices, choicesPath } = require('./results');
const { isGone } = require('./disk');

const known = new Map();     // per result: what was read of it, so it is read again only when something changed
const stamp = file => { try { const s = fs.statSync(file); return s.mtimeMs + ':' + s.size; } catch { return ''; } };
const breathe = () => new Promise(setImmediate);

/** The files the user marked: by hand or with a rule they used. Identical files are settled by the app itself. */
function selected({ marks = {}, own = [], ruled = {} }) {
  const yours = new Set(own);
  return Object.keys(marks).filter(p => yours.has(p) || (ruled[p] && !ruled[p].startsWith('same'))).length;
}

/** total: every group found. left: still to do, with two or more files on the disk. gone: paths that are not there. */
function count(result, chosen, ignored, gone) {
  const files = everyFile(result), was = files.map(f => f.out), groups = () => Grouping.groupsAt(result, result.level);
  const pathsOf = g => [g.source, ...g.matches.map(m => m.path)];
  files.forEach(f => { delete f.out; });
  const total = groups().length;
  const alone = new Set(ignored.filter(e => e.paths.length === 1).map(e => e.paths[0]));
  files.forEach((f, i) => { if (was[i] || gone.has(f.path) || alone.has(f.path)) f.out = true; });
  const skipped = new Set(chosen.skipped);      // versions before 2.8 left groups out this way
  const left = Grouping.toDo(groups(), pathsOf, { aside: ignored.filter(e => e.paths.length > 1).map(e => e.paths), out: chosen.out, done: chosen.done })
    .filter(g => { const ps = pathsOf(g); return ps.length > 1 && !ps.some(p => skipped.has(p)); }).length;
  return { total: Math.max(total, left), left };
}

/**
 * ignored: the entries of the ignore list. Returns by file name:
 * { files, missing, away (drives not connected), selected, total, left }
 */
async function check(scansDir, dataDir, ignored = []) {
  const views = readViews(scansDir), seen = new Map(), drives = new Map(), out = {};
  const there = root => drives.has(root) ? drives.get(root) : drives.set(root, fs.existsSync(root)).get(root);
  const shared = stamp(path.join(dataDir, 'relations.json')) + JSON.stringify(ignored.map(e => e.paths));
  for (const r of getResultFiles(scansDir)) {
    await breathe();        // the app goes on answering in between
    try {
      let read = null;
      const load = () => read || (read = { result: loadResult(r.path), chosen: loadChoices(dataDir, r.filename) });
      const view = views[r.filename] || {}, key = [stamp(r.path), stamp(choicesPath(dataDir, r.filename)), JSON.stringify([view.level, view.checks]), shared].join('|');
      let was = known.get(r.path);
      if (was?.key !== key) {
        const { result, chosen } = load();
        was = { key, paths: [...new Set(everyFile(result).filter(f => !f.out).map(f => f.path))], selected: selected(chosen) };
        known.set(r.path, was);
      }
      // Each path is looked up once, however many results hold it
      const ask = was.paths.filter(p => !seen.has(p));
      for (let i = 0; i < ask.length; i += 64) await Promise.all(ask.slice(i, i + 64).map(async p => { seen.set(p, await isGone(p)); }));
      const missing = was.paths.filter(p => seen.get(p));
      // Nothing on a drive that isn't connected counts as gone
      const away = [...new Set([...r.folders, ...missing].map(p => path.parse(p).root).filter(root => root && !there(root)))];
      const gone = new Set(missing.filter(p => !away.includes(path.parse(p).root))), sig = [...gone].join('\n');
      if (was.sig !== sig) { const { result, chosen } = load(); Object.assign(was, { sig, ...count(result, chosen, ignored, gone) }); }
      out[r.filename] = { files: was.paths.length, missing: gone.size, away, selected: was.selected, total: was.total, left: was.left };
    } catch (e) { console.warn(`[scans] ${r.filename} could not be checked: ${e.message}`); }
  }
  // Results so far have no numbers here, but it is known when they were opened
  for (const [name, view] of Object.entries(views)) if (name.startsWith('interim_') && view.opened) out[name] = { opened: view.opened };
  return out;
}

module.exports = { check };
