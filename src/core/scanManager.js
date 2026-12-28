'use strict';
const { EventEmitter } = require('events');
const path    = require('path');
const fs      = require('fs');
const { v4: uuidv4 } = require('uuid');
const { collectFiles }   = require('./collector');
const { isVideoFile }    = require('./fileTypes');
const { Matcher }        = require('./matcher');
const { packResult, markGone } = require('./results');
const Grouping           = require('../../ui/js/grouping');
const relations          = require('./relations');
const hashCache          = require('./hashCache');
const configMgr          = require('./config');
const { writeJSON }      = require('./safeFile');
const { saveCheckpoint, loadCheckpoint, saveFiles, loadFiles, deleteCheckpoint, listCheckpoints, Steps, Busy } = require('./checkpoint');

const MAX_CONCURRENT_SCANS = 3;

class ScanManager extends EventEmitter {
  constructor() {
    super();
    this.scans = new Map();
  }

  getAll() { return Array.from(this.scans.values()).map(s => this.publicState(s)); }
  get(id)  { const s = this.scans.get(id); return s ? this.publicState(s) : null; }

  publicState(s) {
    return {
      id:           s.id,
      status:       s.status,
      phase:        s.phase,
      progress:     s.progress,
      log:          s.log,
      resultFile:   s.resultFile,
      interimFile:  s.interimFile,
      startedAt:    s.startedAt,
      finishedAt:   s.finishedAt,
      groupCount:   s.groupCount,
      error:        s.error,
      checkpointId: s.checkpointId || null,
      // A scan that is not going on but can: it broke off, failed, or was stopped (also before the app was closed)
      canContinue:  !!s.saved && ['interrupted', 'aborted', 'error'].includes(s.status),
      stopped:      !!s.stopped,
      savedAt:      s.savedAt || null,
      folders:      (s.config?.folders || []).filter(f => f.active !== false).map(f => f.path)
    };
  }

  /** Bring back the scans that did not get to their end before the app closed. Called once, at the start. */
  restore() {
    for (const c of listCheckpoints(configMgr.getDataDir())) {
      if (this.scans.has(c.scanId)) continue;
      const progress = c.progress || { phase: c.phase || 'hash', percent: 0, current: 0, total: c.fileCount };
      this.scans.set(c.scanId, {
        id: c.scanId, status: 'interrupted', phase: progress.phase, progress, log: [], resultFile: null, interimFile: null,
        startedAt: c.startedAt || Date.parse(c.savedAt) || Date.now(), finishedAt: Date.parse(c.savedAt) || Date.now(),
        groupCount: 0, error: null, config: c.config || configMgr.load(), checkpointId: c.scanId, saved: true, stopped: !!c.stopped, savedAt: c.savedAt
      });
    }
  }

  /** The app is about to close on purpose. */
  closing() {
    for (const s of this.scans.values()) if (s.status === 'running' || s.status === 'paused') { this._remember(s, true); s.busy?.calm(); }
  }

  async start(config, resumeCheckpointId = null) {
    const running = Array.from(this.scans.values()).filter(s => s.status === 'running').length;
    if (running >= MAX_CONCURRENT_SCANS)
      throw new Error(`Maximum ${MAX_CONCURRENT_SCANS} concurrent scans reached`);

    // Resuming a checkpoint reuses the scan's id. If that scan is still live in this
    // session (running or paused), starting it again would replace its state and leave
    // the first run orphaned, so refuse; a paused scan is continued with resume(id).
    const existing = resumeCheckpointId && this.scans.get(resumeCheckpointId);
    if (existing && (existing.status === 'running' || existing.status === 'paused'))
      throw new Error('This scan is already running or paused; resume it instead of restarting it');

    const id = resumeCheckpointId || uuidv4();
    const state = {
      id,
      status:      'running',
      phase:       'collect',
      progress:    { phase: 'collect', percent: 0, current: 0, total: 0 },
      log:         [],
      resultFile:  null,
      interimFile: null,
      startedAt:   Date.now(),
      finishedAt:  null,
      groupCount:  0,
      error:       null,
      config,
      paused:      false,
      aborted:     false,
      pauseResolve: null,
      checkpointId: id
    };

    this.scans.set(id, state);
    const startTs = new Date().toISOString().slice(11, 23);
    process.stdout.write(`\n[${startTs}] ━━ Scan started: ${id.slice(0,8)} ━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`);
    this._emit(state, 'started');

    this._runScan(state, resumeCheckpointId).catch(err => {
      if (state.aborted) return;            // stopping makes the work in progress fail; that is no error
      state.status    = 'error';
      state.error     = err.message;
      state.finishedAt = Date.now();
      this._remember(state, true);
      this._log(state, `ERROR: ${err.message}`);
      this._emit(state, 'error');
    }).finally(() => this._letGo(state));

    return id;
  }

