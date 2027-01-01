'use strict';
/**
 * Deleted scans, kept so they can be brought back: one folder each in "deleted" inside the scans folder.
 * Every step leaves the scan whole in at least one place, so a crash halfway loses nothing.
 */
const fs   = require('fs');
const path = require('path');
const { writeSafely, writeJSON, readJSON } = require('./safeFile');
const { loadResult, readViews, writeView, choicesPath } = require('./results');
const { getCheckpointDir } = require('./checkpoint');

const FOLDER = 'deleted';
const dirOf = (scansDir, key) => path.join(scansDir, FOLDER, path.basename(key));
const copy = (from, to) => { if (fs.existsSync(from)) writeSafely(to, fs.readFileSync(from)); };
// The files of an unfinished scan; the one that makes it known goes last when it is put back
const PROGRESS = ['.files.json', '.steps', '.json'];
const progressOf = (dataDir, id, end) => path.join(getCheckpointDir(dataDir), path.basename(id) + end);

/** Returns the key to bring it back by. */
function removeResult(scansDir, dataDir, name) {
  const file = path.join(scansDir, path.basename(name)), key = path.basename(name), dir = dirOf(scansDir, key);
  if (!fs.existsSync(file)) throw new Error('This scan is not there any more');
  const result = loadResult(file);
  fs.rmSync(dir, { recursive: true, force: true });
  copy(choicesPath(dataDir, key), path.join(dir, 'choices.json'));
  writeJSON(path.join(dir, 'meta.json'), {
    deletedAt: Date.now(), file: key, view: readViews(scansDir)[key], scannedAt: result.scannedAt, groups: result.groupCount ?? result.groups.length,
    folders: (result.scanConfig?.folders || []).filter(f => f?.active !== false).map(f => f?.path || f)
  });
  fs.renameSync(file, path.join(dir, key));
  fs.rmSync(choicesPath(dataDir, key), { force: true });
  writeView(file, null);
  return key;
}

/** Keep a copy of an unfinished scan. The caller then dismisses it, which removes the originals. */
function keepScan(scansDir, dataDir, scan) {
  const key = 'scan-' + path.basename(scan.id), dir = dirOf(scansDir, key), interim = scan.interimFile && path.basename(scan.interimFile);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const end of PROGRESS) copy(progressOf(dataDir, scan.id, end), path.join(dir, 'progress' + end));
  if (interim) { copy(path.join(scansDir, interim), path.join(dir, interim)); copy(choicesPath(dataDir, interim), path.join(dir, 'choices.json')); }
  writeJSON(path.join(dir, 'meta.json'), { deletedAt: Date.now(), scan: scan.id, interim, view: interim ? readViews(scansDir)[interim] : undefined, scannedAt: new Date(scan.startedAt).toISOString(), groups: scan.found, folders: scan.folders });
  return key;
}

const metaOf = dir => readJSON(path.join(dir, 'meta.json'), null);
// A deletion that broke off halfway left the original in place: that one counts, not this
const complete = (dataDir, dir, meta) => !!meta && (meta.scan ? !fs.existsSync(progressOf(dataDir, meta.scan, '.json')) : fs.existsSync(path.join(dir, meta.file)));

function list(scansDir, dataDir) {
  const root = path.join(scansDir, FOLDER);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).map(key => ({ key, dir: path.join(root, key) })).map(x => ({ ...x, meta: metaOf(x.dir) }))
    .filter(x => complete(dataDir, x.dir, x.meta))
    .map(({ key, meta }) => ({ key, deletedAt: meta.deletedAt, scannedAt: meta.scannedAt, folders: meta.folders, groups: meta.groups, unfinished: !!meta.scan }))
    .sort((a, b) => b.deletedAt - a.deletedAt);
}

/** Put a deleted scan back as it was. Returns { scan } for an unfinished one, which the scan manager then lists again. */
function restore(scansDir, dataDir, key) {
  const dir = dirOf(scansDir, key), meta = metaOf(dir);
  if (!complete(dataDir, dir, meta)) throw new Error('This scan cannot be brought back any more');
  const name = meta.scan ? meta.interim : meta.file, file = name && path.join(scansDir, name);
  if (file && !meta.scan && fs.existsSync(file)) throw new Error('A scan with the same name is there already');
  if (file) {
    copy(path.join(dir, 'choices.json'), choicesPath(dataDir, name));
    if (meta.view) writeView(file, meta.view);
  }
  if (meta.scan) {
    if (file) copy(path.join(dir, name), file);
    for (const end of PROGRESS) copy(path.join(dir, 'progress' + end), progressOf(dataDir, meta.scan, end));
  } else fs.renameSync(path.join(dir, name), file);
  fs.rmSync(dir, { recursive: true, force: true });
  return { scan: meta.scan };
}

/** Delete permanently: all of them, or those deleted longer ago than `age` milliseconds. */
function purge(scansDir, age = 0) {
  const root = path.join(scansDir, FOLDER);
  if (!fs.existsSync(root)) return;
  for (const key of fs.readdirSync(root)) {
    const dir = path.join(root, key);
    if (!age || Date.now() - (metaOf(dir)?.deletedAt ?? fs.statSync(dir).mtimeMs) > age) fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { FOLDER, removeResult, keepScan, list, restore, purge };
