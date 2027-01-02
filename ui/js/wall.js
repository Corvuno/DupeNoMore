'use strict';
/* The wall: whole pictures, larger where a group is small. Tiles are kept, so nothing flashes.
   Only the page is laid out, and a row is filled when it comes near the screen. */
const tiles = new Map(), GAP = 8, PAD = 10, CAP = 70, MORE = 85;
const ratio = f => (f.width || 4) / (f.height || 3);
const roomH = () => innerHeight - 84 - (S.panel ? 0 : 50);
const rowHeight = () => { const H = roomH(); return [0, H - 136, (H - 236) / 2, (H - 360) / 3, (H - 480) / 4][S.size]; };

/* A clip and its longer video show the same moment, so you see at a glance whether it is right */
function momentOf(f, g) {
  if (f.clip) return f.clip.seconds / 2;
  const c = isClip(g) && g.matches.find(m => m.clip?.of === f.path); return c ? c.clip.start + c.clip.seconds / 2 : 0;
}
function tile(f, g) {
  const at = Math.round(momentOf(f, g) * 10) / 10, key = (at || g.isFixed ? g.id + ' ' + at + ' ' : '') + f.path;      // a file can be in two groups
  let t = tiles.get(key);
  if (!t) {
    t = document.createElement('figure'); t.className = 'tile'; t.dataset.p = f.path; t.tabIndex = -1;
    t.innerHTML = '<div class="pic">' + (f.unopened ? noPicture(f.path).outerHTML : '<img decoding="async" alt="' + esc(base(f.path)) + '" src="' + imgOf(f.path, 'wall', at) + '">') + (at ? '<span class="moment">at ' + clock(at) + '</span>' : '') + '</div><figcaption></figcaption>';
    tiles.set(key, t);
  }
  return t;
}
function draw(top) { if ($('#results').hidden) return drawBar(); drawPanel(); drawBar(); drawHead(); drawGrow(); drawGone(); drawPickbar(); drawWall(top); }

/* ── laying out ── */
let _see = null; const _fill = new WeakMap();
const fill = row => { const f = _fill.get(row); if (!f) return; _fill.delete(row); _see?.unobserve(row); f(); };
function drawWall(top) {
  const wall = $('#wall'), list = onPage(), at = wall.scrollTop, had = document.activeElement?.dataset?.p, W = wall.clientWidth - 24;
  if (tiles.size > 3000) tiles.clear();
  _see?.disconnect(); _see = new IntersectionObserver(es => { const rows = es.filter(e => e.isIntersecting).map(e => e.target); rows.forEach(fill); if (rows.length) paint(); }, { root: wall, rootMargin: '900px 0px' });
  for (const x of [$('#p-select'), $('#foot')]) x.inert = S.grid;
  if (S.grid) return drawGrid(wall);
  if (!list.length) { wall.replaceChildren(emptyScreen()); wall.scrollTop = 0; return; }
  const out = document.createDocumentFragment(), byFam = S.sort === 'together' && !S.batch;
  for (let i = 0; i < list.length;) {
    let j = i + 1; const fam = byFam ? list[i].fam : null; if (fam !== null && fam !== undefined) while (j < list.length && list[j].fam === fam) j++;
    if (fam === null || fam === undefined) { while (j < list.length && (list[j].fam === null || list[j].fam === undefined || !byFam)) j++; shelvesOf(list.slice(i, j), W).forEach(s => out.append(shelf(s))); }
    else { const set = list.slice(i, j), box = document.createElement('section'); box.className = 'family'; box.append(famHead(set, S.families.get(fam) || set)); shelvesOf(set, W - 18).forEach(s => box.append(shelf(s))); out.append(box); }
    i = j;
  }
  if (S.sheets.length > 1 && !S.batch) { const f = document.createElement('div'); f.className = 'pager end-pager'; f.innerHTML = pager(); out.append(f); }
  wall.replaceChildren(out); wall.scrollTop = top === true ? 0 : at;
  const h = wall.clientHeight + 300, y0 = wall.scrollTop - 300; $$('.shelf', wall).forEach(r => { if (r.offsetTop + r.offsetHeight > y0 && r.offsetTop < y0 + h + 300) fill(r); else _see.observe(r); });
  if (had) $$('.tile', wall).find(t => t.dataset.p === had)?.focus({ preventScroll: true });
  if (!$('.tile[tabindex="0"]', wall)) { const f = $('.tile', wall); if (f) f.tabIndex = 0; }
  paint();
}
/* Every picture on the page has the same height. Only one that is wider than the wall gives way */
const wideOf = (fs, h) => fs.reduce((a, f) => a + Math.round(h * ratio(f)) + 8, 0) + (fs.length - 1) * GAP;
/* A group on its own is as large as fits the screen */
function rowsOf(g, W) {
  if (!g.isBatch) return rowsAt(g, W, Math.floor(rowHeight()));
  const most = roomH() - 136; for (let H = most; H > rowHeight(); H -= 12) { const r = rowsAt(g, W, H); if (r.reduce((a, [, h]) => a + h + CAP + 16, 0) <= most + CAP + 16) return r; }
  return rowsAt(g, W, Math.floor(rowHeight()));
}
function rowsAt(g, W, H) {
  const room = W - PAD * 2, rows = []; let row = [];
  for (const f of filesOf(g)) { if (row.length && wideOf([...row, f], H) > room) { rows.push(row); row = []; } row.push(f); }
  if (row.length) rows.push(row);
  return rows.map(r => [r, r.length === 1 ? Math.min(H, Math.floor((room - 8) / ratio(r[0]))) : H]);
}
function shelvesOf(list, W) {
  const shelves = []; let cur = null, used = 0;
  for (const g of list) {
    if (isCollapsed(g)) { shelves.push([{ g, rows: [], wide: W }]); cur = null; continue; }
    const rows = rowsOf(g, W), wide = Math.min(W, Math.max(Math.max(...rows.map(([fs, h]) => wideOf(fs, h))) + PAD * 2, 300)), it = { g, rows, wide };
    if (rows.length > 1) { it.wide = W; shelves.push([it]); cur = null; continue; }
    if (cur && used + 12 + wide <= W) { cur.push(it); used += 12 + wide; } else { shelves.push(cur = [it]); used = wide; }
  }
  return shelves;
}
/* A row of groups. Its height is known before it is filled, so scrolling stays true */
function shelf(s) {
  const row = document.createElement('div'); row.className = 'shelf'; row._gs = s.map(x => x.g);
  const two = s.some(x => x.rows.length && x.wide < 850), tall = x => x.rows.reduce((a, [, h]) => a + h + 8 + CAP + (S.details ? MORE : 0), 0) + (x.rows.length - 1) * 8; row.classList.toggle('two', two);
  row.style.height = (s[0].rows.length ? 8 + (two ? 54 : 28) + Math.max(...s.map(tall)) : 28) + 'px';
  _fill.set(row, () => row.append(...s.map(x => { const el = sheet(x.g, x.rows); if (x.rows.length) { el.style.width = x.wide + 'px'; el.style.flex = 'none'; } return el; })));
  return row;
}
const collapsed = new Set(), isCollapsed = g => collapsed.has(g.source) && !g.isBatch;
/* What the buttons for the whole portion work on: every page of it, but not what is collapsed */
const inSight = () => shown().filter(g => !isCollapsed(g));

