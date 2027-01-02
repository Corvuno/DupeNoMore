'use strict';
const express = require('express');
const path    = require('path');
const fs      = require('fs');
const { exec } = require('child_process');
const archiver = require('archiver');

const configMgr  = require('../core/config');

// ── Path safety: only serve files inside the scan folders, the folders of saved scans (a folder
// can be off the list while its results are still there) and the app's trash. Prevents reading
// arbitrary disk paths via the file endpoints, even though those are GET requests. ─────────────
let _roots = { until: 0, list: [] };
function allowedRoots() {
  if (Date.now() > _roots.until) {
    const cfg = configMgr.load();
    const list = [...(cfg.folders || []).map(f => f.path), ...getResultFiles(configMgr.getScansDir(cfg)).flatMap(r => r.folders), ...scanManager.getAll().flatMap(s => s.folders), trashDir()];
    _roots = { until: Date.now() + 2000, list: [...new Set(list.filter(Boolean).map(p => path.resolve(p)))] };
  }
  return _roots.list;
}
function isPathAllowed(filePath) {
  if (!filePath) return false;
  const resolved = path.resolve(filePath);
  return allowedRoots().some(root => {
    const rel = path.relative(root, resolved);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}
const scanManager= require('../core/scanManager');
const { getResultFiles, loadResult, saveView, saveQuality, deleteResult, findMissing, dropMissing, saveChoicesOf, loadChoices, deleteChoices, markOpened } = require('../core/results');
const deleted = require('../core/deleted');
const playing = require('../core/playing');
const { check } = require('../core/scanCheck');
const { LOOK_ONLY, run, undoRun, listRuns, runsAsText, rename, listTrash, emptyTrash, trashDir } = require('../core/actions');
const { look } = require('../core/folderLook');
const { leftOut, stop: stopLooking } = require('../core/leftOut');
const hashCache  = require('../core/hashCache');
const ignoreList = require('../core/ignoreList');
const relations  = require('../core/relations');
const Grouping   = require('../../ui/js/grouping');
const Relations  = require('../../ui/js/relations');
const { findFfmpeg } = require('../core/ffmpeg');
const { isVideoFile } = require('../core/fileTypes');
const { Readers } = require('../core/readers');
const { Matcher }    = require('../core/matcher');

const router = express.Router();

// ─── Health ──────────────────────────────────────────────────────────────────
// ─── US-083/035: Version and integrity check ──────────────────────────────────
router.get('/version', (req, res) => {
  const fs2  = require('fs');
  const pkg  = JSON.parse(fs2.readFileSync(path.join(__dirname,'../../package.json'), 'utf8'));
  const coreFiles = [
    'src/core/config.js','src/core/matcher.js','src/core/readers.js','src/core/readWorker.js','src/core/matchWorker.js',
    'src/core/collector.js','src/core/actions.js','src/core/scanManager.js'
  ];
  const missing = coreFiles.filter(f => !fs2.existsSync(path.join(__dirname,'../../',f)));
  res.json({
    version:  pkg.version,
    ok:       missing.length === 0,
    missing,
    nodeVersion: process.version,
    platform:   process.platform
  });
});

router.get('/health', (req, res) => {
  const ffmpegAvailable = !!findFfmpeg();
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8'));
  res.json({ ok: true, version: pkg.version, ts: Date.now(), ffmpegAvailable, lookOnly: LOOK_ONLY });
});

// ─── Config ──────────────────────────────────────────────────────────────────
router.get('/config', (req, res) => {
  res.json(configMgr.load());
});

// Partial save: only the sections present in the body are written. The setup page
// has folders and scan settings side by side, each holding its own copy of the
// config; saving the whole object from one panel put back the other panel's stale
// values (turning a folder off, then changing a scan setting, turned it back on).
router.patch('/config', (req, res) => {
  try {
    const cfg = req.body;
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg))
      return res.status(400).json({ error: 'Invalid config: expected JSON object' });
    if ('folders' in cfg && !Array.isArray(cfg.folders))
      return res.status(400).json({ error: 'Invalid config: folders must be array' });
    if (cfg.settings) cfg.settings = { ...configMgr.load().settings, ...cfg.settings };
    configMgr.save(cfg);
    _roots.until = 0;
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// What a folder holds under the given file rules, for the New scan page
router.post('/folders/look', async (req, res) => {
  const { path: dir, recursive, filters } = req.body || {};
  if (!dir) return res.status(400).json({ error: 'path required' });
  await hashCache.ensureInit();
  res.json(await look(dir, recursive !== false, filters || {}));
});

// Folders outside the scan that seem to hold copies, by file name. A newer question ends an older one
router.post('/folders/left-out', async (req, res) => {
  const { folders, known, filters } = req.body || {}, isPath = p => typeof p === 'string' && path.isAbsolute(p);
  if (!Array.isArray(folders)) return res.status(400).json({ error: 'folders required' });
  const never = [trashDir(), configMgr.getDataDir()];
  try { res.json(await leftOut(folders.filter(f => isPath(f?.path)), (known || []).filter(isPath), filters || {}, { never }) || { replaced: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// How much the app keeps, and where
router.get('/storage', async (req, res) => {
  await hashCache.ensureInit();
  const cfg = configMgr.load(), dir = configMgr.getScansDir(cfg), list = getResultFiles(dir);
  const cache = hashCache.stats(), trash = listTrash();
  res.json({
    scans: { path: dir, count: list.length, bytes: list.reduce((n, f) => { try { return n + fs.statSync(f.path).size; } catch { return n; } }, 0) },
    cache: { path: path.dirname(hashCache.timelinesDir()), ...cache },
    trash: { path: trashDir(), count: trash.length, bytes: trash.reduce((n, f) => n + f.size, 0) }
  });
});

// Keep the scan results or the scan cache in another folder. What is there moves along.
router.post('/storage', async (req, res) => {
  const { what, path: dir } = req.body || {};
  try {
    if (!['scans', 'cache'].includes(what) || !dir || !path.isAbsolute(dir)) throw new Error('Give a whole path, such as D:\\DupeNoMore');
    if (scanManager.getAll().some(s => ['running', 'paused'].includes(s.status))) throw new Error('Stop the scan first');
    if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) throw new Error('That is a file, not a folder');
    fs.mkdirSync(dir, { recursive: true });
    const cfg = configMgr.load(), save = key => configMgr.saveApp({ ...cfg.settings, [key]: dir });
    if (what === 'cache') {
      await hashCache.ensureInit();
      if (path.resolve(dir) !== path.resolve(path.dirname(hashCache.timelinesDir()))) await hashCache.moveTo(dir, () => save('cacheDir'));
    } else {
      const from = configMgr.getScansDir(cfg);
      fs.mkdirSync(from, { recursive: true });
      if (path.resolve(dir) !== path.resolve(from)) {
        const names = fs.readdirSync(from).filter(f => /^((duplicates|imported|interim|filescan)_.*|views)\.json$/.test(f));
        for (const f of names) fs.copyFileSync(path.join(from, f), path.join(dir, f));
        const kept = path.join(from, deleted.FOLDER);
        if (fs.existsSync(kept)) fs.cpSync(kept, path.join(dir, deleted.FOLDER), { recursive: true });
        save('scansDir');
        fs.rmSync(kept, { recursive: true, force: true });
        for (const f of names) fs.rmSync(path.join(from, f), { force: true });
      }
    }
    _roots.until = 0;
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

router.post('/config', (req, res) => {
  try {
    const cfg = req.body;
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
      return res.status(400).json({ error: 'Invalid config: expected JSON object' });
    }
    if (!Array.isArray(cfg.folders)) {
      return res.status(400).json({ error: 'Invalid config: folders must be array' });
    }
    configMgr.save(cfg);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Folder picker (PowerShell — no compilation required) ───────────────────
router.get('/pick-folder', (req, res) => {
  if (process.platform !== 'win32') {
    return res.json({ path: null, unsupported: true });
  }
  // Use PowerShell FolderBrowserDialog — works on every Windows, no compilation
  const ps = [
    'Add-Type -AssemblyName System.Windows.Forms;',
    '$f = New-Object System.Windows.Forms.FolderBrowserDialog;',
    '$f.Description = "Select folder to scan";',
    '$f.RootFolder = [System.Environment+SpecialFolder]::MyComputer;',
    '$f.ShowNewFolderButton = $true;',
    '$result = $f.ShowDialog();',
    'if ($result -eq [System.Windows.Forms.DialogResult]::OK) {',
    '  Write-Output $f.SelectedPath',
    '}'
  ].join(' ');

  exec(
    'powershell -NoProfile -STA -Command "' + ps + '"',
    { timeout: 120000 },
    (err, stdout, stderr) => {
      const picked = stdout.trim();
      if (err || !picked) {
        res.json({ path: null });
      } else {
        res.json({ path: picked });
      }
    }
  );
});

// ─── Scans ───────────────────────────────────────────────────────────────────
router.post('/scans/start', async (req, res) => {
  stopLooking();      // the disk is for the scan now
  try {
    const config = configMgr.load(); // always fresh from disk
    const started = await scanManager.add(config, null, !!req.body?.now);     // waits its turn while another scan is going on
    if (config.filters.readAgain) configMgr.saveFilters({ ...config.filters, readAgain: false });
    res.json(started);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.get('/scans', (req, res) => {
  res.json(scanManager.getAll());
});

// The scans that wait for their turn
router.get('/queue', (req, res) => { res.json(scanManager.queue()); });
router.post('/queue/start', (req, res) => { scanManager.startQueue(); res.json({ ok: true }); });
router.post('/queue/:id/now', (req, res) => {
  try { scanManager.startNow(req.params.id); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/scans/background', (req, res) => { scanManager.setBackground(!!req.body?.on); res.json({ ok: true }); });
router.post('/queue/order', (req, res) => {
  const { ids } = req.body || {};
  if (!Array.isArray(ids)) return res.status(400).json({ error: 'ids required' });
  scanManager.order(ids); res.json({ ok: true });
});
router.delete('/queue/:id', (req, res) => { scanManager.unqueue(req.params.id); res.json({ ok: true }); });

router.get('/scans/:id', (req, res) => {
  const s = scanManager.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Scan not found' });
  res.json(s);
});

router.post('/scans/:id/pause',  (req, res) => { scanManager.pause(req.params.id);   res.json({ ok: true }); });
router.post('/scans/:id/resume', (req, res) => { scanManager.resume(req.params.id);  res.json({ ok: true }); });
router.post('/scans/:id/abort',  (req, res) => { scanManager.abort(req.params.id);   res.json({ ok: true, saved: !!scanManager.get(req.params.id)?.interimFile }); });
// Save what is found so far. Gives the name of that result.
router.post('/scans/:id/so-far', (req, res) => {
  try { const filename = scanManager.soFar(req.params.id); filename ? res.json({ filename }) : res.status(404).json({ error: 'Nothing found yet' }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.delete('/scans/:id',      (req, res) => { scanManager.dismiss(req.params.id); res.json({ ok: true }); });

// ─── Thumbnail ───────────────────────────────────────────────────────────────
// Thumbnail cache in memory (path → jpeg buffer) — avoids re-extracting on every page load
const _thumbCache = new Map();
const MAX_THUMB_BYTES = 200 * 1024 * 1024;
let _thumbBytes = 0;
// Always the whole picture. small: in rows and lists, wall: on the results page, full: to compare
const SIZES = { small: [260, 72], wall: [900, 80], full: [1800, 90] };
// What a browser can show as it is, for looking at every pixel
const SHOWN_AS_IS = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp', '.gif': 'gif', '.avif': 'avif', '.bmp': 'bmp' };

const thumbs = new Readers(4);

router.get('/thumbnail', async (req, res) => {
  const filePath = req.query.path;
  if (!isPathAllowed(filePath)) return res.status(403).end();
  if (!filePath) return res.status(400).end();
  if (!fs.existsSync(filePath)) return res.status(404).end();

  // Zoomed-in and small pictures of one file are different pictures
  const size = SIZES[req.query.size] ? req.query.size : 'small', real = req.query.size === 'real', [edge, quality] = SIZES[size], second = Math.max(0, Number(req.query.at) || 0);      // at: a moment in a video
  const mime = SHOWN_AS_IS[path.extname(filePath).toLowerCase()];
  if (real && mime) return res.sendFile(path.resolve(filePath), { dotfiles: 'allow', headers: { 'Content-Type': 'image/' + mime } });
  const key = [real ? 'real' : size, second, req.query.v || '', filePath].join(':');
  if (_thumbCache.has(key)) {
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(_thumbCache.get(key));
  }

  try {
    const buf = await thumbs.run('thumb', { file: filePath, video: isVideoFile(path.extname(filePath)), at: second, edge: real ? 0 : edge, quality: real ? 95 : quality, ffmpeg: findFfmpeg() }, 60000);
    if (!buf) return res.status(204).end();

    // Cache it
    if (buf.length < 2 * 1024 * 1024) { _thumbCache.set(key, buf); _thumbBytes += buf.length; }
    for (const [first, old] of _thumbCache) { if (_thumbBytes <= MAX_THUMB_BYTES) break; _thumbCache.delete(first); _thumbBytes -= old.length; }

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch (e) {
    console.error('[thumbnail] Error for', filePath, ':', e.message);
    res.status(204).end();
  }
});

// ─── Results ─────────────────────────────────────────────────────────────────
router.get('/results', (req, res) => {
  const cfg = configMgr.load();
  res.json(getResultFiles(configMgr.getScansDir(cfg)));
});

const nameNow = name => scanManager.nameNow(path.basename(name));
function resultPath(filename, cfg) {
  return path.join(configMgr.getScansDir(cfg), nameNow(filename));
}

router.get('/results/:filename', (req, res) => {
  const cfg = configMgr.load();
  try {
    const { groups, ...data } = loadResult(resultPath(req.params.filename, cfg));
    try { markOpened(resultPath(req.params.filename, cfg)); } catch {}       // when it was opened is no reason not to open it
    // The page makes the groups itself, but those of a file scan or an older version it can't
    res.json({ ...data, ...(Grouping.canRegroup(data) ? {} : { groups }), filename: nameNow(req.params.filename), chosen: loadChoices(configMgr.getDataDir(), nameNow(req.params.filename)) });
  } catch (e) { res.status(404).json({ error: e.message }); }
});

router.delete('/results/:filename', (req, res) => {
  const cfg = configMgr.load();
  try { deleteResult(resultPath(req.params.filename, cfg)); deleteChoices(configMgr.getDataDir(), nameNow(req.params.filename)); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── Managing scans ──────────────────────────────────────────────────────────
// What of every result is still on the disk and still to do. It only tells, and changes no result
router.get('/scan-check', async (req, res) => {
  try {
    await hashCache.ensureInit();
    const dataDir = configMgr.getDataDir();
    res.json(await check(configMgr.getScansDir(configMgr.load()), dataDir, ignoreList.current(dataDir, hashCache)));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const bothDirs = () => [configMgr.getScansDir(configMgr.load()), configMgr.getDataDir()];
router.get('/deleted', (req, res) => res.json(deleted.list(...bothDirs())));
// files: results, ids: unfinished scans. Answers with what can be brought back
router.post('/deleted', (req, res) => {
  const { files = [], ids = [] } = req.body || {}, keys = [];
  let failed = null;
  const one = work => { try { keys.push(work()); } catch (e) { failed = e.message; } };
  for (const name of files) one(() => deleted.removeResult(...bothDirs(), nameNow(name)));
  for (const id of ids) one(() => {
    const scan = scanManager.get(id);
    if (!scan?.canContinue) throw new Error('Only a finished or unfinished scan can be deleted');
    const key = deleted.keepScan(...bothDirs(), scan);
    scanManager.dismiss(id);
    return key;
  });
  _roots.until = 0;
  res.json({ keys, failed });
});
router.post('/deleted/restore', (req, res) => {
  const scans = [];
  let failed = null;
  for (const key of req.body?.keys || []) try { const { scan } = deleted.restore(...bothDirs(), key); if (scan) scans.push(scanManager.recall(scan)); } catch (e) { failed = e.message; }
  _roots.until = 0;
  res.json({ scans: scans.filter(Boolean), failed });
});
router.delete('/deleted', (req, res) => {
  try { deleted.purge(configMgr.getScansDir(configMgr.load())); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Which files of a result are gone from the disk
router.get('/results/:filename/missing', async (req, res) => {
  try { res.json(await findMissing(resultPath(req.params.filename, configMgr.load()))); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
// The same, and leave them out from now on
router.post('/results/:filename/missing', async (req, res) => {
  try { res.json({ gone: await dropMissing(resultPath(req.params.filename, configMgr.load())) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// Measure pictures of a result that the scan didn't, for Auto-select best
router.post('/results/:filename/quality', async (req, res) => {
  const file = resultPath(req.params.filename, configMgr.load()), wanted = new Set(req.body?.paths);
  let matcher;
  try {
    const files = JSON.parse(fs.readFileSync(file, 'utf8')).files.filter(f => wanted.has(f.path));
    await hashCache.ensureInit();
    matcher = new Matcher();
    const found = await matcher.measure(files, hashCache), quality = new Map(files.map(f => [f.path, found.get(f.md5) || null]));
    saveQuality(file, quality);
    res.json(Object.fromEntries(quality));
  } catch (e) { res.status(400).json({ error: e.message }); }
  finally { matcher?.close(); }
});

// Where the sliders were left for this result
router.post('/results/:filename/view', (req, res) => {
  const cfg = configMgr.load();
  if (typeof req.body?.level !== 'number') return res.status(400).json({ error: 'level required' });
  if (!fs.existsSync(resultPath(req.params.filename, cfg))) return res.status(410).json({ error: 'This scan was deleted' });
  try { res.json(saveView(resultPath(req.params.filename, cfg), req.body)); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

router.post('/results/:filename/choices', express.json({ limit: '200mb' }), (req, res) => {
  try {
    // A window that still shows a deleted scan must not bring half of it back
    if (!fs.existsSync(resultPath(req.params.filename, configMgr.load()))) return res.status(410).json({ error: 'This scan was deleted' });
    const rev = saveChoicesOf(configMgr.getDataDir(), nameNow(req.params.filename), req.body);
    if (rev === null) return res.status(409).json({ error: 'This scan was changed in another window' });
    res.json({ rev });
  }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// ─── Export ──────────────────────────────────────────────────────────────────
router.get('/results/:filename/export/:format', (req, res) => {
  const cfg = configMgr.load();
  try {
    const result = loadResult(resultPath(req.params.filename, cfg));
    const fmt = req.params.format;

    if (fmt === 'json') {
      res.setHeader('Content-Disposition', `attachment; filename="${req.params.filename}"`);
      return res.json(result);
    }
    if (fmt === 'csv') {
      const rows = [['Group','File','Role','Confidence','Size','Width','Height','MP','FileDate','EXIFDate']];
      result.groups.forEach((g, i) => {
        const si = g.source_info || {};
        rows.push([i+1,g.source,'source',g.confidenceLabel,si.size_fmt||'',si.width||'',si.height||'',si.megapixels||'',si.mtime_fmt||'',si.exif_date||'']);
        (g.matches||[]).forEach(m => rows.push([i+1,m.path,'match',m.md5_match?'certain(md5)':g.confidenceLabel,m.size_fmt||'',m.width||'',m.height||'',m.megapixels||'',m.mtime_fmt||'',m.exif_date||'']));
      });
      res.setHeader('Content-Disposition', `attachment; filename="${req.params.filename.replace('.json','.csv')}"`);
      res.setHeader('Content-Type', 'text/csv');
      return res.send(rows.map(r => r.map(v => `"${String(v||'').replace(/"/g,'""')}"`).join(',')).join('\n'));
    }
    if (fmt === 'txt') {
      const lines = [`DupeNoMore Export — ${result.scannedAt}`, `Groups: ${result.groupCount}`, ''];
      result.groups.forEach((g, i) => {
        lines.push(`--- Group ${i+1} [${g.confidenceLabel}] ---`);
        lines.push(`  KEEP: ${g.source}`);
        (g.matches||[]).forEach(m => lines.push(m.clip ? `  CLIP: ${m.path} (from ${m.clip.start}s, ${m.clip.seconds}s long)` : `  DUPE: ${m.path}`));
        lines.push('');
      });
      res.setHeader('Content-Disposition', `attachment; filename="${req.params.filename.replace('.json','.txt')}"`);
      res.setHeader('Content-Type', 'text/plain');
      return res.send(lines.join('\n'));
    }
    if (fmt === 'zip') {
      res.setHeader('Content-Disposition', `attachment; filename="${req.params.filename.replace('.json','.zip')}"`);
      res.setHeader('Content-Type', 'application/zip');
      const archive = archiver('zip');
      archive.pipe(res);
      archive.append(JSON.stringify(result, null, 2), { name: req.params.filename });
      return archive.finalize();
    }
    if (fmt === 'html') {
      const scannedAt = new Date(result.scannedAt).toLocaleString('en-GB');
      const rows = result.groups.flatMap((g, i) => {
        const si = g.source_info || {};
        const matchBadge = g.matches?.some(m=>m.md5_match) ? '<span style="background:#22c55e;color:#fff;padding:1px 5px;border-radius:3px;font-size:11px">MD5✓</span>' : '';
        return [
          `<tr style="background:#1e293b"><td colspan="6" style="padding:6px 10px;color:#94a3b8;font-size:12px">
            Group ${i+1} &nbsp;·&nbsp; <b style="color:#${g.confidenceLabel==='certain'?'22c55e':g.confidenceLabel==='probable'?'f59e0b':g.confidenceLabel==='clip'?'4fa3e8':'ef4444'}">${g.confidenceLabel}</b>
            &nbsp;·&nbsp; ${(g.matches||[]).length+1} files &nbsp;${matchBadge}</td></tr>`,
          `<tr class="src"><td>★</td><td title="${g.source}">${g.source.split(/[\/]/).pop()}</td><td>${g.source.split(/[\/]/).slice(0,-1).join('/')}</td><td>${si.size_fmt||''}</td><td>${(si.width&&si.height)?si.width+'×'+si.height:''}</td><td>${si.mtime_fmt||''}</td></tr>`,
          ...(g.matches||[]).map(m => `<tr><td></td><td title="${m.path}">${m.path.split(/[\/]/).pop()}</td><td>${m.path.split(/[\/]/).slice(0,-1).join('/')}</td><td>${m.size_fmt||''}</td><td>${(m.width&&m.height)?m.width+'×'+m.height:''}</td><td>${m.mtime_fmt||''}</td></tr>`)
        ];
      }).join('');
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>DupeNoMore Report</title>
        <style>body{font-family:system-ui;background:#0f172a;color:#e2e8f0;margin:0;padding:20px}
        h1{color:#a78bfa;margin-bottom:4px}p{color:#94a3b8;margin-bottom:16px}
        table{width:100%;border-collapse:collapse;font-size:13px}
        th{background:#1e293b;color:#94a3b8;padding:8px 10px;text-align:left;border-bottom:1px solid #334155}
        td{padding:5px 10px;border-bottom:1px solid #1e293b;word-break:break-all}
        tr.src td{color:#a78bfa}</style></head><body>
        <h1>DupeNoMore Report</h1>
        <p>Scanned: ${scannedAt} &nbsp;·&nbsp; ${result.groupCount} groups found</p>
        <table><thead><tr><th>Role</th><th>Filename</th><th>Folder</th><th>Size</th><th>Resolution</th><th>Date</th></tr></thead>
        <tbody>${rows}</tbody></table></body></html>`;
      res.setHeader('Content-Disposition', `attachment; filename="${req.params.filename.replace('.json','.html')}"`);
      res.setHeader('Content-Type', 'text/html');
      return res.send(html);
    }
    res.status(400).json({ error: 'Unknown format' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── Runs ────────────────────────────────────────────────────────────────────
router.post('/results/:filename/run', express.json({ limit: '200mb' }), async (req, res) => {
  try {
    if (!Array.isArray(req.body?.groups)) throw new Error('Nothing to run on');
    res.json(await run(resultPath(req.params.filename, configMgr.load()), req.body));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

const isOpen = open => name => !!open && nameNow(name) === nameNow(open);
router.get('/runs', (req, res) => res.json(listRuns(isOpen(req.query.open))));
router.get('/runs/text', (req, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename="dupenomore-runs.txt"');
  res.type('text/plain').send(runsAsText());
});
router.post('/runs/:id/undo', async (req, res) => {
  const cfg = configMgr.load();
  try { 
    const r = await undoRun(req.params.id, name => { const file = resultPath(name, cfg); return fs.existsSync(file) ? file : null; });
    res.json({ ...r, open: !!r.result && isOpen(req.body?.open)(r.result) });
  }
  catch (e) { res.status(400).json({ error: e.message }); }
});

router.post('/rename', (req, res) => {
  const { result, list } = req.body || {};
  if (!Array.isArray(list) || !list.every(f => f?.path && f?.name)) return res.status(400).json({ error: 'list of path and name required' });
  try { res.json(rename(result ? resultPath(result, configMgr.load()) : null, list)); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// ─── App trash ───────────────────────────────────────────────────────────────
router.get('/trash', (req, res) => res.json(listTrash()));
router.delete('/trash', (req, res) => {
  try { res.json(emptyTrash()); } catch (e) { res.status(403).json({ error: e.message }); }
});

// ─── Cache & system ───────────────────────────────────────────────────────────
router.delete('/cache', async (req, res) => {
  try {
    await hashCache.clear();
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Checkpoints (US-042, US-046, US-047) ────────────────────────────────────
router.get('/checkpoints', (req, res) => {
  const { listCheckpoints } = require('../core/checkpoint');
  res.json(listCheckpoints(configMgr.getDataDir()));
});

router.post('/scans/resume/:checkpointId', async (req, res) => {
  try {
    const { loadCheckpoint } = require('../core/checkpoint');
    const cp = loadCheckpoint(configMgr.getDataDir(), req.params.checkpointId);
    if (!cp) return res.status(404).json({ error: 'Checkpoint not found' });
    const config = cp.config || configMgr.load();
    res.json(await scanManager.add(config, req.params.checkpointId));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.delete('/checkpoints/:checkpointId', (req, res) => {
  scanManager.dismiss(req.params.checkpointId);
  res.json({ ok: true });
});

router.post('/restart', (req, res) => {
  res.json({ ok: true, message: 'Restarting…' });
  // Exit after response is sent — launch.js starts it again, with a waiting update
  setTimeout(() => { console.log('\n  Restarting…\n'); process.exit(0); }, 1000);
});

// ─── Set aside and ignored ───────────────────────────────────────────────────
router.get('/ignore', async (req, res) => {
  await hashCache.ensureInit();
  res.json(ignoreList.current(configMgr.getDataDir(), hashCache));
});

router.post('/ignore', (req, res) => {
  const groups = req.body.groups;
  if (!Array.isArray(groups) || !groups.every(g => Array.isArray(g?.paths))) return res.status(400).json({ error: 'Provide groups, each with its paths' });
  res.json({ ok: true, ...ignoreList.add(configMgr.getDataDir(), groups) });
});

router.post('/ignore/restore', (req, res) => {
  const groups = req.body.groups;
  if (!Array.isArray(groups) || !groups.every(g => Array.isArray(g?.paths))) return res.status(400).json({ error: 'Provide groups, each with its paths' });
  res.json({ ok: true, total: ignoreList.restore(configMgr.getDataDir(), groups.map(g => g.paths)).length });
});

router.delete('/ignore', (req, res) => {
  ignoreList.clear(configMgr.getDataDir());
  res.json({ ok: true });
});

router.delete('/ignore/:index', (req, res) => {
  const entries = ignoreList.remove(configMgr.getDataDir(), parseInt(req.params.index));
  res.json({ ok: true, total: entries.length });
});

// ─── What pictures are to each other ─────────────────────────────────────────
// Answers with what is known about the files of the result on screen, so it can regroup
function knownIn(known, result) {
  const file = result && resultPath(result, configMgr.load());
  return file && fs.existsSync(file) ? relations.between(known, JSON.parse(fs.readFileSync(file, 'utf8')).files || []) : null;
}

router.get('/relations', async (req, res) => {
  const dataDir = configMgr.getDataDir();
  await hashCache.ensureInit();
  const known = relations.load(dataDir), codes = new Map();
  for (const c of new Set([...Object.keys(known.same), ...known.marks.flatMap(m => [...m.a, ...(m.b || [])])])) {
    const root = Relations.follow(known.same, c);
    codes.set(root, [...(codes.get(root) || []), c]);
  }
  // Where each file is now: moved files are found by what is in them
  const placed = new Map(), place = code => {
    if (!placed.has(code)) {
      const all = [code, ...(codes.get(Relations.follow(known.same, code)) || [])];
      const found = all.flatMap(c => [known.paths[c], ...hashCache.pathsOf(c)]).find(p => p && fs.existsSync(p));
      placed.set(code, { path: found || known.paths[code] || '', there: !!found });
    }
    return placed.get(code);
  };
  res.json(known.marks.filter(m => m.kind !== 'none').map(m => ({ id: m.id, kind: m.kind, date: m.date, a: m.a.map(place), b: m.b?.map(place) })).reverse());
});

router.post('/relations', (req, res) => {
  const { kind, a, b, result } = req.body;
  try { const all = relations.mark(configMgr.getDataDir(), kind, a, b); res.json({ id: all.marks[all.marks.length - 1]?.id, known: knownIn(all, result) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

router.get('/relations/in/:filename', (req, res) => res.json({ known: knownIn(relations.load(configMgr.getDataDir()), req.params.filename) }));

router.delete('/relations/:id', (req, res) => {
  relations.forget(configMgr.getDataDir(), req.params.id);
  res.json({ ok: true });
});

// ─── Playing files beside each other ─────────────────────────────────────────
const PLAYED_AS = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.ogv': 'video/ogg', '.avi': 'video/x-msvideo', '.gif': 'image/gif', '.webp': 'image/webp' };
const playable = (req, res, next) => {
  if (!isPathAllowed(req.query.path)) return res.status(403).end();
  if (!fs.existsSync(req.query.path)) return res.status(404).json({ error: 'Not found on disk' });
  next();
};
router.get('/stream', playable, (req, res) => {
  const file = path.resolve(req.query.path);
  res.sendFile(file, { dotfiles: 'allow', headers: { 'Content-Type': PLAYED_AS[path.extname(file).toLowerCase()] || 'application/octet-stream' } });
});
router.get('/moving', playable, async (req, res) => {
  try { res.json(await playing.facts(req.query.path)); } catch (e) { res.json({ seconds: 0 }); }
});
router.get('/line-up', playable, async (req, res) => {
  const { path: a, with: b } = req.query, [guess, la, lb] = ['guess', 'la', 'lb'].map(k => Number(req.query[k]) || 0);
  if (!isPathAllowed(b)) return res.status(403).end();
  try { res.json({ start: await playing.lineUp(a, b, guess, la, lb) }); } catch (e) { res.json({ start: null }); }
});
router.get('/piece', playable, async (req, res) => {
  try {
    const { file, type } = await playing.piece(req.query.path, Math.max(0, Number(req.query.from) || 0));
    res.sendFile(file, { dotfiles: 'allow', headers: { 'Content-Type': type } });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ─── Open file in Explorer ────────────────────────────────────────────────────
router.get('/open-file', (req, res) => {
  const filePath = req.query.path;
  if (!isPathAllowed(filePath)) return res.status(403).json({ error: 'Path not allowed' });
  if (filePath && process.platform === 'win32') {
    exec(`explorer /select,"${filePath.replace(/"/g, '')}"`, () => {});
  }
  res.json({ ok: true });
});

// Open image in default viewer (double-click equivalent)
router.get('/open-image', (req, res) => {
  const filePath = req.query.path;
  if (!isPathAllowed(filePath)) return res.status(403).json({ error: 'Path not allowed' });
  if (filePath && process.platform === 'win32') {
    exec(`start "" /normal "${filePath.replace(/"/g, '')}"`, () => {});
  } else if (filePath && process.platform === 'linux') {
    exec(`xdg-open "${filePath.replace(/"/g, '')}"`, () => {});
  } else if (filePath && process.platform === 'darwin') {
    exec(`open "${filePath.replace(/"/g, '')}"`, () => {});
  }
  res.json({ ok: true });
});

// ─── US-047: State export/import ─────────────────────────────────────────────
router.get('/state/export', async (req, res) => {
  try {
    const { exportState } = require('../core/state');
    await exportState(res);
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: e.message }); }
});

router.post('/state/import', express.raw({ type: '*/*', limit: '500mb' }), async (req, res) => {
  try {
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
    if (!buf.length) return res.status(400).json({ error: 'No ZIP data received' });
    const { importState } = require('../core/state');
    const result = await importState(buf);
    res.json({ ok: true, imported: result });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── US-054: Import result file ───────────────────────────────────────────────
router.post('/results/import', express.text({ type: 'application/json', limit: '100mb' }), (req, res) => {
  try {
    const data = JSON.parse(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
    if (!Array.isArray(data.groups) && !Grouping.canRegroup(data)) return res.status(400).json({ error: 'Invalid result file: missing groups array' });
    const ts   = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fn   = `imported_${ts}.json`;
    const dest = path.join(configMgr.getScansDir(configMgr.load()), fn);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, JSON.stringify(data, null, 2));
    res.json({ ok: true, filename: fn });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── US-049: Incremental scan — add folder and scan only new files ─────────────
router.post('/scans/incremental', async (req, res) => {
  try {
    const { folderPath } = req.body || {};
    if (!folderPath) return res.status(400).json({ error: 'folderPath required' });

    // Add folder to config if not already present
    const cfg = configMgr.load();
    if (!cfg.folders.some(f => f.path === folderPath)) {
      cfg.folders.push({ path: folderPath, active: true, recursive: true, index: cfg.folders.length });
      configMgr.save(cfg);
    }

    // Files that were read before come from the cache, so only the new ones take time
    const { id } = await scanManager.add(cfg);
    res.json({ ok: true, id, message: 'Incremental scan started — existing hashes will be reused' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// ─── US-075/076: CLIP semantic search ────────────────────────────────────────
const clipSearch = require('../core/clipSearch');

router.get('/clip/status', (req, res) => {
  const available = clipSearch.isAvailable();
  const stats     = available ? clipSearch.getIndexStats() : null;
  res.json({ available, stats, modelDir: clipSearch.modelDir() });
});

// Download CLIP model files
const clipDownloadJobs = new Map();
router.post('/clip/download', async (req, res) => {
  const jobId = 'clip_dl_' + Date.now();
  const job   = { id: jobId, status:'running', log:[], progress:0 };
  clipDownloadJobs.set(jobId, job);

  const cfg    = configMgr.load();
  const hfToken = cfg.settings?.huggingfaceToken || req.body?.token || '';

  clipSearch.ensureModel((msg, done, total) => {
    job.log.push({ ts: Date.now(), message: msg });
    if (total > 0) job.progress = Math.round((done/total)*100);
    job.lastMsg = msg;
  }, hfToken).then(r => {
    job.status = 'done';
    job.log.push({ ts: Date.now(), message: 'Model ready — ' + JSON.stringify(r) });
  }).catch(e => {
    job.status = 'error'; job.error = e.message;
    job.log.push({ ts: Date.now(), message: 'Error: ' + e.message });
  });

  res.json({ ok: true, jobId });
});

router.get('/clip/download/:jobId', (req, res) => {
  const job = clipDownloadJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

// Index a folder
const clipIndexJobs = new Map();
router.post('/clip/index', async (req, res) => {
  if (!clipSearch.isAvailable())
    return res.status(400).json({ error: 'CLIP model not downloaded. Use POST /clip/download first.' });
  const { folderPath, recursive } = req.body || {};
  if (!folderPath) return res.status(400).json({ error: 'folderPath required' });

  const jobId = 'clip_idx_' + Date.now();
  const job   = { id: jobId, status:'running', log:[], progress:0, total:0 };
  clipIndexJobs.set(jobId, job);

  clipSearch.indexFolder(folderPath, {
    recursive: recursive !== false,
    onProgress: (msg, done, total) => {
      job.log.push({ ts: Date.now(), message: msg });
      job.progress = total > 0 ? Math.round((done/total)*100) : 0;
      job.total = total;
    }
  }).then(r => {
    job.status = 'done'; job.result = r;
    job.log.push({ ts: Date.now(), message: `Indexed ${r.processed} files (${r.skipped} cached, ${r.errors} errors)` });
  }).catch(e => {
    job.status = 'error'; job.error = e.message;
  });

  res.json({ ok: true, jobId });
});

router.get('/clip/index/:jobId', (req, res) => {
  const job = clipIndexJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

// Text search
router.get('/clip/search', async (req, res) => {
  if (!clipSearch.isAvailable())
    return res.status(400).json({ error: 'CLIP not available' });
  try {
    const { q, limit, threshold } = req.query;
    if (!q) return res.status(400).json({ error: 'q (query) required' });
    const results = await clipSearch.searchByText(q, {
      limit:     parseInt(limit)     || 20,
      threshold: parseFloat(threshold) || 0.2
    });
    res.json({ query: q, results });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Similar image search
router.get('/clip/search-similar', async (req, res) => {
  if (!clipSearch.isAvailable())
    return res.status(400).json({ error: 'CLIP not available' });
  try {
    const { path: imgPath, limit, threshold } = req.query;
    if (!imgPath) return res.status(400).json({ error: 'path required' });
    const results = await clipSearch.searchSimilar(imgPath, {
      limit:     parseInt(limit)     || 20,
      threshold: parseFloat(threshold) || 0.8
    });
    res.json({ imagePath: imgPath, results });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
