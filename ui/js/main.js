'use strict';
let HERE = '';
/* What a place needs from the app before it can be shown */
const BEFORE = { new: () => Promise.all([NEW.load(), Scans.load()]), scans: () => MANAGE.enter(), remembered: () => { REM.marks = null; }, settings: () => { SET.fresh = false; } };
function go(where, quiet) {
  if (!PAGES[where] && where !== 'results') where = 'results';
  if (where === 'results' && !SCAN.file) { const last = !quiet && Scans.last(); if (last) return attempt(() => last.file ? Scans.open(last.file) : Scan.look()); where = 'new'; }
  if (!quiet) { closeMenu(); if (where !== HERE) $('#toast').classList.remove('on'); if (HERE === 'results' && where !== 'results') Places.save(); if (HERE === 'new' && where !== 'new') attempt(() => NEW.saved()); }
  const came = where !== HERE; HERE = where; const results = where === 'results', wait = !quiet && came && BEFORE[where]?.();
  $('#results').hidden = !results; $('#page').hidden = results;
  $$('#bar [data-go]').forEach(b => b.classList.toggle('on', b.dataset.go === (where === 'cleanup' ? 'results' : where) && !b.classList.contains('brand')));
  if (results) draw();
  else { const p = PAGES[where](), page = $('#page'); page.className = 'p-' + where; page.innerHTML = p.html; p.wire?.(page); if (!quiet) page.scrollTop = 0; if (!quiet) Where.set(where); }
  drawBar(); if (!quiet && location.hash.slice(1) !== where) history.replaceState(null, '', '#' + where);
  wait?.then?.(() => HERE === where && go(where, true), e => toast(e.message));
}
function drawBar() {
  const k = SCAN.file ? pool().length : 0, pill = $('#pill'), s = Scan.now, live = s && Scan.isLive(s), pct = s ? Math.round(Scan.part(s) * 100) : 0;
  $('#review').textContent = !SCAN.file ? 'Review' : k ? 'Review ' + n(k, 'group') : live && Scan.mine(s) ? 'Review' : 'All done'; $('#review').disabled = !SCAN.file && !Scans.last();
  const words = Scan.down ? 'App not running' : !s ? ('') : live ? (s.status === 'paused' ? 'Paused at ' + pct + '%' : 'Scanning ' + pct + '%') : s.canContinue ? (s.status === 'error' ? 'Scan failed' : 'Continue scan') : s.status === 'done' && !Scan.known.has(s.id) ? 'Scan done' : '';
  const wait = Scan.down ? 0 : Queue.ahead().length, also = wait + ' waiting';
  pill.hidden = !words && !wait; pill.innerHTML = (!wait ? words : !words || words === 'Continue scan' ? 'Queue, ' + also : words + ', ' + also) + (live && !Scan.down ? '<i style="width:' + pct + '%"></i>' : '');
  drawScanName(); $('#rem-count').textContent = S.aside.length + S.ignored.length || '';
}
function drawScanName() {
  const b = $('#t-scan'), s = Scan.now; if (!b) return;
  b.innerHTML = '<span>' + (s && Scan.isLive(s) && s.interimFile === SCAN.file ? 'Now scanning' : esc(Scans.now?.name || 'Scans')) + '</span>' + icon('down');
}
const KEYS = [['', 'Results'], ['← → ↑ ↓', 'to the next picture'], ['Space', 'keep or remove'], ['U', 'unselect'], ['O', 'keep only this one'], ['X', 'keep and lock, or unlock'], ['P', 'pick'], ['A', 'keep best in this group'], ['L', 'ignore this group'], ['J K', 'next, previous group'], ['N', 'next group without selection'], ['[ ]', 'previous, next page'], ['Enter', 'compare'], ['Z', 'undo last selection'], ['', 'All groups shown'], ['B', 'keep best'], ['R', 'run'], ['.', 'next set'], ['F', 'show or hide filters'],
  ['', 'Compare'], ['T', 'two or three'], ['← →', 'that one is better'], ['← ↓ →', 'of three, that one is best'], ['↑', 'keep all of them'], ['Del', 'remove all of them'], ['P', 'play or pause'], [', .', 'previous, next frame'], ['F G', 'hold to overlay the others'], ['W R', 'fit, 1:1'], ['Enter', 'next group'], ['Backspace', 'undo']];
const LOOKS = { 1: ['Grey', '#212121', '#383838', '#f1f1f1'], 3: ['Green', '#08272c', '#4a63d8', '#ffffff'], 4: ['Grey blue', '#1b2027', '#3a69dc', '#a9c8ff'] };
function setLook(k) { document.documentElement.dataset.look = k; kept.set('dnm-look', k); if (HERE === 'results') draw(); else go(HERE, true); }
function setTheme(v) { document.documentElement.dataset.theme = v; kept.set('dnm-theme', v); }