/* Groups that resemble each other, side by side under one line */
function famHead(set, whole) {
  const h = document.createElement('header'), files = set.reduce((a, g) => a + filesOf(g).length, 0), away = whole.length - set.length; h.className = 'fam-h'; h._set = set; h._whole = whole;
  h.innerHTML = '<b>' + (set.length === 1 ? 'Similar groups elsewhere' : set.length + ' similar groups') + '</b><span>' + n(files, 'file') + '</span>' + (away > 0 ? '<button data-f="show">' + away + ' more on other pages or filtered out' + '</button>' : '')
    + (set.length > 1 ? '<span class="fam-t"><button data-f="one">View together</button><span>Merge as</span><button data-f="duplicate">Duplicates</button><button data-f="variant">Variants</button><button data-f="unrelated">Not related</button></span>' : '');
  return h;
}
function familyDo(what, set, whole) {
  if (what === 'show') { viewOnly(whole, set[0]); return draw(true); }
  if (what === 'one') { S.batch = set.flatMap(paths); return draw(true); }
  together(what, set);
}
/* Groups put together, or told apart. Between the groups it is one mark each, inside them nothing changes */
function together(kind, set) {
  const marks = kind === 'duplicate' ? [[set.flatMap(paths)]] : set.flatMap((g, i) => set.slice(i + 1).map(h => [paths(g), paths(h)]));
  return remark(kind, marks, n(set.length, 'group') + (kind === 'unrelated' ? ' marked as not related.' : ' merged as ' + KIND[kind].toLowerCase() + '.'));
}
/* marks: [files] about every two of them, or [files, others] about each of the first with each of the others.
   Every scan remembers them, by what is in the files */
function remark(kind, marks, words) {
  const files = l => l && l.map(p => ({ code: fileOf(p).md5, path: p })), file = SCAN.file;
  if (!marks.flat(2).filter(Boolean).every(p => fileOf(p).md5)) return toast('Only pictures and videos can be marked.');
  return attempt(async () => {
    const ids = []; let known;
    try { for (const [a, b] of marks) { const r = await API.post('/relations', { kind, a: files(a), b: files(b), result: file }); ids.push(r.id); known = r.known; } }
    finally { if (ids.length) knowNow(known, file); }
    S.picked.clear(); keepPortion();
    toast(words, 'Undo', () => attempt(async () => { for (const id of ids) await API.del('/relations/' + id); await relearn(); keepPortion(); }));
  });
}
function knowNow(known, file) { if (file !== SCAN.file) return; S.known = known; S.rev++; _pool = null; firstMarks(); Saver.soon(); }
const relearn = async () => { const file = SCAN.file; if (file) knowNow((await API.get('/relations/in/' + encodeURIComponent(file))).known, file); };