  pause(id)   {
    const s = this.scans.get(id);
    if (s && s.status === 'running') {
      s.paused = true; s.status = 'paused';
      this._emit(s, 'paused');
    }
  }
  resume(id)  {
    const s = this.scans.get(id);
    if (s && s.status === 'paused') {
      s.paused = false; s.status = 'running';
      if (s.pauseResolve) { s.pauseResolve(); s.pauseResolve = null; }
      this._emit(s, 'resumed');
    }
  }
  abort(id)   {
    const s = this.scans.get(id);
    if (s) {
      s.aborted = true; s.status = 'aborted'; s.finishedAt = Date.now(); s.stopped = true;
      this._remember(s, true);
      s.busy?.calm();
      if (s.pauseResolve) { s.pauseResolve(); s.pauseResolve = null; }
      s.matcher?.close();
      this._letGo(s);
      this._emit(s, 'aborted');
    }
  }
  /** Take a scan off the list. One that could still go on is given up with that. */
  dismiss(id) {
    const s = this.scans.get(id);
    if (s && s.saved && s.status !== 'running' && s.status !== 'paused') this._forget(s);
    this.scans.delete(id);
    this.emit('scan:any', { id, event: 'dismissed', state: null });
  }

  // ── Being able to go on later ────────────────────────────────────────────────
  // How far it is, every few seconds
  _remember(s, now = false) {
    if (!s.saved || (!now && Date.now() - s.rememberedAt < 3000)) return;
    s.rememberedAt = Date.now(); s.rememberedPhase = s.progress.phase; s.savedAt = new Date().toISOString();
    try {
      saveCheckpoint(configMgr.getDataDir(), s.id, {
        config: s.config, progress: s.progress, phase: s.phase, startedAt: s.startedAt, savedAt: s.savedAt,
        fileCount: s.fileCount || 0, stopped: !!s.stopped, pictures: s.pictures || null
      });
    } catch (e) { console.warn('[checkpoint] Could not save how far the scan is:', e.message); }
  }
  _letGo(s) { s.steps?.close(); s.busy?.close(); }
  _forget(s) { this._letGo(s); s.saved = false; deleteCheckpoint(configMgr.getDataDir(), s.id); }

  // ── Core scan logic ──────────────────────────────────────────────────────────
  async _runScan(state, resumeCheckpointId) {
    const { config } = state;
    const dataDir = configMgr.getDataDir(), before = resumeCheckpointId && loadCheckpoint(dataDir, resumeCheckpointId);

    const folders = (config.folders || []).filter(f => f.active !== false);
    if (folders.length === 0) throw new Error('No active folders configured');
    if (before) {
      // Without this, a drive that is not connected would look like everything on it was deleted
      const away = folders.find(f => !fs.existsSync(f.path));
      if (away) throw new Error(`${away.path} can't be found. Is its drive connected? You can continue the scan when it is back.`);
      this._log(state, 'Going on where the scan was');
    }
    state.pictures = before?.pictures || null;
    state.fileCount = before?.fileCount || 0;
    state.steps = new Steps(dataDir, state.id);
    state.busy  = new Busy(dataDir, state.id);
    state.saved = true;
    this._remember(state, true);

    // ── Route to file scanner if scanType = 'files' ───────────────────────────
    const scanType = (config.scan || {}).scanType || 'images';
    if (scanType === 'files') {
      return this._runFileScan(state);
    }
    if (scanType === 'both') {
      // Run image scan first, then file scan, merge results
      if (state.pictures && fs.existsSync(state.pictures)) this._log(state, 'The pictures were already done');
      else {
        await this._runImageScan(state, resumeCheckpointId, true);
        state.pictures = state.resultFile;
        this._remember(state, true);
      }
      if (!state.aborted && state.status !== 'error') {
        await this._runFileScan(state, state.pictures);
      }
      return;
    }
    return this._runImageScan(state, resumeCheckpointId);
  }

