/* remembered.js — everything the user told the app to remember, with the way back:
 * groups set aside for later, what pictures are to each other, and ignored pictures. */

const Remembered = (() => {
  const TABS = [
    ['aside',     'Set aside',   'Groups you set aside to look at later. They stay out of the results and Run leaves them alone, until you put them back.'],
    ['variant',   'Variants',    'Pictures you marked as variants. They are always shown together, and one of each stays when you keep the best.'],
    ['duplicate', 'Duplicates',  'Pictures you marked as duplicates. They are always shown together.'],
    ['unrelated', 'Not related', 'Pictures you marked as not related. They are never put in one group.'],
    ['ignored',   'Ignored pictures', 'Single pictures you ignored. Run leaves them alone.'],
  ];
  const STEP = 50, THUMBS = 12;
  let box = null, tab = 'aside', shown = STEP, rows = {}, changed = false, onChange = null, before = null;

  const nameOf = p => (p || '').split(/[\\/]/).pop();

  /** done is called once on closing, when something was taken back. */
  async function open(done) {
    onChange = done; changed = false; shown = STEP; before = document.activeElement;
    try { await load(); } catch (e) { toast(e.message, 'error'); return; }
    if (!rows[tab].length) tab = TABS.find(([k]) => rows[k].length)?.[0] || 'aside';
    if (!box) build();
    draw();
    box.classList.remove('hidden');
    box.querySelector('.rem-close').focus();
  }

  async function load() {
    const [ignored, marks] = await Promise.all([API.get('/ignore'), API.get('/relations')]);
    rows = Object.fromEntries(TABS.map(([k]) => [k, []]));
    ignored.forEach((e, index) => rows[e.paths.length > 1 ? 'aside' : 'ignored'].push({ index, date: e.date, a: e.paths.map(path => ({ path, there: true })) }));
    rows.aside.reverse(); rows.ignored.reverse();
    marks.forEach(m => rows[m.kind].push(m));
  }

  function build() {
    box = html('<div class="rem-overlay hidden" role="dialog" aria-modal="true" aria-label="Remembered"><div class="rem-panel">' +
      '<div class="rem-head"><h2>Remembered</h2><button class="btn btn-ghost btn-sm rem-close">Close</button></div>' +
      '<div class="rem-tabs"></div><p class="rem-about"></p><div class="rem-list"></div></div></div>');
    document.body.appendChild(box);
    box.addEventListener('click', async e => {
      if (e.target === box || e.target.closest('.rem-close')) { close(); return; }
      const t = e.target.closest('[data-tab]'), back = e.target.closest('[data-back]'), pic = e.target.closest('[data-open]');
      if (t) { tab = t.dataset.tab; shown = STEP; draw(); }
      else if (back) { back.disabled = true; await takeBack(rows[tab][Number(back.dataset.back)]); }
      else if (e.target.closest('.rem-more')) { shown += STEP; draw(); }
      else if (pic) fetch('/api/open-image?path=' + encodeURIComponent(pic.dataset.open)).catch(() => {});
    });
    // Before the page's own keys, which would move through the groups behind it
    document.addEventListener('keydown', e => {
      if (box.classList.contains('hidden')) return;
      e.stopPropagation();
      if (e.key === 'Escape') close();
      if (e.key !== 'Tab') return;
      const stops = [...box.querySelectorAll('button:not(:disabled)')], first = stops[0], last = stops[stops.length - 1];
      if (e.shiftKey ? document.activeElement === first : document.activeElement === last) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    }, true);
  }

  function close() {
    box.classList.add('hidden');
    before?.focus?.();
    if (changed) onChange?.();
  }

  async function takeBack(row) {
    try {
      await API.del(row.id ? '/relations/' + row.id : '/ignore/' + row.index);
      changed = true;
      await load();
    } catch (e) { toast(e.message, 'error'); }
    draw();
  }

  function draw() {
    const [, , about] = TABS.find(([k]) => k === tab), list = rows[tab], mark = !['aside', 'ignored'].includes(tab);
    box.querySelector('.rem-tabs').innerHTML = TABS.map(([k, label]) =>
      '<button class="chip' + (k === tab ? ' active' : '') + '" data-tab="' + k + '" aria-pressed="' + (k === tab) + '">' + label + ' <span class="chip-count">' + rows[k].length + '</span></button>').join('');
    box.querySelector('.rem-about').textContent = about;
    const pics = files => '<div class="rem-pics">' + files.slice(0, THUMBS).map(f =>
      '<button class="rem-pic" data-open="' + escH(f.path) + '" title="' + escH(f.path + (f.there ? '' : '\nNot found on disk')) + '">' +
      '<img loading="lazy" src="/api/thumbnail?path=' + encodeURIComponent(f.path) + '" alt="" onerror="this.remove()"><span>' + escH(nameOf(f.path)) + '</span></button>').join('') +
      (files.length > THUMBS ? '<span class="rem-rest">and ' + (files.length - THUMBS) + ' more</span>' : '') + '</div>';
    box.querySelector('.rem-list').innerHTML = !list.length ? '<p class="rem-none">Nothing here.</p>' :
      list.slice(0, shown).map((r, k) => '<div class="rem-row"><div class="rem-files">' + pics(r.a) +
        (r.b ? '<div class="rem-with">' + (tab === 'unrelated' ? 'not related to' : 'and ' + tab + 's of them') + '</div>' + pics(r.b) : '') + '</div>' +
        '<div class="rem-side"><span>' + escH(r.date || '') + '</span><button class="btn btn-ghost btn-sm" data-back="' + k + '">' + (mark ? 'Remove mark' : 'Put back') + '</button></div></div>').join('') +
      (list.length > shown ? '<button class="btn btn-ghost btn-sm rem-more">Show ' + Math.min(STEP, list.length - shown) + ' more</button>' : '');
  }

  return { open };
})();