function sheet(g, rows) {
  const s = document.createElement('section'), files = filesOf(g), a = shares(g.matches), lo = Math.min(...a), hi = Math.max(...a);
  s.className = 'sheet'; s.dataset.g = g.source;
  const how = g.isBatch ? 'viewed separately' : isClip(g) ? 'Clips and their longer video' : isSame(g) ? 'Identical files' : a.length ? (!lo ? 'Up to ' + hi : lo === hi ? lo : lo + ' to ' + hi) + '% match' : g.lost ? 'no undamaged copy in this scan' : g.isOne ? (g.away ? '' : 'the other files are gone') : 'Merged manually';
  const near = g.alsoLike.length + g.clips.length, can = canMark(g), inDirs = dirsOf(g), off = g.away ? dirsOf(g.full).filter(d => S.off.has(d)) : [], several = inDirs.length > 1, here = files.length > 1 && dirs().length > 1 && !several, B = (d, w, t = '') => '<button data-g-do="' + d + '"' + (t ? ' title="' + t + '"' : '') + '>' + w + '</button>';
  s.innerHTML = '<header><span class="how">' + files.length + (files.length === 1 ? (isClip(g) ? ' video' : ' file') : isClip(g) ? ' videos' : ' files') + '<em>' + how + '</em>' + (g.variants ? '<em>' + n(g.variants, 'variant') + '</em>' : '') + (here ? '<em title="' + esc(inDirs[0]) + '">' + esc(dirName(inDirs[0])) + '</em>' : several ? '<em class="apart" title="' + esc(inDirs.join('\n')) + '">' + inDirs.length + ' folders</em>' : '') + '</span>'
    + (g.away ? '<span class="away" title="' + esc(off.join('\n')) + '">' + 'Off: ' + g.away + ' more in ' + (off.length === 1 ? esc(dirName(off[0])) : off.length + ' folders') + '</span>' : '')
    + (g.isOne && !g.lost ? '<button class="rm1" data-g-do="drop" title="Take this group out of this scan. The file stays where it is">Remove group</button>' : '')
    + (leftOut(g) ? '<button class="like" data-g-do="whole" title="Files the match filter leaves out. Show the whole group">' + leftOut(g) + ' more in this group</button>' : '')
    + (near ? '<button class="like" data-g-do="like">' + near + ' similar elsewhere</button>' : '')
    + (g.isBatch ? '' : '<span class="g-tools">' + B('best', 'Best') + B('off', 'Unselect') + B('later', 'Ignore group', 'Hide this group. Restore it under Exceptions') + B('only', 'View group', 'Show only this group') + (can && files.length > 1 ? '<i></i><span>Mark all as</span><button class="as" data-g-do="as" aria-haspopup="menu">Mark all as' + icon('down') + '</button>' + B('duplicate', 'Duplicates', 'Mark all as duplicates, in every scan') + B('variant', 'Variants', 'Mark all as variants, in every scan') + B('unrelated', 'Not related', 'Mark all as not related, in every scan') : '') + '<button class="icon" data-g-do="more" aria-haspopup="menu" title="More" aria-label="More for this group">' + icon('dots') + '</button></span>') + '</header>';
  if (isCollapsed(g)) { s.classList.add('shut'); return s; }
  const px = files.map(f => (f.width || 0) * (f.height || 0)), sizes = files.map(f => Math.round((f.size || 0) / 5120)), worth = quality(g), why = worth.length ? AutoSelect.why(AutoSelect.sound(files)) : '';
  for (const [list, h] of rows) {
    const r = document.createElement('div'); r.className = 'pics';
    for (const f of list) {
      const t = tile(f, g), i = files.indexOf(f), w = Math.round(h * ratio(f));
      t.style.width = w + 8 + 'px'; $('.pic', t).style.height = h + 8 + 'px'; t.dataset.w = w < 170 ? 's' : w < 385 ? 'm' : 'l'; t.classList.toggle('clip', !!f.seconds);
      const date = madeOn(f) ? new Date(madeOn(f)).toLocaleDateString('sv') : '', takenOn = f.exif_date ? String(f.exif_date).slice(0, 10) : '', odd = takenOn && date && Math.abs(Date.parse(takenOn) - madeOn(f)) > 30 * 864e5;
      const differs = (all, v) => new Set(all).size > 1 ? v === Math.max(...all) ? 'more' : 'less' : '';
      const alike = Grouping.percent(f), facts = f.unopened ? ['<span>' + (f.lost ? 'Damaged, first ' + mb(f.lost) + ' missing' : "Can't be opened") + '</span>', '<span>' + mb(f.size) + '</span>'] : f.seconds ? ['<span>' + icon('play') + (f.clip ? 'from ' + clock(f.clip.start) + ', ' + clock(f.clip.seconds) + ' long' : clock(f.seconds) + ' long') + '</span>', '<span>' + mb(f.size) + '</span>']
        : [...(f.width ? ['<span class="' + differs(px, px[i]) + '">' + f.width + '×' + f.height + '</span>'] : []), '<span class="' + differs(sizes, sizes[i]) + '">' + mb(f.size) + '</span>', ...(worth[i] && w > 200 ? ['<span class="' + (worth[i] === 'best quality' ? 'more' : 'less') + '">' + (why && w < 260 && worth[i] === 'best quality' ? 'best' : worth[i]) + '</span>' + (why && worth[i] === 'best quality' ? '<span class="why">' + why + '</span>' : '')] : [])];
      const A = (d, ic, word, tip, cls = '') => '<button data-do="' + d + '" tabindex="-1" class="' + cls + '" title="' + tip + '" aria-label="' + tip + '">' + icon(ic) + '<span>' + word + '</span></button>';
      $('figcaption', t).innerHTML = '<div class="c1"><button class="mk" data-do="mark" tabindex="-1"></button>' + longName(f.path) + '</div>'
        + '<div class="c2">' + (f.picture ? '<span class="var">Variant ' + f.picture + '</span>' : '') + facts.join('') + ((several || g.isOne && dirs().length > 1) && !S.details ? '<span class="dir" title="' + esc(folder(f.path)) + '">' + esc(dirName(dirOf(f.path))) + '</span>' : '') + '</div>'
        + (S.details ? '<div class="c3"><span>' + esc(folder(f.path)) + '</span><span>' + (!i ? 'first of the group' : g.isFixed && f.reason ? esc(f.reason) : alike === null ? 'merged manually' : alike + '% match' + (f.differs ? ', ' + f.differs : '')) + '</span><span' + (odd ? ' class="odd" title="The file date and the camera date are more than 30 days apart"' : '') + '>' + date + (takenOn ? ', taken ' + takenOn : '') + (odd ? ' (dates differ)' : '') + '</span><span>' + (f.found ? Grouping.CHECKS.map((c, k) => c.name.split(' ').pop().toLowerCase() + ' ' + (f.found[k] < 0 ? '–' : f.found[k])).join(', ') : '&nbsp;') + '</span></div>' : '')
        + '<div class="acts">' + A('lock', 'lock', 'Lock', 'Keep and lock', 'a-lock') + A('open', 'open', 'Open', 'Open in viewer') + A('folder', 'folder', 'Folder', 'Show in folder') + A('name', 'name', 'Name', 'Use this name for the kept file') + A('hide', 'hide', 'Ignore', 'Ignore this picture in every scan') + '<i></i><button data-do="off" tabindex="-1" class="a-off" title="Unselect" aria-label="Unselect">' + icon('off') + '</button><button data-do="more" tabindex="-1" class="a-more" aria-haspopup="menu" title="More" aria-label="More for this picture">' + icon('dots') + '</button><button class="tickbox" data-do="pick" tabindex="-1" role="checkbox" title="Pick" aria-label="Pick this picture">' + icon('tick') + '</button></div>';
      r.append(t);
    }
    s.append(r);
  }
  return s;
}
const clock = s => Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0');
function quality(g) {
  if (isClip(g)) return []; const all = filesOf(g), files = AutoSelect.sound(all); if (!files.every(f => f.quality && !unmeasured(f)) || (g.isBatch && files.length > 1)) return [];
  const held = AutoSelect.holds(files), top = Math.max(...held);
  if (top - Math.min(...held) <= .05) return [];
  const words = held.map(h => top - h < .01 ? 'best quality' : top - h <= AutoSelect.NO_LESS ? 'equal quality' : top - h <= 2 ? 'slightly lower' : 'lower quality');
  return all.map(f => words[files.indexOf(f)]);
}

