'use strict';
/* The other places, in the same style: New scan, the scan at work, Exceptions, Run, Search and Settings */
const pics = (list, k) => list.slice(0, k).map(p => '<img alt="" loading="lazy" src="' + imgOf(p) + '">').join('');
const num = x => Number(x || 0).toLocaleString('en');
/* Folders whose pictures stay out of sight before you open the result: on New scan, while scanning, and in the list of scans */
const HID = { set: new Set(kept.get('dnm-hidden', [])), has: dir => [...HID.set].some(d => inFolder(dir, d)), pic: p => [...HID.set].some(d => inFolder(p, d)),
  flip(dir) { this.set.has(dir) ? this.set.delete(dir) : this.set.add(dir); kept.set('dnm-hidden', [...this.set]); } };
/* What is shown is built again, and the page stays where it was scrolled */
function rebuild(box) { const y = $(box)?.scrollTop; go(HERE, true); if ($(box)) $(box).scrollTop = y; }

/* ── new scan: the folders and the rules for files, kept by the app ── */
const PLAIN = { minSizeKB: 10, maxSizeMB: 0, dateFrom: null, dateTo: null, dateType: 'file', excludePatterns: [], skipSystemFolders: true, extensions: [], includeImages: true, includeVideos: false, onlyNew: false, readAgain: false };
const NEW = {
  folders: [], file: { ...PLAIN }, open: false, looked: new Map(), timer: 0,
  async load() { const c = await API.getConfig(); if (this.timer) return; this.folders = c.folders.map(f => ({ ...f, active: f.active !== false, recursive: f.recursive !== false })); this.file = { ...PLAIN, ...c.filters }; },
  soon() { clearTimeout(this.timer); this.timer = setTimeout(() => attempt(() => this.saved()), 500); },
  async saved() { const t = this.timer; if (!t) return; clearTimeout(t); await API.patchConfig({ folders: this.folders.map((f, index) => ({ ...f, index })), filters: this.file }); if (this.timer === t) this.timer = 0; },
  has: p => NEW.folders.some(f => plainPath(f.path) === plainPath(p)),
  add(p) { if (this.has(p)) return false; this.folders.push({ path: p, active: true, recursive: true }); return true; },
  /* The list is yours: it stays as you leave it. An earlier scan only switches folders on and off */
  use(dirs) { const want = new Set(dirs.map(plainPath)); this.folders.forEach(f => { f.active = want.has(plainPath(f.path)); }); dirs.forEach(p => this.add(p)); this.soon(); },
  key: f => [f.path, f.recursive, JSON.stringify(NEW.file)].join('|'), at: f => NEW.looked.get(NEW.key(f)),
  /* What the folders hold, one by one, for as long as this page is open */
  async look() {
    if (this.busy) return; this.busy = true;
    try {
      for (;;) {
        const f = HERE === 'new' && this.folders.find(x => x.active && !this.at(x)); if (!f) { LEFT.look(); return; }
        await this.saved().catch(() => {}); // previews are only given for folders the app knows
        const key = this.key(f), seen = await API.post('/folders/look', { path: f.path, recursive: f.recursive, filters: this.file }).catch(() => ({ failed: true, count: 0, known: 0, pictures: [] }));
        this.looked.set(key, seen); this.show();
      }
    } finally { this.busy = false; }
  },
  words(f) { const c = this.at(f); return !f.active && !c ? '' : !c ? 'Counting files…' : c.missing ? 'Folder not found' : c.failed ? 'Could not be counted' : !c.count ? 'No files' : n(c.count, 'file') + ', ' + (c.known === c.count ? 'all scanned before' : c.known ? num(c.count - c.known) + ' new' : 'not scanned before'); },
  pics: f => !f.active ? '' : HID.has(f.path) ? '<span class="hid">' + icon('hide') + 'Previews hidden</span>' : pics((NEW.at(f)?.pictures || []).filter(p => !HID.pic(p)), 14),
  total() {
    const on = this.folders.filter(f => f.active), seen = on.map(f => this.at(f)), files = seen.reduce((a, c) => a + (c?.count || 0), 0), fresh = files - seen.reduce((a, c) => a + (c?.known || 0), 0);
    return !on.length ? 'No active folders' : n(on.length, 'folder') + (files ? ', ' + n(files, 'file') + (seen.includes(undefined) ? ' and counting' : fresh ? ', ' + num(fresh) + ' new' : ', no new files') : '');
  },
  button() { const b = $('[data-start]'); if (b) { b.textContent = Scan.busy() ? 'Add to queue' : 'Start scan'; $('[data-now]').hidden = !Scan.busy(); } },
  /* Only the numbers and previews change, so nothing you are typing is lost */
  show() { if (HERE !== 'new') return; $$('.folders li[data-i]').forEach(li => { const f = this.folders[li.dataset.i]; if (!f) return; $('.f-t em', li).textContent = this.words(f); const html = this.pics(f), s = $('.strip', li); if (s._html !== html) { s._html = html; s.innerHTML = html; } }); $('#new-total').textContent = this.total(); },
};
/* Folders that are not in the scan but seem to hold copies of what is. Known by file name only, so adding one is up to you */
const LEFT = {
  key: '', found: null, busy: false, failed: false, all: false, no: new Set(kept.get('dnm-left-out', [])),
  async look() {
    if (!Scans.list.length) await Scans.load().catch(() => {});
    if (HERE !== 'new') return;
    const on = NEW.folders.filter(f => f.active), known = [...new Set([...NEW.folders.filter(f => !f.active).map(f => f.path), ...Scans.list.flatMap(s => s.dirs)])];
    const ask = { folders: on.map(f => ({ path: f.path, recursive: f.recursive })), known, filters: NEW.file }, key = JSON.stringify([ask.folders.map(f => JSON.stringify(f)).sort(), [...known].sort(), NEW.file]);
    if (key === this.key) return this.draw();
    this.key = key; this.busy = on.length > 0; this.failed = false; if (!on.length) this.found = null; this.draw();
    const found = await API.post('/folders/left-out', ask).catch(() => null); // without folders it only ends the search before it
    if (this.key !== key) return; // the folders changed meanwhile, and that question has its own answer
    this.busy = false; this.failed = !found; this.found = found?.folders ? found : null; if (!this.found) this.key = ''; this.draw();
  },
  mute(p, on) { on ? this.no.add(plainPath(p)) : this.no.delete(plainPath(p)); kept.set('dnm-left-out', [...this.no]); this.draw(); },
  add(p) { const f = NEW.folders.find(x => plainPath(x.path) === plainPath(p)); if (f) { f.active = true; f.recursive = true; } else NEW.add(p); NEW.soon(); rebuild('.newp'); },
  draw() {
    const box = $('#left-out'); if (!box) return;
    const on = NEW.folders.filter(f => f.active), list = (this.found?.folders || []).filter(x => !on.some(f => f.recursive && inFolder(x.path, f.path))), open = list.filter(x => !this.no.has(plainPath(x.path))), muted = list.length - open.length, some = this.all ? open : open.slice(0, 5), slow = this.found?.unfinished || [];
    const words = this.busy ? 'Checking other folders for copies, by file name…' : this.failed ? 'Other folders could not be checked for copies.' : !this.found ? '' : (list.length ? '' : 'No other folders with likely copies found in earlier scans or next to these folders. ') + (slow.length ? 'Too large to check completely: ' + slow.slice(0, 3).join(', ') + (slow.length > 3 ? ' and ' + num(slow.length - 3) + ' more' : '') + '.' : '');
    box.hidden = !on.length || (!open.length && !words && !muted);
    box.innerHTML = (open.length ? '<h2>Not in this scan, but likely to hold copies</h2><ul>' + some.map((x, i) => `<li><div><b title="${esc(x.path)}">${esc(x.path)}</b><em>${x.cut ? 'At least ' : ''}${n(x.copies, 'file')} with the name of one in this scan</em></div><button data-add-left="${i}">Add</button><button class="icon" data-mute="${i}" aria-label="Don't suggest this folder" title="Don't suggest this folder">${icon('cross')}</button></li>`).join('') + '</ul>' : '')
      + (words ? '<p class="hint">' + esc(words) + '</p>' : '') + (open.length > some.length ? '<button data-left-all>Show ' + num(open.length - some.length) + ' more</button>' : '') + (muted && !this.busy ? '<button data-unmute>Show ' + n(muted, 'folder') + ' you turned down</button>' : '');
    $$('[data-add-left]', box).forEach(b => b.onclick = () => this.add(some[b.dataset.addLeft].path));
    $$('[data-mute]', box).forEach(b => b.onclick = () => { const p = some[b.dataset.mute].path; this.mute(p, true); toast('No longer suggested: ' + p, 'Undo', () => this.mute(p, false)); });
    const a = $('[data-left-all]', box), u = $('[data-unmute]', box); if (a) a.onclick = () => { this.all = true; this.draw(); }; if (u) u.onclick = () => list.forEach(x => this.mute(x.path, false));
  },
};
function fileWords(f = NEW.file) {
  const types = f.extensions.join(', '), w = [types ? 'Only ' + types + (f.includeVideos && f.includeImages ? ' and all videos' : '') : f.includeImages && f.includeVideos ? 'All pictures and videos' : f.includeImages ? 'All pictures, no videos' : 'Only videos'];
  if (f.minSizeKB && f.maxSizeMB) w.push('from ' + f.minSizeKB + ' KB to ' + f.maxSizeMB + ' MB'); else if (f.minSizeKB) w.push('from ' + f.minSizeKB + ' KB'); else if (f.maxSizeMB) w.push('up to ' + f.maxSizeMB + ' MB');
  if (f.dateFrom || f.dateTo) w.push(({ exif: 'taken ', both: 'taken and dated ' }[f.dateType] || 'dated ') + (f.dateFrom && f.dateTo ? 'from ' + f.dateFrom + ' to ' + f.dateTo : f.dateFrom ? 'since ' + f.dateFrom : 'up to ' + f.dateTo));
  if (!f.skipSystemFolders) w.push('including Windows folders'); if (f.excludePatterns.length) w.push('excluding ' + f.excludePatterns.join(', ')); if (f.onlyNew) w.push('only groups with new files'); if (f.readAgain) w.push('reading known files again'); return w.join(', ') + '.';
}

