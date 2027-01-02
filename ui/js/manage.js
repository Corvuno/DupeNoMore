'use strict';
/* Every saved scan with the facts to judge it by, to filter, tick and delete together. */
const MANAGE = {
  info: {}, at: null, checking: null, deleted: [], ticked: new Set(), anchor: null, find: '', show: 'all', sign: '',
  /* What of every result is still on the disk and still to do. The app looks; nothing is changed by it */
  check() {
    return this.checking ||= (async () => {
      try { await Saver.quietly(); this.info = await API.checkScans(); this.at = Date.now(); }
      catch (e) { toast(e.message, null, null, 8000); }
      finally { this.checking = null; }
      if (HERE === 'scans') this.paint();
    })();
  },
  async enter() { await Scans.load(); this.check(); await this.deletedNow(); },
  async deletedNow() { this.deleted = await API.deletedScans().catch(() => []); },
  /* Scans were deleted or brought back */
  async changed() {
    await this.deletedNow();
    if (HERE === 'scans') this.rebuild();
    await this.checking; this.check();
  },
  rebuild() { const typing = document.activeElement?.id === 'm-find'; rebuild('.scans .rows'); if (typing) $('#m-find').focus(); },
  /* While a scan goes on the numbers follow; one that starts or ends changes the list */
  signature: () => [...Scan.all.values()].map(s => s.id + s.status).join() + Queue.waiting.map(w => w.id).join(),
  live() {
    Queue.draw();
    for (const s of Scans.list) if (s.scan) s.scan = Scan.all.get(s.scan.id) || s.scan;      // as it is now, not as it was listed
    const now = this.signature(); if (now === this.sign) return this.paint();
    this.sign = now; Scans.load().then(() => { if (HERE !== 'scans') return; this.rebuild(); this.check(); }).catch(() => {});
  },

  /* ── what is known of one scan ── */
  facts(s) {
    const run = !!s.scan && Scan.isLive(s.scan), f = { state: run ? 'running' : !s.scan ? 'done' : Queue.has(s.scan.id) ? 'queued' : 'unfinished', away: [] };
    if (s.scan) {
      const pct = Math.round(Scan.part(s.scan) * 100) + '%';
      f.left_ = run ? 'Scanning, ' + pct : f.state === 'queued' ? 'In the queue' : 'Unfinished, ' + pct;
      f.words = run ? 'scanning, ' + pct : f.state === 'queued' ? 'in the queue' : 'unfinished, ' + pct + ' done';
      return f;
    }
    const i = this.info[s.file];
    if (!i) return Object.assign(f, { left_: this.checking ? 'Checking…' : n(s.groups, 'group'), words: n(s.groups, 'group') });
    const drive = i.away.map(r => r.replace(/[\\/]+$/, '') || r).join(', '), lost = !!i.files && i.missing === i.files;
    Object.assign(f, { info: i, away: i.away, left: i.left, empty: !i.left && !i.away.length });
    f.bare = f.empty || !!i.away.length;
    f.left_ = i.total ? num(i.left) + ' of ' + num(i.total) : 'No duplicates';
    f.nf = i.away.length ? 'Drive ' + drive + ' not connected' : !i.files ? '' : !i.missing ? 'None' : lost ? 'All ' + n(i.files, 'file') : n(i.missing, 'file');
    f.words = i.away.length ? 'drive ' + drive + ' not connected' : lost ? 'files not found' : !i.total ? 'no duplicates found' : i.left === i.total ? n(i.total, 'group') : num(i.left) + ' of ' + n(i.total, 'group') + ' left';
    return f;
  },
  strip(s, most) { return s.sample.filter(f => !HID.pic(f.path)).slice(0, most).map(f => { if (!fileAt.has(f.path)) EXTRA.set(f.path, f); return '<img alt="" loading="lazy" src="' + imgOf(f.path) + '">'; }).join(''); },
  says: s => [s.name, ...s.dirs, ...s.sample.map(f => f.path)].join('\n').toLowerCase(),

  /* ── which are shown, and which of those are ticked ── */
  SHOW: {
    all: ['All scans', () => true], left: ['Groups left', f => f.left > 0], empty: ['Empty', f => f.empty], again: ['Scanned again', f => !!f.again],
    unfinished: ['Unfinished', f => f.state === 'unfinished' || f.state === 'queued'], away: ['Drive not connected', f => f.away.length > 0],
  },
  /* Every scan with its facts, and whether the search and the filter let it through */
  all() {
    const again = Earlier.again(Scans.list.filter(s => !s.scan)), word = this.find.trim().toLowerCase();
    return Scans.list.map(s => { const f = this.facts(s); f.again = again.get(s.id); f.tickable = f.state === 'done' || f.state === 'unfinished'; f.found = this.says(s).includes(word);
      return { s, f, shown: f.found && this.SHOW[this.show][1](f) }; });
  },
  /* What Delete removes and what the count says: ticked, and on screen */
  chosen(all = this.all()) { return all.filter(x => x.shown && x.f.tickable && this.ticked.has(x.s.id)).map(x => x.s.id); },
  tick(id, range) {
    const order = this.all().filter(x => x.shown && x.f.tickable).map(x => x.s.id), on = !this.ticked.has(id);
    (range && this.anchor ? ReviewFilters.rangeBetween(order, this.anchor, id) : [id]).forEach(x => on ? this.ticked.add(x) : this.ticked.delete(x)); this.anchor = id; this.paint();
  },
  select(what) {
    const month = new Date(); month.setMonth(month.getMonth() - 1);
    const test = { all: () => true, empty: x => x.f.empty, old: x => x.s.at < +month, again: x => x.f.again, invert: () => true, none: () => true }[what];
    for (const x of this.all()) if (x.shown && x.f.tickable && test(x)) what === 'none' || (what === 'invert' && this.ticked.has(x.s.id)) ? this.ticked.delete(x.s.id) : this.ticked.add(x.s.id);
    this.paint();
  },

  openedOf(s) { const t = s.opened || this.info[s.file]?.opened; return t ? when(t).split(',')[0] : ''; },

  /* Only words, ticks and what is shown change, so the pictures and your place stay */
  paint() {
    const box = $('.scans'); if (!box) return;
    const all = this.all(), by = new Map(all.map(x => [x.s.id, x])), set = (el, text) => { if (el.textContent !== text) el.textContent = text; };
    $$('li[data-id]', box).forEach(li => {
      const x = by.get(li.dataset.id); if (!x) return; const { s, f, shown } = x, on = shown && f.tickable && this.ticked.has(s.id);
      li.hidden = !shown; li.classList.toggle('sel', on); $('.tick', li)?.setAttribute('aria-checked', on);
      set($('.who em', li), f.again ? 'Scanned again, ' + f.again.name : '');
      const cells = { left: f.left_, nf: f.nf || '', sel: f.info ? f.info.selected ? n(f.info.selected, 'file') : 'None' : '', opened: s === Scans.now ? 'Now' : this.openedOf(s) };
      for (const [k, v] of Object.entries(cells)) { const el = $('[data-c=' + k + ']', li); set(el, v); el.classList.toggle('zero', /^(0 of|No|None)/.test(v)); }
      // Pictures that are not there any more are not shown
      const strip = $('.strip', li), html = f.bare ? '' : this.strip(s, 16); if (strip._html !== html) { strip._html = html; strip.innerHTML = html; }
    });
    $$('[data-show]', box).forEach(b => { const k = b.dataset.show; b.classList.toggle('on', k === this.show); set($('span', b), String(all.filter(x => x.f.found && this.SHOW[k][1](x.f)).length)); });
    const count = this.chosen(all).length, away = [...new Set(all.flatMap(x => x.f.away))].map(r => r.replace(/[\\/]+$/, '') || r);
    set($('.chosen', box), n(count, 'scan') + ' selected'); $('.chosen', box).classList.toggle('none', !count);
    const del = $('[data-del]', box); set(del, count ? 'Delete ' + n(count, 'scan') : 'Delete'); del.disabled = !count;
    $('[data-sel=empty]', box).disabled = !!this.checking || !this.at; $('[data-check]', box).disabled = !!this.checking;
    const checked = this.at ? when(this.at) : '';
    set($('.said', box), this.checking ? 'Checking…' : !this.at ? '' : 'Checked ' + checked.replace(/^(Today|Yesterday)/, w => w.toLowerCase()) + '.' + (away.length ? ' Drive ' + away.join(', ') + (away.length > 1 ? ' are' : ' is') + ' not connected.' : ''));
    const gone = $('[data-deleted]', box); gone.hidden = !this.deleted.length; set($('span', gone), 'Deleted scans ' + this.deleted.length);
  },

  /* ── deleted scans: bring one back, or delete them all for good ── */
  deletedMenu(b) {
    menu(b, ['Bring back', this.deleted.length > 1 && ['All ' + this.deleted.length, () => attempt(() => Scans.restore(this.deleted.map(d => d.key)))], ...this.deleted.map(d => [when(d.scannedAt) + ', ' + d.folders.map(lastPart).join(', ') + (d.unfinished ? ', unfinished' : ''), () => attempt(() => Scans.restore([d.key]))]), null,
      ['Delete permanently', () => ask({ title: 'Delete permanently?', body: '<p>' + n(this.deleted.length, 'deleted scan') + '. They cannot be brought back. Your files are not changed.</p>', yes: 'Delete permanently', danger: true, then: () => attempt(async () => { await API.purgeScans(); await this.changed(); toast('Deleted permanently.'); }) }), { danger: true }]], { wide: true });
  },
};