/* Marks only: nothing moves, nothing is rebuilt */
function paint() {
  for (const t of $$('#wall .tile')) {
    const p = t.dataset.p, m = S.marks[p] || '', lock = S.locked.has(p), on = S.picked.has(p), b = $('.mk', t);
    t.classList.toggle('keep', m === 'keep'); t.classList.toggle('remove', m === 'remove'); t.classList.toggle('picked', on); t.classList.toggle('locked', lock);
    b.innerHTML = icon(lock ? 'lock' : m === 'keep' ? 'tick' : 'cross') + '<span>' + (m === 'keep' ? 'Keep' : 'Remove') + '</span>'; b.setAttribute('aria-label', (m || 'not selected') + (lock ? ', locked' : '') + ', ' + base(p));
    const L = $('.a-lock', t); L.setAttribute('aria-pressed', lock); $('span', L).textContent = lock ? 'Unlock' : 'Lock'; L.title = lock ? 'Unlock' : 'Keep and lock'; $('.a-off', t).disabled = !m || lock;
    $('.tickbox', t).setAttribute('aria-checked', on);
  }
}

/* ── the line above the wall: where you are, and how it is shown ── */
const pageNumbers = (k, at) => { const s = new Set([0, k - 1, at - 1, at, at + 1].filter(i => i >= 0 && i < k)); if (k <= 7) for (let i = 0; i < k; i++) s.add(i); const a = [...s].sort((x, y) => x - y); return a.flatMap((x, i) => i && x - a[i - 1] > 1 ? [null, x] : [x]); };
function pager() { const k = S.sheets.length; if (k < 2 || S.batch) return ''; return '<button class="icon" data-pg="' + (S.page - 1) + '"' + (S.page ? '' : ' disabled') + ' aria-label="Previous page" title="Previous page ( [ )">' + icon('left') + '</button>' + pageNumbers(k, S.page).map(i => i === null ? '<span>…</span>' : '<button data-pg="' + i + '"' + (i === S.page ? ' class="on" aria-current="page"' : '') + '>' + (i + 1) + '</button>').join('') + '<button class="icon" data-pg="' + (S.page + 1) + '"' + (S.page < k - 1 ? '' : ' disabled') + ' aria-label="Next page" title="Next page ( ] )">' + icon('right') + '</button>'; }
function toPage(i) { if (i < 0 || i >= S.sheets.length || i === S.page) return false; S.page = i; drawHead(); drawWall(true); return true; }
/* How the results are shown, the same for every scan */
const saveLook = () => kept.set('dnm-view', { size: S.size, per: S.per, details: S.details, panel: S.panel, folders: S.folders, open: S.open });
const SIZES = ['', 'Largest', 'Large', 'Medium', 'Small'];
function leaveGroup() {
  if (S.grid) return closeGrid();
  if (!S.batch) { const g = leaveOnly(); draw(true); if (g) toGroup(g); return Places.soon(); }
  const p = S.batch?.[0]; S.batch = null; draw(); const g = p && groupOf(p); if (g) toGroup(g);
}
function drawHead() {
  const apart = S.batch || S.f.only || S.grid, h = $('#wall-head'), k = shown().length, before = S.sheets.slice(0, S.page).reduce((a, p) => a + p.length, 0), here = onPage().length, L = x => x.toLocaleString('en');
  $('#results').classList.toggle('closed', !S.panel);
  h.innerHTML = '<button id="t-panel" title="Filters open or shut (F)">' + icon('panel') + (S.panel ? 'Hide' : 'Filters' + (active().length + !!S.off.size ? ' (' + (active().length + !!S.off.size) + ' on)' : '')) + '</button>' + (apart ? '<button id="t-back" title="Back (Esc)">' + icon('left') + (S.batch && S.f.only ? 'Back to similar groups' : 'Back to all groups') + '</button>' : '<button id="t-scan" aria-haspopup="dialog" title="Open, continue or delete a scan"></button>') + '<span class="wh-c">' + (S.grid ? '' : S.batch ? 'Only ' + n(S.batch.length, 'picture') : !k ? '' : S.sheets.length > 1 ? 'Group ' + L(before + 1) + ' to ' + L(before + here) : '') + '</span><div class="pager">' + pager() + '</div>'
    + (S.batch ? '' : '<button id="t-per" aria-haspopup="menu">' + (S.per ? S.per + ' a page' : 'All on one page') + icon('down') + '</button>') + '<i></i>' + (inSight().length ? '<button id="t-all" aria-haspopup="menu" title="Ignore, remove or move all of these at once">' + allName() + icon('down') + '</button>' : '') + '<button id="t-sort" aria-haspopup="menu">' + SORTS[S.sort][0] + icon('down') + '</button><div class="seg" id="t-size" role="group" aria-label="Picture size">' + [4, 3, 2, 1].map(v => '<button data-v="' + v + '" title="' + SIZES[v] + ' pictures" aria-label="' + SIZES[v] + ' pictures"><s style="width:' + (18 - v * 3) + 'px;height:' + (18 - v * 3) + 'px"></s></button>').join('') + '</div><button id="t-details" class="' + (S.details ? 'on' : '') + '" aria-pressed="' + S.details + '">Details</button><button id="t-keys" aria-haspopup="dialog">Shortcuts</button>';
  segOn('t-size', S.size); drawPair(); h.classList.toggle('grid', S.grid);
  $('#t-panel').onclick = () => { S.panel = !S.panel; saveLook(); draw(); }; $('#t-details').onclick = () => { S.details = !S.details; saveLook(); draw(); };
  if (apart) $('#t-back').onclick = leaveGroup; else { $('#t-scan').onclick = e => scanPicker(e.currentTarget); drawScanName(); }
  if (!S.batch) $('#t-per').onclick = e => menu(e.currentTarget, ['Groups on a page', ...[25, 50, 100, 250, 0].map(v => [v ? String(v) : 'All', () => { const g = onPage()[0]; S.per = v; saveLook(); refilter(); S.page = Math.max(0, g ? pageOf(g.source) : 0); draw(true); }, { on: S.per === v }])]);
  if ($('#t-all')) $('#t-all').onclick = e => allMenu(e.currentTarget, inSight());
  $('#t-sort').onclick = e => menu(e.currentTarget, Object.entries(SORTS).map(([v, [w]]) => [w, () => { S.sort = v; S.page = 0; refilter(); draw(true); Places.soon(); }, { on: S.sort === v }]));
  $$('#t-size button').forEach(b => b.onclick = () => { S.size = Number(b.dataset.v); saveLook(); draw(); });
  $('#t-keys').onclick = e => pop(e.currentTarget, '<dl class="keys">' + KEYS.map(([k, w]) => k ? '<dt>' + k.split(' ').map(x => '<kbd>' + x + '</kbd>').join(' ') + '</dt><dd>' + w + '</dd>' : '<h4>' + w + '</h4>').join('') + '</dl>', null, { right: true });
}
/* Looking at a scan that still runs: it only changes when you say so */
function drawGrow() {
  const b = $('#grow'), s = Scan.now, mine = !!s && !!SCAN.file && s.interimFile === SCAN.file; b.hidden = !mine; if (!mine) { b.dataset.t = ''; return; }
  const pct = Math.round(Scan.part(s) * 100) + '%', extra = (s.found || 0) - Scan.taken, done = s.status === 'done', more = done || extra !== 0;
  const words = Scan.down ? 'The app is not running.' : done ? 'The scan is done. These are earlier results of it.' : (s.status === 'paused' ? 'The scan is paused at ' + pct : Scan.isLive(s) ? 'Scan running, ' + pct : 'The scan stopped at ' + pct) + '. These are the results so far.', off = !done && !Scan.isLive(s), btn = off ? 'Continue scan' : done ? 'Load all results' : extra > 0 ? 'Load ' + n(extra, 'new group') : 'Load new results';
  if (b.dataset.t !== words + btn + more) { b.dataset.t = words + btn + more; b.innerHTML = '<span>' + words + '</span><button class="go" data-g="' + (off ? 'on' : 'in') + '"' + ((off || more) && !Scan.down ? '' : ' disabled') + '>' + btn + '</button><button data-g="to">View scan</button>'; }
  b.onclick = e => { const x = e.target.closest('[data-g]'); if (x) x.dataset.g === 'in' ? Scan.look() : x.dataset.g === 'on' ? Scan.resume(s.id) : go('run'); };
}
/* Files that were moved or deleted since the scan */
const missingNow = () => SCAN.missing ? [...SCAN.missing].filter(p => fileAt.has(p) && !fileOf(p).out) : [];
function drawGone() {
  const b = $('#gone'), k = SCAN.goneSeen ? 0 : missingNow().length; b.hidden = !k; if (!k) return;
  const away = SCAN.away || [], words = n(k, 'file') + ' not found on disk. ' + (away.length ? 'Drive ' + away.join(', ') + ' is not connected.' : 'Moved or deleted since the scan.');
  b.innerHTML = '<span>' + esc(words) + '</span>' + (away.length ? '' : '<button class="go" data-n="out">Remove from results</button>') + '<button data-n="hide">Hide</button>';
  b.onclick = e => { const x = e.target.closest('[data-n]'); if (!x) return; if (x.dataset.n === 'out') checkDisk(); else { SCAN.goneSeen = true; drawGone(); } };
}
async function lookMissing(file) {
  const r = await API.lookMissing(file).catch(() => null); if (!r || SCAN.file !== file) return;
  SCAN.missing = new Set(r.gone); SCAN.away = r.away; $$('.nopic').forEach(s => { if (SCAN.missing.has(s.dataset.p)) notThere(s); }); if (r.gone.length) drawGone();
}
function emptyScreen() {
  const d = document.createElement('div'); d.className = 'empty'; const all = pool(), on = active(), off = S.off.size && !all.length && inAll().length;
  const done = S.lastRun && S.next, rows = done && S.next.onTop ? [S.next, ...ready()] : ready();
  d.innerHTML = '<header><h1>' + (off ? (S.off.size === dirs().length ? 'All folders are off' : 'No groups left in these folders') : !all.length ? (groups().length || S.lastRun ? 'All groups done' : Scan.busy() && Scan.mine() ? 'Nothing found yet' : 'No duplicates found') : done ? 'These groups are done' : 'No groups found') + '</h1><p>' + (done || (S.lastRun && !all.length) ? 'Last run: ' + esc(runText(S.lastRun)) + '. ' : on.length ? 'Filters: ' + esc(on.map(x => x[0]).join(', ')) + '. ' : '')
    + (all.length ? n(all.length, 'group') + ' left.' : '') + '</p>' + (done && S.lastRun.can ? '<button data-e="undo">' + icon('undo') + 'Undo run</button>' : '') + (off ? '<button data-e="dirs">Show all folders</button>' : on.length && !done ? '<button data-e="all">Clear filters</button>' : '') + '</header>'
    + '<ol class="portions">' + rows.map((r, i) => '<li><button data-r="' + i + '"><span><b>' + (done && !i ? 'Next: ' : '') + esc(r.name) + '</b><em>' + n(r.list.length, 'group') + ', ' + n(r.list.reduce((a, g) => a + filesOf(g).length, 0), 'file') + '</em></span><span class="strip">' + r.list.slice(0, 9).map(g => '<img alt="" src="' + imgOf(g.source) + '">').join('') + '</span></button></li>').join('') + '</ol>';
  d.onclick = e => { const r = e.target.closest('[data-r]'), x = e.target.closest('[data-e]');
    if (r) { S.page = 0; takePortion(rows[r.dataset.r]); draw(true); } else if (x?.dataset.e === 'undo') undoLast(); else if (x?.dataset.e === 'dirs') { setOff([]); refilter(); draw(true); Saver.soon(); } else if (x) { S.f = emptyFilter(); refilter(); draw(true); } };
  return d;
}

