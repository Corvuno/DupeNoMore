'use strict';
const { EventEmitter } = require('events');
const path    = require('path');
const fs      = require('fs');
const { v4: uuidv4 } = require('uuid');
const { collectFiles }   = require('./collector');
const { isVideoFile }    = require('./fileTypes');
const { Matcher }        = require('./matcher');
const { packResult }     = require('./results');
const Grouping           = require('../../ui/js/grouping');
const relations          = require('./relations');
const hashCache          = require('./hashCache');
const configMgr          = require('./config');
const { saveCheckpoint, loadCheckpoint, deleteCheckpoint } = require('./checkpoint');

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
      checkpointId: s.checkpointId || null
    };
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
      this._log(state, `ERROR: ${err.message}`);
      this._emit(state, 'error');
    });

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
      s.aborted = true; s.status = 'aborted'; s.finishedAt = Date.now();
      if (s.pauseResolve) { s.pauseResolve(); s.pauseResolve = null; }
      s.matcher?.close();
      this._emit(s, 'aborted');
    }
  }
  dismiss(id) { this.scans.delete(id); }

  // ── Core scan logic ──────────────────────────────────────────────────────────
  async _runScan(state, resumeCheckpointId) {
    const { config } = state;
    const dataDir  = configMgr.getDataDir();
    const scansDir = configMgr.getScansDir(config);

    // ── Route to file scanner if scanType = 'files' ───────────────────────────
    const scanType = (config.scan || {}).scanType || 'images';
    if (scanType === 'files') {
      return this._runFileScan(state);
    }
    if (scanType === 'both') {
      // Run image scan first, then file scan, merge results
      await this._runImageScan(state, resumeCheckpointId, true);
      if (!state.aborted && state.status !== 'error') {
        const imageScanFile = state.resultFile;
        await this._runFileScan(state, imageScanFile);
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
    // A checkpoint only holds the file list: every file read so far is in the cache
    let files = resumeCheckpointId && loadCheckpoint(dataDir, resumeCheckpointId)?.files;
    if (files?.length) {
      this._log(state, `Resuming with ${files.length} files; what was already read is reused`);
    } else {
      this._setPhase(state, 'collect', 'Collecting files...');
      if (folders.length === 0) throw new Error('No active folders configured');
      files = await collectFiles(folders.map((f,i) => ({ ...f, index: i })), fi, msg => {
        this._log(state, `[collect] ${msg.message}`);
      });
      this._log(state, `Collected ${files.length} files`);
      if (state.aborted) return;
      if (files.length === 0) {
        this._log(state, 'No files found matching filters');
        if (!moreToCome) { state.status = 'done'; state.finishedAt = Date.now(); this._emit(state, 'done'); }
        return;
      }
      saveCheckpoint(dataDir, state.id, { phase: 'hash', files, config, savedAt: new Date().toISOString() });
    }
    files.forEach(f => { f.video = isVideoFile(path.extname(f.path)); });

    const gate = async () => { await this._checkPause(state); if (state.aborted) throw new Error('Stopped'); };
    const matcher = state.matcher = new Matcher({ gate });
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
          const why = /EACCES|EPERM/.test(facts.code) ? 'no permission' : facts.code === 'ENOENT' ? 'missing' : 'unreadable';
          unread[why] = (unread[why] || 0) + 1;
          this._log(state, `[warn] Cannot read ${path.basename(file.path)}: ${facts.error}`);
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
    fs.writeFileSync(resultFile, JSON.stringify({
      version: '2.0.0', scannedAt: new Date().toISOString(), scanConfig: config, totalFiles: files.length, ...result
    }));
    this._log(state, `Found ${result.groupCount} duplicate groups. Results saved to ${path.basename(resultFile)}`);
    deleteCheckpoint(dataDir, state.id);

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
        onProgress: (phase, done, total, msg) => {
          if (state.aborted) return;
          if (phase === 'collect') this._setPhase(state, 'collect', msg);
          if (phase === 'hash')    this._setProgress(state, 'hash', total ? Math.round(done/total*100) : 0, done, total);
          if (phase === 'compare') this._setProgress(state, 'compare', 0, done, total);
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
        fs.unlinkSync(existingResultFile);     // replaced by the combined result below
      }
      const { groups } = result;
      const fn = `duplicates_${stamp()}.json`;
      fs.writeFileSync(path.join(scansDir, fn), JSON.stringify({
        version: '1.0.0', scannedAt: new Date().toISOString(), scanConfig: config, ...merged,
        totalFiles: result.totalFiles, groupCount
      }));

      state.resultFile  = fn;
      state.groupCount  = groupCount;
      state.status      = 'done';
      state.finishedAt  = Date.now();
      const elapsed = fmtDur(Date.now() - state.startedAt);
      this._setPhase(state, 'save', `File scan complete: ${groups.length} groups in ${result.totalFiles} files — ${elapsed}`);
      this._log(state, `Found ${groups.length} groups. Results saved to ${fn}`);

      this._emit(state, 'done');
    } catch(e) {
      state.status  = 'error';
      state.error   = e.message;
      state.finishedAt = Date.now();
      this._log(state, `ERROR: ${e.message}`);
      this._emit(state, 'error');
    }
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
    state.progress.phase = phase;
    this._log(state, message);
    this._emit(state, 'progress');
  }

  _setProgress(state, phase, percent, current, total) {
    state.progress = { phase, percent, current, total };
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
