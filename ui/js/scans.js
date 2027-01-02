'use strict';
/* The scans: the results that are saved, the scan that runs, and the result that is open. */

/* ── saving what is chosen ──
   A moment after the last change. When the app doesn't answer it is kept here and saved once it is back. */
const Saver = (() => {
  let timer = 0, saved = '', unsaved = false, viewSaved = '';
  const view = () => ({ level: S.level, checks: SCAN.checks, groupCount: groups().length });
  function opened() { clearTimeout(timer); timer = 0; unsaved = false; saved = JSON.stringify(choices()); viewSaved = SCAN.live ? JSON.stringify(view()) : ''; }
  async function now() {
    clearTimeout(timer); timer = 0; if (!SCAN.file) return;
    Places.save();
    const text = JSON.stringify(choices()), file = SCAN.file, look = SCAN.live ? JSON.stringify(view()) : '';
    try {
      if (text !== saved) { const { rev } = await API.saveChoices(file, JSON.parse(text), SCAN.rev || 0); if (file === SCAN.file) { saved = text; SCAN.rev = rev; } }
      if (look !== viewSaved) { await API.saveView(file, JSON.parse(look)); if (file === SCAN.file) viewSaved = look; }
      unsaved = false;
    } catch (e) {
      if (e.status === 409 && file === SCAN.file) { saved = text; unsaved = false; attempt(() => Scans.open(file, { quiet: true })).then(() => toast('Changed in another window. The selection was loaded again.', null, null, 9000)); throw e; }
      // Deleted in another window: there is nothing left to save for, and it must not hold up opening another one
      if (e.status === 410) { if (file === SCAN.file) { unsaved = false; closeResult(); Scans.load().catch(() => {}).then(() => { if (HERE === 'results') go('results'); toast('This scan was deleted in another window.', null, null, 9000); }); } return; }
      if (!unsaved) toast('Your selection could not be saved yet. It is saved when the app is back.', null, null, 6000);
      unsaved = true; throw e;
    }
  }
  const quietly = () => now().catch(() => {});
  addEventListener('beforeunload', () => {
    Places.save(); if (!SCAN.file || (!timer && !unsaved)) return;
    const text = JSON.stringify(choices()); if (text === saved) return;
    fetch('/api/results/' + encodeURIComponent(SCAN.file) + '/choices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...JSON.parse(text), rev: SCAN.rev || 0, by: PAGE }), keepalive: text.length < 60000 }).catch(() => {});
  });
  return { opened, soon: () => { clearTimeout(timer); timer = setTimeout(quietly, 800); }, now, quietly, get unsaved() { return unsaved; } };
})();

/* ── where you were: per result the sorting, the filters, the folded groups and the group on top ── */
const Places = (() => {
  const LIST = ['kinds', 'count', 'types'];
  const pack = f => ({ ...f, ...Object.fromEntries([...LIST, 'only'].map(k => [k, f[k] && [...f[k]]])) });
  const unpack = f => ({ ...emptyFilter(), ...f, ...Object.fromEntries(LIST.map(k => [k, new Set(f[k])])), only: f.only ? new Set(f.only) : null });
  let hold = false;
  function save() {
    if (hold || !SCAN.file || HERE !== 'results' || $('#results').hidden) return;
    const wall = $('#wall'), line = wall.getBoundingClientRect().top, top = $$('.sheet', wall).find(x => x.getBoundingClientRect().bottom > line + 20), all = kept.get('dnm-places', {});
    delete all[SCAN.file];                                   // the latest one goes last
    all[SCAN.file] = {
      f: pack(S.f), off: [...S.off], pair: S.pair && { ...S.pair, from: { off: S.pair.from.off, f: pack(S.pair.from.f) } }, before: S.f.only && S.before ? { ...S.before, f: pack(S.before.f) } : null, sort: S.sort, collapsed: [...collapsed], batch: S.batch,
      group: top?.dataset.g || null, offset: top ? Math.round(top.getBoundingClientRect().top - line) : 0,
    };
    for (const old of Object.keys(all).slice(0, -30)) delete all[old];
    kept.set('dnm-places', all); Where.set('results', SCAN.file);
  }
  let timer = 0;
  const soon = () => { clearTimeout(timer); timer = setTimeout(save, 250); };
  /* Before the groups are filtered; then() brings the group back on top once they are drawn */
  function use(file) {
    const was = kept.get('dnm-places', {})[file]; collapsed.clear(); if (!was?.f) return () => {};
    S.f = unpack(was.f); S.before = was.before ? { ...was.before, f: unpack(was.before.f) } : null;
    setOff(was.off || []); S.pair = was.pair ? { ...was.pair, from: { off: was.pair.from.off, f: unpack(was.pair.from.f) } } : null;
    S.sort = SORTS[was.sort] ? was.sort : S.sort; (was.collapsed || []).forEach(g => collapsed.add(g));
    S.batch = was.batch?.every(p => fileAt.has(p) && !fileOf(p).out) ? was.batch : null; hold = true;
    return () => {
      const at = pageOf(was.group); if (at >= 0) S.page = at;
      draw(true); const g = onPage().find(x => x.source === was.group), row = g && rowOf(g);
      if (row) { fill(row); const el = $$('.sheet', row).find(x => x.dataset.g === was.group), wall = $('#wall'); wall.scrollTop += el.getBoundingClientRect().top - wall.getBoundingClientRect().top - Math.min(was.offset, 40); }
      hold = false;
    };
  }
  return { save, soon, use };
})();
/* What was on screen last, so the app opens there again */
const Where = { get: () => kept.get('dnm-where', {}), set(view, file = Where.get().file) { kept.set('dnm-where', { view, file, at: Date.now() }); } };

/* ── the results that are saved, and the scans that can go on ── */
const lastPart = d => d.split(/[\\/]/).filter(Boolean).pop() || d;
const when = t => { const d = new Date(t), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5), time = d.toTimeString().slice(0, 5);
  return (days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })) + ', ' + time; };
