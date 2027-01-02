'use strict';
/* The panel: how alike, which groups, which folders, what to select. The foot under it stays: the portion, and the run.
   Checks, folders and more filters fold open under their own name, by hand only: none of them closes another, and they stay
   how they were left. What is open may be more than fits, so the kinds stay in sight while the rest scrolls */
const RULE_KEYS = [['Best'], ['Largest file', 0], ['Most pixels', 1], ['Newest', 2], ['Oldest', 3], ['Shortest name', 7], ['Priority folder', 6], ['Taken first', 5], ['Taken last', 4]];
const foldHead = (id, name) => '<button class="pane-h" data-fold="' + id + '" aria-controls="p-' + id + '">' + icon('right') + '<b>' + name + '</b><span></span></button>';
function buildPanel() {
  const stops = Grouping.STOPS.map(s => '<button style="left:' + Grouping.placeOf(s.level) * 100 + '%" data-stop="' + s.level + '">' + s.name.replace(' ', '<br>') + '</button>').join('');
  $('#filters').innerHTML = `
  <section class="level">
    <h3 id="level-name"></h3>
    <input type="range" id="level" min="0" max="1000" aria-label="How alike">
    <div class="stops">${stops}</div>
    <p id="fixed-say" class="say" hidden>The groups of this scan are fixed: it was made by an older version, or it compared files by name or content. Scan the folders again to change them.</p>
    ${foldHead('checks', 'Checks')}
    <div id="p-checks" hidden>
      ${Grouping.CHECKS.map((c, i) => `<div class="check" data-c="${i}" title="${esc(c.hint)}">
        <b>${c.name}</b><div class="seg" role="group" aria-label="${c.name}">${[['must', 'Must agree'], ['on', 'Counts'], ['off', 'Off']].map(([v, w]) => `<button data-v="${v}">${w}</button>`).join('')}</div>
        <button data-only>only this</button><input type="range" data-slide min="${c.least}" max="100" aria-label="${c.name}, at least"><input type="number" data-num min="${c.least}" max="100" aria-label="${c.name}, at least, in percent"></div>`).join('')}
      <div class="agree"><span>At least</span><div class="seg" id="agree">${[1, 2, 3, 4].map(k => `<button data-v="${k}">${k}</button>`).join('')}</div><span>agree</span><button id="standard">Back to standard</button></div>
    </div>
  </section>
  <section class="kinds">
    <div class="opts pair" id="f-kinds"></div>
    <div class="opts pair" id="f-where"></div>
    <div class="line" id="l-damaged" hidden><span></span><div class="seg" id="f-damaged" role="group" aria-label="Damaged images">${[['show', 'Show'], ['hide', 'Hide'], ['only', 'Only']].map(([v, w]) => `<button data-v="${v}">${w}</button>`).join('')}</div></div>
  </section>
  <section>
    <div id="f-dirs"><div class="dirs-h"><button class="pane-h" id="dirs-fold" aria-controls="dirs">${icon('right')}<b>Folders</b><span></span></button><button id="dirs-all">All</button><button id="dirs-none">None</button><button id="dirs-grid" title="See which folders have files in the same groups">Overview</button></div>
      <ul id="dirs"></ul></div>
    ${foldHead('show', 'More filters')}
    <div id="p-show" hidden><div class="ruler">
      <div class="row"><span>Match of each file</span><span class="nums"><input type="number" id="f-from" min="0" max="100" aria-label="From, percent"> to <input type="number" id="f-to" min="0" max="100" aria-label="To, percent"> %</span></div>
      <div id="bars" role="group" aria-label="Files by match percentage, drag to select a range"></div>
      <div class="scale" id="bar-scale"></div>
    </div>
    <div class="line"><span>Files</span><div class="opts" id="f-count"></div></div>
    <div class="line"><span>Selection</span><div class="opts" id="f-state"></div></div>
    <div class="line"><span>Name or folder</span><input id="f-text" placeholder="* and ? work" spellcheck="false"></div>
      <div class="line"><span>File size</span><input type="number" id="f-min" min="0" placeholder="from" aria-label="Size from"><input type="number" id="f-max" min="0" placeholder="to" aria-label="Size to"><div class="seg" id="f-unit"><button data-v="KB">KB</button><button data-v="MB">MB</button></div></div>
      <div class="line" id="l-sizeMode"><span></span><div class="seg" id="f-sizeMode"><button data-v="any">Any file</button><button data-v="all">All files</button></div></div>
      <div class="line"><span>Type</span><div class="opts" id="f-types"></div></div>
      <div class="line" id="l-typeMode"><span></span><div class="seg" id="f-typeMode"><button data-v="any">Any file</button><button data-v="all">All files</button></div></div>
      <div class="line"><span>Known variants</span><div class="seg" id="f-known"><button data-v="show">Show</button><button data-v="hide">Hide</button><button data-v="only">Only</button></div></div>
      <div class="line"><span></span><label class="tickline"><input type="checkbox" id="f-heavy"> Fewer pixels, but file at least <input type="number" id="f-times" min="1" max="20" step="0.1"> × larger</label></div>
    </div>
    <div id="f-left" hidden><span></span><button data-left aria-haspopup="menu">Remove</button></div>
  </section>
  <section><div id="p-select">
    <p class="say"><span>Keep one per group</span><span id="s-say"></span></p>
    <div class="grid3" id="rules">${RULE_KEYS.map(([w], i) => '<button data-rule="' + i + '">' + w + '</button>').join('')}</div>
    <div class="where"><span>In</span><input id="s-where" spellcheck="false" aria-label="Which files: a folder, or a name with * and ?"><button class="icon" id="s-folders" aria-haspopup="menu" aria-label="Choose a folder" title="Choose a folder">${icon('folder')}</button></div>
    <div class="grid3" id="verbs"><button data-v="keep">${icon('tick', 'k')}Keep</button><button data-v="remove">${icon('cross', 'r')}Remove</button><button data-v="off">${icon('off')}Unselect</button><button data-v="turn">Invert</button><button data-v="lock">${icon('lock')}Lock</button><button data-v="unlock">Unlock</button></div>
    <div class="grid2"><button data-x="rename" title="Kept files that can get a better name from a removed file">Auto-rename…</button><button data-x="disk" title="Find files that were moved or deleted since the scan">Check files on disk</button></div>
  </div></section>`;
  const F = () => S.f, again = top => { S.batch = null; S.next = null; if (top !== false) { S.page = 0; S.grid = false; } refilter(); draw(top !== false); Saver.soon(); };
  const level = $('#level');
  let frame = 0;
  const regroup = () => { if (frame) return; frame = requestAnimationFrame(() => { frame = 0; _pool = null; firstMarks(); again(false); }); };
  level.oninput = () => { S.level = Grouping.levelAt(level.value / 1000); regroup(); };
  $$('[data-stop]').forEach(b => b.onclick = () => { S.level = Number(b.dataset.stop); level.value = Grouping.placeOf(S.level) * 1000; regroup(); });
  $$('[data-fold]').forEach(b => b.onclick = () => { const id = b.dataset.fold, was = S.open.includes(id); S.open = S.open.filter(x => x !== id).concat(was ? [] : id); saveLook(); drawFolds(); if (!was) bring(b, $('#p-' + id)); });
  drawFolds();
  const scope = off => { if (S.pair) S.f = copyFilter(S.pair.from.f); setOff(off); S.batch = null; S.next = null; S.page = 0; refilter(); draw(true); Saver.soon(); };
  $('#dirs-fold').onclick = () => { S.folders = !S.folders; saveLook(); drawDirs(); if (S.folders) bring($('#dirs-fold'), $('#dirs')); };
  $('#dirs-all').onclick = () => scope([]); $('#dirs-none').onclick = () => scope(dirs()); $('#dirs-grid').onclick = () => S.grid ? closeGrid() : openGrid();
  $('#dirs').onclick = e => { const b = e.target.closest('[data-only-dir]'); if (b) scope(dirs().filter((d, i) => i !== Number(b.dataset.onlyDir))); };
  $('#dirs').onchange = e => { const i = e.target.dataset.dir, d = dirs()[i], off = new Set(S.off); e.target.checked ? off.delete(d) : off.add(d); scope(off); $('[data-dir="' + i + '"]')?.focus(); };
  $('#f-left').onclick = e => { const b = e.target.closest('button'); if (b) askLeft(b); };
  const rule = () => Grouping.tidy(SCAN.checks), put = r => { SCAN.checks = Grouping.isStandard(r) ? null : Grouping.tidy(r); regroup(); };
  $$('.check').forEach(row => { const i = Number(row.dataset.c);
    $$('.seg button', row).forEach(b => b.onclick = () => { const r = rule(); r.on[i] = b.dataset.v !== 'off'; r.must[i] = b.dataset.v === 'must'; r.only = null; if (r.on.includes(true)) put(r); });
    $('[data-only]', row).onclick = () => { const r = rule(); put({ ...r, only: r.only === i ? null : i }); };
    const num = v => { const r = rule(); r.need = r.need.slice(); r.need[i] = Grouping.needFor(Number(v), S.level); put(r); };
    $('[data-slide]', row).oninput = e => num(e.target.value);
    $('[data-num]', row).onchange = e => num(e.target.value);
  });
  $$('#agree button').forEach(b => b.onclick = () => put({ ...rule(), agree: Number(b.dataset.v), only: null }));
  $('#standard').onclick = () => put(null);

  $('#results').addEventListener('click', e => {
    const b = e.target.closest('[data-pick]'); if (!b) return;
    const [what, v] = b.dataset.pick.split(':');
    if (what === 'lost') F().lost = !F().lost;
    else if (what === 'state' || what === 'where') F()[what] = F()[what] === v ? null : v;
    else { const s = F()[what]; s.has(v) ? s.delete(v) : s.add(v); }
    again(); $('[data-pick="' + b.dataset.pick + '"]')?.focus();
  });
  const seg = (id, key) => $$('#' + id + ' button').forEach(b => b.onclick = () => { F()[key] = b.dataset.v; again(); });
  seg('f-unit', 'unit'); seg('f-sizeMode', 'sizeMode'); seg('f-typeMode', 'typeMode'); seg('f-known', 'known'); seg('f-damaged', 'damaged');
  const number = (id, key) => { $(id).oninput = e => { F()[key] = e.target.value === '' ? null : Number(e.target.value); again(); }; };
  $('#f-from').onchange = e => { F().from = e.target.value === '' ? null : Number(e.target.value); again(); };
  $('#f-to').onchange = e => { F().to = e.target.value === '' ? null : Number(e.target.value); again(); };
  number('#f-min', 'min'); number('#f-max', 'max');
  $('#f-times').onchange = e => { F().times = Math.max(1, Number(e.target.value) || 1.5); again(); };
  $('#f-heavy').onchange = e => { F().heavy = e.target.checked; again(); };
  $('#f-text').oninput = e => { F().text = e.target.value; again(); };
  $('#rules').onclick = e => { const b = e.target.closest('button'); if (b) keepByRule(...RULE_KEYS[b.dataset.rule]); };
  $$('[data-x]').forEach(b => b.onclick = () => b.dataset.x === 'rename' ? renameList() : checkDisk());
  $('#s-where').oninput = e => { S.where = e.target.value; drawSelect(); };
  $('#s-folders').onclick = e => foldersMenu(e.currentTarget);
  $('#verbs').onclick = e => { const b = e.target.closest('button'); if (b) verb(b.dataset.v); };
  wireBars(again);
}
/* One file per group stays: the best one, or by another rule. What you set yourself stays as it is */
async function keepByRule(name, i) {
  const list = inSight(); if (!list.length) return;
  if (i === undefined && !await measured(list)) return;
  const mine = list.flatMap(paths).filter(p => S.own[p] && S.marks[p]).length;
  doMarks(() => i === undefined ? markBest(list) : markRule(list, 'r' + i), (i === undefined ? 'Best' : name) + ' kept' + (mine ? '. ' + n(mine, 'file') + ' you set yourself not changed' : ''));
}
/* A scan measures the pictures that are alike under the standard settings. Looser ones can bring in others, which are measured once */
async function measured(list) {
  const missing = list.flatMap(filesOf).filter(f => f.md5 && unmeasured(f) && !isVideo(f.path)).map(f => f.path), file = SCAN.file;
  if (!missing.length || !SCAN.live) return true;
  if (missing.length > 30) toast('Measuring the quality of ' + n(missing.length, 'picture') + '…', null, null, 60000);
  const found = await attempt(() => API.measure(file, missing)); if (!found || file !== SCAN.file) return false;
  for (const p of Object.keys(found)) for (const f of fileAt.get(p) || []) f.quality = found[p];
  S.rev++; groups(); refilter(); $('#toast').classList.remove('on'); return true;
}
const drawFolds = () => $$('[data-fold]').forEach(b => { const on = S.open.includes(b.dataset.fold); b.setAttribute('aria-expanded', on); $('#p-' + b.dataset.fold).hidden = !on; });
/* What was just opened comes in sight, as far as its own name stays there too. The kinds cover an end of the panel: the
   lower one for what comes before them, the upper one for what comes after */
