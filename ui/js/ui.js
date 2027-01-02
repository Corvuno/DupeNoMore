'use strict';
/* Small parts used on every screen. One icon set: 16 px, 1.5 px line, drawn here. */
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const ICON = {
  tick: '<path d="M3 8.5 6.5 12 13 4.5"/>', cross: '<path d="m4 4 8 8M12 4l-8 8"/>', down: '<path d="m4 6 4 4 4-4"/>', left: '<path d="m10 3-5 5 5 5"/>', right: '<path d="m6 3 5 5-5 5"/>',
  dots: '<circle cx="3.5" cy="8" r=".8"/><circle cx="8" cy="8" r=".8"/><circle cx="12.5" cy="8" r=".8"/>',
  eye: '<path d="M2 8s2.200-3.800 6-3.800S14 8 14 8s-2.200 3.800-6 3.800S2 8 2 8z"/><circle cx="8" cy="8" r="1.700"/>',
  lock: '<rect x="3.5" y="7" width="9" height="6.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>', clock: '<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/>',
  undo: '<path d="M6 3.5 3 6.5l3 3"/><path d="M3 6.5h6a3.5 3.5 0 0 1 0 7H6"/>', panel: '<rect x="2" y="3" width="12" height="10"/><path d="M6 3v10"/>',
  both: '<rect x="2" y="3.5" width="5" height="9"/><rect x="9" y="3.5" width="5" height="9"/>', theme: '<circle cx="8" cy="8" r="5.5"/><path d="M8 2.5v11a5.5 5.5 0 0 0 0-11z" fill="currentColor"/>',
  grip: '<path d="M3 5h10M3 8h10M3 11h10"/>', star: '<path d="m8 2.5 1.7 3.5 3.8.5-2.8 2.7.7 3.8L8 11.200l-3.400 1.800.7-3.800L2.500 6.500 6.300 6z"/>', play: '<path d="M5 3.500 12 8l-7 4.500z" fill="currentColor"/>',
};
Object.assign(ICON, {
  open: '<path d="M9.500 2.500h4v4M13.500 2.500 8.500 7.500M12 9.500v4H2.500V4h4"/>', folder: '<path d="M2 12.500v-9h4l1.500 2H14v7z"/>', name: '<path d="M2 12 5 4l3 8M3 9.500h4"/><path d="M10 8h4.500M12.700 6l2 2-2 2"/>', hide: '<path d="M2 8s2.200-3.800 6-3.800S14 8 14 8s-2.200 3.800-6 3.800S2 8 2 8z"/><path d="m3 13.500 10-11"/>', off: '<circle cx="8" cy="8" r="5.500" stroke-dasharray="2.400 2.200"/>',
  back1: '<path d="M12 3.500 6.500 8l5.500 4.500zM4 3.500v9" fill="currentColor"/>', fwd1: '<path d="M4 3.500 9.500 8 4 12.500zM12 3.500v9" fill="currentColor"/>',
  pause: '<path d="M5.500 3.500v9M10.500 3.500v9"/>', plus: '<path d="M8 3v10M3 8h10"/>', trash: '<path d="M3 4.500h10M6 4.500v-2h4v2M4.500 4.500l.600 9h5.800l.600-9"/>', warn: '<path d="M8 2.500 14 13H2z"/><path d="M8 6.500v3M8 11.200v.100"/>',
});
const icon = (name, cls = '') => '<svg class="i ' + cls + '" viewBox="0 0 16 16" aria-hidden="true">' + ICON[name] + '</svg>';

/* A long name keeps its end in sight, since that is where copies differ */
const longName = (p, tail = 13) => { const b = base(p), k = Math.max(0, b.length - tail);
  return b.length <= tail + 6 ? '<span class="nm" title="' + esc(p) + '"><span>' + esc(b) + '</span></span>'
    : '<span class="nm" title="' + esc(p) + '"><span>' + esc(b.slice(0, k)) + '</span><i>' + esc(b.slice(k)).replace(/^ /, '&nbsp;') + '</i></span>'; };