/* ── folders against each other: a screen of its own, only when asked for ── */
const pairName = ({ a, b }) => a === b ? 'Within ' + dirName(a) : dirName(a) + ' and ' + dirName(b);
function openGrid() { if (S.pair) leavePair(); S.batch = null; S.grid = true; draw(true); Places.soon(); }
function closeGrid() { S.grid = false; draw(true); }
function goPair(x) { takePair(x); S.grid = false; draw(true); Saver.soon(); }
function drawGrid(wall) {
  const all = pairs(), list = dirs().filter(d => !S.off.has(d)), most = Math.max(1, ...all.map(x => x.list.length)), get = new Map(all.flatMap((x, i) => [[x.a + '|' + x.b, i], [x.b + '|' + x.a, i]]));
  const cell = (a, b) => { const i = get.get(a + '|' + b), k = i === undefined ? 0 : all[i].list.length; return '<td' + (a === b ? ' class="self"' : '') + '>' + (k ? '<button data-p="' + i + '" style="--p:' + Math.round(k / most * 100) + '%" title="' + esc(pairName(all[i])) + ': ' + n(k, 'group') + '">' + k.toLocaleString('en') + '</button>' : '') + '</td>'; };
  const box = document.createElement('div'); box.className = 'over' + (list.length > 12 ? ' many' : '');
  box.innerHTML = !all.length ? '<p>' + (list.length ? 'These folders have no groups.' : 'All folders are off.') + '</p>'
    : '<section><table class="mx"><tr><td class="all"></td>' + list.map(d => '<th class="c" scope="col" title="' + esc(d) + '"><span>' + esc(dirName(d)) + '</span></th>').join('') + '</tr>' + list.map(a => '<tr><th class="row" scope="row" title="' + esc(a) + '"><b>' + esc(lastPart(a)) + '</b><em>' + esc(parentOf(a)) + '</em></th>' + list.map(b => cell(a, b)).join('') + '</tr>').join('') + '</table><p>Each number is how many groups have files in both folders. Outlined: groups with two or more files in that folder itself.</p></section>'
    + '<section><ol class="portions">' + all.slice(0, 60).map((x, i) => '<li><button data-p="' + i + '"><span><b>' + esc(pairName(x)) + '</b><em>' + n(x.list.length, 'group') + '</em></span><span class="strip">' + x.list.slice(0, 6).map(g => '<img alt="" loading="lazy" src="' + imgOf(filesOf(g).find(f => [x.a, x.b].includes(dirOf(f.path))).path) + '">').join('') + '</span></button></li>').join('') + '</ol></section>';
  box.onclick = e => { const b = e.target.closest('[data-p]'); if (b) goPair(all[b.dataset.p]); };
  wall.replaceChildren(box); wall.scrollTop = 0;
}
/* The line above the pictures of two folders: which two, and on to the next */
function drawPair() {
  const line = $('#pairline'); line.hidden = !S.pair || S.grid || !!S.batch; if (line.hidden) return;
  const all = pairs(), at = all.findIndex(x => x.a === S.pair.a && x.b === S.pair.b), step = (d, html, name) => { const x = all[at + d]; return '<button data-to="' + (at + d) + '"' + (x ? ' title="' + esc(pairName(x)) + '"' : ' disabled') + ' aria-label="' + name + '">' + html + '</button>'; };
  line.innerHTML = '<button data-back>' + icon('left') + 'Overview</button><b>' + esc(pairName(S.pair)) + '</b><span>' + n(shown().length, 'group') + '</span><i></i>' + step(-1, icon('left'), 'Previous folders') + (at < 0 ? '' : '<span>' + (at + 1) + ' of ' + all.length + '</span>') + step(1, 'Next' + icon('right'), 'Next folders');
  line.onclick = e => { const b = e.target.closest('button'); if (!b) return; 'back' in b.dataset ? openGrid() : goPair(all[b.dataset.to]); };
}
/* A group with one file left goes with one click */
function dropOne(g) {
  if (g.away) return takeOut([g]);
  const was = S.left; S.left = S.left.filter(p => p !== g.source); keepPortion(); Saver.soon(); toast('Group removed from this scan.', 'Undo', () => { S.left = was; keepPortion(); Saver.soon(); });
}