  // moreToCome: a file scan follows and will finish the scan
  async _runImageScan(state, resumeCheckpointId, moreToCome = false) {
    const { config } = state;
    const dataDir  = configMgr.getDataDir();
    const scansDir = configMgr.getScansDir(config);
    if (!fs.existsSync(scansDir)) fs.mkdirSync(scansDir, { recursive: true });
    await hashCache.ensureInit();
    hashCache.compact();

    const fi = config.filters || {};
    const folders = (config.folders || []).filter(f => f.active !== false);
    this._log(state, `Filters: minSize=${fi.minSizeKB || 0}KB maxSize=${fi.maxSizeMB || 0}MB extensions=${(fi.extensions||[]).join(',') || 'all images'}${fi.includeVideos ? ' + videos' : ''}`);
    this._log(state, `Folders: ${folders.map(f => f.path).join(' | ')}`);

    // ── Phase 1: Collect ──────────────────────────────────────────────────────
    // A scan that goes on keeps its list of files: what was compared so far belongs to that list
    let files = resumeCheckpointId && loadFiles(dataDir, resumeCheckpointId), gone = new Set();
    if (files?.length) {
      gone = await this._lookAgain(files);
      this._log(state, `Resuming with ${files.length} files; what was already read is reused`);
    } else {
      this._setPhase(state, 'collect', 'Collecting files...');
      files = await collectFiles(folders.map((f,i) => ({ ...f, index: i })), fi, msg => {
        this._log(state, `[collect] ${msg.message}`);
      });
      this._log(state, `Collected ${files.length} files`);
      if (state.aborted) return;
      if (files.length === 0) {
        this._log(state, 'No files found matching filters');
        if (!moreToCome) { this._forget(state); state.status = 'done'; state.finishedAt = Date.now(); this._emit(state, 'done'); }
        return;
      }
      saveFiles(dataDir, state.id, files);
    }
    state.fileCount = files.length;
    files.forEach(f => { f.video = isVideoFile(path.extname(f.path)); });

    const gate = async () => { await this._checkPause(state); if (state.aborted) throw new Error('Stopped'); };
    const matcher = state.matcher = new Matcher({ gate, steps: state.steps, busy: state.busy });
    let found;
    try {
      // ── Phase 2: Read ───────────────────────────────────────────────────────
      const videos = files.filter(f => f.video).length;
      this._setPhase(state, 'hash', `Reading ${files.length} files on ${matcher.cores} CPU cores`);
      if (videos && !matcher.ffmpeg)
        this._log(state, `⚠ ffmpeg is not installed, so ${videos} video${videos > 1 ? 's are' : ' is'} only matched as exact copies`);
      const start = Date.now(), unread = {}, noPicture = [];
      let done = 0, reused = 0;
      await matcher.read(files, hashCache, (file, facts, fromCache) => {
        done++;
        if (fromCache) reused++;
        if (facts.error) {
          const why = /EACCES|EPERM/.test(facts.code) ? 'no permission' : facts.code === 'ENOENT' ? 'missing' : facts.code === 'CRASHES' ? 'left out because it makes the app crash' : 'unreadable';
          unread[why] = (unread[why] || 0) + 1;
          this._log(state, facts.code === 'CRASHES' ? `⚠ Skipped ${file.path}: ${facts.error}` : `[warn] Cannot read ${path.basename(file.path)}: ${facts.error}`);
        } else if (facts.problem && (!file.video || matcher.ffmpeg)) {
          noPicture.push(file);
          this._log(state, `[warn] ${path.basename(file.path)} is only matched as an exact copy: ${facts.problem}`);
        }
        Object.assign(file, { md5: facts.md5, width: facts.width, height: facts.height, exif_date: facts.exif_date });
        const percent = Math.round(done / files.length * 100);
        this._setProgress(state, 'hash', percent, done, files.length);
        if (done % 100 === 0) {
          const rate = done / ((Date.now() - start) / 1000);
          this._log(state, `Hashing: ${done}/${files.length} (${percent}%), ${Math.round(rate)} files/s, about ${fmtDur((files.length - done) / rate * 1000)} left, ${reused} already known`);
        }
        if (done % 25 === 0) this._emit(state, 'progress');
      });
      this._log(state, `Read ${files.length} files in ${fmtDur(Date.now() - start)} (${reused} already known from an earlier scan)`);
      const missed = Object.values(unread).reduce((a, b) => a + b, 0);
      if (missed) this._log(state, `⚠ Skipped ${missed} file${missed > 1 ? 's' : ''} (${Object.entries(unread).map(([w, n]) => `${n} ${w}`).join(', ')}); they were left untouched`);
      if (noPicture.length) this._log(state, `⚠ ${noPicture.length} file${noPicture.length > 1 ? 's' : ''} could not be opened as a picture and ${noPicture.length > 1 ? 'are' : 'is'} only matched as exact copies`);

      if (videos > 1 && matcher.ffmpeg) {
        this._setPhase(state, 'hash', `Looking through ${videos} videos over their whole length`);
        const began = Date.now();
        await matcher.timelines(path.join(dataDir, 'timelines'), (current, total) => {
          this._setProgress(state, 'hash', Math.round(current / total * 100), current, total);
          this._emit(state, 'progress');
        });
        this._log(state, `Looked through the videos in ${fmtDur(Date.now() - began)}`);
      }

      // ── Phase 3: Compare ────────────────────────────────────────────────────
      this._setPhase(state, 'compare', `Comparing ${files.length - missed} files...`);
      const from = Date.now();
      found = await matcher.compare((current, total) => {
        this._setProgress(state, 'compare', Math.round(current / total * 100), current, total);
        this._emit(state, 'progress');
      });
      this._log(state, `Compared in ${fmtDur(Date.now() - from)} (${matcher.compared || 0} pairs looked at closely)`);

      // ── Phase 4: Clips ──────────────────────────────────────────────────────
      if (videos > 1 && matcher.ffmpeg) {
        this._setPhase(state, 'compare', 'Looking for short clips inside longer videos...');
        const began = Date.now();
        found = { ...found, ...await matcher.clips((current, total) => {
          this._setProgress(state, 'compare', Math.round(current / total * 100), Math.round(current / total * videos), videos);
          this._emit(state, 'progress');
        }) };
        this._log(state, `Found ${found.clips.length} clip${found.clips.length === 1 ? '' : 's'} of longer videos in ${fmtDur(Date.now() - began)}`);
      }
      // ── Phase 5: Quality ────────────────────────────────────────────────────
      // Of the pictures that can be in a group under the standard settings, for Auto-select best.
      // Looser settings may show others: those are measured when they are needed.
      const near = new Set([...found.same, ...found.pairs.filter(([, , ...p]) => Grouping.scoreOf([0, 0, ...p]) >= Grouping.FLOOR)].flatMap(([a, b]) => [a, b]));
      const alike = files.filter(f => near.has(f.path) && !f.video);
      if (alike.length) {
        this._setPhase(state, 'compare', `Measuring the quality of ${alike.length} pictures that have a lookalike`);
        const quality = await matcher.measure(alike, hashCache, (current, total) => {
          this._setProgress(state, 'compare', Math.round(current / total * 100), current, total);
          if (current % 25 === 0) this._emit(state, 'progress');
        });
        alike.forEach(f => { f.quality = quality.get(f.md5) || null; });
      }
    } finally {
      matcher.close();
      state.matcher = null;
    }

    // ── Phase 6: Save ─────────────────────────────────────────────────────────
    this._setPhase(state, 'save', 'Saving results...');
    const result = packResult(files, { ...found, marked: relations.belonging(dataDir, files) });
    const resultFile = path.join(scansDir, `duplicates_${stamp()}.json`);
    writeJSON(resultFile, {
      version: '2.0.0', scannedAt: new Date().toISOString(), scanConfig: config, totalFiles: files.length, ...result
    });
    if (gone.size) result.groupCount = markGone(resultFile, gone) ?? result.groupCount;
    this._log(state, `Found ${result.groupCount} duplicate groups. Results saved to ${path.basename(resultFile)}`);
    if (!moreToCome) this._forget(state);

    state.resultFile  = resultFile;
    state.groupCount  = result.groupCount;
    if (moreToCome) return;
    state.status      = 'done';
    state.finishedAt  = Date.now();
    this._setProgress(state, 'done', 100, files.length, files.length);
    this._emit(state, 'done');
  }

