'use strict';
const { EventEmitter } = require('events');
const path    = require('path');
const fs      = require('fs');
const { v4: uuidv4 } = require('uuid');
const { collectFiles }   = require('./collector');
const { isVideoFile }    = require('./fileTypes');
const { Matcher }        = require('./matcher');
const { TimeLeft }       = require('./timeLeft');
const { keptIn }         = require('./clips');
const { packResult, markGone, replaceResult, deleteResult, deleteChoices } = require('./results');
const Grouping           = require('../../ui/js/grouping');
const relations          = require('./relations');
const hashCache          = require('./hashCache');
const configMgr          = require('./config');
const { setBackground }  = require('./background');
const { writeJSON, readJSON } = require('./safeFile');
const { saveCheckpoint, loadCheckpoint, saveFiles, loadFiles, deleteCheckpoint, listCheckpoints, Steps } = require('./checkpoint');

const MAX_CONCURRENT_SCANS = 3;
const inScans = name => path.join(configMgr.getScansDir(configMgr.load()), name);
// Where results so far went, for a page or a run that still knows them by their first name
const movedFile = () => path.join(configMgr.getDataDir(), 'moved-results.json');

class ScanManager extends EventEmitter {
  constructor() {
    super();
    this.scans = new Map();
    this.waiting = [];           // scans that start by themselves, one after another: { id, config, reached, at }
    this.background = null;      // other programs go first; read from the settings when it is first needed
    this.held = null;            // why none starts now: the scan that has to go on first, or 'closed' after the app was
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
      found:        s.found || 0,           // groups up to now, while it goes on
      recent:       s.recent || [],         // the pictures read last
      error:        s.error,
      checkpointId: s.checkpointId || null,
      // A scan that is not going on but can: it broke off, failed, or was stopped (also before the app was closed)
      canContinue:  !!s.saved && ['interrupted', 'aborted', 'error'].includes(s.status),
      stopped:      !!s.stopped,
      inLine:       !!s.inLine,             // it was part of the queue
      savedAt:      s.savedAt || null,
      folders:      (s.config?.folders || []).filter(f => f.active !== false).map(f => f.path)
    };
  }

  /** Bring back the scans that did not get to their end before the app closed. Called once, at the start. */
  restore() {
    listCheckpoints(configMgr.getDataDir()).forEach(c => this._bringBack(c));
    const { waiting = [], after, going, starter } = readJSON(queueFile(), {});
    this.waiting = waiting.filter(w => w.config || this.scans.has(w.id));
    // Nothing starts by itself when the app opens
    this.held = this.waiting.length ? (this.scans.has(after) ? after : 'closed') : null;
    // The same starter brought the app back and nobody had closed it, so it went down by itself
    this.crashed = going && starter === process.ppid ? going : null;
  }

  /** After a crash the queue goes on with nobody there: first the scans that waited, then the one that
      was going on. A scan that gets no further than at its crash before is left for the user, so this ends. */
  carryOn() {
    const id = this.crashed, s = this.scans.get(id);
    this.crashed = null;
    if (!id || this._live()) return;
    if (s?.crashedAt && ahead(s.crashedAt, s.progress) >= 0) {
      s.status = 'error'; s.error = 'The app stopped twice at the same point of this scan';
      this._remember(s, true);
    } else if (s) this.waiting = [...this.waiting.filter(w => w.id !== s.id), { id: s.id, at: Date.now(), crashedAt: s.progress }];
    console.warn('[queue] The app stopped unexpectedly. The queue goes on.');
    this.startQueue();
  }

  _bringBack(c) {
    if (this.scans.has(c.scanId)) return;
    const progress = c.progress || { phase: c.phase || 'hash', percent: 0, current: 0, total: c.fileCount };
    this.scans.set(c.scanId, {
      id: c.scanId, status: c.error ? 'error' : 'interrupted', inLine: !!c.inLine, phase: progress.phase, progress, log: [], resultFile: null, interimFile: c.interimFile || null, soFarSize: c.soFarSize || 0, soFarGroups: c.soFarGroups || 0, found: c.found || 0,
      startedAt: c.startedAt || Date.parse(c.savedAt) || Date.now(), finishedAt: Date.parse(c.savedAt) || Date.now(),
      groupCount: 0, error: c.error || null, crashedAt: c.crashedAt || null, config: c.config || configMgr.load(), checkpointId: c.scanId, saved: true, stopped: !!c.stopped, savedAt: c.savedAt
    });
  }
  /** A deleted scan whose saved progress was put back: list it again. */
  recall(id) {
    const c = listCheckpoints(configMgr.getDataDir()).find(c => c.scanId === id);
    if (c) { this._bringBack(c); this._emit(this.scans.get(id), 'progress'); }
    return this.get(id);
  }

  // ── Scans that wait for their turn ───────────────────────────────────────────
  _live() { return Array.from(this.scans.values()).find(s => s.status === 'running' || s.status === 'paused'); }

  /** The scans that wait, and whether they start by themselves. */
  queue() {
    return {
      held:    !!this.held,
      background: this._inBackground(),
      waiting: this.waiting.map(w => {
        const config = w.config || this.scans.get(w.id)?.config || {};
        return { id: w.id, folders: (config.folders || []).filter(f => f.active !== false).map(f => f.path), filters: config.filters || {}, goesOn: !w.config };
      })
    };
  }

  /** Start a scan, or let it wait while another one is going on. resumeId: go on with that one.
      now: the one that is going on steps aside for it. */
  async add(config, resumeId = null, now = false) {
    if (!this._live()) return { id: await this.start(config, resumeId), queued: false };
    const id = resumeId || uuidv4();
    if (resumeId && ['running', 'paused'].includes(this.scans.get(resumeId)?.status)) throw new Error('This scan is already running');
    if (!this.waiting.some(w => w.id === id)) {
      const folders = (config.folders || []).filter(f => f.active !== false).map(f => f.path);
      if (!folders.length) throw new Error('No active folders configured');
      this.waiting.push(resumeId ? { id, at: Date.now() } : { id, config, at: Date.now(), reached: folders.filter(p => fs.existsSync(p)) });
    }
    const live = this._live();
    if (!live.inLine) { this._newLine(); live.inLine = true; this._remember(live, true); }
    if (now) { this.startNow(id); return { id, queued: false }; }
    this.held = null;            // who adds to the queue wants it to run
    this._queueChanged();
    return { id, queued: true };
  }

  /** Let a waiting scan go first. The one that is going on comes right after it, also when it was paused. */
  startNow(id) {
    const w = this.waiting.find(x => x.id === id), live = this._live();
    if (!w) throw new Error('This scan is not in the queue');
    if (live) this.abort(live.id);
    this.waiting = [w, ...(live ? [{ id: live.id, at: Date.now() }] : []), ...this.waiting.filter(x => x !== w && x.id !== live?.id)];
    this.startQueue();
  }

  /** How the scans of an earlier queue ended is no longer shown with the queue. */
  _newLine() {
    for (const s of this.scans.values()) if (s.inLine) { s.inLine = false; this._remember(s, true); this._emit(s, 'progress'); }
  }

  /** Put the waiting scans in this order. */
  order(ids) {
    const place = w => (ids.includes(w.id) ? ids.indexOf(w.id) : ids.length);
    this.waiting.sort((a, b) => place(a) - place(b));
    this._queueChanged();
  }
  unqueue(id) {
    this.waiting = this.waiting.filter(w => w.id !== id);
    this._queueChanged();
  }
  /** Start the queue without the scan it was waiting for. */
  startQueue() { this.held = null; this._next(); }

  /** Start the first scan that waits, unless one is going on or the user has to go on first. */
  _next() {
    while (this.waiting.length && !this.held && !this._live()) {
      const w = this.waiting.shift(), before = w.config ? null : this.scans.get(w.id);
      if (!w.config && !before?.saved) continue;
      this.start(w.config || before.config, before && w.id, w).catch(e => console.warn('[queue] A scan could not start:', e.message));
    }
    this._queueChanged();
  }
  _queueChanged() {
    this._saveQueue();
    this._pace();
    this.emit('queue', this.queue());
  }
  /** going: the scan that has to go on by itself if the app goes down now. */
  _saveQueue(closing = false) {
    const live = this._live(), after = this.held || live?.id || null, going = !closing && !this.held && live?.status === 'running' ? live.id : null;
    try { if (this.waiting.length || live || fs.existsSync(queueFile())) writeJSON(queueFile(), { after, going, starter: process.ppid, waiting: this.waiting }); }
    catch (e) { console.warn('[queue] Could not save the queue:', e.message); }
  }

  // ── Full speed, or in the background ─────────────────────────────────────────
  _inBackground() { return this.background ??= !!configMgr.load().settings?.background; }
  setBackground(on) {
    configMgr.saveApp({ ...configMgr.load().settings, background: !!on });
    this.background = !!on;
    const live = this._live();
    live?.matcher?.pace(this.background);
    if (live) this._log(live, on ? 'Going on in the background: other programs go first, and fewer files are read at once' : 'Going on at full speed');
    this._queueChanged();
  }
  // Without a scan the app has its normal priority, so looking at results is never slowed down
  _pace() {
    clearTimeout(this.pacing);           // between two scans it stays as it is
    this.pacing = setTimeout(() => this._setPace(), 100);
    this.pacing.unref();
  }
  _setPace() {
    const low = this._inBackground() && !!this._live();
    if (low === !!this.low) return;
    this.low = low;
    setBackground(low).then(fine => { const live = this._live(); if (!fine && low && live) this._log(live, '⚠ The disk and memory priority could not be lowered; fewer files at once still helps'); });
  }

  /** The app is about to close on purpose. */
  closing() {
    for (const s of this.scans.values()) if (s.status === 'running' || s.status === 'paused') this._remember(s, true);
    this._saveQueue(true);
  }

  async start(config, resumeCheckpointId = null, waited = null) {
    const running = Array.from(this.scans.values()).filter(s => s.status === 'running').length;
    if (running >= MAX_CONCURRENT_SCANS)
      throw new Error(`Maximum ${MAX_CONCURRENT_SCANS} concurrent scans reached`);

    // Resuming a checkpoint reuses the scan's id. If that scan is still live in this
    // session (running or paused), starting it again would replace its state and leave
    // the first run orphaned, so refuse; a paused scan is continued with resume(id).
    const existing = resumeCheckpointId && this.scans.get(resumeCheckpointId);
    if (existing && (existing.status === 'running' || existing.status === 'paused'))
      throw new Error('This scan is already running or paused; resume it instead of restarting it');

    const id = resumeCheckpointId || waited?.id || uuidv4();
    const state = {
      id,
      status:      'running',
      phase:       'collect',
      progress:    { phase: 'collect', percent: 0, current: 0, total: 0 },
      log:         [],
      resultFile:  null,
      interimFile: existing?.interimFile || null,
      soFarSize:   existing?.soFarSize || 0,
      found:       existing?.found || 0,
      soFarGroups: existing?.soFarGroups || 0,
      startedAt:   Date.now(),
      finishedAt:  null,
      groupCount:  0,
      error:       null,
      config,
      paused:      false,
      aborted:     false,
      pauseResolve: null,
      checkpointId: id,
      reached:     waited?.reached,
      crashedAt:   waited?.crashedAt || null,
      inLine:      !!waited || this.waiting.length > 0
    };

    if (!waited && !resumeCheckpointId && !this.waiting.length) this._newLine();
    this.scans.set(id, state);
    // Another scan the user starts meanwhile doesn't set the queue going, going on with one does
    if (waited || resumeCheckpointId) this.held = null;
    this.waiting = this.waiting.filter(w => w.id !== id);
    const startTs = new Date().toISOString().slice(11, 23);
    process.stdout.write(`\n[${startTs}] ━━ Scan started: ${id.slice(0,8)} ━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`);
    this._emit(state, 'started');
    if (state.crashedAt) this._log(state, '⚠ The app stopped unexpectedly during this scan. It goes on by itself');

    this._runScan(state, resumeCheckpointId).catch(err => {
      if (state.aborted) return;            // stopping makes the work in progress fail; that is no error
      state.status    = 'error';
      state.error     = err.message;
      state.finishedAt = Date.now();
      this._remember(state, true);
      this._log(state, `ERROR: ${err.message}`);
      this._emit(state, 'error');
    }).finally(() => { this._letGo(state); this._next(); });

    this._queueChanged();        // after the scan itself is saved, so a crash can't lose it in between
    return id;
  }

  pause(id)   {
    const s = this.scans.get(id);
    if (s && s.status === 'running') {
      s.paused = true; s.status = 'paused'; s.pausedAt = Date.now();
      this._emit(s, 'paused');
      this._queueChanged();
    }
  }
  resume(id)  {
    const s = this.scans.get(id);
    if (s && s.status === 'paused') {
      s.paused = false; s.status = 'running'; s.pausedFor = (s.pausedFor || 0) + Date.now() - s.pausedAt; s.pausedAt = null;
      if (s.pauseResolve) { s.pauseResolve(); s.pauseResolve = null; }
      this._emit(s, 'resumed');
      this._queueChanged();
    }
  }
  /** Stop a scan. What it found is saved, and it can go on later. keep: false when it is given up. */
  abort(id, keep = true) {
    const s = this.scans.get(id);
    if (s && s.status !== 'done') {           // it can be done just before the user stops it
      if (keep && s === this._live()) try { this.soFar(id, true); } catch (e) { this._log(s, `⚠ The results so far could not be saved: ${e.message}`); }
      if (s === this._live()) this.held = this.held || id;      // what waits must not start behind the user's back
      if (s.wasAt && ahead(s.wasAt, s.progress) > 0) { s.progress = s.wasAt; s.phase = s.wasAt.phase; }      // stopped again before it was back where it was
      s.aborted = true; s.status = 'aborted'; s.finishedAt = Date.now(); s.stopped = true;
      this._remember(s, true);
      if (s.pauseResolve) { s.pauseResolve(); s.pauseResolve = null; }
      s.matcher?.close();
      this._letGo(s);
      this._emit(s, 'aborted');
      this._queueChanged();
    }
  }
  /** Take a scan off the list. One that could still go on is given up with that. */
  dismiss(id) {
    const s = this.scans.get(id);
    if (s && (s.status === 'running' || s.status === 'paused')) this.abort(id, false);
    if (s && s.status !== 'running' && s.status !== 'paused' && s.status !== 'done') {
      if (s.saved) this._forget(s);
      if (s.interimFile) { fs.rmSync(inScans(s.interimFile), { force: true }); deleteChoices(configMgr.getDataDir(), s.interimFile); }
    }
    this.scans.delete(id);
    this.waiting = this.waiting.filter(w => w.id !== id);
    this.emit('scan:any', { id, event: 'dismissed', state: null });
    if (this.held === id) this.held = null;
    this._next();
  }

  // ── Looking at a scan that is not done ───────────────────────────────────────
  _packSoFar(s) {
    const { found, files } = s.matcher ? { found: s.matcher.soFar(), files: s.files } : {};
    if (!files) return null;
    const known = files.filter(f => f.md5);
    return { version: '2.0.0', scannedAt: new Date().toISOString(), scanConfig: s.config, totalFiles: files.length, readFiles: known.length, ...packResult(known, found) };
  }
  /** Save what is found up to now as a result of its own, and return its file name. Later ones take its place. */
  soFar(id, onlyIfAny = false) {
    const s = this.scans.get(id), name = `interim_${id}.json`, file = inScans(name);
    if (!s) return null;
    const result = this._packSoFar(s);
    const size = result ? result.same.length + result.pairs.length : 0;
    // Shortly after going on, less is found again than what was saved before
    if (!result || size < (s.soFarSize || 0) || (onlyIfAny && !size)) return s.interimFile && fs.existsSync(file) ? name : null;
    if (s.interimFile && fs.existsSync(file)) {
      writeJSON(file + '.next', result);
      replaceResult(file, file + '.next', configMgr.getDataDir(), file);
    } else writeJSON(file, result);
    s.interimFile = name; s.soFarSize = size;
    s.found = s.soFarGroups = Grouping.countAt(result, Grouping.DEFAULT).groups;
    this._remember(s, true);
    return name;
  }
  /** Write the result of a scan. What was chosen meanwhile in the results so far goes along. */
  _publish(s, result) {
    const file = newResult();
    writeJSON(file, result);
    if (s.interimFile && fs.existsSync(inScans(s.interimFile))) {
      replaceResult(inScans(s.interimFile), file, configMgr.getDataDir());
      writeJSON(movedFile(), Object.fromEntries([...Object.entries(readJSON(movedFile(), {})).slice(-99), [s.interimFile, path.basename(file)]]));
    }
    s.resultFile = file; s.groupCount = s.found = result.groupCount; s.status = 'done'; s.finishedAt = Date.now();
  }
  /** The file a result is in now: results so far move into the final ones when a scan is done. */
  nameNow(name) { return (name.startsWith('interim_') && readJSON(movedFile(), {})[name]) || name; }
  // Counting groups takes longer the more there are, so it gets a small share of the time
  _countSoFar(s) {
    const now = Date.now();
    if (now < (s.countAgain || 0)) return;
    const { same, pairs } = s.matcher.soFar();
    // Those that were saved before the scan went on are still there to look at
    s.found = Math.max(s.soFarGroups || 0, Grouping.countAt(packResult(s.files.filter(f => f.md5), { same, pairs }), Grouping.DEFAULT).groups);
    s.countAgain = Date.now() + Math.max(2000, (Date.now() - now) * 30);
  }

  // ── Being able to go on later ────────────────────────────────────────────────
  // How far it is, every few seconds
  _remember(s, now = false) {
    if (!s.saved || this.scans.get(s.id) !== s || (!now && Date.now() - s.rememberedAt < 3000)) return;
    s.rememberedAt = Date.now(); s.rememberedPhase = s.progress.phase; s.savedAt = new Date().toISOString();
    try {
      saveCheckpoint(configMgr.getDataDir(), s.id, {
        config: s.config, progress: s.progress, phase: s.phase, startedAt: s.startedAt, savedAt: s.savedAt,
        fileCount: s.fileCount || 0, stopped: !!s.stopped, pictures: s.pictures || null, reached: s.reached, interimFile: s.interimFile, soFarSize: s.soFarSize, soFarGroups: s.soFarGroups, found: s.found, error: s.error, crashedAt: s.crashedAt, inLine: !!s.inLine
      });
    } catch (e) { console.warn('[checkpoint] Could not save how far the scan is:', e.message); }
  }
  _letGo(s) { s.steps?.close(); }
  _forget(s) { this._letGo(s); s.saved = false; deleteCheckpoint(configMgr.getDataDir(), s.id); }

  // ── Core scan logic ──────────────────────────────────────────────────────────
  async _runScan(state, resumeCheckpointId) {
    const { config } = state;
    const dataDir = configMgr.getDataDir(), before = resumeCheckpointId && loadCheckpoint(dataDir, resumeCheckpointId);

    const folders = (config.folders || []).filter(f => f.active !== false);
    if (folders.length === 0) throw new Error('No active folders configured');
    state.pictures = before?.pictures || null;
    state.fileCount = before?.fileCount || 0;
    state.steps = new Steps(dataDir, state.id);
    state.saved = true;
    if (before) {
      state.wasAt = before.progress || null;
      if (before.progress) { state.progress = before.progress; state.phase = before.phase || before.progress.phase; }
      state.found = before.found || 0;
      // Without this, a drive that is not connected would look like everything on it was deleted.
      // A folder that was not there when the scan began has nothing in it to lose.
      const had = before.reached || new Set((loadFiles(dataDir, state.id) || []).map(f => f.folderPath));
      const away = [...had].find(p => p && !fs.existsSync(p));
      if (away) throw new Error(missing(away));
      // It first runs through what is known, so the bar starts there: where it was before would look stuck
      state.progress = { phase: state.phase = 'collect', percent: 0, current: 0, total: 0 };
      this._log(state, 'Going on where the scan was');
    }
    state.reached = before?.reached || state.reached || folders.map(f => f.path).filter(p => fs.existsSync(p));
    // The same for a scan that waited: what was there when it was put in the queue
    const away = state.reached.find(p => !fs.existsSync(p));
    if (!before && away) throw new Error(missing(away));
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
    const scansDir = configMgr.getScansDir(configMgr.load());
    if (!fs.existsSync(scansDir)) fs.mkdirSync(scansDir, { recursive: true });
    await hashCache.ensureInit();
    hashCache.compact();

    const fi = config.filters || {};
    const folders = (config.folders || []).filter(f => f.active !== false);
    this._log(state, `Files: ${(fi.extensions || []).join(', ') || (fi.includeImages === false ? 'videos' : fi.includeVideos ? 'pictures and videos' : 'pictures')}, from ${fi.minSizeKB || 0} KB${fi.maxSizeMB ? ` to ${fi.maxSizeMB} MB` : ''}`);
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
      if (state.aborted) return;
      if (fi.onlyNew) files.forEach(f => { f.known = hashCache.has(f.path, f.mtime, f.size); });
      this._log(state, `Collected ${files.length} files${fi.onlyNew ? `, ${files.filter(f => !f.known).length} of them new` : ''}`);
      if (files.length === 0) {
        this._log(state, 'No files found matching filters');
        if (!moreToCome) { this._forget(state); state.status = 'done'; state.finishedAt = Date.now(); this._emit(state, 'done'); }
        return;
      }
      if (fi.readAgain) { hashCache.forget(files.map(f => f.path)); this._log(state, 'Files that were read before are read again'); }
      saveFiles(dataDir, state.id, files);
    }
    state.fileCount = files.length;
    state.files = files;
    files.forEach(f => { f.video = isVideoFile(path.extname(f.path)); });

    const gate = async () => { await this._checkPause(state); if (state.aborted) throw new Error('Stopped'); };
    const matcher = state.matcher = new Matcher({ gate, steps: state.steps });
    matcher.pace(this._inBackground());
    let found, ticker;
    try {
      // ── Phase 2: Read ───────────────────────────────────────────────────────
      const videos = files.filter(f => f.video).length;
      this._setPhase(state, 'hash', `Reading ${files.length} files on ${matcher.cores} CPU cores`);
      if (videos && !matcher.ffmpeg)
        this._log(state, `⚠ ffmpeg is not installed, so ${videos} video${videos > 1 ? 's are' : ' is'} only matched as exact copies`);
      const start = Date.now(), unread = {}, noPicture = [];
      let done = 0, reused = 0;
      const time = state.time = this._timeLeft(state, files, videos > 1 && matcher.ffmpeg);
      ticker = setInterval(() => { if (!state.paused) { this._tellTime(state); this._emit(state, 'progress'); this._logProgress(state); } }, 2000);
      ticker.unref();
      await matcher.read(files, hashCache, (file, facts, fromCache) => {
        done++;
        if (fromCache) reused++;
        if (fromCache) time.drop(file.path); else time.done(file.path);
        if (facts.error) {
          const why = /EACCES|EPERM/.test(facts.code) ? 'no permission' : facts.code === 'ENOENT' ? 'missing' : 'unreadable';
          unread[why] = (unread[why] || 0) + 1;
          this._log(state, `[warn] Cannot read ${path.basename(file.path)}: ${facts.error}`);
        } else if (facts.problem && (!file.video || matcher.ffmpeg)) {
          noPicture.push(file);
          this._log(state, `[warn] ${path.basename(file.path)} is only matched as an exact copy: ${facts.problem}`);
        }
        if (!facts.error && !facts.problem && !file.video && Date.now() - (state.shownAt || 0) > 150) { state.shownAt = Date.now(); state.recent = [file.path, ...(state.recent || [])].slice(0, 40); }
        Object.assign(file, { md5: facts.md5, width: facts.width, height: facts.height, exif_date: facts.exif_date });
        const percent = Math.round(done / files.length * 100);
        this._setProgress(state, 'hash', percent, done, files.length);
        this._countSoFar(state);
        if (done % 100 === 0) {
          const { left, rate } = time.look();
          this._log(state, `Hashing: ${done}/${files.length} (${percent}%), ${rate ? `${rate < 10 ? rate.toFixed(1) : Math.round(rate)} files/s, ` : ''}${left ? `about ${fmtDur(left)} left, ` : ''}${reused} already known`);
        }
        if (done % 25 === 0) this._emit(state, 'progress');
      }, videos > 1 ? hashCache.timelinesDir() : null);
      this._log(state, `Read ${files.length} files in ${fmtDur(Date.now() - start)} (${reused} already known from an earlier scan)`);
      const missed = Object.values(unread).reduce((a, b) => a + b, 0);
      if (missed) this._log(state, `⚠ Skipped ${missed} file${missed > 1 ? 's' : ''} (${Object.entries(unread).map(([w, n]) => `${n} ${w}`).join(', ')}); they were left untouched`);
      if (noPicture.length) this._log(state, `⚠ ${noPicture.length} file${noPicture.length > 1 ? 's' : ''} could not be opened as a picture and ${noPicture.length > 1 ? 'are' : 'is'} only matched as exact copies`);

      if (videos > 1 && matcher.ffmpeg) {
        this._setPhase(state, 'hash', `Looking through ${videos} videos over their whole length`);
        const began = Date.now();
        // Of byte-for-byte copies one is looked at, and now it is certain which are copies
        const seen = new Set();
        for (const f of files) if (f.video) { if (!f.md5 || seen.has(f.md5)) time.drop(lookAt(f)); seen.add(f.md5); }
        await matcher.timelines(hashCache.timelinesDir(), (current, total, file) => {
          time.done(lookAt({ path: file }));
          this._setProgress(state, 'hash', Math.round(current / total * 100), current, total);
          state.progress.part = 'videos';
          this._emit(state, 'progress');
        });
        this._log(state, `Looked through the videos in ${fmtDur(Date.now() - began)}`);
      }

      state.time = null;

      // ── Phase 3: Compare ────────────────────────────────────────────────────
      this._setPhase(state, 'compare', `Comparing ${files.length - missed} files...`);
      const from = Date.now(), clips = videos > 1 && matcher.ffmpeg;
      // The parts of comparing share one bar, so it never goes back. Clips take by far the longest
      const upTo = clips ? [0, 25, 95, 100] : [0, 90, 90, 100];
      const share = (part, done, total) => Math.round(upTo[part] + (upTo[part + 1] - upTo[part]) * (total ? done / total : 0));
      found = await matcher.compare((current, total) => {
        this._setProgress(state, 'compare', share(0, current, total), current, total);
        this._countSoFar(state);
        this._emit(state, 'progress');
      });
      this._log(state, `Compared in ${fmtDur(Date.now() - from)} (${matcher.compared || 0} pairs looked at closely)`);

      // Files that can't be opened: which are what is left of a whole one
      if (noPicture.length) {
        const began = Date.now();
        this._log(state, `Looking for whole copies of ${noPicture.length} file${noPicture.length > 1 ? 's' : ''} that can't be opened`);
        found = { ...found, ...await matcher.remains(hashCache, (current, total) => {
          this._setProgress(state, 'compare', upTo[1], current, total);
          state.progress.part = 'ends';
          if (current % 25 === 0) this._emit(state, 'progress');
        }) };
        this._log(state, `${found.rests.length} of them ${found.rests.length === 1 ? 'is' : 'are'} damaged and ${found.rests.length === 1 ? 'has' : 'have'} a whole copy, found in ${fmtDur(Date.now() - began)}`);
      }

      // ── Phase 4: Clips ──────────────────────────────────────────────────────
      if (clips) {
        this._log(state, 'Looking for short clips inside longer videos...');
        this._setProgress(state, 'compare', share(1, 0, 1), 0, 0);
        this._emit(state, 'progress');
        const began = Date.now();
        found = { ...found, ...await matcher.clips((current, total, saved) => {
          if (!current) {
            this._log(state, `${total} places where a clip may come from${saved ? `, ${saved} of them already checked` : ''}`);
            state.time = this._clock(state);
            for (let k = saved + 1; k <= total; k++) state.time.add(k, {});      // each counts the same
          }
          state.time.done(current);
          this._setProgress(state, 'compare', share(1, current, total), current, total);
          state.progress.part = 'clips';
          this._emit(state, 'progress');
        }) };
        state.time = null;
        this._log(state, `Found ${found.clips.length} clip${found.clips.length === 1 ? '' : 's'} of longer videos in ${fmtDur(Date.now() - began)}`);
      }
      found = this._wanted(state, files, found);

      // ── Phase 5: Quality ────────────────────────────────────────────────────
      // Of the pictures that can be in a group under the standard settings, for Auto-select best.
      // Looser settings may show others: those are measured when they are needed.
      const near = new Set([...found.same, ...found.pairs.filter(([, , ...p]) => Grouping.scoreOf([0, 0, ...p]) >= Grouping.FLOOR)].flatMap(([a, b]) => [a, b]));
      const alike = files.filter(f => near.has(f.path) && !f.video);
      if (alike.length) {
        this._log(state, `Measuring the quality of ${alike.length} pictures that have a lookalike`);
        const quality = await matcher.measure(alike, hashCache, (current, total) => {
          this._setProgress(state, 'compare', share(2, current, total), current, total);
          state.progress.part = 'quality';
          if (current % 25 === 0) this._emit(state, 'progress');
        });
        alike.forEach(f => { f.quality = quality.get(f.md5) || null; });
      }
    } finally {
      clearInterval(ticker);
      state.time = null;
      matcher.close();
      state.matcher = null;
    }

    // ── Phase 6: Save ─────────────────────────────────────────────────────────
    this._setPhase(state, 'save', 'Saving results...');
    const result = { version: '2.0.0', scannedAt: new Date().toISOString(), scanConfig: config, totalFiles: files.length, ...packResult(files, { ...found, marked: relations.belonging(dataDir, files) }) };
    if (moreToCome) {
      state.resultFile = newResult();
      state.groupCount = result.groupCount;
      writeJSON(state.resultFile, result);
      return;
    }
    this._publish(state, result);
    if (gone.size) state.groupCount = markGone(state.resultFile, gone);
    this._log(state, `Found ${state.groupCount} duplicate groups. Results saved to ${path.basename(state.resultFile)}`);
    this._forget(state);
    this._setProgress(state, 'done', 100, files.length, files.length);
    this._emit(state, 'done');
  }

  /** Leave out what the scan was not asked for and could only tell after reading: photo dates, and groups without a new file. */
  _wanted(state, files, found) {
    const { dateFrom, dateTo, dateType, onlyNew } = state.config.filters || {}, at = new Map(files.map(f => [f.path, f]));
    if (dateType === 'exif' && (dateFrom || dateTo)) {
      const fits = p => { const day = (at.get(p).exif_date || '').slice(0, 10).replace(/:/g, '-'); return !!day && (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo); };
      // Copies hold the same date, so the pairs of the first of them stay good
      const both = ([a, b]) => fits(a) && fits(b);
      // The date of a damaged file is gone with its start: it goes by that of the whole one
      const rests = (found.rests || []).filter(([, whole]) => fits(whole)), kept = new Set(rests.map(r => r[0]));
      found = { ...found, same: found.same.filter(both), pairs: found.pairs.filter(both), clips: (found.clips || []).filter(both), rests, unopened: (found.unopened || []).filter(p => kept.has(p)) };
      this._log(state, `${files.filter(f => fits(f.path)).length} files were taken in the chosen period`);
    }
    if (onlyNew) {
      const codes = new Set(files.filter(f => !f.known && f.md5).map(f => f.md5)), isNew = p => codes.has(at.get(p).md5), some = ([a, b]) => isNew(a) || isNew(b);
      const pairs = found.pairs.filter(some), clips = (found.clips || []).filter(some), rests = (found.rests || []).filter(some), used = new Set([...pairs, ...clips, ...rests].flatMap(([a, b]) => [at.get(a).md5, at.get(b).md5]));
      const kept = new Set(rests.map(r => r[0]));
      found = { ...found, pairs, clips, rests, unopened: (found.unopened || []).filter(p => isNew(p) || kept.has(p)), same: found.same.filter(([a]) => isNew(a) || used.has(at.get(a).md5)) };
    }
    return found;
  }

  async _runFileScan(state, existingResultFile = null) {
    const { config } = state;
    const scansDir = configMgr.getScansDir(configMgr.load());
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
      const file = newResult(), fn = path.basename(file);
      writeJSON(file, {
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

  // What was under way when a scan was stopped still comes in, and no longer says where the scan is
  _setPhase(state, phase, message) {
    if (state.aborted) return;
    state.phase = phase;
    this._setProgress(state, phase, 0, 0, 0);
    this._log(state, message);
    this._emit(state, 'progress');
  }

  /** The work ahead in reading: files no scan read before, and known videos that were never looked through. */
  _timeLeft(state, files, look) {
    const time = this._clock(state);
    const kept = look ? keptIn(hashCache.timelinesDir()) : null;
    for (const f of files) {
      const code = hashCache.knows(f.path, f.mtime, f.size);
      if (!code) time.add(f.path, f);
      else if (look && f.video && !kept.has(code)) time.add(lookAt(f), f);
    }
    return time;
  }
  /** A line in the log when nothing was said for a while, so that it shows that the scan goes on. */
  _logProgress(state) {
    const { phase, current, total, part, left } = state.progress, last = state.log.at(-1);
    if (!total || !current || current >= total || (last && Date.now() - last.ts < QUIET)) return;
    const what = part ? { ends: 'Damaged files', clips: 'Clips', quality: 'Quality', videos: 'Videos' }[part] : phase === 'hash' ? 'Hashing' : 'Comparing';
    this._log(state, `${what}: ${current}/${total} (${Math.floor(current / total * 100)}%)${left ? `, about ${fmtDur(left)} left` : ''}`);
  }
  _clock(state) { return new TimeLeft(() => (state.pausedAt || Date.now()) - (state.pausedFor || 0)); }
  _tellTime(state) { if (state.time) Object.assign(state.progress, state.time.look()); }

  _setProgress(state, phase, percent, current, total) {
    if (state.aborted) return;
    state.progress = { phase, percent, current, total };
    this._tellTime(state);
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
    if (this.scans.get(state.id) !== state) return;      // what is left of a scan that was stopped and goes on again
    this.emit('scan:' + event, { id: state.id, state: this.publicState(state) });
    this.emit('scan:any',      { id: state.id, event, state: this.publicState(state) });
  }
}

const QUIET = 30000;           // ms the log may stand still during a long step
const queueFile = () => path.join(configMgr.getDataDir(), 'queue.json');
const missing = folder => `${folder} can't be found. Is its drive connected? You can continue the scan when it is back.`;
/** A name for a result that no other has, in the order they were made: short scans can end within the same second. */
function newResult() {
  const name = `duplicates_${stamp()}`;
  for (let k = 1; ; k++) { const file = inScans(name + (k > 1 ? `x${k}` : '') + '.json'); if (!fs.existsSync(file)) return file; }
}
const STEPS = ['collect', 'hash', 'compare', 'save'];
const ahead = (a, b) => STEPS.indexOf(a.phase) - STEPS.indexOf(b.phase) || a.percent - b.percent;
const lookAt = f => 'look ' + f.path;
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