/* ── what you have in hand ── */
let between = true;
function drawPickbar() {
  const bar = $('#pickbar'), p = [...S.picked], live = p.filter(x => !fileOf(x).out); bar.hidden = !live.length; if (!live.length) return;
  const two = live.length > 1, gs = shown().filter(g => paths(g).some(x => S.picked.has(x)));
  bar.innerHTML = '<b>' + live.length + ' picked</b><button data-b="compare"' + (two || gs.length ? '' : ' disabled') + '>Compare</button><button class="strong" data-b="only">View only these</button><i></i><button data-b="keep">Keep</button><button data-b="remove">Remove</button><button data-b="off">Unselect</button><button data-b="lock">Lock</button><button data-b="move">Move to a folder…</button><i></i>'
    + '<button data-b="between" aria-haspopup="menu">' + (between ? 'With each other' : 'With the rest of the group') + icon('down') + '</button>' + ['duplicate:Duplicates', 'variant:Variants', 'unrelated:Not related'].map(k => { const [v, w] = k.split(':'); return '<button data-b="kind" data-k="' + v + '"' + (between && !two ? ' disabled' : '') + '>' + w + '</button>'; }).join('')
    + '<i></i>' + (S.batch ? '' : gs.length > 1 ? '<button data-b="join" aria-haspopup="menu">Merge their ' + gs.length + ' groups' + icon('down') + '</button>' : '') + (S.batch ? '' : '<button data-b="later">' + (gs.length === 1 ? 'Ignore group' : 'Ignore ' + gs.length + ' groups') + '</button>') + '<button class="icon" data-b="clear" aria-label="Clear picked" title="Clear (Esc)">' + icon('cross') + '</button>';
  bar.onclick = e => { const b = e.target.closest('button'); if (!b) return; const all = live.slice();
    ({ compare: () => Compare.open(all.length > 1 ? all : paths(gs[0]), all[0]), only: () => { S.batch = all; S.picked.clear(); draw(true); },
      keep: () => doMarks(() => all.forEach(x => setMark(x, 'keep'))), remove: () => doMarks(() => all.forEach(x => setMark(x, 'remove'))), off: () => doMarks(() => all.forEach(x => setMark(x, null))), lock: () => doMarks(() => all.forEach(lock), n(all.length, 'file') + ' kept and locked'), move: () => moveFiles(all),
      between: () => menu(b, [['With each other', () => { between = true; drawPickbar(); }, { on: between }], ['With the rest of the group', () => { between = false; drawPickbar(); }, { on: !between }]]), join: () => menu(b, ['All files in these groups', ['As duplicates', () => together('duplicate', gs)], ['As variants', () => together('variant', gs)]]),
      kind: () => mark(b.dataset.k, all, between ? null : gs.flatMap(paths).filter(x => !S.picked.has(x))), later: () => { S.picked.clear(); setAside(gs); }, clear: () => { S.picked.clear(); paint(); drawPickbar(); } })[b.dataset.b]?.(); };
}
/* A mark that every scan remembers. The app's own grouping reads it. */
const KIND = { duplicate: 'Duplicates', variant: 'Variants', unrelated: 'Not related' };
function mark(kind, a, b) {
  if (b && !b.length) return;
  return remark(kind, [[a, b]], KIND[kind] + ': ' + n(a.length + (b ? b.length : 0), 'file') + ', applies to every scan.');
}
function keepPortion() { refilter(); draw(); }