/* ── the log: every line, in the order it happened, so the newest is always the lowest ── */
const LOG = { warn: false };
const logOf = s => (s.log || []).map(l => [new Date(l.ts).toTimeString().slice(0, 8), l.message.replace(/^(\[\w+\]|⚠)\s*/, '').replace(/^ERROR: /, 'Failed: ').replace(/^Hashing:/, 'Reading:').replace(/^── (.*) ──$/, '$1'), /^(\[warn\]|⚠|ERROR)/.test(l.message)]);
const span = s => s < 60 ? Math.round(s) + ' s' : s < 3600 ? Math.floor(s / 60) + ' min ' + String(Math.floor(s % 60)).padStart(2, '0') + ' s' : Math.floor(s / 3600) + ' h ' + String(Math.floor(s % 3600 / 60)).padStart(2, '0') + ' min';

const PAGES = {
  new() {
    const F = NEW.folders, on = F.filter(f => f.active), f = NEW.file, part = [...Scan.all.values()].filter(s => s.canContinue).sort((a, b) => b.startedAt - a.startedAt)[0], earlier = Scan.all.size > 0 || Scans.list.some(s => s.dirs.length);
    const first = !F.length && !Scans.list.length;
    return { html: `<div class="newp"><header class="f-head"><h1>Folders</h1><span>${F.length ? on.length + ' of ' + F.length + ' active' : first ? 'Choose where to look for duplicates. A scan never changes your files.' : ''}</span>${F.length > 1 ? `<button data-every="1"${on.length === F.length ? ' disabled' : ''}>All on</button><button data-every=""${on.length ? '' : ' disabled'}>All off</button>` : ''}${earlier ? `<button data-earlier aria-haspopup="menu">Use folders from an earlier scan${icon('down')}</button>` : ''}</header>
      <ol class="folders">${F.map((x, i) => `<li draggable="true" data-i="${i}" class="${x.active ? '' : 'off'}"><span class="grip" title="Drag to change the order">${icon('grip')}</span><div class="f-t"><b title="${esc(x.path)}">${esc(x.path)}</b><em>${NEW.words(x)}</em></div><div class="strip">${NEW.pics(x)}</div><button class="icon eye" data-eye aria-pressed="${HID.set.has(x.path)}" title="${HID.set.has(x.path) ? 'Show previews' : 'Hide previews'}" aria-label="${HID.set.has(x.path) ? 'Show previews' : 'Hide previews'}">${icon(HID.set.has(x.path) ? 'hide' : 'eye')}</button><button class="sw" role="switch" data-sub aria-checked="${x.recursive}"><i></i>Subfolders</button><button class="sw" role="switch" data-use aria-checked="${x.active}"><i></i>${x.active ? 'Active' : 'Inactive'}</button><button class="icon" data-cut aria-label="Remove from list" title="Remove from list">${icon('cross')}</button></li>`).join('')}
        <li class="add-f"><form>${icon('plus')}<input id="add-folder" placeholder="Add a folder, or several separated by ;" spellcheck="false" aria-label="Add a folder"><button>Add</button>${ON_WINDOWS ? '<button type="button" data-browse>Browse…</button>' : ''}</form></li></ol>
      ${F.length > 1 ? '<p class="hint">Of identical files, the one from the folder highest in this list is kept. Drag to reorder.</p>' : ''}
      <section id="left-out" hidden></section>
      <section class="rule ${NEW.open ? 'open' : ''}"><button data-rule aria-expanded="${NEW.open}">${icon(NEW.open ? 'down' : 'right')}<span>${esc(fileWords())}</span><em>${NEW.open ? 'Close' : 'Change'}</em></button>
      ${NEW.open ? `<div class="rules"><div class="field"><span>What</span><div class="seg big" id="r-what"><button data-v="both">Pictures and videos</button><button data-v="images">Pictures</button><button data-v="videos">Videos</button></div></div>
        <div class="field"><span>Types</span><input data-k="extensions" class="wide" value="${esc(f.extensions.join(', '))}" placeholder="all, or for example jpg, png, webp"></div>
        <div class="field"><span>Size</span><div><input type="number" min="0" data-k="minSizeKB" value="${f.minSizeKB || ''}" placeholder="any" aria-label="From, KB"> KB to <input type="number" min="0" data-k="maxSizeMB" value="${f.maxSizeMB || ''}" placeholder="any" aria-label="To, MB"> MB</div></div>
        <div class="field"><span>Date of the</span><div><div class="seg" id="r-of"><button data-v="file">File</button><button data-v="exif">Photo</button><button data-v="both">Both</button></div><input type="date" data-k="dateFrom" value="${f.dateFrom || ''}" aria-label="From"> to <input type="date" data-k="dateTo" value="${f.dateTo || ''}" aria-label="To"></div></div>
        <div class="field top"><span>Exclude</span><textarea data-k="excludePatterns" rows="2" placeholder="One per line: Thumbs.db, *_thumb*, D:\\Backup">${esc(f.excludePatterns.join('\n'))}</textarea></div>
        <div class="field"><span></span><div><label><input type="checkbox" data-k="skipSystemFolders"${f.skipSystemFolders ? ' checked' : ''}> Exclude Windows folders</label><label title="Files no earlier scan has read"><input type="checkbox" data-k="onlyNew"${f.onlyNew ? ' checked' : ''}> Only groups with new files</label><label title="Also files an earlier scan has read. Takes longer. For this scan only"><input type="checkbox" data-k="readAgain"${f.readAgain ? ' checked' : ''}> Read known files again</label><button data-std>Reset to default</button></div></div></div>` : ''}</section></div>
      <div class="end"><div>${part && !Scan.busy() ? `<span class="unf">Unfinished: ${esc(part.folders.map(lastPart).join(', '))}, ${Math.round(Scan.part(part) * 100)}% done <button data-cont>Continue</button><button data-drop>Discard</button></span>` : ''}<span id="new-total">${NEW.total()}</span><button data-now title="The scan that is going on continues after it"${on.length ? '' : ' disabled'}${Scan.busy() ? '' : ' hidden'}>Scan now</button><button class="go" data-start${on.length ? '' : ' disabled'}>${Scan.busy() ? 'Add to queue' : 'Start scan'}</button></div></div>`,
    wire: r => {
      let from = null; const again = () => { NEW.soon(); rebuild('.newp'); };
      NEW.look(); LEFT.draw();
      $$('[data-every]', r).forEach(b => b.onclick = () => { F.forEach(x => { x.active = !!b.dataset.every; }); again(); });
      const e_ = $('[data-earlier]', r); if (e_) e_.onclick = async () => {
        await attempt(() => Scans.load()); if (!e_.isConnected) return; // the scan that was just started is in it too
        const state = s => !s.scan ? '' : Scan.isLive(s.scan) ? ', running' : ', unfinished';
        menu(e_, ['Switches these folders on, the others off', ...Earlier.sets(Scans.list).map(({ scan: s, label }) => [label, () => { const was = F.map(x => ({ ...x })); NEW.use(s.dirs); again(); toast(n(s.dirs.length, 'folder') + ' on, from ' + s.name + '.', 'Undo', () => { NEW.folders = was; again(); }); }, { note: s.name.split(',')[0] + state(s) }])], { right: true, wide: true });
      };
      $$('.folders li[data-i]', r).forEach(li => { const i = Number(li.dataset.i), x = F[i];
        $('[data-sub]', li).onclick = () => { x.recursive = !x.recursive; again(); }; $('[data-eye]', li).onclick = () => { HID.flip(x.path); again(); }; $('[data-use]', li).onclick = () => { x.active = !x.active; again(); };
        $('[data-cut]', li).onclick = () => { F.splice(i, 1); again(); toast('Removed from the list: ' + x.path, 'Undo', () => { NEW.folders.splice(i, 0, x); again(); }); };
        li.ondragstart = () => { from = i; }; li.ondragover = e => e.preventDefault(); li.ondrop = () => { if (from === null) return; F.splice(i, 0, F.splice(from, 1)[0]); again(); }; });
      $('.add-f form', r).onsubmit = e => { e.preventDefault(); const list = $('#add-folder').value.split(/[;\n]/).map(x => x.trim().replace(/^"|"$/g, '')).filter(Boolean), there = list.filter(p => !NEW.add(p)); again(); if (there.length) toast('Already in the list: ' + there.join(', ')); $('#add-folder').focus(); };
      const b_ = $('[data-browse]', r); if (b_) b_.onclick = async () => { const dir = await browse(); if (dir) { if (!NEW.add(dir)) toast('Already in the list: ' + dir); again(); } };
      $('[data-rule]', r).onclick = () => { NEW.open = !NEW.open; rebuild('.newp'); if (NEW.open) $('.newp').scrollTop = 1e5; };
      if (NEW.open) {
        segOn('r-what', f.includeImages && f.includeVideos ? 'both' : f.includeImages ? 'images' : 'videos'); segOn('r-of', f.dateType);
        $$('#r-what button').forEach(b => b.onclick = () => { f.includeImages = b.dataset.v !== 'videos'; f.includeVideos = b.dataset.v !== 'images'; again(); }); $$('#r-of button').forEach(b => b.onclick = () => { f.dateType = b.dataset.v; again(); });
        const read = { extensions: v => v.split(',').map(x => x.trim().replace(/^\./, '')).filter(Boolean), excludePatterns: v => v.split('\n').map(x => x.trim()).filter(Boolean), minSizeKB: v => Math.max(0, parseFloat(v) || 0), maxSizeMB: v => Math.max(0, parseFloat(v) || 0), dateFrom: v => v || null, dateTo: v => v || null };
        let wait; $$('.rules [data-k]', r).forEach(i => i.oninput = () => { f[i.dataset.k] = i.type === 'checkbox' ? i.checked : read[i.dataset.k](i.value); $('[data-rule] span', r).textContent = fileWords(); NEW.soon(); clearTimeout(wait); wait = setTimeout(() => { NEW.show(); NEW.look(); }, 700); });
        $('[data-std]', r).onclick = () => { NEW.file = { ...PLAIN }; again(); };
      }
      if (part && $('[data-cont]', r)) { $('[data-cont]', r).onclick = () => Scan.resume(part.id); $('[data-drop]', r).onclick = () => Scan.discard(part); }
      $('[data-start]', r).onclick = () => { NEW.timer ||= 1; Scan.start(); }; $('[data-now]', r).onclick = () => { NEW.timer ||= 1; Scan.start(true); };
    } };
  },

  /* ── the scan at work ── */
  run() {
    const s = Scan.now;
    if (!s) return { live: () => { if (Scan.now) go('run', true); else Queue.draw(); }, html: '<div class="first"><h1>No scan is running</h1><button class="go" data-go="new">New scan</button><section id="r-queue"></section></div>', wire: r => Queue.wire($('#r-queue', r)) };
    const live = Scan.isLive(s), state = Scan.down && live ? 'down' : s.status, p = s.progress || {}, done = s.status === 'done', ph = done ? 4 : Math.max(0, ['collect', 'hash', 'compare', 'save'].indexOf(p.phase || 'collect')), pct = done ? 100 : Math.round(Scan.part(s) * 100);
    const title = { running: 'Scanning', paused: 'Paused', done: 'Scan done', error: 'Scan failed', aborted: 'Scan stopped', interrupted: 'Scan interrupted', down: 'The app is not running' }[state];
    const gone = ((s.finishedAt || Date.now()) - s.startedAt) / 1000, sp = Scan.speed, told = p.left !== undefined, clips = !done && p.part === 'clips', rate = s.status !== 'running' || (ph !== 1 && !clips) ? 0 : told ? p.rate : sp.length > 1 && sp.at(-1)[0] - sp[0][0] > 1500 ? (sp.at(-1)[1] - sp[0][1]) / (sp.at(-1)[0] - sp[0][0]) * 1000 : 0, left = !(rate > 0) ? null : told ? p.left / 1000 : (p.total - p.current) / rate;
    const found = done ? s.groupCount : s.found, file = Scan.fileOf(s), can = live || (done ? found > 0 : !!s.interimFile || (s.canContinue && found > 0));
    const time = left === null ? '–' : left < 60 ? 'about ' + Math.max(5, Math.ceil(left / 5) * 5) + ' s' : 'about ' + (left < 5400 ? Math.ceil(left / 60) + ' min' : Math.round(left / 3600) + ' h');
    const facts = [[ph > 1 || !p.total ? (ph > 1 ? 'All' : '–') : num(p.current) + ' of ' + num(p.total), 'files read'], [num(found), 'groups found'], [gone ? span(gone) : '–', 'elapsed'], ...(clips ? [[num(p.current) + ' of ' + num(p.total), 'possible clips checked'], [time, 'left for clips']] : ph > 1 ? [] : [[rate ? (rate < 10 ? rate.toFixed(1) : num(Math.round(rate))) : '–', 'files per second'], [time, 'left for reading']])];
    const factsHtml = facts.map(([a, b]) => '<div><b>' + a + '</b><span>' + b + '</span></div>').join(''), stepsHtml = ['Finding files', 'Reading', 'Comparing', 'Saving'].map((w, i) => '<li class="' + (i < ph ? 'done' : i === ph ? 'now' : '') + '">' + (i < ph ? icon('tick') : '') + w + '</li>').join('');
    const log = logOf(s), warns = log.filter(l => l[2]).length, lines = log.filter(l => !LOG.warn || l[2]), logHtml = () => lines.map(l => '<li class="' + (l[2] ? 'warn' : '') + '"><time>' + l[0] + '</time><span>' + esc(l[1]) + '</span></li>').join('') || '<li><span>' + (LOG.warn ? 'No warnings.' : 'No log: the app was closed since.') + '</span></li>';
    const recent = (s.recent || []).filter(x => !HID.pic(x)), key = [s.id, state, ph, can, done && file, Queue.background].join('|');
    const live_ = () => {
      const box = $('.runp'); if (!box || box.dataset.key !== key) return go('run', true);
      Queue.draw(); $('#run-pct').textContent = done ? '' : pct + '%'; $('.runp .bar i').style.width = pct + '%'; $('.r-facts').innerHTML = factsHtml; const see = $('#see'); if (see && live) { see.disabled = !found; $('b', see).textContent = found ? num(found) : ''; }
      const L = $('#log'), last = lines.at(-1)?.join('|') + lines.length; if (L._last !== last) { const low = L.scrollHeight - L.scrollTop - L.clientHeight < 30; L.innerHTML = logHtml(); L._last = last; if (low) L.scrollTop = 1e6; } $('#w-warn').textContent = 'Warnings ' + warns;
      const st = $('.r-pics'); if (st._first !== recent[0]) { st._first = recent[0]; const have = new Map([...st.children].map(x => [x.dataset.p, x])); st.replaceChildren(...recent.map(x => { let i = have.get(x); if (!i) { i = new Image(); i.alt = ''; i.dataset.p = x; i.src = imgOf(x); } return i; })); }
    };
    return { live: live_, html: `<div class="runp" data-key="${esc(key)}"><section class="r-l"><header><h1>${title}</h1><b id="run-pct">${done ? '' : pct + '%'}</b></header><p class="r-dirs" title="${esc(s.folders.join(', '))}">${esc(s.folders.join(', '))}</p>
      <ol class="r-steps">${stepsHtml}</ol><div class="bar"><i style="width:${pct}%"></i></div><div class="r-facts">${factsHtml}</div>
      ${state === 'down' ? '<p>Progress is saved. This page updates when the app is back.</p>' : s.status === 'error' ? '<p class="bad">' + esc(s.error || '') + '</p>' : ''}${s.canContinue ? '<p>' + Scan.brokeOff(s) + '</p>' : ''}
      <div class="r-acts">${state === 'down' ? '' : live ? `<button class="go" id="see" data-s="look"${found ? '' : ' disabled'}>View results so far <b>${found ? num(found) : ''}</b></button><button data-s="pause">${icon(s.status === 'paused' ? 'play' : 'pause')}${s.status === 'paused' ? 'Resume' : 'Pause'}</button><div class="seg big" id="r-pace" role="group" aria-label="Speed"><button data-v="">Full speed</button><button data-v="1" title="Other programs go first, and fewer files are read at once. Takes longer">In the background</button></div>`
        : s.canContinue ? `<button class="go" data-s="again">Continue</button>${can ? '<button data-s="look">View results so far</button>' : ''}<button data-s="discard">Discard</button>` : done && file ? `<button class="go" data-s="look">${found ? 'View ' + n(found, 'group') : 'No duplicates found'}</button><button data-go="new">New scan</button>` : '<button class="go" data-go="new">New scan</button>'}</div>
      ${live && state !== 'down' ? '<div class="r-stop"><button data-s="stop"><b>Stop</b><em>Saves the results so far. You can continue later</em></button><button data-s="discard" class="danger-text"><b>Discard</b><em>Deletes this scan and its results</em></button></div>' : ''}
      <section id="r-queue"></section><div class="r-pics"></div></section>
      <section class="r-r"><header><h2>Log</h2><div class="seg big" role="group"><button data-w="0" class="${LOG.warn ? '' : 'on'}">All</button><button data-w="1" id="w-warn" class="${LOG.warn ? 'on' : ''}">Warnings ${warns}</button></div><button data-copy>Copy</button></header><ol id="log"></ol></section></div>`,
      wire: r => {
        Queue.wire($('#r-queue', r)); live_(); $('#log').scrollTop = 1e6; if (done) { Scan.see(s.id); drawBar(); }
        if ($('#r-pace', r)) { segOn('r-pace', Queue.background ? '1' : ''); $$('#r-pace button', r).forEach(b => b.onclick = () => attempt(() => API.scanInBackground(!!b.dataset.v))); }
        $$('[data-w]', r).forEach(b => b.onclick = () => { LOG.warn = b.dataset.w === '1'; go('run', true); });
        $('[data-copy]', r).onclick = () => { const text = (Scan.all.get(s.id)?.log || []).map(l => '[' + new Date(l.ts).toISOString() + '] ' + l.message).join('\n'); (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => toast('Log copied.'), () => toast('The browser does not allow copying here.')); };
        $$('[data-s]', r).forEach(b => b.onclick = () => { const d = b.dataset.s; d === 'again' ? Scan.resume(s.id) : d === 'discard' ? Scan.discard(s) : Scan[d](); });
      } };
  },

  /* ── exceptions: what is left out, and what files were marked as ── */
  remembered() {
    const marks = REM.marks || [], of = kind => marks.filter(m => m.kind === kind).map(m => ({ m, paths: [...m.a, ...(m.b || [])].map(f => f.path).filter(Boolean) }));
    const T = { aside: ['Ignored groups', S.aside], variant: ['Variants', of('variant')], duplicate: ['Duplicates', of('duplicate')], unrelated: ['Not related', of('unrelated')], ignored: ['Ignored pictures', S.ignored.map(p => ({ paths: [p], p }))], out: ['Removed from this scan', S.out] };
    const [name, list] = T[REM.tab], mark = !['aside', 'ignored', 'out'].includes(REM.tab), some = list.slice(0, REM.most);
    return { html: `<div class="wide-page"><header class="page-head"><h1>Exceptions</h1>${list.length > 1 ? '<button data-all>' + (mark ? 'Remove' : 'Restore') + ' all ' + num(list.length) + '</button>' : ''}</header><div class="tabs" role="tablist">${Object.entries(T).map(([k, [w, l]]) => `<button role="tab" aria-selected="${k === REM.tab}" class="${k === REM.tab ? 'on' : ''}" data-t="${k}">${w} <b>${REM.marks || ['aside', 'ignored', 'out'].includes(k) ? num(l.length) : ''}</b></button>`).join('')}</div>
      <ol class="kept">${some.map((x, i) => `<li><div class="strip big">${pics(x.paths, 10)}</div><footer><span>${REM.tab === 'ignored' ? longName(x.p, 20) : n(x.paths.length, 'file') + (x.paths.length > 10 ? ', 10 shown' : '')}</span><button data-look="${i}">View</button><button data-back="${i}">${mark ? 'Remove' : 'Restore'}</button></footer></li>`).join('') || `<li class="none">${{ aside: 'No ignored groups.', ignored: 'No ignored pictures.', out: 'No groups removed from this scan.' }[REM.tab] || 'No files marked as ' + name.toLowerCase() + '.'}</li>`}</ol>${list.length > some.length ? '<p class="more-row"><button data-more>Show more, ' + num(list.length - some.length) + ' left</button></p>' : ''}</div>`,
      wire: r => {
        const back = rows => attempt(async () => {
          if (REM.tab === 'aside') { await unignore(rows.map(x => x.paths)); S.aside = S.aside.filter(a => !rows.includes(a)); }
          else if (REM.tab === 'ignored') { const gone = rows.map(x => x.p); await unignore(gone.map(p => [p])); setOut(gone, false); S.ignored = S.ignored.filter(p => !gone.includes(p)); }
          else if (REM.tab === 'out') { S.out = S.out.filter(a => !rows.includes(a)); Saver.soon(); }
          else { for (const x of rows) await API.del('/relations/' + x.m.id); REM.marks = REM.marks.filter(m => !rows.some(x => x.m === m)); await relearn(); }
          refilter(); rebuild('#page'); toast(rows.length > 1 ? num(rows.length) + (mark ? ' marks removed.' : ' restored.') : mark ? 'Mark removed.' : 'Restored.');
        });
        if (!REM.marks) attempt(async () => { REM.marks = await API.get('/relations'); if (HERE === 'remembered') go('remembered', true); });
        $$('[data-t]', r).forEach(b => b.onclick = () => { REM.tab = b.dataset.t; REM.most = 60; go('remembered', true); }); $$('[data-look]', r).forEach(b => b.onclick = () => Compare.open(some[b.dataset.look].paths, null, { view: name }));
        $$('[data-back]', r).forEach(b => b.onclick = () => back([some[b.dataset.back]])); if ($('[data-more]', r)) $('[data-more]', r).onclick = () => { REM.most += 60; rebuild('#page'); };
        if ($('[data-all]', r)) $('[data-all]', r).onclick = () => ask({ title: (mark ? 'Remove all ' + num(list.length) + ' marks?' : 'Restore all ' + num(list.length) + '?'), body: '<p>' + name + '. This cannot be undone.</p>', yes: mark ? 'Remove all' : 'Restore all', then: () => back(list.slice()) });
      } };
  },

  /* ── a run with everything that can be set, and every file it touches in sight ── */
  cleanup() {
    const all = pool(), list = CLEAN.all ? all : inSight(), p = plan(list), d = S.dest, k = list.length, moves = d.keep === 'move';
    const pick = (now, name) => `<select data-how="${name}">${[['trash', 'Move to trash'], ['move', 'Move to folder'], ['delete', 'Delete permanently'], ['nothing', 'Do not move']].map(([v, w]) => `<option value="${v}"${v === now ? ' selected' : ''}>${w}</option>`).join('')}</select>`;
    const wall = files => files.length ? `<div class="thumbs">${files.slice(0, 60).map(f => `<figure><img alt="" loading="lazy" src="${imgOf(f.path)}"><figcaption>${longName(f.path, 10)}</figcaption></figure>`).join('')}</div>${files.length > 60 ? '<p class="hint">and ' + num(files.length - 60) + ' more</p>' : ''}` : '';
    const to = key => `<button class="path-b" data-to="${key}">${d[key] ? esc(d[key]) : 'Choose a folder…'}</button>`, removing = d.by ? Object.values(d.by) : [d.remove], lost = (removing.includes('move') && !d.removeTo) || (moves && !d.keepTo);
    return { html: `<div class="clean"><aside><button class="plain" data-go="results">${icon('left')}Back to results</button><h1>Run</h1>
      <div class="seg big"><button data-all="0" class="${CLEAN.all ? '' : 'on'}">${S.batch ? 'These ' + S.batch.length + ' files' : 'Groups shown, ' + num(inSight().length)}</button><button data-all="1" class="${CLEAN.all ? 'on' : ''}">All groups, ${num(all.length)}</button></div>
      <h2>Removed files</h2>${d.by ? [['same', 'Identical files'], ['alike', 'Similar'], ['clip', 'Clips']].map(([v, w]) => `<div class="field"><span>${w}, ${num(p.by[v])}</span>${pick(d.by[v], v)}</div>`).join('') : pick(d.remove, 'one')}
      <label><input type="checkbox" id="by"${d.by ? ' checked' : ''}> Set per match type</label>${removing.includes('move') ? to('removeTo') : ''}
      <h2>Kept files</h2><select id="keep"><option value="stay"${moves ? '' : ' selected'}>Keep in place</option><option value="move"${moves ? ' selected' : ''}>Move to folder</option></select>${moves ? to('keepTo') : ''}
      <h2>Options</h2><label><input type="checkbox" id="tree"${d.tree ? ' checked' : ''}> Recreate the folder structure</label>
      <h2>Protected files</h2>${d.protect.map((r, i) => `<div class="field prot"><select data-pt="${i}">${PROTECT.map(([v, w]) => `<option value="${v}"${v === r.type ? ' selected' : ''}>${w}</option>`).join('')}</select><input data-pv="${i}" value="${esc(r.value)}" aria-label="Value"><button class="icon" data-px="${i}" aria-label="Remove this rule">${icon('cross')}</button></div>`).join('')}<button data-add>Add a rule</button>
      <div class="clean-run"><p>${p.remove.length ? n(p.remove.length, 'file') + ', ' + mb(p.bytes) : 'No files to remove'}</p><button class="${p.remove.some(f => f.how === 'delete') ? 'danger' : 'go'}" data-run${p.acts && !lost ? '' : ' disabled'}>${lost ? 'Choose a folder first' : p.acts ? 'Run on ' + (S.batch && !CLEAN.all ? thePortion(1) : k === 1 ? 'this group' : 'these ' + num(k) + ' groups') : 'Nothing to run'}</button></div></aside>
      <section>${p.none.length ? `<h2 class="bad">${noneWords(p.none)} in ${n(p.none.length, 'group')}</h2>${wall(p.none.flatMap(filesOf))}` : ''}
      ${['trash', 'move', 'delete', 'nothing'].map(h => { const f = p.remove.filter(x => x.how === h); return f.length ? `<h2>${n(f.length, 'file')} ${{ trash: 'to the trash', move: 'to ' + esc(d.removeTo || 'a folder'), delete: 'deleted permanently', nothing: 'selected to remove, not moved' }[h]}</h2>${wall(f)}` : ''; }).join('')}
      <h2>${n(p.stay.length, 'file')} ${moves ? 'to ' + esc(d.keepTo || 'a folder') : 'kept in place'}${p.protect.length ? ', ' + num(p.protect.length) + ' of them protected' : ''}</h2>${wall(p.stay)}</section></div>`,
      wire: r => {
        const again = () => { saveDest(); rebuild('.clean > section'); }, askTo = (key, then) => askFolder('Which folder', 'Use this folder', d[key], v => { d[key] = v; then?.(); again(); });
        $$('[data-all]', r).forEach(b => b.onclick = () => { CLEAN.all = b.dataset.all === '1'; again(); });
        $$('[data-how]', r).forEach(s => s.onchange = () => { if (s.dataset.how === 'one') d.remove = s.value; else d.by[s.dataset.how] = s.value; again(); if (s.value === 'move' && !d.removeTo) askTo('removeTo'); });
        $('#by').onchange = e => { d.by = e.target.checked ? { same: d.remove, alike: d.remove, clip: d.remove } : null; again(); }; $('#keep').onchange = e => { d.keep = e.target.value; again(); if (d.keep === 'move' && !d.keepTo) askTo('keepTo'); };
        $('#tree').onchange = e => { d.tree = e.target.checked; saveDest(); }; $$('[data-to]', r).forEach(b => b.onclick = () => askTo(b.dataset.to));
        $('[data-add]', r).onclick = () => { d.protect.push({ type: 'folder', value: '' }); again(); $$('[data-pv]').pop().focus(); }; $$('[data-pt]', r).forEach(s => s.onchange = () => { d.protect[s.dataset.pt].type = s.value; again(); }); $$('[data-pv]', r).forEach(s => s.onchange = () => { d.protect[s.dataset.pv].value = s.value.trim(); again(); }); $$('[data-px]', r).forEach(b => b.onclick = () => { d.protect.splice(b.dataset.px, 1); again(); });
        $('[data-run]', r).onclick = () => tryRun(list);
      } };
  },

  settings() {
    const row = (h, p, b) => `<li><div><h2>${h}</h2><p>${p}</p></div><div class="row">${b}</div></li>`, at = p => ' Saved in <span class="where-k">' + esc(p) + '</span>', s = SET.storage, v = SET.version, h = SET.health;
    return { html: `<div class="settings"><h1>Settings</h1><ul>
      ${row('Colours', 'Light or dark: the round button at the top right.', '<div class="looks" role="group" aria-label="Colours">' + Object.entries(LOOKS).map(([k, [w, a, b, c]]) => { const on = document.documentElement.dataset.look === k; return '<button data-l="' + k + '" class="' + (on ? 'on' : '') + '" aria-pressed="' + on + '"><i style="background:linear-gradient(90deg,' + a + ' 0 40%,' + b + ' 40% 72%,' + c + ' 72%)"></i>' + w + '</button>'; }).join('') + '</div>')}
      ${row('Scan results', s ? n(s.scans.count, 'scan') + ', ' + mb(s.scans.bytes) + '.' + at(s.scans.path) : '…', '<button data-go="scans">Manage scans</button><button data-kept="scans">Change folder…</button>')}
      ${row('Scan cache', s ? (s.cache.count ? n(s.cache.count, 'file') + ', ' + mb(s.cache.bytes) + '. Makes the next scan of the same files faster.' : 'Empty.') + at(s.cache.path) : '…', '<button data-kept="cache">Change folder…</button><button data-forget' + (s?.cache.count ? '' : ' disabled') + '>Clear cache</button>')}
      ${row('Trash', s ? (s.trash.count ? n(s.trash.count, 'file') + ', ' + mb(s.trash.bytes) + '. Kept until you empty it.' : 'Empty.') + at(s.trash.path) : '…', '<button data-view' + (s?.trash.count ? '' : ' disabled') + '>View files</button><button data-empty' + (s?.trash.count ? '' : ' disabled') + '>Empty the trash…</button>')}
      ${row('Backup', 'Scan results, selections, exceptions and settings in one file. Pictures are not included.', '<button data-backup>Back up…</button><button data-restore>Restore…</button><button data-import>Import a scan…</button>')}
      ${row('DupeNoMore ' + (v ? esc(v.version) : ''), (v ? v.ok ? 'All program files are present.' : 'Missing program files: ' + esc(v.missing.join(', ')) + '.' : '') + (h ? h.ffmpegAvailable ? ' Videos are compared by what they show.' : ' ffmpeg was not found: videos are only matched as identical files.' : ''), '<button data-restart>Restart</button>')}</ul></div>`,
      wire: r => {
        const load = () => attempt(async () => { const [storage, version, health] = await Promise.all([API.get('/storage'), API.get('/version'), API.get('/health')]), was = JSON.stringify([SET.storage, SET.version, SET.health]); Object.assign(SET, { storage, version, health }); if (HERE === 'settings' && was !== JSON.stringify([storage, version, health])) rebuild('#page'); });
        if (!SET.fresh) { SET.fresh = true; load(); }
        $$('[data-l]', r).forEach(b => b.onclick = () => setLook(b.dataset.l));
        $$('[data-kept]', r).forEach(b => b.onclick = () => { const what = b.dataset.kept; askFolder(what === 'scans' ? 'Folder for scan results' : 'Folder for the scan cache', 'Use this folder', SET.storage?.[what].path, v => attempt(async () => { await API.post('/storage', { what, path: v }); await load(); toast('Folder changed. The files moved along.'); })); });
        $('[data-forget]', r).onclick = () => ask({ title: 'Clear the scan cache?', body: '<p>The next scan reads every file again. Results and selections are not changed.</p>', yes: 'Clear cache', then: () => attempt(async () => { await API.del('/cache'); await load(); toast('Cache cleared.'); }) });
        $('[data-view]', r).onclick = viewTrash; $('[data-empty]', r).onclick = () => { S.trash = SET.storage.trash; emptyTrash(load); };
        $('[data-backup]', r).onclick = () => { location.href = '/api/state/export'; };
        $('[data-restore]', r).onclick = () => pickFile('.zip', f => ask({ title: 'Restore this backup?', body: '<p>' + esc(f.name) + '. Settings, selections and exceptions are replaced by those in the backup.</p>', yes: 'Restore', then: () => attempt(async () => { await send('/api/state/import', f, 'application/zip'); toast('Backup restored.'); setTimeout(() => location.reload(), 800); }) }));
        $('[data-import]', r).onclick = () => pickFile('.json', f => attempt(async () => { const { filename } = await send('/api/results/import', f, 'application/json'); await Scans.open(filename); toast('Scan imported.'); }));
        $('[data-restart]', r).onclick = () => ask({ title: 'Restart DupeNoMore?', body: '<p>The page comes back by itself when it was started with start.bat.' + (Scan.busy() ? ' The scan that is running can be continued afterwards.' : '') + '</p>', yes: 'Restart', then: () => attempt(async () => { await Saver.now(); await API.post('/restart', {}); toast('Restarting…', null, null, 60000); const wait = () => fetch('/api/health').then(() => location.reload(), () => setTimeout(wait, 1000)); setTimeout(wait, 3000); }) });
      } };
  },

  /* ── search by what is in a picture ── */
  search() {
    const s = FIND, st = s.status, job = s.job, jobHtml = job ? `<div class="job"><p>${esc(job.title)}${job.status === 'running' ? job.progress ? ', ' + job.progress + '%' : '…' : job.status === 'error' ? ': failed. ' + esc(job.error || '') : ': done.'}</p><ol>${(job.log || []).slice(-40).map(l => '<li>' + esc(l.message) + '</li>').join('')}</ol></div>` : '';
    if (!st) return { html: '<div class="search"></div>', wire: () => attempt(async () => { s.status = await API.get('/clip/status'); if (HERE === 'search') go('search', true); }) };
    if (!st.available) return { html: `<div class="search"><div class="model"><h1>Search needs a one-time download</h1><p>About 350 MB from Hugging Face. After that it works without internet: your pictures never leave this computer.</p><div class="row"><button class="go" data-load${job?.status === 'running' ? ' disabled' : ''}>Download</button><button data-set-s aria-haspopup="dialog">Search options ${icon('down')}</button></div></div>${jobHtml}</div>`,
      wire: r => { $('[data-load]', r).onclick = () => runJob('Downloading', '/clip/download', {}); $('[data-set-s]', r).onclick = e => searchOptions(e.currentTarget); } };
    const had = st.stats?.existing || 0, hits = s.hits, like = !!s.like;
    return { html: `<div class="search"><form><input id="q" placeholder="Describe a picture: dog on a beach, sunset, sketch of a face" value="${esc(s.q)}" aria-label="Describe a picture"><button class="go">Search</button></form>
      <div class="row under"><button data-like>${like ? 'Similar to ' + esc(base(s.like)) : 'Search by picture…'}</button><label>Minimum match <input type="range" id="s-min" min="${like ? 50 : 5}" max="${like ? 99 : 50}" value="${like ? s.minLike : s.min}"><b id="s-min-b">${like ? s.minLike : s.min}%</b></label><span>${n(had, 'picture')} indexed${st.stats?.stale ? ', ' + num(st.stats.stale) + ' of them moved or deleted' : ''}.</span><button data-index>Index a folder…</button><button data-set-s aria-haspopup="dialog">Search options ${icon('down')}</button></div>${jobHtml}
      ${s.busy ? '<p class="hint start">Searching…</p>' : hits ? hits.length ? `<p class="hint">${n(hits.length, 'result')}</p><div class="found">${hits.map((h, i) => `<figure tabindex="0" data-i="${i}" title="${esc(h.path)}"><img alt="${esc(base(h.path))}" src="${imgOf(h.path)}"><figcaption>${Math.round(h.similarity * 100)}% ${longName(h.path, 10)}</figcaption></figure>`).join('')}</div>` : '<p class="hint start">No pictures found. Try a lower minimum match, or index more folders.</p>' : `<p class="hint start">${had ? 'Searches picture content, not file names.' : 'Index a folder first. After that you can search what is in its pictures.'}</p>`}</div>`,
      wire: r => {
        const find = () => attempt(async () => {
          if (!s.q && !s.like) return $('#q').focus(); s.busy = true; go('search', true);
          try { s.hits = (await API.get(s.like ? '/clip/search-similar?path=' + encodeURIComponent(s.like) + '&threshold=' + s.minLike / 100 + '&limit=' + s.most : '/clip/search?q=' + encodeURIComponent(s.q) + '&threshold=' + s.min / 100 + '&limit=' + s.most)).results || []; s.hits.forEach(h => EXTRA.set(h.path, { ...EXTRA.get(h.path), ...h })); }
          finally { s.busy = false; if (HERE === 'search') go('search', true); }
        });
        $('[data-set-s]', r).onclick = e => searchOptions(e.currentTarget);
        $('form', r).onsubmit = e => { e.preventDefault(); s.q = $('#q').value.trim(); s.like = null; find(); };
        $('[data-like]', r).onclick = () => ask({ title: 'Search by picture', yes: 'Search', body: '<label for="like-p">Path of a picture</label><input id="like-p" value="' + esc(s.like || '') + '" spellcheck="false">', then: d => { const p = $('#like-p', d).value.trim().replace(/^"|"$/g, ''); if (p) { s.like = p; s.q = ''; find(); } } });
        const m = $('#s-min', r); m.oninput = () => { s[like ? 'minLike' : 'min'] = Number(m.value); $('#s-min-b').textContent = m.value + '%'; }; m.onchange = () => { if (hits) find(); };
        $('[data-index]', r).onclick = () => askFolder('Index a folder', 'Index', '', (dir, d) => runJob('Indexing ' + dir, '/clip/index', { folderPath: dir, recursive: $('#ix-sub', d).checked }), '<label class="ask-l"><input type="checkbox" id="ix-sub" checked> Subfolders</label>');
        $$('.found figure', r).forEach(f => { const show = () => Compare.open(hits.map(h => h.path), hits[f.dataset.i].path, { view: 'Search' }); f.onclick = show; f.onkeydown = e => { if (e.key === 'Enter') show(); }; });
        if (!hits) $('#q').focus();
      } };
  },
};
const PROTECT = [['folder', 'in folder'], ['elsewhere', 'outside folder'], ['name', 'name has'], ['above', 'larger than, MB'], ['below', 'smaller than, MB']];
const REM = { tab: 'aside', most: 60, marks: null }, CLEAN = { all: false }, SET = {}, FIND = { q: '', like: null, hits: null, min: 20, minLike: 80, most: 20, status: null, job: null, busy: false };

