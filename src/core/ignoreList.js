'use strict';
/**
 * Groups the user set aside to look at later, and single pictures to ignore.
 *
 * An entry is { paths, codes, date }; one path means a single picture. The app works with the
 * paths. The codes stand for what is in the files and find them again when they were moved.
 */
const fs   = require('fs');
const path = require('path');
const { readJSON, writeJSON } = require('./safeFile');

const fileOf = dataDir => path.join(dataDir, 'ignore.json');

function load(dataDir) {
  return readJSON(fileOf(dataDir), []);
}

function save(dataDir, entries) {
  writeJSON(fileOf(dataDir), entries, 2);
}

const keyOf = paths => [...paths].sort().join('|');

/** Set groups aside, each { paths, codes }. One that is there already is not added again. */
function add(dataDir, groups) {
  const entries = load(dataDir), there = new Set(entries.map(e => keyOf(e.paths)));
  let added = 0;
  for (const { paths, codes } of groups) {
    if (!paths.length || there.has(keyOf(paths))) continue;
    there.add(keyOf(paths));
    entries.push({ paths, codes: paths.map((_, i) => codes?.[i] || null), date: new Date().toISOString().slice(0, 10) });
    added++;
  }
  save(dataDir, entries);
  return { added, total: entries.length };
}

function remove(dataDir, index) {
  const entries = load(dataDir);
  if (index < 0 || index >= entries.length) return entries;
  entries.splice(index, 1);
  save(dataDir, entries);
  return entries;
}

/** Take back what add() did: the entries with exactly these files. */
function restore(dataDir, lists) {
  const keys = new Set(lists.map(keyOf)), entries = load(dataDir).filter(e => !keys.has(keyOf(e.paths)));
  save(dataDir, entries);
  return entries;
}

function clear(dataDir) {
  save(dataDir, []);
}

// How many names at the end of two paths are the same: the file's, its folder's, and so on
function sharedEnd(a, b) {
  const x = a.split(/[\\/]/).reverse(), y = b.split(/[\\/]/).reverse();
  const n = x.findIndex((name, i) => name !== y[i]);
  return n < 0 ? x.length : n;
}

/**
 * The entries, with files that were moved or renamed found again by what is in them.
 * cache: { codeOf(path), pathsOf(code) }, from what scans learned.
 */
function current(dataDir, cache) {
  const entries = load(dataDir);
  let changed = false;
  for (const e of entries) {
    e.codes = e.paths.map((p, i) => {
      const code = e.codes?.[i] || cache.codeOf(p) || null;
      if (code !== (e.codes?.[i] || null)) changed = true;
      return code;
    });
    e.paths.forEach((p, i) => {
      // A drive that isn't connected is no reason to look elsewhere
      if (!e.codes[i] || fs.existsSync(p) || !fs.existsSync(path.parse(p).root || '.')) return;
      // Two copies set aside together are two files, so a place is only given away once
      const found = cache.pathsOf(e.codes[i]).filter(q => !e.paths.includes(q) && fs.existsSync(q));
      if (!found.length) return;
      changed = true;
      e.paths[i] = found.sort((x, y) => sharedEnd(y, p) - sharedEnd(x, p))[0];
    });
  }
  if (changed) save(dataDir, entries);
  return entries;
}

module.exports = { load, add, remove, restore, clear, current };