/* ── the mouse ── */
let anchor = null, pickAnchor = null;
const order = () => onPage().flatMap(paths);
function togglePick(p, range) { const on = !S.picked.has(p); (range && pickAnchor ? ReviewFilters.rangeBetween(order(), pickAnchor, p) : [p]).forEach(x => on ? S.picked.add(x) : S.picked.delete(x)); pickAnchor = p; paint(); drawPickbar(); }
function toggleMark(p, range) {
  if (S.locked.has(p)) return toast('This file is locked.');
  const next = markOf(p) === 'keep' ? 'remove' : 'keep'; remember();
  (range && anchor ? ReviewFilters.rangeBetween(order(), anchor, p) : [p]).forEach(x => setMark(x, next)); anchor = p; paint(); drawPanel();
}
const groupOf = p => onPage().find(g => paths(g).includes(p)) || shown().find(g => paths(g).includes(p));
function onlyThis(p) { const g = groupOf(p); doMarks(() => paths(g).forEach(x => setMark(x, x === p ? 'keep' : 'remove'))); }
function toggleLock(p) { doMarks(() => { if (S.locked.has(p)) S.locked.delete(p); else lock(p); }); }
function ignore(p) {
  return attempt(async () => {
    await ignoring([[p]]); const left = S.left.slice(); dropFiles([p]); S.ignored.unshift(p); refilter(); draw(); Saver.soon();
    toast('Picture ignored in every scan. See Exceptions.', 'Undo', () => attempt(async () => { await unignore([[p]]); S.left = left; setOut([p], false); S.ignored = S.ignored.filter(x => x !== p); refilter(); draw(); Saver.soon(); }));
  });
}
function giveName(p) {
  const g = groupOf(p), stays = filesOf(g).find(x => x.path !== p && S.marks[x.path] === 'keep'); if (!stays) return toast('Select a file to keep in this group first.');
  return renameFiles([[stays.path, stemOf(base(p)) + extOf(base(stays.path))]], done => 'Kept file renamed to ' + base(done[0].to) + '.');
}
const inViewer = p => attempt(() => API.get('/open-image?path=' + encodeURIComponent(p))), inExplorer = p => attempt(() => API.get('/open-file?path=' + encodeURIComponent(p)));
const groupDo = (what, g, b) => ({ best: async () => { if (await measured([g])) doMarks(() => markBest([g])); }, off: () => doMarks(() => paths(g).forEach(p => setMark(p, null))), later: () => setAside([g]), only: () => { S.batch = paths(g); draw(true); }, whole: () => { S.batch = paths(g.whole); draw(true); }, drop: () => dropOne(g), more: () => groupMenu(b, g), like: () => likeMenu(b, g), as: () => menu(b, ['Mark all as, in every scan', ...Object.entries(KIND).map(([k, w]) => [w, () => mark(k, paths(g))])]) })[what]?.() ?? (KIND[what] && mark(what, paths(g)));
function wireWall() {
  const wall = $('#wall');
  $('#wall-wrap').addEventListener('click', e => { const p = e.target.closest('[data-pg]'); if (p) toPage(Number(p.dataset.pg)); });
  wall.addEventListener('click', e => {
    const gd = e.target.closest('[data-g-do]'), t = e.target.closest('.tile'), fd = e.target.closest('[data-f]');
    if (fd) { const h = fd.closest('.fam-h'); return familyDo(fd.dataset.f, h._set, h._whole); }
    if (gd) return groupDo(gd.dataset.gDo, onPage().find(x => x.source === gd.closest('.sheet').dataset.g), gd);
    if (e.target.closest('.sheet.shut header')) { collapsed.delete(e.target.closest('.sheet').dataset.g); draw(); return Places.soon(); }
    if (!t) return; const p = t.dataset.p, act = e.target.closest('[data-do]')?.dataset.do;
    if (act === 'pick' || ((e.ctrlKey || e.metaKey) && !act)) return togglePick(p, e.shiftKey);
    const acts = { more: () => pictureMenu(e.target.closest('button'), p), lock: () => toggleLock(p), open: () => inViewer(p), folder: () => inExplorer(p), name: () => giveName(p), hide: () => ignore(p), off: () => doMarks(() => setMark(p, null)) }[act];
    if (acts) { focusTile(t); return acts(); }
    if (e.target.closest('.acts')) return;
    if (act === 'mark' || e.target.closest('figcaption')) { focusTile(t); return toggleMark(p, e.shiftKey); }
    if (S.picked.size && e.shiftKey) return togglePick(p, true);
    focusTile(t); Compare.open(paths(onPage().find(x => x.source === t.closest('.sheet').dataset.g) || groupOf(p)), p);
  });
  wall.addEventListener('scroll', Places.soon, { passive: true });
  let wait; addEventListener('resize', () => { clearTimeout(wait); wait = setTimeout(() => { if (!$('#results').hidden) draw(); }, 120); });
}
function focusTile(t) { $$('.tile[tabindex="0"]').forEach(x => { x.tabIndex = -1; }); t.tabIndex = 0; t.focus({ preventScroll: true });
  const w = $('#wall').getBoundingClientRect(), r = t.closest('.sheet').getBoundingClientRect(), q = t.getBoundingClientRect(), b = r.height < w.height ? r : q;
  if (b.top < w.top) $('#wall').scrollTop -= w.top - b.top + 12; else if (b.bottom > w.bottom) $('#wall').scrollTop += Math.min(b.bottom - w.bottom + 12, b.top - w.top);
  let row = t.closest('.shelf'); const rows = $$('#wall .shelf'), i = rows.indexOf(row); [rows[i - 1], rows[i + 1], rows[i + 2]].forEach(r => r && fill(r)); }