function bring(head, part) {
  const box = $('#filters'), view = box.getBoundingClientRect(), kinds = $('.kinds'), before = !!(head.compareDocumentPosition(kinds) & Node.DOCUMENT_POSITION_FOLLOWING);
  const over = part.getBoundingClientRect().bottom + 8 - view.bottom + (before ? kinds.offsetHeight : 0), room = head.getBoundingClientRect().top - view.top - (before ? 0 : kinds.offsetHeight);
  if (over > 0) box.scrollTop += Math.max(0, Math.min(over, room));
}

/* ── folders: which of the scanned ones are in the results ── */
const parentOf = d => { const u = folder(d.replace(/[\\/]+$/, '')); return /:$/.test(u) ? u + '\\' : u; };
function drawDirs() {
  const list = dirs(), on = list.length - S.off.size, open = S.folders, box = $('#dirs'), at = box.scrollTop; $('#f-dirs').hidden = list.length < 2; if (list.length < 2) return;
  $('#dirs-fold').setAttribute('aria-expanded', open); $('#dirs-fold span').textContent = on === list.length ? list.length : on + ' of ' + list.length; $('#dirs-fold').classList.toggle('set', on < list.length);
  $('#dirs-all').hidden = $('#dirs-none').hidden = box.hidden = !open; $('#dirs-all').disabled = !S.off.size; $('#dirs-none').disabled = !on; $('#dirs-grid').classList.toggle('on', S.grid);
  if (!open) return;
  const count = (groups, sees) => { const c = new Map(); for (const g of groups) for (const d of dirsOf(g)) if (sees(d)) c.set(d, (c.get(d) || 0) + 1); return c; };
  const here = count(S.portion, () => true), there = S.off.size ? count(passing(inAll(), S.f), d => S.off.has(d)) : new Map();
  box.innerHTML = list.map((d, i) => { const off = S.off.has(d), k = (off ? there : here).get(d) || 0; return '<li class="' + (off ? 'off' : '') + '"><label title="' + esc(d) + '"><input type="checkbox" data-dir="' + i + '"' + (off ? '' : ' checked') + '><b>' + esc(lastPart(d)) + '</b><em>' + esc(parentOf(d)) + '</em></label><button data-only-dir="' + i + '" title="Show only this folder" aria-label="Show only ' + esc(d) + '">Only</button><span title="' + n(k, 'group') + ' with files in this folder">' + k.toLocaleString('en') + '</span></li>'; }).join('');
  box.scrollTop = at;
}
/* Empty and one-file groups. Some have files in folders that are off: then you say whether those go too */
function askLeft(b) {
  const own = gone(), k = leftOver(), away = k - own, go = all => () => dropLeft(all); if (!k) return;
  if (!away) return dropLeft(true);
  menu(b, [n(away, 'group') + (away === 1 ? ' has' : ' have') + ' files in folders that are off', ['Remove all ' + k.toLocaleString('en'), go(true)], ['Skip ' + (away === 1 ? 'that one' : 'those') + ', remove ' + own.toLocaleString('en'), go(false), { off: !own }]].filter((x, i) => own || i < 2), { wide: true });
}