const Scans = {
  list: [],                          // { id, file, name, dirs, groups, sample, scan }
  now: null,
  get(id) { return this.list.find(s => s.id === id); },
  /* What Review opens when no result is open: the one that was, else the newest, else what the running scan has found so far */
  last() { return this.list.find(s => s.file && s.file === Where.get().file) || this.list.find(s => s.file && !s.scan) || this.list.find(s => s.file && !Scan.isLive(s.scan)) || (Scan.live()?.found ? {} : null); },
  async load() {
    const saved = (await API.getResults()).map(r => ({ id: r.filename, file: r.filename, name: r.scannedAt ? when(r.scannedAt) : r.filename, dirs: r.folders, deep: r.deep, kind: r.kind, partial: r.partial, opened: r.opened, groups: r.groupCount, sample: r.sample, at: Date.parse(r.scannedAt) || 0 }));
    const open = [...Scan.all.values()].filter(s => Scan.isLive(s) || s.canContinue).map(s => ({ id: s.id, file: s.interimFile, name: when(s.startedAt), dirs: s.folders, groups: s.found, sample: [], at: s.startedAt, scan: s }));
    this.list = [...open, ...saved].sort((a, b) => b.at - a.at);
    this.now = this.list.find(s => s.file && s.file === SCAN.file) || null;
    return this.list;
  },
  /* place: 'last' goes back to where you were, 'stay' keeps what is on screen in place after loading more */
  async open(file, { quiet } = {}) {
    if (SCAN.file) await Saver.now();
    const [r, aside] = await Promise.all([API.getResult(file), API.get('/ignore')]);
    if (SCAN.file) Places.save();
    for (const k of Object.keys(SCAN)) delete SCAN[k];
    const { known, chosen, level, checks, filename, ...rest } = r, was = S.f, before = S.before, off = S.off;
    Object.assign(SCAN, { files: [], pairs: [], same: [], clips: [] }, rest, { file: filename, rev: chosen.rev || 0, checks: Grouping.isStandard(checks) ? null : checks, live: Grouping.canRegroup(r) });
    if (!SCAN.live) { delete SCAN.pairs; delete SCAN.files; SCAN.files = []; }
    Object.assign(S, takeChoices(chosen), { level: level ?? Grouping.DEFAULT, known: known || null, f: emptyFilter(), page: 0, batch: null, before: null, off: new Set(), grid: false, pair: null, where: '', next: null, picked: new Set(), dest: { ...S.dest, keep: 'stay' } });
    tiles.clear(); _key = ''; _pool = null; indexFiles(); takeAside(aside); firstMarks();
    // Versions before 2.8 could leave a group out of the run by its first file
    if (chosen.skipped?.length) { const left = new Set(chosen.skipped); S.out.push(...groups().filter(g => paths(g).some(p => left.has(p))).map(g => ({ paths: paths(g) }))); _pool = null; }
    if (quiet && was) { S.f = was; S.before = before; setOff(off); }
    const back = Places.use(filename); await loadRuns(); refilter(); Saver.opened(); Scan.seen(filename);
    await this.load(); go('results', quiet); back(); lookMissing(filename);
  },
  /* A scan in the list gives its results, also while it runs or when it broke off. The scan page is for one without any yet */
  view(s) {
    if (s === this.now) return go('results');
    if (s.scan && Scan.isLive(s.scan) && (s.scan.found || s.file)) return Scan.look();
    if (s.file && !(s.scan && Scan.isLive(s.scan))) return attempt(() => this.open(s.file));
    Scan.shown = s.scan.id; go('run');
  },
  /* Without a question: what is deleted can be brought back. Returns whether the open result went too */
  async remove(ids) {
    const list = ids.map(id => this.get(id)).filter(s => s && !(s.scan && Scan.isLive(s.scan)));
    if (!list.length) return false;
    await Saver.now();          // so it comes back with what was selected a moment ago
    const keyOf = s => s.scan ? 'scan-' + s.scan.id : s.file, open = list.find(s => s === this.now || (s.file && s.file === SCAN.file));
    const { keys, failed } = await API.deleteScans(list.filter(s => !s.scan).map(s => s.file), list.filter(s => s.scan).map(s => s.scan.id));
    list.filter(s => s.scan && keys.includes(keyOf(s))).forEach(s => Scan.all.delete(s.scan.id));
    const mine = !!open && keys.includes(keyOf(open)), file = mine ? open.file : null;
    if (mine) closeResult();
    await this.load(); await MANAGE.changed(); drawBar();
    if (keys.length) toast(n(keys.length, 'scan') + ' deleted.', 'Undo', () => attempt(() => this.restore(keys, file)));
    if (failed) toast(failed, null, null, 8000);
    return mine;
  },
  /* reopen: the result that was on screen when it was deleted from the list, shown again */
  async restore(keys, reopen) {
    const { scans, failed } = await API.restoreScans(keys); scans.forEach(s => Scan.all.set(s.id, s));
    await this.load(); await MANAGE.changed(); drawBar();
    if (reopen && HERE !== 'scans' && this.list.some(s => s.file === reopen)) await this.open(reopen);
    toast(failed || n(keys.length, 'scan') + ' brought back.', null, null, failed ? 8000 : 0);
  },
  /* What "..." holds for a saved result, in the list and on the page of all scans */
  rows(s) {
    const save = fmt => () => { location.href = API.exportUrl(s.file, fmt); };
    return [...['HTML', 'CSV', 'JSON', 'TXT', 'ZIP'].map(w => ['Export as ' + w, save(w.toLowerCase())]), null, ['Check files on disk', async () => { if (s !== this.now) await attempt(() => this.open(s.file)); checkDisk(); }], ['Scan these folders again', () => { NEW.use(s.dirs); go('new'); }]];
  },
};
function closeResult() { SCAN.file = null; SCAN.files = []; SCAN.pairs = []; delete SCAN.fixed; delete SCAN.groups; Object.assign(S, freshChoices(), { batch: null, known: null, f: emptyFilter() }); indexFiles(); _key = ''; Scans.now = null; refilter(); }
/* Ignored groups and pictures hold in every scan */
function takeAside(entries) {
  setOut(S.ignored, false);
  S.aside = entries.filter(e => e.paths.length > 1).reverse().map(e => ({ paths: e.paths })); S.ignored = entries.filter(e => e.paths.length === 1).map(e => e.paths[0]).reverse();
  setOut(S.ignored, true);
}