/* Menu: rows of [label, do, { note, on, off, danger }], a string is a heading, null a line */
let _menuFrom = null;
const rowsHtml = rows => rows.filter(r => r !== false).map((r, i) => r === null ? '<hr>' : typeof r === 'string' ? '<h4>' + esc(r) + '</h4>'
  : '<button data-i="' + i + '" class="' + (r[2]?.on ? 'on ' : '') + (r[2]?.danger ? 'danger' : '') + '"' + (r[2]?.off ? ' disabled' : '') + '><span>' + esc(r[0]) + '</span>' + (r[2]?.note ? '<em>' + esc(r[2].note) + '</em>' : r[2]?.on ? icon('tick') : '') + '</button>').join('');
function menu(from, rows, opt = {}) {
  const m = $('#menu');
  if (_menuFrom === from && !m.hidden) return closeMenu();
  closeMenu(); _menuFrom = from; from.setAttribute('aria-expanded', 'true');
  m.innerHTML = rowsHtml(rows);
  m.className = opt.wide ? 'wide' : ''; m.hidden = false;
  const list = rows.filter(r => r !== false);
  m.onclick = e => { const b = e.target.closest('button'); if (!b) return; closeMenu(); list[b.dataset.i][1](); };
  const a = from.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(opt.right ? a.right - w : a.left, innerWidth - w - 8)) + 'px';
  const below = a.bottom + 4 + h < innerHeight - 8;
  m.style.top = (below ? a.bottom + 4 : Math.max(8, a.top - 4 - h)) + 'px';
  m.style.transformOrigin = below ? 'top left' : 'bottom left';
  $('button:not(:disabled)', m)?.focus({ preventScroll: true });
}
/* A menu of one line in an open box: next to its button, while the box stays */
function subMenu(from, rows) {
  const box = $('#menu'), was = $('.sub', box); was?.remove(); if (was?._from === from) return;
  const m = document.createElement('div'), list = rows.filter(r => r !== false), a = from.getBoundingClientRect(); m.className = 'sub'; m._from = from; m.innerHTML = rowsHtml(rows); box.append(m);
  m.onclick = e => { e.stopPropagation(); const b = e.target.closest('button'); if (!b) return; closeMenu(); list[b.dataset.i][1](); };
  m.style.left = Math.max(8, a.right - m.offsetWidth) + 'px'; m.style.top = Math.max(8, Math.min(a.bottom + 4, innerHeight - m.offsetHeight - 8)) + 'px';
  $('button:not(:disabled)', m)?.focus({ preventScroll: true });
}
function closeMenu(back) { const m = $('#menu'); if (m.hidden) return; m.hidden = true; _menuFrom?.setAttribute('aria-expanded', 'false'); if (back) _menuFrom?.focus(); _menuFrom = null; }
document.addEventListener('pointerdown', e => { if (!e.target.closest('#menu') && !(_menuFrom && _menuFrom.contains(e.target))) closeMenu(); });