  async _runFileScan(state, existingResultFile = null) {
    const { config } = state;
    const scansDir = configMgr.getScansDir(config);
    if (!fs.existsSync(scansDir)) fs.mkdirSync(scansDir, { recursive: true });

    const sc  = config.scan || {};
    const fso = sc.fileScanOptions || {};
    const folders = (config.folders || []).filter(f => f.active !== false);

    if (!folders.length) {
      state.status = 'error';
      state.error  = 'No active folders configured';
      this._log(state, 'ERROR: No active folders configured');
      this._emit(state, 'error');
      return;
    }

    this._log(state, '── File scan ──');
    this._log(state, `Folders: ${folders.map(f => f.path).join(' | ')}`);
    const methods = [
      fso.useMd5 !== false && 'MD5',
      fso.useCopyPatterns && 'copy patterns',
      fso.useNameSimilarity && `name similarity (${fso.nameSimilarityThreshold || 80}%)`,
      fso.useWildcards && fso.wildcardPatterns?.length && `wildcards [${(fso.wildcardPatterns||[]).join(', ')}] (${fso.wildcardLogic || 'or'})`,
      fso.useVersionGroups && 'version groups'
    ].filter(Boolean);
    this._log(state, `Methods: ${methods.join(', ')}`);

    const { scanFiles } = require('./fileScan');
    this._setPhase(state, 'collect', 'Collecting files…');
    const gate = async () => { await this._checkPause(state); if (state.aborted) throw new Error('Stopped'); };

    try {
      const result = await scanFiles({
        folders,
        extensions:              fso.extensions || [],
        minSizeKB:               fso.minSizeKB || 0,
        maxSizeMB:               fso.maxSizeMB || 0,
        useMd5:                  fso.useMd5 !== false,
        useCopyPatterns:         fso.useCopyPatterns || false,
        useNameSimilarity:       fso.useNameSimilarity || false,
        nameSimilarityThreshold: fso.nameSimilarityThreshold || 80,
        useWildcards:            fso.useWildcards || false,
        wildcardPatterns:        fso.wildcardPatterns || [],
        wildcardLogic:           fso.wildcardLogic || 'or',
        useVersionGroups:        fso.useVersionGroups || false,
        excludePatterns:         config.filters?.excludePatterns || [],
        gate, steps:             state.steps,
        onProgress: (phase, done, total, msg) => {
          if (state.aborted) return;
          if (phase === 'collect') { state.fileCount = total; this._setPhase(state, 'collect', msg); }
          if (phase !== 'collect') state.phase = phase;
          if (phase === 'hash')    this._setProgress(state, 'hash', total ? Math.round(done/total*100) : 0, done, total);
          if (phase === 'compare') this._setProgress(state, 'compare', total ? Math.round(done/total*100) : 0, done, total);
          // Skip duplicate consecutive identical messages
          const lastLog = state.log[state.log.length - 1];
          if (!lastLog || lastLog.message !== msg) this._log(state, msg);
          this._emit(state, 'progress');
        }
      });

      if (state.aborted) { state.status = 'aborted'; this._emit(state, 'aborted'); return; }

      // With 'both', the picture groups come first and these are added to them
      let merged = { scanType: 'files', groups: result.groups }, groupCount = result.groups.length;
      if (existingResultFile && fs.existsSync(existingResultFile)) {
        const pictures = JSON.parse(fs.readFileSync(existingResultFile, 'utf8'));
        groupCount += pictures.groupCount;
        merged = { ...pictures, scanType: 'both', fixed: result.groups };
      }
      const { groups } = result;
      const fn = `duplicates_${stamp()}.json`;
      writeJSON(path.join(scansDir, fn), {
        version: '1.0.0', scannedAt: new Date().toISOString(), scanConfig: config, ...merged,
        totalFiles: result.totalFiles, groupCount
      });
      // The pictures on their own are part of the combined result now
      if (existingResultFile && path.basename(existingResultFile) !== fn) fs.rmSync(existingResultFile, { force: true });
      this._forget(state);

      state.resultFile  = fn;
      state.groupCount  = groupCount;
      state.status      = 'done';
      state.finishedAt  = Date.now();
      const elapsed = fmtDur(Date.now() - state.startedAt);
      this._setPhase(state, 'save', `File scan complete: ${groups.length} groups in ${result.totalFiles} files — ${elapsed}`);
      this._log(state, `Found ${groups.length} groups. Results saved to ${fn}`);

      this._emit(state, 'done');
    } catch(e) {
      if (state.aborted) return;
      state.status  = 'error';
      state.error   = e.message;
      state.finishedAt = Date.now();
      this._remember(state, true);
      this._log(state, `ERROR: ${e.message}`);
      this._emit(state, 'error');
    }
  }