/* ── the scan that runs ── */
const Scan = {
  all: new Map(), down: false, taken: 0, speed: [],
  isLive: s => s.status === 'running' || s.status === 'paused',
  live() { return [...this.all.values()].filter(this.isLive).sort((a, b) => b.startedAt - a.startedAt)[0] || null; },
  busy() { return !!this.live(); },
  /* The one the scan page is about: the one that runs, else one that can go on, else the last one */
  get now() {
    const end = s => s.finishedAt || s.startedAt || 0, rest = [...this.all.values()].sort((a, b) => end(b) - end(a));
    return this.live() || this.all.get(this.shown) || rest.find(s => s.canContinue) || rest[0] || null;
  },
  part: s => { const p = s.progress || {}; return { collect: 0, hash: .04, compare: .7, save: .98, done: 1 }[p.phase || 'collect'] + ({ hash: .66, compare: .28 }[p.phase] || 0) * (p.percent || 0) / 100; },
  mine(s = this.now) { return !!s && !!SCAN.file && (s.interimFile === SCAN.file || this.fileOf(s) === SCAN.file); },
  fileOf: s => s.resultFile ? s.resultFile.split(/[\\/]/).pop() : null,

  /* A finished scan is news until its result was opened */
  known: new Set(kept.get('dnm-seen-scans', [])),
  see(id) { this.known.add(id); kept.set('dnm-seen-scans', [...this.known].slice(-50)); },
  seen(file) { this.all.forEach(s => { if (this.fileOf(s) === file) this.see(s.id); }); },

  tell(s) {
    if (!s?.id) return; const was = this.all.get(s.id); this.all.set(s.id, s);
    if (s.status === 'running' && s.progress?.phase === 'hash') { const k = s.progress.current, t = Date.now(); if (this.speed.at(-1)?.[1] > k) this.speed = []; this.speed.push([t, k]); while (this.speed[0][0] < t - 20000) this.speed.shift(); } else this.speed = [];
    if (was && this.isLive(was) && !this.isLive(s)) this.ended(s);
    this.redraw();
  },
  ended(s) {
    if (s.status === 'done' && !s.groupCount && !this.mine(s)) this.see(s.id);
    if (s.status === 'done' && HERE !== 'run') toast(s.groupCount ? 'The scan is done: ' + n(s.groupCount, 'group') + '.' : 'The scan is done. No duplicates found.', s.groupCount ? 'View' : null, () => attempt(() => Scans.open(this.fileOf(s))));
    if (s.status === 'error') toast('The scan failed: ' + s.error, null, null, 8000);
    this.shown = s.id; Scans.load().then(() => this.redraw()).catch(() => {});
  },
  redraw() { if (this.frame) return; this.frame = requestAnimationFrame(() => { this.frame = 0; drawBar(); if (HERE === 'scans') MANAGE.live(); if (HERE === 'run') PAGES.run().live(); if (HERE === 'new') NEW.button(); if (HERE === 'results') drawGrow(); }); },

  /* While a scan is going on, another one waits its turn, and you stay where you are to add more */
  start(now = false) { if (this.asked) return; this.asked = true; return attempt(async () => { await NEW.saved(); const { queued } = await API.startScan(now); NEW.file.readAgain = false; if (queued) { Queue.said(); return HERE === 'new' && rebuild('.newp'); } this.shown = null; go('run'); }).finally(() => { this.asked = false; }); },
  resume(id) { return attempt(async () => { const { queued } = await API.continueScan(id); if (queued) return Queue.said(); this.shown = id; go('run'); }); },
  pause() { const s = this.live(); return s && attempt(() => API.tellScan(s.id, s.status === 'paused' ? 'resume' : 'pause')); },
  /* The results so far, as a result of their own. Again gives what was found since */
  look() {
    const s = this.now, file = this.fileOf(s);
    return attempt(async () => { const at = !this.isLive(s) && file ? file : (await API.tellScan(s.id, 'so-far')).filename; if (this.isLive(s)) { this.taken = s.found; s.interimFile = at; } await Scans.open(at, { quiet: HERE === 'results' && this.mine(s) }); });
  },
  stop() { const s = this.live(); return s && attempt(async () => { await Saver.quietly(); const { saved } = await API.tellScan(s.id, 'abort'); toast((saved ? 'Scan stopped, results saved.' : 'Scan stopped.') + ' Continue it from this page or the scan list.' + (Queue.waiting.length ? ' The queue waits.' : '')); }); },
  discard(s = this.now) {
    ask({ title: 'Discard this scan?', body: '<p>Its progress and results are deleted. Your files are not changed.</p>', yes: 'Discard scan', danger: true, then: () => attempt(async () => {
      const mine = this.mine(s), more = Queue.waiting.length; await API.dismissScan(s.id); this.all.delete(s.id); if (mine) closeResult();
      await Scans.load(); const next = Scans.list.find(x => x.file && !x.scan); toast('Scan discarded.');
      if (HERE === 'new') go('new', true); else if (more || (HERE === 'run' && this.busy())) go('run'); else if (SCAN.file) go('results'); else if (next) await Scans.open(next.file); else go('new');
    }) });
  },
  brokeOff(s) {
    const p = s.progress || {}, doing = { collect: 'finding files', hash: 'reading files', compare: 'comparing', save: 'saving' }[p.phase] || 'scanning';
    return (s.status === 'error' ? 'Failed' : s.stopped ? 'Stopped' : 'Interrupted') + ' while ' + doing + (p.phase === 'hash' && p.total ? ', at ' + p.current.toLocaleString('en') + ' of ' + p.total.toLocaleString('en') : p.phase === 'compare' && p.percent ? ', at ' + p.percent + '%' : '') + '. Progress is saved.';
  },
};
/* ── the scans that wait for their turn, and how those before them ended ── */
const Queue = {
  waiting: [], held: false, background: false, from: null,
  set(q) { Object.assign(this, { waiting: q?.waiting || [], held: !!q?.held, background: !!q?.background }); Scan.redraw(); },
  said() { toast('Added to the queue.', HERE === 'run' ? null : 'View queue', () => go('run')); },
  has(id) { return this.waiting.some(w => w.id === id); },
  /* What still waits, without the one that is going on */
  ahead() { const live = Scan.live(); return this.waiting.filter(w => w.id !== live?.id); },
  ended() { return [...Scan.all.values()].filter(s => s.inLine && !this.has(s.id) && s !== Scan.now && !Scan.isLive(s)).sort((a, b) => b.finishedAt - a.finishedAt); },
  html() {
    // The page of all scans lists the ended ones itself
    const all = HERE === 'scans', ended = all ? [] : this.ended(), s = Scan.now, live = s && Scan.isLive(s), wait = this.ahead(); if (!ended.length && !wait.length) return '';
    const note = !wait.length ? '' : live ? (this.held ? 'Waits until you start it' : s.status === 'paused' ? 'Waits while ' + (all ? 'the' : 'this') + ' scan is paused' : 'The next scan starts when ' + (all ? 'the running' : 'this') + ' one ends') : s?.canContinue && !all ? 'Waits until you continue this scan' : 'Waiting to be started';
    const row = (folders, words, tools, more = '', bad) => '<li ' + more + '><div title="' + esc(folders.join(', ')) + '"><b>' + esc(folders.map(lastPart).join(', ')) + '</b><em class="' + (bad ? 'bad' : '') + '" title="' + esc(words) + '">' + esc(words) + '</em></div>' + tools + '</li>';
    return '<header><h2>Queue</h2><span>' + note + '</span>' + (wait.length && (!live || this.held) && !Scan.down ? '<button data-q="start">Start queue</button>' : '') + '</header><ol>'
      + wait.map(w => row(w.folders, (w.goesOn ? 'Continues at ' + Math.round(Scan.part(Scan.all.get(w.id) || {}) * 100) + '%. ' : '') + fileWords({ ...PLAIN, ...w.filters }), '<button data-q="now" data-id="' + w.id + '"' + (live ? ' title="The scan that is going on continues after it"' : '') + '>Start now</button><button class="icon" data-q="cut" data-id="' + w.id + '" aria-label="Remove from queue" title="Remove from queue">' + icon('cross') + '</button>', 'draggable="true" data-w="' + w.id + '"').replace('><div', '><span class="grip" title="Drag to change the order">' + icon('grip') + '</span><div')).join('')
      + ended.map(e => e.status === 'done' ? row(e.folders, e.groupCount ? 'Done, ' + n(e.groupCount, 'group') : 'Done, no duplicates found', e.groupCount && Scans.list.some(x => x.file === Scan.fileOf(e)) ? '<button data-q="view" data-id="' + e.id + '">View</button>' : '', 'class="was"')
        : row(e.folders, e.status === 'error' ? 'Failed: ' + e.error : (e.status === 'aborted' ? 'Stopped, ' : 'Interrupted, ') + Math.round(Scan.part(e) * 100) + '% done', e.canContinue ? '<button data-q="again" data-id="' + e.id + '">Continue</button><button data-q="discard" data-id="' + e.id + '">Discard</button>' : '', 'class="was"', e.status === 'error')).join('') + '</ol>';
  },
  /* Only when something changed, and never under a scan that is being dragged */
  draw() { const box = $('#r-queue'), html = this.html(); if (!box || box._html === html || this.from !== null) return; const y = $('ol', box)?.scrollTop; box._html = html; box.innerHTML = html; if (y) $('ol', box).scrollTop = y; },
  wire(box) {
    this.from = null; this.draw();
    const at = e => { const li = e.target.closest('[data-w]'); return li ? li.dataset.w : null; };
    box.ondragstart = e => { this.from = at(e); }; box.ondragover = e => { if (this.from !== null) e.preventDefault(); }; box.ondragend = () => { this.from = null; this.draw(); };
    box.ondrop = e => { const to = at(e), from = this.from; this.from = null; if (to === null || from === null || to === from) return; e.preventDefault(); const at_ = id => this.waiting.findIndex(w => w.id === id), i = at_(from), k = at_(to); if (i < 0 || k < 0) return this.draw(); this.waiting.splice(k, 0, this.waiting.splice(i, 1)[0]); this.draw(); attempt(() => API.tellQueue('order', { ids: this.waiting.map(w => w.id) })); };
    // The rows move after a click, so a second one that comes right behind it would hit another scan
    box.onclick = e => { const b = e.target.closest('[data-q]'); if (!b || Date.now() - (this.clicked || 0) < 700) return; this.clicked = Date.now(); const { q, id } = b.dataset, s = Scan.all.get(id);
      if (q === 'start') attempt(() => API.tellQueue('start')); else if (q === 'now') attempt(async () => { const was = Scan.busy(); await Saver.quietly(); await API.tellQueue(id + '/now'); if (was) toast('Started. The other scan continues after it.'); }); else if (q === 'cut') attempt(async () => { await API.unqueue(id); toast('Removed from the queue.'); }); else if (q === 'view') attempt(() => Scans.open(Scan.fileOf(s))); else if (q === 'again') Scan.resume(id); else Scan.discard(s); };
  },
};
WS.on('queue', m => Queue.set(m.queue)); WS.on('init', m => Queue.set(m.queue));
['started', 'progress', 'log', 'done', 'error', 'paused', 'resumed', 'aborted'].forEach(e => WS.on('scan:' + e, m => Scan.tell(m.state)));
WS.on('scan:dismissed', m => { Scan.all.delete(m.id); Scan.redraw(); });
WS.on('down', () => { Scan.down = true; Scan.redraw(); if (HERE === 'run') go('run', true); });
// The app came back as another version: this page is of the old one, so it loads again, with the choices saved
let appVersion = null;
WS.on('init', m => { const other = appVersion && m.version !== appVersion; appVersion = m.version; if (other) Saver.now().then(() => location.reload(), () => {}); });
WS.on('init', m => { const was = Scan.down; Scan.down = false; Scan.all.clear(); (m.scans || []).forEach(s => Scan.all.set(s.id, s)); if (Saver.unsaved) Saver.quietly(); Scan.redraw(); if (was && HERE === 'run') go('run', true); });