/* ── select: rules for each group, or a verb on a folder, a name, or everything ── */
const targets = () => meant(inSight().flatMap(paths), S.where);
function folderCounts() { const c = new Map(); for (const g of inSight()) for (const p of paths(g)) { const d = folder(p); c.set(d, (c.get(d) || 0) + 1); } return [...c].sort((a, b) => b[1] - a[1]); }
function foldersMenu(b) {
  const set = v => () => { S.where = v; drawSelect(); $('#s-where').focus(); }, list = folderCounts();
  menu(b, ['Which files in this portion', ['All of them', set(''), { on: !S.where, note: String(inSight().reduce((a, g) => a + filesOf(g).length, 0)) }], null, ...list.slice(0, 40).map(([d, k]) => [d, set(d), { on: S.where === d, note: String(k) }])], { wide: true });
}
function verb(v) {
  const list = targets(), where = S.where.trim(); if (!list.length) return toast(where ? 'No file here fits ' + where + '.' : 'No files here.');
  if (v === 'lock') { const those = where ? list : list.filter(p => S.marks[p] === 'keep'); if (!those.length) return toast('No kept files to lock.'); return doMarks(() => those.forEach(lock), n(those.length, 'file') + ' kept and locked'); }
  if (v === 'unlock') { const those = list.filter(p => S.locked.has(p)); return doMarks(() => those.forEach(p => S.locked.delete(p)), n(those.length, 'file') + ' unlocked'); }
  const free = list.filter(p => !S.locked.has(p)), held = free.length < list.length ? ', ' + (list.length - free.length) + ' locked, not changed' : '', words = { keep: 'Keep', remove: 'Remove', off: 'Unselected', turn: 'Inverted' };
  if (v === 'keep') {
    const these = new Set(list), others = [...new Set(inSight().flatMap(paths))].filter(p => !these.has(p) && S.marks[p] === 'keep');
    doMarks(() => keepThese(free)); const k = others.filter(p => S.marks[p] !== 'keep').length;
    return saidMarks('Keep: ' + n(free.length, 'file') + held + (k ? '. ' + n(k, 'other file') + ' in these groups changed to Remove' : ''));
  }
  doMarks(() => free.forEach(p => setMark(p, v === 'off' ? null : v === 'turn' ? (markOf(p) === 'keep' ? 'remove' : 'keep') : v)), words[v] + ': ' + n(free.length, 'file') + held);
}
function drawSelect() {
  const inp = $('#s-where'), list = targets(), locked = list.filter(p => S.locked.has(p)).length, where = S.where.trim(), dates = inSight().some(g => filesOf(g).some(f => f.exif_date));
  if (inp.value !== S.where) inp.value = S.where; inp.placeholder = 'all ' + list.length.toLocaleString('en') + ' files, or folder / name'; inp.title = (where ? n(list.length, 'file') + '. ' : '') + 'A folder means that folder only; add \\* for the folders in it too. * and ? work in names and folders.';
  $('.where span').textContent = where ? list.length : 'In'; $('.where').classList.toggle('set', !!where);
  $$('#rules button, #verbs button').forEach(b => { b.disabled = !list.length; });
  $$('#rules button').slice(0, 9).forEach((b, i) => { const on = S.rule === (i ? 'r' + RULE_KEYS[i][1] : 'best'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.disabled = !inSight().length || (i > 6 && !dates); if (i > 6) b.title = dates ? '' : 'None of these files has a camera date'; });
  const u = $('[data-v=unlock]'); u.textContent = locked ? 'Unlock ' + locked : 'Unlock'; u.disabled = !locked;
  const all = inSight().reduce((a, g) => { for (const p of paths(g)) { if (S.marks[p]) a[0]++; if (S.locked.has(p)) a[1]++; } return a; }, [0, 0]);
  $('#s-say').textContent = all[1] ? all[0] + ' selected, ' + all[1] + ' locked' : all[0] ? all[0] + ' selected' : 'nothing selected';
}

/* The ruler: every file stands at its match with the first of its group; drag over a stretch to see only those files */
let _lo = 60;
const barAt = x => { const r = $('#bars').getBoundingClientRect(); return Math.max(_lo, Math.min(100, _lo + Math.floor((x - r.left) / r.width * (101 - _lo)))); };
function wireBars(again) {
  const box = $('#bars'); let from = null, was = null;
  const set = x => { const at = barAt(x), a = Math.min(from, at), b = Math.max(from, at); S.f.from = a <= _lo ? null : a; S.f.to = b >= 100 ? null : b; again(); };
  box.onpointerdown = e => { was = [S.f.from, S.f.to]; box.setPointerCapture(e.pointerId); from = barAt(e.clientX); set(e.clientX); };
  box.onpointermove = e => { if (from !== null) set(e.clientX); };
  box.onpointerup = e => { const one = barAt(e.clientX) === from; from = null;
    if (one && was[0] === S.f.from && was[1] === S.f.to) { S.f.from = S.f.to = null; again(); } };
}
function drawBars(all) {
  const list = all.filter(g => kindOf(g) !== 'clip' && passes(g, S.f));
  _lo = Math.max(35, Math.min(80, Math.floor((Math.round(S.level * 100) - 15) / 5) * 5));
  const at = {}; list.forEach(g => shares(g.matches).forEach(k => { const v = Math.max(_lo, k); at[v] = (at[v] || 0) + 1; }));
  const top = Math.max(1, ...Object.values(at)), { from, to } = S.f; let html = '';
  $('#bars').classList.toggle('cut', from !== null || to !== null);
  for (let v = _lo; v <= 100; v++) html += '<i class="' + ((from !== null && v < from) || (to !== null && v > to) ? 'off' : '') + (at[v] ? '' : ' none') + '" style="--h:' + (at[v] ? Math.max(.16, Math.sqrt(at[v] / top)) : 0) + '" title="' + v + '%: ' + n(at[v] || 0, 'file') + '"></i>';
  $('#bars').innerHTML = html;
  $('#bar-scale').innerHTML = [_lo, Math.round((_lo + 100) / 2), 100].map(v => '<span style="left:' + (v - _lo + .5) / (101 - _lo) * 100 + '%">' + v + '</span>').join('');
}
const segOn = (id, v) => $$('#' + id + ' button').forEach(b => { b.classList.toggle('on', b.dataset.v === String(v)); b.setAttribute('aria-pressed', b.dataset.v === String(v)); });
const opt = (what, v, words, count, on) => '<button data-pick="' + what + ':' + v + '" class="' + (on ? 'on' : '') + '" aria-pressed="' + !!on + '"' + (count || on ? '' : ' data-zero') + '>' + words + ' <b>' + count.toLocaleString('en') + '</b></button>';

/* Files that can't be opened and have no whole copy. The groups they are not in have nothing to do with it, so it shows them alone */
function lostButton() {
  const k = S.f.lost ? pool().length : S.off.size ? within(lostGroups(), p => !S.off.has(dirOf(p))).length : lostGroups().length;
  return k || S.f.lost ? opt('lost', '1', "Can't be opened", k, S.f.lost).replace('<button', '<button title="Files that can\'t be opened and have no undamaged copy in this scan"') : '';
}
function drawPanel() {
  const fixed = !SCAN.live; $('#fixed-say').hidden = !fixed; $('.level').classList.toggle('fixed', fixed); $$('.level input, .level button:not([data-fold])').forEach(x => { x.disabled = fixed; });
  const f = S.f, every = pool(), all = cut(every, f), rule = Grouping.tidy(SCAN.checks), stop = Grouping.STOPS.find(s => s.level === S.level);
  const near = Grouping.STOPS.reduce((a, b) => Math.abs(b.level - S.level) < Math.abs(a.level - S.level) ? b : a);
  $('#level-name').innerHTML = S.level === 1 ? 'Identical files' : (stop ? stop.name : 'Around ' + near.name.toLowerCase()) + '<span>' + Math.round(S.level * 100) + '% match</span>';
  if (document.activeElement !== $('#level')) $('#level').value = Grouping.placeOf(S.level) * 1000;
  $('#level').style.setProperty('--at', Grouping.placeOf(S.level));
  $$('[data-stop]').forEach(b => b.classList.toggle('on', Number(b.dataset.stop) === S.level));
  const on = rule.on.filter(Boolean).length, std = Grouping.isStandard(rule);
  $('[data-fold=checks] span').textContent = rule.only !== null ? 'Only ' + Grouping.CHECKS[rule.only].name.toLowerCase() : 'At least ' + rule.agree + ' of ' + on + (std ? ' agree' : ', set by you'); $('[data-fold=checks]').classList.toggle('set', !std);
  $$('.check').forEach(row => { const i = Number(row.dataset.c), v = Grouping.numberAt(rule, i, S.level), slide = $('[data-slide]', row), num = $('[data-num]', row);
    row.classList.toggle('off', rule.only !== null ? rule.only !== i : !rule.on[i]); $$('.seg button', row).forEach(b => { const now = b.dataset.v === (rule.must[i] ? 'must' : rule.on[i] ? 'on' : 'off'); b.classList.toggle('on', now); b.setAttribute('aria-pressed', now); });
    if (document.activeElement !== slide) slide.value = v; if (document.activeElement !== num) num.value = v;
    slide.style.setProperty('--at', (v - slide.min) / (100 - slide.min));
    $('[data-only]', row).textContent = rule.only === i ? 'all again' : 'only this'; });
  segOn('agree', rule.agree); $$('#agree button').forEach(b => { b.disabled = fixed || Number(b.dataset.v) > on || Number(b.dataset.v) < rule.must.filter(Boolean).length; }); $('#standard').hidden = std;

  const kinds = all.filter(g => passes(g, f, 'kinds')), counts = all.filter(g => passes(g, f, 'count')), marks = all.filter(g => passes(g, f, 'state'));
  $('#f-kinds').innerHTML = [['same', 'Identical files'], ['alike', 'Similar'], ['clip', 'Clips']].filter(([k]) => all.some(g => kindOf(g) === k) || f.kinds.has(k)).map(([k, w]) => opt('kinds', k, w, kinds.filter(g => kindOf(g) === k).length, f.kinds.has(k))).join('') + lostButton();
  const wheres = all.filter(g => passes(g, f, 'where') && !g.isOne), apart = wheres.filter(g => dirsOf(g).length > 1).length;
  $('#f-where').hidden = dirs().length < 2; $('#f-where').innerHTML = opt('where', 'same', 'Same folder', wheres.length - apart, f.where === 'same') + opt('where', 'diff', 'Different folders', apart, f.where === 'diff');
  const hurt = f.lost ? 0 : every.reduce((k, g) => k + filesOf(g).filter(x => x.unopened).length, 0);
  $('#l-damaged').hidden = !hurt; $('#l-damaged span').textContent = 'Damaged images ' + hurt.toLocaleString('en'); segOn('f-damaged', f.damaged);
  drawBars(every);
  if (document.activeElement !== $('#f-from')) $('#f-from').value = f.from ?? ''; if (document.activeElement !== $('#f-to')) $('#f-to').value = f.to ?? '';
  $('#f-count').innerHTML = [['1', '0 or 1'], ['2', '2'], ['3-5', '3-5'], ['6+', '6+']].map(([k, w]) => opt('count', k, w, k === '1' ? counts.filter(g => g.isOne).length + S.left.filter(p => !p).length : counts.filter(g => inCount[k](filesOf(g).length)).length, f.count.has(k))).join('');
  $('#f-state').innerHTML = Object.entries(states).map(([k, [w, test, short]]) => [k, short || w, marks.filter(test).length]).map(([k, w, c]) => opt('state', k, w, c, f.state === k)).join('');
  if (document.activeElement !== $('#f-text')) $('#f-text').value = f.text;
  const set = [[f.from !== null || f.to !== null, 'match'], [f.count.size, 'files'], [f.state, 'selection'], [f.text.trim(), 'name'], [f.min !== null || f.max !== null, 'size'], [f.types.size, 'type'], [f.known !== 'show', 'known variants'], [f.heavy, 'fewer pixels']].filter(x => x[0]).map(x => x[1]);
  $('[data-fold=show] span').textContent = set.length ? set.join(', ') : 'match, files, name, size'; $('[data-fold=show]').classList.toggle('set', !!set.length);
  for (const [id, k] of [['#f-min', 'min'], ['#f-max', 'max']]) if (document.activeElement !== $(id)) $(id).value = f[k] ?? '';
  segOn('f-unit', f.unit); segOn('f-sizeMode', f.sizeMode); segOn('f-typeMode', f.typeMode); segOn('f-known', f.known);
  $('#l-sizeMode').hidden = f.min === null && f.max === null; $('#l-typeMode').hidden = !f.types.size;
  const types = {}; all.filter(g => passes(g, f, 'types')).forEach(g => new Set(filesOf(g).map(x => ReviewFilters.extOf(x.path))).forEach(t => { types[t] = (types[t] || 0) + 1; }));
  $('#f-types').innerHTML = Object.entries(types).sort((a, b) => b[1] - a[1]).map(([t, c]) => opt('types', t, t.toUpperCase(), c, f.types.has(t))).join('');
  $('#f-types').parentNode.hidden = !Object.keys(types).length; $('#f-heavy').checked = f.heavy; if (document.activeElement !== $('#f-times')) $('#f-times').value = f.times;
  const k = leftOver(), line = $('#f-left'); line.hidden = !k || !!S.pair; $('span', line).textContent = n(k, 'empty or one-file group');
  drawDirs(); drawSelect(); drawFoot();
}

/* ── the foot: what the portion holds, and the one sentence that is also the settings of the run ── */
const onPages = k => !S.batch && k > 1 && S.sheets.length > 1 ? ' on ' + S.sheets.length + ' pages' : '';
const thePortion = k => S.batch ? 'these ' + n(S.batch.length, 'file') : k === 1 ? 'this group' : 'these ' + k.toLocaleString('en') + ' groups';
function drawFoot() {
  const whole = shown(), list = inSight(), shut = whole.length - list.length, all = pool(), files = whole.reduce((a, g) => a + filesOf(g).length, 0), p = plan(list), on = active();
  const foot = $('#foot'), k = list.length, moves = S.dest.keep === 'move', ripe = !p.untouched || moves, set = k - p.untouched, L = x => x.toLocaleString('en');
  const same = all.filter(isSame), spareSame = plan(same).remove.length;
  const dest = 'removed, ' + (S.dest.by ? 'set per match type' : { trash: 'to the trash', move: 'to ' + esc(S.dest.removeTo), delete: 'deleted permanently', nothing: 'not moved' }[S.dest.remove]);
  const hidden = plan(all).remove.length - p.remove.length;
  const note = p.none.length ? '<button data-do="none" class="warn">' + noneWords(p.none) + ' in ' + n(p.none.length, 'group') + '. Show</button>'
    : [p.protect.length ? n(p.protect.length, 'file') + ' protected' : '', p.untouched && p.untouched < k && !moves ? n(p.untouched, 'group') + ' without selection not included' : '', shut ? n(shut, 'collapsed group') + ' not included' : ''].filter(Boolean).join(', ');
  const trashButton = '<button data-do="runs" aria-haspopup="menu">Trash ' + L(S.trash.count) + icon('down') + '</button>';
  foot.innerHTML = `
  <div class="count"><h2>${S.batch ? n(files, 'file') : whole.length >= all.length ? L(whole.length) + (whole.length === 1 ? ' group' : ' groups') : L(whole.length) + ' of ' + L(all.length) + ' groups'}</h2><span>${S.batch ? 'viewed separately' : on.length ? '' : L(files) + ' files'}</span>
    <div class="count-b">${S.batch ? '' : on.length ? '<button data-do="all">Show all</button>' : ''}</div></div>
  <div class="chips">${S.off.size && !S.batch ? '<button data-do="dirs" title="Show all folders">' + esc(S.pair ? pairName(S.pair) : n(S.off.size, 'folder') + ' off') + icon('cross') + '</button>' : ''}${on.length && !S.batch ? on.map(([w], i) => '<button data-off="' + i + '" title="Clear this filter">' + esc(w) + icon('cross') + '</button>').join('') : S.off.size && !S.batch ? '' : '<span>' + (S.batch ? 'Group view' : 'No filters') + '</span>'}</div>
  <div class="deed">
    <button data-do="remove" aria-haspopup="menu" class="d-remove${p.remove.length ? '' : ' zero'}"><b>${L(p.remove.length)}</b><span>${dest}</span><em>${p.remove.length ? mb(p.bytes) : ''}</em>${icon('down')}</button>
    <button data-do="keep" aria-haspopup="menu" class="d-keep"><b>${L(p.stay.length)}</b><span>${moves ? 'to ' + esc(S.dest.keepTo) : 'kept in place'}</span>${icon('down')}</button>
  </div>
  <div class="note">${note}</div>
  <div class="run-row"><button id="run" class="${S.dest.remove === 'delete' && !S.dest.by ? 'danger' : p.acts ? 'go' : ''}${ripe ? '' : ' part'}"${p.acts ? '' : ' disabled'}>${p.acts ? 'Run on ' + (ripe ? thePortion(k) + onPages(k) : 'the ' + (set === 1 ? '' : L(set) + ' ') + 'selected ' + (set === 1 ? 'group' : 'groups') + onPages(set)) : 'Nothing to run'}</button><button class="icon" data-do="scope" aria-haspopup="menu" aria-label="More run options" title="More run options">${icon('down')}</button></div>
  <div class="after">${S.lastRun ? '<button data-do="undo"' + (S.lastRun.can ? '' : ' disabled') + ' title="' + esc('Undo the last run: ' + runText(S.lastRun)) + '">' + icon('undo') + (S.lastRun.count.rename ? 'Undo rename' : 'Undo run') + '</button>' + trashButton + (S.next && !S.batch ? '<button data-do="next" class="next' + (k ? '' : ' go') + '"><span>Next: ' + esc(S.next.name.replace(' per group', '')) + '</span>' + icon('right') + '</button>' : '')
    : spareSame && !S.batch ? '<span>' + n(spareSame, 'identical copy', 'identical copies') + ' </span><button data-do="same">Move to trash</button>' + (S.trash.count ? trashButton : '') : trashButton}</div>`;
  foot.onclick = e => {
    const off = e.target.closest('[data-off]'); if (off) { on[off.dataset.off][1](); S.page = 0; refilter(); return draw(true); }
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'run') return tryRun(list);
    ({ dirs: () => { if (S.pair) leavePair(); else { setOff([]); S.page = 0; refilter(); } draw(true); Saver.soon(); }, all: () => { S.f = emptyFilter(); S.next = null; S.page = 0; refilter(); draw(true); },
      back: () => { S.batch = null; draw(); }, remove: () => removeMenu(b), keep: () => keepMenu(b), runs: () => runsMenu(b),
      none: () => { S.f.state = 'none'; S.page = 0; refilter(); draw(true); }, scope: () => scopeMenu(b, list, all, hidden), undo: undoLast, next: takeNext,
      same: () => tryRun(same, { dest: { remove: 'trash', keep: 'stay', by: null } }) })[b.dataset.do]?.();
  };
}
function doMarks(fn, words) { remember(); fn(); paint(); drawPanel(); Saver.soon(); if (words) saidMarks(words); }
const saidMarks = words => toast(words + '.', 'Undo', () => { stepBack(); paint(); drawPanel(); Saver.soon(); });
function takeNext() { if (!S.next) return; S.page = 0; takePortion(S.next); draw(true); Saver.soon(); }
const runText = r => runWords(r.count, r);
const undoLast = () => S.lastRun && undoThis(S.lastRun);
function undoThis(run) {
  return attempt(async () => {
    const r = await undoRun(run.id), wrong = r.failed; tiles.clear(); draw();
    if (HERE !== 'results') go(HERE, true);
    toast((r.back.length ? 'Undone: ' + n(r.back.length, 'file') + (r.names.length === r.back.length ? ' renamed back.' : ' back in place.') : 'Nothing could be moved back.') + (wrong.length ? ' ' + n(wrong.length, 'file') + ' not: ' + wrong[0].reason + '.' : ''), null, null, wrong.length ? 9000 : 0);
  });
}
/* While files are moved nothing else can be started */
let running = false;
function busy(on) { running = on; document.body.classList.toggle('busy', on); }
function startRun(list, work = () => run(list)) {
  if (running) return; busy(true); toast('Moving files…', null, null, 600000);
  return attempt(async () => {
    const r = await work(); S.page = 0; if (HERE !== 'results') go('results'); draw(true);
    const locked = r.errors.filter(e => e.reason === 'locked').length, rest = r.errors.filter(e => e.reason !== 'locked');
    toast((r.done.length ? 'Done: ' + r.text + '.' : 'No files were moved.') + (r.missing.length ? ' ' + n(r.missing.length, 'file') + ' not found on disk.' : '') + (locked ? ' ' + n(locked, 'locked file') + ' not moved.' : '')
      + (rest.length ? ' ' + n(rest.length, 'file') + ' failed: ' + base(rest[0].path) + ', ' + rest[0].reason : ''), r.fixed || !r.done.length ? null : 'Undo', undoLast, rest.length ? 15000 : 0);
  }).finally(() => busy(false));
}
/* dest: where files go for this run only. sure: ask first, whatever it does */
function tryRun(list, { dest = {}, sure = false } = {}) {
  const here = fn => { const was = S.dest; S.dest = { ...was, ...dest }; try { return fn(); } finally { S.dest = was; } };
  const p = here(() => plan(list)); if (running) return; if (!p.acts) return sure ? toast('Nothing to run on in these groups.') : undefined;
  const act = () => here(() => startRun(list)), wipe = p.remove.filter(f => f.how === 'delete').length, none = p.none.length;
  if (!wipe && !none && !sure) return act();
  const pics = (none ? p.none.flatMap(filesOf) : p.remove).slice(0, 8);
  ask({ title: none ? noneWords(p.none) + ' in ' + n(none, 'group') : wipe ? 'Delete ' + n(wipe, 'file') + ' permanently?' : 'Run on ' + n(list.length - p.untouched, 'group') + '?',
    body: '<p>' + (none ? 'No good file is kept in ' + (none === 1 ? 'this group' : 'these groups') + '. ' : '') + (wipe ? 'Files are deleted without the trash. This cannot be undone.' : n(p.remove.length, 'file') + ' will be removed. You can undo this.') + '</p><div class="strip">' + pics.map(f => '<img src="' + imgOf(f.path) + '" alt="' + esc(base(f.path)) + '">').join('') + '</div>',
    yes: wipe ? 'Delete ' + n(wipe, 'file') + ' permanently' : none ? 'Run anyway' : 'Run', danger: !!(wipe || none), then: act });
}
function runsMenu(b) {
  const t = S.trash;
  menu(b, ['Run history', ...(S.runs.length ? S.runs.slice(0, 8).map(r => [when(r.ts) + ': ' + runText(r), () => undoThis(r), { note: r.can ? 'Undo' : '', off: !r.can }]) : [['No runs yet', () => {}, { off: true }]]), ['Save the full history as text', () => { location.href = '/api/runs/text'; }, { off: !S.runs.length }], null,
    t.count ? 'In the trash: ' + n(t.count, 'file') + ', ' + mb(t.bytes) : 'The trash is empty', ['View files', viewTrash, { off: !t.count }], ['Empty the trash…', () => emptyTrash(), { danger: true, off: !t.count }]], { wide: true });
}
const viewTrash = () => attempt(async () => { const list = await API.get('/trash'); list.forEach(f => EXTRA.set(f.path, f)); if (!list.length) return toast('The trash is empty.'); Compare.open(list.map(f => f.path), null, { view: 'Trash' }); });
function emptyTrash(then) {
  ask({ title: 'Empty the trash', body: '<p>' + n(S.trash.count, 'file') + ' will be deleted permanently. This cannot be undone.</p>', yes: 'Empty the trash', danger: true,
    then: () => attempt(async () => { const { deleted } = await API.del('/trash'); await loadRuns(); if (HERE === 'results') drawFoot(); then?.(); toast(n(deleted, 'file') + ' deleted.'); }) });
}
// What the menu above the pictures is about: every group the filters show, on all pages, without the collapsed ones
const allName = () => { const k = inSight().length; return S.batch ? 'These ' + n(S.batch.length, 'file') : k === 1 ? 'This group' : (k < shown().length ? '' : 'All ') + k.toLocaleString('en') + (k < shown().length ? ' open groups' : ' groups'); };
function allMenu(b, list) {
  const t = thePortion(list.length), w = S.where.trim(), hit = w ? new Set(targets()) : null, with_ = hit ? pool().filter(g => paths(g).some(p => hit.has(p))) : [];
  if (S.batch) return menu(b, [['Move these files to a folder…', () => moveFiles(S.batch.slice())], ['Ignore their groups', () => { const p = S.batch; S.batch = null; setAside(pool().filter(g => paths(g).some(x => p.includes(x)))); }]]);
  menu(b, [S.sheets.length > 1 && 'On ' + S.sheets.length + ' pages', ['Ignore ' + t, () => setAside(list)],
    ['Remove ' + t + ' from this scan', () => takeOut(list)], ['Move ' + n(list.reduce((a, g) => a + filesOf(g).length, 0), 'file') + ' to a folder…', () => moveFiles(list.flatMap(paths))], w ? ['Remove groups with files in ' + w, () => takeOut(with_), { note: String(with_.length) }] : false, null,
    ['Remove empty and one-file groups', () => askLeft($('#t-all')), { note: String(leftOver()), off: !leftOver() }], ['Check files on disk', checkDisk], ['Auto-rename…', renameList]]);
}
/* Ignoring a group or taking it out is about all of it, also the files a filter leaves out */
const wholes = list => [...new Set(list.map(wholeOf))];
/* Said with it, because those files are not on the page */
const withAway = list => { const k = list.filter(g => S.off.size && paths(g).some(p => S.off.has(dirOf(p)))).length; return k ? ' ' + (list.length === 1 ? 'It has' : k.toLocaleString('en') + (k === 1 ? ' has' : ' have')) + ' files in folders that are off.' : ''; };
const letGo = list => list.flatMap(paths).forEach(p => S.picked.delete(p));
/* The lists of what is out: every change goes to the app first, then the page follows */
const ignoring = async lists => { await API.post('/ignore', { groups: lists.map(p => ({ paths: p, codes: p.map(x => fileOf(x).md5 || null) })) }); };
const unignore = async lists => { await API.post('/ignore/restore', { groups: lists.map(p => ({ paths: p })) }); };
function setAside(some) {
  const list = wholes(some);
  return attempt(async () => {
    const lists = list.map(paths), keys = new Set(lists.map(keyOf)); await ignoring(lists); letGo(list); S.aside.unshift(...lists.map(p => ({ paths: p }))); S.next = nextPortion(); refilter(); draw();
    toast(n(list.length, 'group') + ' ignored.' + withAway(list) + ' See Exceptions.', 'Undo', () => attempt(async () => { await unignore(lists); S.aside = S.aside.filter(a => !keys.has(keyOf(a.paths))); refilter(); draw(); }));
  });
}
function takeOut(some) { const list = wholes(some); letGo(list); S.out.unshift(...list.map(g => ({ paths: paths(g) }))); S.next = nextPortion(); refilter(); draw(); Saver.soon(); toast(n(list.length, 'group') + ' removed from this scan.' + withAway(list), 'Undo', () => { S.out.splice(0, list.length); refilter(); draw(); Saver.soon(); }); }
/* Sorting: straight to a folder, whatever the marks say */
function moveFiles(list) {
  const free = list.filter(p => !staysPut(fileOf(p))), held = list.length - free.length; if (!free.length) return toast('Locked and protected files are not moved.');
  askFolder('Move ' + n(free.length, 'file') + ' to a folder', 'Move ' + n(free.length, 'file'), S.dest.keepTo, to => { S.dest.keepTo = to; saveDest(); startRun([], () => sendRun([free.map(path => ({ path, how: 'sort' }))], { ...S.dest }, new Set())); }, held ? '<p>' + n(held, 'locked or protected file') + ' not moved.</p>' : '');
}
/* Where files go is the same for every scan. Deleting permanently has to be chosen each time */
const saveDest = () => kept.set('dnm-dest', { ...S.dest, keep: 'stay', remove: S.dest.remove === 'delete' ? 'trash' : S.dest.remove, by: null });
function removeMenu(b) {
  const set = v => () => { S.dest.by = null; S.dest.remove = v; saveDest(); drawFoot(); }, d = S.dest;
  menu(b, ['Removed files', ['Move to trash', set('trash'), { on: !d.by && d.remove === 'trash' }], ['Move to folder…', () => askFolder('Folder for removed files', 'Use this folder', d.removeTo, v => { d.removeTo = v; set('move')(); }), { on: !d.by && d.remove === 'move' }],
    ['Delete permanently', set('delete'), { on: !d.by && d.remove === 'delete', danger: true }], ['Do not move', set('nothing'), { on: !d.by && d.remove === 'nothing' }], null, ['All options…', () => go('cleanup')]]);
}
function keepMenu(b) {
  const d = S.dest;
  menu(b, ['Kept files', ['Keep in place', () => { d.keep = 'stay'; drawFoot(); }, { on: d.keep === 'stay' }], d.keepTo ? ['Move to ' + d.keepTo, () => { d.keep = 'move'; drawFoot(); }, { on: d.keep === 'move' }] : false, [d.keepTo ? 'Move to another folder…' : 'Move to folder…', () => askFolder('Folder for kept files', 'Use this folder', d.keepTo, v => { d.keepTo = v; d.keep = 'move'; saveDest(); drawFoot(); })]]);
}
function scopeMenu(b, list, all, hidden) {
  menu(b, [['Run on ' + thePortion(list.length), () => tryRun(list), { off: !plan(list).acts }], ['Run on all ' + n(all.length, 'group'), () => tryRun(all), { note: hidden ? n(hidden, 'file') + ' more' : '', off: !plan(all).acts }], null, ['Preview and all options', () => go('cleanup')]], { right: true });
}