/* The same box, holding more than rows */
function pop(from, html, wire, opt = {}) {
  if (_menuFrom === from && !$('#menu').hidden) return closeMenu();
  menu(from, [['', () => {}]], opt); const m = $('#menu'); m.className = 'pop'; m.innerHTML = html; m.onclick = null; wire?.(m);
  const a = from.getBoundingClientRect(); m.style.left = Math.max(8, Math.min(opt.right ? a.right - m.offsetWidth : a.left, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = (a.bottom + 4 + m.offsetHeight < innerHeight - 40 ? a.bottom + 4 : Math.max(8, a.top - 4 - m.offsetHeight)) + 'px'; $('button:not(:disabled), input', m)?.focus({ preventScroll: true });
}
/* One question at a time, with the answer on the button */
function ask({ title, body = '', yes, no = 'Cancel', danger, wire, then }) {
  const d = $('#ask');
  d.innerHTML = '<form method="dialog"><h2>' + title + '</h2><div class="ask-body">' + body + '</div><div class="ask-end"><button value="no">' + no + '</button><button value="yes" class="' + (danger ? 'danger' : 'go') + '">' + yes + '</button></div></form>';
  d.className = ''; wire?.(d); d.returnValue = 'no';
  d.onclose = () => { if (d.returnValue === 'yes') then?.(d); };
  d.showModal(); ($('input', d) || $('[value=yes]', d)).focus();
}
/* Settings that belong to this browser */
const kept = { get(k, otherwise = null) { try { return JSON.parse(localStorage.getItem(k)) ?? otherwise; } catch { return otherwise; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };

/* Folders that were used before stay a click away */
const Folders = { used: () => kept.get('dnm-folders', []), add(dir) { kept.set('dnm-folders', [dir, ...this.used().filter(d => d !== dir)].slice(0, 8)); } };
const ON_WINDOWS = /Win/.test(navigator.platform);
async function browse() { try { return (await API.pickFolder()).path; } catch (e) { toast(e.message); return null; } }
function askFolder(title, yes, now, then, more = '') {
  ask({ title, yes, body: '<label for="ask-folder">Folder</label><div class="ask-row"><input id="ask-folder" value="' + esc(now || '') + '" placeholder="' + (ON_WINDOWS ? 'D:\\Sorted' : '/home/me/Sorted') + '" spellcheck="false">' + (ON_WINDOWS ? '<button type="button" data-browse>Browse…</button>' : '') + '</div><div class="quick">' + Folders.used().map(f => '<button type="button" data-f="' + esc(f) + '">' + esc(f) + '</button>').join('') + '</div>' + more,
    wire: d => {
      const inp = $('#ask-folder', d), ok = $('[value=yes]', d), check = () => { ok.disabled = !inp.value.trim(); };
      inp.oninput = check; check();
      $$('[data-f]', d).forEach(b => b.onclick = () => { inp.value = b.dataset.f; check(); });
      const b = $('[data-browse]', d); if (b) b.onclick = async () => { b.disabled = true; const dir = await browse(); b.disabled = false; if (dir) { inp.value = dir; check(); } };
    },
    then: d => { const dir = $('#ask-folder', d).value.trim(); if (dir) { Folders.add(dir); then(dir, d); } } });
}
let _toast;
function toast(text, act, does, long = 0) {
  const t = $('#toast'); t.innerHTML = '<span>' + esc(text) + '</span>' + (act ? '<button>' + act + '</button>' : '');
  if (act) $('button', t).onclick = () => { t.classList.remove('on'); does(); };
  t.classList.add('on'); clearTimeout(_toast); _toast = setTimeout(() => t.classList.remove('on'), long || (act ? 7000 : 3200));
}
/* Something that has to go through the app: what went wrong is said, and the page stays as it is */
async function attempt(work) { try { return await work(); } catch (e) { toast(e.message, null, null, 8000); return null; } }

/* A video without a still picture, or a file that is no picture at all */
document.addEventListener('error', e => {
  const img = e.target; if (img.tagName !== 'IMG' || !img.src.includes('/api/thumbnail')) return;
  const p = new URL(img.src).searchParams.get('path'), box = document.createElement(isVideo(p) && !img.closest('.strip, .thumbs, .r-pics') ? 'video' : 'span');
  // Not there any more, or there and not to be shown: the picture itself doesn't say
  fetch(img.src, { method: 'HEAD' }).then(r => { if (r.status === 404) $$('.nopic').filter(x => x.dataset.p === p).forEach(notThere); }).catch(() => {});
  if (box.tagName === 'VIDEO') { box.muted = true; box.preload = 'metadata'; box.src = '/api/stream?path=' + encodeURIComponent(p); box.onerror = () => { const s = noPicture(p); box.replaceWith(s); }; }
  img.replaceWith(box.tagName === 'VIDEO' ? box : noPicture(p));
}, true);
const noPicture = p => { const s = document.createElement('span'); s.className = 'nopic'; s.dataset.p = p; s.textContent = fileOf(p).unopened ? "Can't be opened" : (ReviewFilters.extOf(p) || 'file').toUpperCase(); if (SCAN.missing?.has(p)) notThere(s); return s; };
const notThere = s => { s.textContent = 'Not found on disk'; s.classList.add('gone'); };