/* The picker: every scan with what is in it. at: the search and the place it was left at, when it is built again */
async function scanPicker(b, at) {
  await attempt(() => Scans.load()); if (!b.isConnected) b = $('#t-scan');
  const fill = (m, { find = '', top = 0 } = {}) => {
    const rows = Scans.list.map(s => { const f = MANAGE.facts(s), short = f.bare, mine = s === Scans.now;
      return '<li data-id="' + esc(s.id) + '" class="' + (mine ? 'on' : '') + (short ? ' e' : '') + '" title="' + esc(s.dirs.join('\n')) + '"><button class="s-open" data-o="' + esc(s.id) + '"><span><b>' + esc(s.name) + '</b><em>' + esc(s.dirs.map(lastPart).join(', ') + ', ' + f.words) + '</em></span>' + (short ? '' : '<span class="strip whole">' + MANAGE.strip(s, 8) + '</span>') + '</button>'
        + (f.state === 'unfinished' ? '<button class="go" data-c="' + s.scan.id + '">Continue</button>' : '') + (f.state === 'running' || !s.file ? '' : '<button class="icon" data-m="' + esc(s.id) + '" aria-label="Export and more" title="Export and more">' + icon('dots') + '</button>') + (f.state === 'running' ? '' : '<button class="icon" data-d="' + esc(s.id) + '" aria-label="Delete this scan" title="Delete this scan">' + icon('trash') + '</button>') + '</li>'; }).join('');
    m.innerHTML = '<input class="find" type="search" placeholder="Search scans by folder, file or date" aria-label="Search scans" spellcheck="false"><ol class="picker">' + rows + '</ol><footer class="p-foot"><button class="wide-b" data-n>' + icon('plus') + 'New scan</button><button class="wide-b" data-all>Manage scans</button></footer>';
    const input = $('.find', m), search = () => { const w = input.value.trim().toLowerCase(); $$('li', m).forEach(li => { li.hidden = !MANAGE.says(Scans.get(li.dataset.id)).includes(w); }); };
    input.value = find; input.oninput = search; search(); $('ol', m).scrollTop = top;
    m.onclick = e => { const x = e.target.closest('button'); if (!x) return $('.sub', m)?.remove(); const d = x.dataset, was = () => ({ find: input.value, top: $('ol', m).scrollTop });
      if (d.m) { const s = Scans.get(d.m); return subMenu(x, [s.name, ...Scans.rows(s)]); }
      // Deleting leaves the list open where it was
      if (d.d) return attempt(async () => { const place = was(); if (!await Scans.remove([d.d])) return m.isConnected && !m.hidden && fill(m, place);
        const next = Scans.list.find(s => s.file && !s.scan); if (next) await Scans.open(next.file); else go('new');
        if (next) await scanPicker($('#t-scan'), place); });
      closeMenu(); if (d.n !== undefined) go('new'); else if (d.all !== undefined) go('scans'); else if (d.c) Scan.resume(d.c); else if (d.o) Scans.view(Scans.get(d.o)); };
  };
  pop(b, '', m => fill(m, at), { wide: true });
  // What is on the disk is looked up in the background, and the words follow
  MANAGE.check().then(() => { const m = $('#menu'), list = $('.picker', m); if (!list || m.hidden || $('.sub', m)) return; const focus = document.activeElement?.classList.contains('find'); fill(m, { find: $('.find', m).value, top: list.scrollTop }); if (focus) $('.find', m).focus(); });
}