function groupMenu(b, g) {
  const all = paths(g);
  menu(b, [['Keep all', () => doMarks(() => all.forEach(p => setMark(p, 'keep')))], ['Remove all', () => doMarks(() => all.forEach(p => setMark(p, 'remove')))], ['Lock kept files', () => doMarks(() => all.filter(p => S.marks[p] === 'keep').forEach(lock))], ['Unlock', () => doMarks(() => all.forEach(p => S.locked.delete(p)))], null,
    ['View group', () => groupDo('only', g)], ['Ignore group', () => groupDo('later', g)], ['Move to a folder…', () => moveFiles(all)], ['Collapse', () => { collapsed.add(g.source); draw(); Places.soon(); }], ['Collapse all groups', () => { shown().forEach(x => collapsed.add(x.source)); draw(); Places.soon(); }], ['Expand all groups', () => { collapsed.clear(); draw(); Places.soon(); }, { off: !collapsed.size }], ['Remove from this scan', () => takeOut([g])], ...(canMark(g) && all.length > 1 ? [null, 'Mark all as, in every scan', ...Object.entries(KIND).map(([k, w]) => [w, () => mark(k, all)])] : [])], { right: true });
}
function pictureMenu(b, p) {
  const dir = folder(p), hit = new Set(filesInFolder(dir)), here = pool().filter(g => paths(g).some(x => hit.has(x)));
  menu(b, [['Keep only this one', () => onlyThis(p), { off: S.locked.has(p) }], ['Unselect', () => doMarks(() => setMark(p, null)), { off: !S.marks[p] || S.locked.has(p) }], ['Move to a folder…', () => moveFiles([p])], null,
    'Folder ' + dir, ['Select files in this folder', () => { S.where = dir; S.panel = true; draw(); }], ['Show only groups with files in it', () => { S.f.text = dir; S.page = 0; refilter(); draw(true); }], ['Remove those groups from this scan', () => takeOut(here), { note: String(here.length) }], null,
    ['Open in viewer', () => inViewer(p)], ['Show in folder', () => inExplorer(p)], ['Use this name for the kept file', () => giveName(p)], ['Ignore in every scan', () => ignore(p)]], { right: true });
}
const filesInFolder = dir => shown().flatMap(paths).filter(p => inFolder(p, dir));
/* What resembles this group: the other groups with their pictures, and all of it together as the main thing to do */
function likeMenu(b, g) {
  const sets = new Map(), put = (x, mine, words) => { const o = x.group && pool().find(y => y.source === x.group), key = o ? o.source : x.path; if (!sets.has(key)) sets.set(key, { o, mine, path: x.path, words, list: o ? paths(o) : [x.path] }); };
  g.alsoLike.forEach(x => put(x, x.like, '')); g.clips.forEach(x => put(x, x.of, x.longer ? 'the longer video' : 'a clip of it'));
  const rows = [...sets.values()], all = [...new Set([...paths(g), ...rows.flatMap(r => r.list)])], inGroups = rows.filter(r => r.o).length, B = (w, i, name) => '<button data-s="' + w + '" data-i="' + i + '">' + name + '</button>';
  const pics = list => '<div class="sp">' + list.slice(0, 6).map(p => '<img alt="' + esc(base(p)) + '" title="' + esc(p) + '" src="' + imgOf(p) + '">').join('') + (list.length > 6 ? '<span>+' + (list.length - 6) + '</span>' : '') + '</div>';
  const where = list => { const d = [...new Set(list.map(dirOf))]; return dirs().length < 2 ? '' : '<em title="' + esc(d.join('\n')) + '">' + (d.length > 1 ? d.length + ' folders' : esc(dirName(d[0]))) + '</em>'; };
  pop(b, '<div class="sim"><header><b>' + (inGroups === rows.length ? n(rows.length, 'similar group') : inGroups ? n(inGroups, 'similar group') + ', ' + n(rows.length - inGroups, 'single file') : n(rows.length, 'similar file')) + '</b><button class="go" data-s="all">View ' + (rows.length > 1 ? 'all together' : 'both together') + '</button></header>'
    + '<section class="me"><h5><b>This group</b>' + n(paths(g).length, 'file') + where(paths(g)) + '</h5>' + pics(paths(g)) + '</section>'
    + rows.map((r, i) => '<section><h5>' + (r.o ? n(r.list.length, 'file') : 'Not in a group') + (r.words ? '<em>' + r.words + '</em>' : '') + where(r.list) + '<span>Mark as</span>' + B('duplicate', i, 'Duplicates') + B('variant', i, 'Variants') + B('unrelated', i, 'Not related') + B('compare', i, 'Compare') + '</h5>' + pics(r.list) + '</section>').join('') + '</div>', m => {
    m.onclick = e => { const x = e.target.closest('[data-s]'); if (!x) return; closeMenu(); const r = rows[x.dataset.i], w = x.dataset.s;
      if (w === 'all') { S.batch = all; return draw(true); } if (w === 'compare') return Compare.open([r.mine, r.path], r.path); r.o ? together(w, [g, r.o]) : mark(w, r.list, paths(g)); }; });
}