const rowOf = g => $$('#wall .shelf').find(r => r._gs.includes(g));
function toGroup(g) { const r = g && rowOf(g); if (!r) return false; fill(r); paint(); const s = $$('.sheet', r).find(x => x.dataset.g === g.source), t = s && $('.tile', s); if (t) focusTile(t); return !!t; }
document.addEventListener('keydown', e => {
  if ($('#ask').open) return;
  if (!$('#menu').hidden) { const list = $$('#menu button:not(:disabled)'), i = list.indexOf(document.activeElement); if (e.key === 'Escape') { e.preventDefault(); return closeMenu(true); } if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus(); } return; }
  if (Compare.isOpen()) { if (!e.ctrlKey && !e.metaKey) Compare.key(e); return; }
  if (HERE !== 'results' || e.target.matches('input:not([type=checkbox]):not([type=range]), textarea, select')) { if (e.key === 'Escape') e.target.blur?.(); return; }
  const k = e.key.toLowerCase(); if ((e.ctrlKey || e.metaKey) && k !== 'z') return; if (e.target.matches('input[type=range]') && k.startsWith('arrow')) return;
  const t = document.activeElement?.closest?.('.tile'), all = $$('#wall .tile'), list = onPage(), onButton = e.target.matches('button, input') && (k === ' ' || k === 'enter'), did = () => e.preventDefault();
  const g = t ? list.find(x => x.source === t.closest('.sheet').dataset.g) : null, at = g ? list.indexOf(g) : -1;
  if (k === 'escape') { if (S.picked.size) { S.picked.clear(); paint(); drawPickbar(); } else if (S.batch || S.f.only) leaveGroup(); else if (S.grid) closeGrid(); else if (S.pair) openGrid(); return; }
  if (onButton || (S.grid && k !== 'f')) return;
  if (k === 'z') { did(); return stepBack() ? (paint(), drawPanel(), Saver.soon()) : toast('Nothing to undo.'); }
  if (k === 'b') { did(); return keepByRule('Best'); }
  if (k === 'r') { did(); return tryRun(inSight(), { sure: true }); }
  if (k === '.') { did(); return takeNext(); }
  if (k === 'f') { did(); S.panel = !S.panel; saveLook(); return draw(); }
  if (k === '[' || k === ']') { did(); return S.batch || toPage(S.page + (k === ']' ? 1 : -1)); }
  if (!all.length) return;
  if (k.startsWith('arrow')) { did(); if (!t) return focusTile(all[0]); if (k === 'arrowleft' || k === 'arrowright') { const x = all[all.indexOf(t) + (k === 'arrowright' ? 1 : -1)]; return x && focusTile(x); }
    const r = t.getBoundingClientRect(), down = k === 'arrowdown', mid = r.left + r.width / 2, rest = all.map(x => [x, x.getBoundingClientRect()]).filter(([, q]) => down ? q.top > r.bottom - 4 : q.bottom < r.top + 4);
    const hit = rest.sort((a, b) => (down ? a[1].top - b[1].top : b[1].top - a[1].top) + (Math.abs(a[1].left + a[1].width / 2 - mid) - Math.abs(b[1].left + b[1].width / 2 - mid)) / 4)[0]; return hit && focusTile(hit[0]); }
  if (k === 'j') { did(); if (at === list.length - 1) return toPage(S.page + 1) && toGroup(onPage()[0]); return toGroup(list[at + 1]); }
  if (k === 'k') { did(); if (at <= 0) return toPage(S.page - 1) && toGroup(onPage().at(-1)); return toGroup(list[at - 1]); }
  if (k === 'n') { did(); const next = shown().slice(g ? shown().indexOf(g) + 1 : 0).find(x => !touched(x)); if (!next) return toast('No more groups without selection.'); if (!S.batch) toPage(pageOf(next.source)); return toGroup(next); }
  if (!t) return; const p = t.dataset.p;
  if (k === ' ') { did(); toggleMark(p, e.shiftKey); } else if (k === 'enter') { did(); Compare.open(paths(g), p); } else if (k === 'p') { did(); togglePick(p, e.shiftKey); } else if (k === 'a') { did(); groupDo('best', g); } else if (k === 'o') { did(); onlyThis(p); }
  else if (k === 'u') { did(); doMarks(() => setMark(p, null)); } else if (k === 'x') { did(); toggleLock(p); } else if (k === 'l' && !g.isBatch) { did(); setAside([g]); toGroup(onPage()[Math.min(at, onPage().length - 1)]); }
});
document.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });

/* ── start: where the work is ── */
$('#theme').innerHTML = icon('theme'); $('#theme').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
Object.assign(S, kept.get('dnm-view', {})); Object.assign(S.dest, kept.get('dnm-dest', {}));
buildPanel(); wireWall(); refilter();
async function start() {
  const [scans, queue] = await Promise.all([API.getScans(), API.get('/queue')]), asked = location.hash.slice(1), last = Where.get(); scans.forEach(s => Scan.all.set(s.id, s)); Queue.set(queue);
  WS.connect(); API.get('/health').then(h => { $('#only-looks').hidden = !h.lookOnly; }).catch(() => {});
  await Scans.load();
  const newest = Scans.list.filter(s => s.file && !s.scan), was = Scans.list.find(s => s.file && s.file === last.file), broke = scans.filter(s => s.canContinue).sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))[0], live = Scan.live();
  const other = PAGES[asked] && asked !== 'run' && asked !== 'cleanup' ? asked : null;
  // A running scan first, else the scan page when the app was closed there with work left, else the result that was open or the scan that broke off, whichever was last
  const file = was && !(live && last.view !== 'results') ? was.file : live ? null : newest[0]?.file;
  if (file) await Scans.open(file, { stay: true }); else takeAside(await API.get('/ignore'));
  if (other) return go(other);
  if (live && last.view !== 'results') return go('run');
  if (last.view === 'run' && (broke || Queue.waiting.length)) { Scan.shown = broke?.id; return go('run'); }
  if (broke && !(was && (last.at || 0) > (broke.finishedAt || 0))) { Scan.shown = broke.id; return go('run'); }
  go(file ? 'results' : 'new');
}
start().catch(e => { ErrorLog.push('start', e); go('new'); });