function dropLeft(all) { const was = leftOver(), back = clearLeft(all); _pool = null; const k = was - leftOver(); keepPortion(); Saver.soon(); toast(n(k, 'group') + ' removed from this scan.', 'Undo', () => { back(); keepPortion(); Saver.soon(); }); }
/* The app looks on the disk which files are gone */
function checkDisk() {
  toast('Checking files on disk…', null, null, 600000);
  return attempt(async () => {
    const { gone } = await API.findMissing(SCAN.file); if (!gone.length) return toast('All files are still on disk.');
    const was = S.left.length; dropFiles(gone); keepPortion(); Saver.soon(); const k = S.left.length - was;
    toast(n(gone.length, 'file') + ' not found on disk, removed from the results.' + (k > 0 ? ' ' + n(k, 'group') + ' left with one file or none.' : ''), k > 0 ? 'Remove ' + (k === 1 ? 'it' : 'them') : null, () => dropLeft(false));
  });
}

/* ── better names ── */
const extOf = b => b.includes('.') ? b.slice(b.lastIndexOf('.')) : '', stemOf = b => b.includes('.') ? b.slice(0, b.lastIndexOf('.')) : b;
/* list: [path, new name] */
function renameFiles(list, words) {
  return attempt(async () => {
    await Saver.now(); const { id, done, errors } = await API.rename(SCAN.file, list.map(([path, name]) => ({ path, name }))); renamed(done); await loadRuns(); tiles.clear(); draw();
    toast((done.length ? words(done) : 'No files renamed.') + (errors.length ? ' ' + n(errors.length, 'file') + ' not: ' + errors[0].reason + '.' : ''), done.length ? 'Undo' : null, () => undoThis({ id }), errors.length ? 9000 : 0);
  });
}
function renameList() {
  const rows = [];
  for (const g of inSight()) if (!isClip(g) && !g.isOne && touched(g)) for (const set of AutoSelect.pictures(filesOf(g))) {
    const stays = set.find(f => S.marks[f.path] === 'keep'); if (!stays) continue;
    const own = stemOf(base(stays.path)), names = [...new Set(set.filter(f => f !== stays).map(f => stemOf(base(f.path))))].filter(x => x !== own), to = Names.better(own, names);
    if (to !== null) rows.push({ kept: stays, names, to, on: !S.locked.has(stays.path) });      // a locked file only when you tick it
  }
  if (!rows.length) return toast(inSight().some(touched) ? 'No better names found for the kept files.' : 'Select which files to keep first.');
  const d = $('#ask'), count = () => { const k = rows.filter(r => r.on).length, y = $('[value=yes]', d); y.textContent = 'Rename ' + n(k, 'file'); y.disabled = !k; };
  ask({ title: 'Auto-rename', yes: 'Rename', body: '<div class="ren-top"><span>Kept files that can get a better name from a removed file</span><button type="button" data-all="1">Select all</button><button type="button" data-all="">Select none</button></div><ol class="ren">' + rows.map((r, i) => '<li><input type="checkbox"' + (r.on ? ' checked' : '') + ' data-i="' + i + '" aria-label="Rename ' + esc(base(r.kept.path)) + '"><img alt="" loading="lazy" src="' + imgOf(r.kept.path) + '"><span class="old" title="' + esc(r.kept.path) + '">' + (S.locked.has(r.kept.path) ? icon('lock') : '') + esc(base(r.kept.path)) + '</span>' + icon('right') + '<select data-n="' + i + '" aria-label="New name">' + r.names.map(x => '<option' + (x === r.to ? ' selected' : '') + ' value="' + esc(x) + '">' + esc(x + extOf(base(r.kept.path))) + '</option>').join('') + '</select></li>').join('') + '</ol>',
    wire: () => { d.classList.add('wide'); count(); $$('[data-i]', d).forEach(x => x.onchange = () => { rows[x.dataset.i].on = x.checked; count(); }); $$('[data-n]', d).forEach(x => x.onchange = () => { rows[x.dataset.n].to = x.value; });
      $$('[data-all]', d).forEach(b => b.onclick = () => { rows.forEach(r => { r.on = !!b.dataset.all; }); $$('[data-i]', d).forEach(x => { x.checked = !!b.dataset.all; }); count(); }); },
    then: () => renameFiles(rows.filter(r => r.on).map(r => [r.kept.path, r.to + extOf(base(r.kept.path))]), done => n(done.length, 'file') + ' renamed.') });
}