/* Something the app works on for a while: shown until it is done */
function runJob(title, url, body) {
  return attempt(async () => {
    const { jobId } = await API.post(url, body); FIND.job = { title, status: 'running' };
    const step = async () => {
      const job = await API.get(url + '/' + jobId).catch(() => null); if (job) FIND.job = { ...job, title };
      if (!job || job.status === 'running') setTimeout(step, 800);
      else { if (job.result) toast(n(job.result.processed, 'picture') + ' indexed' + (job.result.skipped ? ', ' + num(job.result.skipped) + ' already were' : '') + '.'); FIND.status = await API.get('/clip/status').catch(() => FIND.status); if (job.status === 'done') FIND.job = null; }
      if (HERE === 'search') { const q = $('#q')?.value; go('search', true); if (q && $('#q')) $('#q').value = q; const l = $('.job ol'); if (l) l.scrollTop = 1e6; }
    };
    go('search', true); step();
  });
}
function searchOptions(b) {
  attempt(async () => {
    const { settings } = await API.getConfig();
    pop(b, '<div class="s-opt"><label>Show at most <select id="o-most">' + [10, 20, 50, 100].map(v => '<option' + (v === FIND.most ? ' selected' : '') + '>' + v + '</option>').join('') + '</select> results</label><label>Hugging Face token (optional, for a faster download)<input id="o-token" class="wide" type="password" value="' + esc(settings.huggingfaceToken || '') + '" placeholder="none" autocomplete="off"></label></div>', m => {
      $('#o-most', m).onchange = e => { FIND.most = Number(e.target.value); }; $('#o-token', m).onchange = e => attempt(async () => { await API.patchConfig({ settings: { huggingfaceToken: e.target.value.trim() } }); toast('Token saved.'); }); }, { right: true });
  });
}
function pickFile(type, then) { const i = document.createElement('input'); i.type = 'file'; i.accept = type; i.onchange = () => i.files[0] && then(i.files[0]); i.click(); }
async function send(url, file, type) { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': type }, body: file }), d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'The app could not read this file.'); return d; }