  // The files of a scan that goes on may have changed meanwhile. A changed one is read again.
  // Returns those that are gone; they stay in the list, so what was compared stays good.
  async _lookAgain(files) {
    const gone = new Set();
    for (let i = 0; i < files.length; i += 64) await Promise.all(files.slice(i, i + 64).map(async f => {
      try { const now = await fs.promises.stat(f.path); f.size = now.size; f.mtime = Math.floor(now.mtimeMs); }
      catch (e) { if (e.code === 'ENOENT') gone.add(f.path); }
    }));
    return gone;
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────
  // Several hashing workers can wait here at once, so they share one promise;
  // resume()/abort() call pauseResolve() which releases all of them.
  async _checkPause(state) {
    if (!state.paused) return;
    if (!state.pausePromise) {
      state.pausePromise = new Promise(resolve => {
        state.pauseResolve = () => { state.pausePromise = null; resolve(); };
      });
    }
    await state.pausePromise;
  }

  _setPhase(state, phase, message) {
    state.phase = phase;
    this._setProgress(state, phase, 0, 0, 0);
    this._log(state, message);
    this._emit(state, 'progress');
  }

  _setProgress(state, phase, percent, current, total) {
    state.progress = { phase, percent, current, total };
    this._remember(state, state.rememberedPhase !== phase);
  }

  _log(state, message) {
    const entry = { ts: Date.now(), message };
    state.log.push(entry);
    if (state.log.length > 2000) state.log.shift();
    // Mirror to server console — always visible in the cmd window
    const ts = new Date().toISOString().slice(11, 23);
    process.stdout.write(`[${ts}] [${state.id.slice(0,8)}] ${message}\n`);
    this._emit(state, 'log');
  }

  _emit(state, event) {
    this.emit('scan:' + event, { id: state.id, state: this.publicState(state) });
    this.emit('scan:any',      { id: state.id, event, state: this.publicState(state) });
  }
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function fmtDur(ms) {
  if (!ms || ms < 0) return '0s';
  const s = Math.floor(ms / 1000);
  if (s < 60)   return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60)   return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

const manager = new ScanManager();
module.exports = manager;