PAGES.scans = () => {
  const M = MANAGE; M.sign = M.signature();
  const row = s => { const f = M.facts(s), can = f.state === 'done' || f.state === 'unfinished';
    return `<li data-id="${esc(s.id)}" title="${esc(s.dirs.join('\n'))}">${can ? `<button class="tick" role="checkbox" aria-label="Select ${esc(s.name)}"><i>${icon('tick')}</i></button>` : '<span></span>'}
      <div class="who"><b>${esc(s.name)}</b><span>${esc(s.dirs.map(lastPart).join(', '))}</span><em></em></div><div class="strip whole"></div><span data-c="left"></span><span data-c="nf"></span><span data-c="sel"></span><span data-c="opened"></span>
      <div class="go-to">${f.state === 'unfinished' ? '<button class="go" data-do="continue">Continue</button>' : '<button data-do="open">Open</button>'}${f.state === 'running' ? '<span class="icon" style="width:32px"></span>' : `<button class="icon" data-do="more" aria-label="More" title="More">${icon('dots')}</button>`}</div></li>`; };
  return { html: `<div class="scans"><aside><h3>Show</h3>${Object.entries(M.SHOW).map(([k, [w]]) => `<button class="f" data-show="${k}">${w}<span></span></button>`).join('')}
      <h3>Select</h3><div class="two">${[['all', 'All shown'], ['empty', 'Empty'], ['old', 'Older than a month'], ['again', 'Scanned again'], ['invert', 'Invert'], ['none', 'Unselect']].map(([k, w]) => `<button data-sel="${k}">${w}</button>`).join('')}</div>
      <h3>Files</h3><button data-check>Check files on disk</button><span class="said" role="status"></span>
      <div class="acts-end"><span class="chosen"></span><button class="danger" data-del></button><button data-deleted aria-haspopup="menu"><span></span>${icon('down')}</button></div></aside>
    <main><div class="ph"><h1>Scans</h1><span>${Scans.list.length}</span><input id="m-find" type="search" placeholder="Search by folder, file or date" aria-label="Search scans" spellcheck="false" value="${esc(M.find)}"></div><section id="r-queue"></section>
    ${Scans.list.length ? `<div class="hd"><span></span><span>Scan</span><span></span><span>Groups left</span><span>Not found</span><span>Your selection</span><span>Last opened</span><span></span></div><ol class="rows">${Scans.list.map(row).join('')}</ol>`
      : `<div class="nothing"><p>No scans yet.</p><button class="go" data-go="new">New scan</button></div>`}</main></div>`,
  wire: r => {
    $('#m-find', r).oninput = e => { M.find = e.target.value; M.paint(); };
    $('aside', r).onclick = e => { const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
      if (d.show) { M.show = d.show; M.paint(); } else if (d.sel) M.select(d.sel); else if (d.check !== undefined) { M.check(); M.paint(); }
      else if (d.del !== undefined) attempt(() => Scans.remove(M.chosen())); else if (d.deleted !== undefined) M.deletedMenu(b); };
    Queue.wire($('#r-queue', r));
    const list = $('.rows', r); if (list) list.onclick = e => { const b = e.target.closest('button'), li = e.target.closest('li'); if (!b || !li) return; const s = Scans.get(li.dataset.id); if (!s) return;
      if (b.classList.contains('tick')) return M.tick(s.id, e.shiftKey);
      const d = b.dataset.do;
      const f = MANAGE.facts(s);
      if (d === 'open') Scans.view(s); else if (d === 'continue') Scan.resume(s.scan.id);
      else menu(b, [s.name, ...(s.scan ? [['Open', () => Scans.view(s)], ...(s.file && f.state !== 'running' ? Scans.rows(s) : [['Scan these folders again', () => { NEW.use(s.dirs); go('new'); }]]), ['Delete scan', () => attempt(() => Scans.remove([s.id])), { danger: true }]] : Scans.rows(s))], { right: true }); };
    M.paint();
  } };
};
