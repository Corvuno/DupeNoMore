'use strict';
/* Two or three large, side by side, each with the whole group in a strip under it to choose from. Say which is
   best, or none, and the next ones come. Videos and GIFs play at the same moment (player.js) */
const Compare = (() => {
  let list = [], P = [0, 1], want = 2, seen = new Set(), g = null, z = 1, at = [.5, .5], real = false, flick = false, held = 0, back = null, trail = [], whole = false, look = '', shownNow = '';
  const box = $('#compare'), isOpen = () => !box.hidden, NAMES = () => P.length === 3 ? ['Left', 'Middle', 'Right'] : P.length === 2 ? ['Left', 'Right'] : ['Shown'];
  const info = p => (g && filesOf(g).find(f => f.path === p)) || fileOf(p), srcOf = (p, size) => imgOf(p, size, g ? Math.round(momentOf(info(p), g) * 10) / 10 : 0);
  /* view: what is shown, for files that are only looked at: in the trash, found by Search, ignored */
  function open(files, first, { view = '' } = {}) {
    if (!files.length) return;
    $('#toast').classList.remove('on'); list = files.slice(); look = view; g = view ? null : shown().find(x => paths(x).includes(first || list[0])) || null;
    whole = !!g && list.length === filesOf(g).length && list.every(p => paths(g).includes(p));
    back = document.activeElement; trail = []; start(first); box.hidden = false; render(); $('#c-stage').focus();
  }
  /* Left is the one that would stay, the one you clicked is beside it */
  function start(first) {
    const L = Math.max(0, list.findIndex(p => !look && S.marks[p] === 'keep')), i = list.indexOf(first);
    P = [L]; seen = new Set(P); if (i >= 0 && i !== L) P.push(i); refillUp(); reset();
  }
  /* Beside the ones that stay in view come those not seen yet, then those that were swapped away undecided */
  const undecided = () => list.findIndex((p, k) => !P.includes(k) && !S.marks[p]);
  function refillUp(any = true) {
    P.forEach(i => seen.add(i));
    while (P.length < want) { let i = list.findIndex((p, k) => !seen.has(k)); if (i < 0 && !look) i = undecided(); if (i < 0 && any) i = list.findIndex((p, k) => !P.includes(k)); if (i < 0) break; P.push(i); seen.add(i); }
  }
  const reset = () => { z = 1; at = [.5, .5]; real = false; };
  function close() { Player.stop(); shownNow = ''; box.hidden = true; box.innerHTML = ''; if (look) return back?.isConnected && back.focus?.(); if (g && !S.batch) { const k = pageOf(g.source); if (k >= 0) S.page = k; } draw(); const p = list[P[1] ?? P[0]], row = $$('#wall .shelf').find(r => r._gs.some(x => paths(x).includes(p))); if (row) fill(row); const t = row && $$('.tile', row).find(t => t.dataset.p === p) || back; if (t?.isConnected && t.classList.contains('tile')) focusTile(t); }

  const here = () => shown().findIndex(x => g && x.source === g.source);
  function group(step) {
    const all = shown(), i = here() + step; if (i < 0 || i >= all.length) return step > 0 ? end() : null;
    g = all[i]; list = paths(g); whole = true; start(); render();
  }
  function end() { close(); toast('That was the last group.'); }
  function save() { remember(); Saver.soon(); trail.push([list, P.slice(), new Set(seen), g]); }
  const keeps = i => S.marks[list[i]] === 'keep';
  function judge(k) {          // a pane, 'all' or 'none'
    if (look) return k === 'none' ? undefined : turn(k === 0 ? -1 : 1);
    if (!P.length || (typeof k === 'number' && (P.length < 2 || k >= P.length))) return; save();
    const nr = here() + 1, firm = k === 'none' && P.some(i => S.locked.has(list[i]));
    P.forEach((i, s) => setMark(list[i], k === 'all' || s === k ? 'keep' : 'remove'));
    if (undecided() < 0 && !list.some((p, i) => !seen.has(i))) {
      const none = whole && !list.some((p, i) => keeps(i)); whole ? group(1) : close();
      if (none) toast('Nothing kept in group ' + nr.toLocaleString('en')); return;
    }
    /* The one that stays meets the next. After "remove both" that is one kept before, or there is none: a last
       file then comes alone, and is never kept or removed by itself */
    const stays = k === 'none' ? list.findIndex((p, i) => seen.has(i) && keeps(i)) : k === 'all' ? P[0] : P[k];
    P = stays < 0 ? [] : [stays]; refillUp(false); render(); if (firm) toast('Locked files stay');
  }
  /* Another file in this place. One that is shown already trades places */
  function put(i, s) {
    const r = P.indexOf(i); if (r === s) return;
    if (r >= 0 && s < P.length) [P[r], P[s]] = [P[s], P[r]]; else if (r < 0) P[Math.min(s, P.length)] = i; else return;
    seen.add(i); render();
  }
  /* Only looking: the next one in the last pane */
  function turn(by) { const s = P.length - 1; let i = P[s]; do i = (i + by + list.length) % list.length; while (P.includes(i) && i !== P[s]); P[s] = i; seen.add(i); render(); }
  function step() { if (!trail.length) return; stepBack(); Saver.soon(); [list, P, seen, g] = trail.pop(); render(); }
  const flip = s => { if (look || P[s] === undefined) return; save(); setMark(list[P[s]], markOf(list[P[s]]) === 'keep' ? 'remove' : 'keep'); render(); };
  function setWant(k) { want = k; if (P.length > k) P.length = k; refillUp(); render(); }

  const state = p => look ? '' : S.marks[p] || '';
  const word = p => (S.locked.has(p) ? icon('lock') : '') + ({ keep: (S.locked.has(p) ? '' : icon('tick')) + 'Keep', remove: (S.locked.has(p) ? '' : icon('cross')) + 'Remove', '': 'Not selected' }[state(p)]);
  function facts(i) {
    const f = info(list[i]), date = madeOn(f), rest = P.map(k => info(list[k])), px = x => (x.width || 0) * (x.height || 0), kb = x => Math.round((x.size || 0) / 5120);
    const t = (v, by) => { const all = rest.map(by); return '<span class="' + (new Set(all).size < 2 ? '' : by(f) === Math.max(...all) ? 'more' : 'less') + '">' + v + '</span>'; };
    const worth = rest.every(x => x.quality && !unmeasured(x)) ? AutoSelect.holds(rest) : [], top = Math.max(...worth), d = worth.length > 1 && top - Math.min(...worth) > .3 ? top - worth[P.indexOf(i)] : null, why = d !== null && d < .01 ? AutoSelect.why(rest) : '';
    return (f.width ? t(f.width + '×' + f.height, px) : '') + (f.size ? t(mb(f.size), kb) : '') + (f.seconds ? '<span>' + clock(f.seconds) + ' long</span>' : '') + (d === null ? '' : '<span class="' + (d < .01 ? 'more">best quality' : 'less">' + (d < .7 ? 'equal quality' : 'lower quality')) + '</span>' + (why ? '<span class="why">' + why + '</span>' : '')) + (date ? '<span>' + new Date(date).toLocaleDateString('sv') + '</span>' : '') + (f.similarity ? '<span>' + Math.round(f.similarity * 100) + '% match</span>' : '') + '<span class="dir">' + esc(f.from ? 'from ' + folder(f.from) : folder(f.path)) + '</span>';
  }
  function render() {
    const N = P.length, k = here(), total = shown().length, like = N === 2 && !look && SCAN.live ? Grouping.likeness(SCAN, list[P[0]], list[P[1]]) : null, names = NAMES(), keys = N === 3 ? ['←', '↓', '→'] : ['←', '→'];
    box.className = (flick ? 'flick ' : '') + 'n' + N; box.dataset.show = held;
    if (!$('#c-stage')) box.innerHTML = '<header></header><div id="c-stage" tabindex="-1"></div><div id="c-play"></div><div class="c-sides"></div>';
    const button = s => '<button class="strong" data-c="best" data-s="' + s + '">' + (s === N - 1 ? names[s] + (N === 3 ? ' is best' : ' is better') + ' <kbd>' + keys[s] + '</kbd>' : '<kbd>' + keys[s] + '</kbd> ' + names[s] + (N === 3 ? ' is best' : ' is better')) + '</button>';
    const ends = N === 3 ? ' all three' : N === 2 ? ' both' : '', every = '<button class="' + (N === 1 ? 'strong' : 'both') + '" data-c="all"><kbd>↑</kbd> Keep' + ends + '</button><button class="none" data-c="none"><kbd>Del</kbd> Remove' + ends + '</button>';
    const cap = s => '<div class="c-cap ' + state(list[P[s]]) + '">' + (look ? '' : '<button class="mk" data-c="flip" data-s="' + s + '" title="Switch keep and remove">' + word(list[P[s]]) + '</button>') + '<div>' + longName(list[P[s]], 22) + '<p>' + facts(P[s]) + '</p></div>' + (N === 3 && !look ? button(s) : '') + '</div>';
    const strip = s => '<div class="c-strip">' + list.map((p, i) => { const r = P.indexOf(i); return '<button data-i="' + i + '" data-s="' + s + '" class="' + state(p) + (r === s ? ' on' : r >= 0 ? ' other' : '') + '" aria-label="' + esc(base(p)) + '"><img alt="" loading="lazy" src="' + srcOf(p) + '"><span>' + (r >= 0 ? names[r] : seen.has(i) ? 'Seen' : '&nbsp;') + '</span></button>'; }).join('') + '</div>';
    const side = s => '<div class="c-side">' + (P[s] === undefined ? '<div class="c-cap"></div>' : cap(s)) + (list.length > 1 ? strip(s) : '') + '</div>', at0 = $$('.c-strip', box).map(x => x.scrollLeft);
    $('header', box).innerHTML = '<button data-c="close">' + icon('left') + 'Back</button>' + (look ? '' : '<button class="sq" data-c="prev" title="Previous group" aria-label="Previous group"' + (whole && k > 0 ? '' : ' disabled') + '>' + icon('left') + '</button>') + '<b>' + (whole ? 'Group ' + (k + 1).toLocaleString('en') + ' of ' + total.toLocaleString('en') : (look ? look + ', ' : '') + n(list.length, 'file')) + '</b>' + (look ? '' : '<button class="sq" data-c="next" title="Next group" aria-label="Next group"' + (whole ? '' : ' disabled') + '>' + icon('right') + '</button>') + '<span>' + (like === null ? '' : Math.round(like * 100) + '% match') + '</span><div class="c-tools">' + (N === 3 && !look ? every : '')
      + (look ? '' : '<button data-c="undo"' + (trail.length ? '' : ' disabled') + '>' + icon('undo') + 'Undo</button>') + '<div class="seg big" role="group" aria-label="How many side by side"><button data-c="two" class="' + (want === 2 ? 'on' : '') + '" aria-pressed="' + (want === 2) + '">Two</button><button data-c="three" class="' + (want === 3 ? 'on' : '') + '" aria-pressed="' + (want === 3) + '"' + (list.length < 3 && want === 2 ? ' title="From the next group with three"' : '') + '>Three</button></div><button data-c="swap"' + (N < 2 ? ' disabled' : '') + '>Swap</button><button data-c="flick" class="' + (flick ? 'on' : '') + '" aria-pressed="' + flick + '"' + (N < 2 ? ' disabled' : '') + '>Overlay</button><button data-c="fit" class="' + (!real && z === 1 ? 'on' : '') + '">Fit</button><button data-c="real" class="' + (real ? 'on' : '') + '">1:1</button><span id="c-zoom"></span></div>';
    /* The pictures themselves only change when other files are shown, so what plays plays on */
    const now = P.map(i => list[i]).join('|'), stage = $('#c-stage');
    if (now !== shownNow) {
      stage.innerHTML = P.map((i, s) => '<div class="pane p' + s + '"></div>').join(''); const panes = $$('.pane', stage), before = shownNow.split('|');
      Player.show(P.map(i => info(list[i])), panes, P.some(i => before.includes(list[i]))); shownNow = now;
      panes.forEach((x, s) => { const p = list[P[s]], m = Math.round(Player.momentOf(p) * 10) / 10, img = new Image(); img.draggable = false; img.alt = base(p); img.onload = place; img.src = m ? imgOf(p, 'full', m) : srcOf(p, 'full'); img._at = m; x.prepend(img); });
    }
    $$('.pane', stage).forEach((x, s) => { x.classList.remove('keep', 'remove'); if (state(list[P[s]])) x.classList.add(state(list[P[s]])); });
    playRow();
    $('.c-sides', box).innerHTML = N === 3 ? [0, 1, 2].map(side).join('') : side(0) + '<div class="c-say">' + (look ? '' : (N === 2 ? button(0) + button(1) : '') + every) + '</div>' + side(1);
    $$('.c-strip', box).forEach((x, i) => { x.scrollLeft = at0[i] || 0; $('.on', x)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }); place();
  }
  function playRow() { const row = $('#c-play'); if (!row) return; row.innerHTML = Player.bar(NAMES()); row.hidden = !row.innerHTML; Player.heads(); }
  Player.onChange(() => {
    if (!isOpen()) return; playRow(); place();
    $$('.pane:not(.live) > img', box).forEach(img => { const p = list[P[$$('.pane', box).indexOf(img.parentNode)]], m = Math.round(Player.momentOf(p) * 10) / 10; if (m && Math.abs(m - img._at) > .05) { img._at = m; img.src = imgOf(p, 'full', m); } });
  }, () => place());
  /* All move together: the same spot of each picture is in the middle of its pane */
  function place() {
    const N = P.length;
    $$('.pane', box).forEach((pane, s) => {
      const f = info(list[P[s]]); if (!$('img, video:not(.mv), .nopic', pane)) return; const img = $('img, video:not(.mv), .nopic', pane), W = pane.clientWidth, H = pane.clientHeight, nw = img.naturalWidth, nh = img.naturalHeight;
      let w0 = f.width || nw || 1600, h0 = f.height || nh || 900; if (nw && Math.abs(nw / nh - w0 / h0) > .02 * w0 / h0 && Math.abs(nw / nh - h0 / w0) < .02 * h0 / w0) [w0, h0] = [h0, w0];      // turned by the camera
      if ((real || z > 1.5) && !f.seconds && !pane.classList.contains('live') && img.tagName === 'IMG' && !img.dataset.real) { img.dataset.real = 1; const big = new Image(), src = srcOf(f.path, 'real'); big.onload = () => { if (img.isConnected) img.src = src; }; big.src = src; }
      const fit = Math.min(W / w0, H / h0), k = real ? z / devicePixelRatio : fit * z, w = w0 * k, h = h0 * k;
      const inner = flick || N === 1 || (N === 3 && s === 1) ? (W - w) / 2 : s ? 0 : W - w;      // whole pictures meet, so the eye travels less
      const x = w <= W ? inner : Math.min(0, Math.max(W - w, W / 2 - at[0] * w)), y = h <= H ? (H - h) / 2 : Math.min(0, Math.max(H - h, H / 2 - at[1] * h));
      for (const e of pane.children) { e.style.width = w + 'px'; e.style.height = h + 'px'; e.style.transform = 'translate(' + x + 'px,' + y + 'px)'; }
      if (!s) $('#c-zoom').textContent = Math.round(k * devicePixelRatio * 100) + '%';
    });
    $('[data-c=fit]', box)?.classList.toggle('on', !real && z === 1); $('[data-c=real]', box)?.classList.toggle('on', real);
  }
  function zoom(by, e) {
    const was = z; z = Math.max(real ? .2 : 1, Math.min(12, z * by));
    if (e && was !== z) { const pane = e.target.closest('.pane') || $('.pane', box), r = $('img, video, .nopic', pane).getBoundingClientRect(), p = pane.getBoundingClientRect();
      const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height, grow = z / was, nw = r.width * grow, nh = r.height * grow;
      at = [fx + (p.left + p.width / 2 - e.clientX) / nw, fy + (p.top + p.height / 2 - e.clientY) / nh].map(v => Math.max(0, Math.min(1, v))); }
    place();
  }
  box.addEventListener('wheel', e => { if (!e.target.closest('#c-stage')) return; e.preventDefault(); zoom(e.deltaY < 0 ? 1.25 : .8, e); }, { passive: false });
  let drag = null;
  box.addEventListener('pointerdown', e => { const line = e.target.closest('[data-seek]'); if (line) { e.preventDefault(); Player.drag(e, line); } });
  box.addEventListener('change', e => { if (e.target.dataset.off) Player.offset(Number(e.target.dataset.off), e.target.valueAsNumber); });
  const showPane = i => { held = i; box.dataset.show = i; };
  box.addEventListener('pointerdown', e => { if (!e.target.closest('#c-stage')) return; drag = [e.clientX, e.clientY, at.slice()]; $('#c-stage').setPointerCapture(e.pointerId); });
  box.addEventListener('pointermove', e => {
    if (flick && !keyHeld) showPane(!e.target.closest('#c-stage') ? 0 : P.length === 3 ? Math.min(2, Math.floor(e.clientX / innerWidth * 3)) : 1);
    if (!drag) return; const im = $('.pane :is(img, video, .nopic)', box), w = im.offsetWidth, h = im.offsetHeight;
    at = [drag[2][0] - (e.clientX - drag[0]) / w, drag[2][1] - (e.clientY - drag[1]) / h].map(v => Math.max(0, Math.min(1, v))); place(); });
  box.addEventListener('pointerup', () => { drag = null; });
  box.addEventListener('dblclick', e => { if (!e.target.closest('#c-stage')) return; if (z > 1 || real) reset(); else { z = 1; zoom(3, { target: document.elementsFromPoint(e.clientX, e.clientY).find(x => x.closest('.pane')) || $('.pane', box), clientX: e.clientX, clientY: e.clientY }); } place(); });
  box.addEventListener('click', e => {
    const t = e.target.closest('[data-i]'), b = e.target.closest('[data-c]');
    if (t) return put(Number(t.dataset.i), Number(t.dataset.s));
    if (b && P.length < 2 && e.detail > 1 && /all|none/.test(b.dataset.c)) return;      // the second click of a double click isn't meant for the last file
    if (b) act(b.dataset.c, Number(b.dataset.s));
  });
  function act(a, s) {
    ({ close, best: () => judge(s), all: () => judge('all'), none: () => judge('none'), play: () => Player.toggle(), back1: () => Player.nudge(-1), fwd1: () => Player.nudge(1), slow: () => { Player.slow(); playRow(); }, prev: () => group(-1), next: () => group(1), undo: step, swap: () => { P.push(P.shift()); render(); }, two: () => setWant(2), three: () => setWant(3),
      flick: () => { flick = !flick; held = 0; render(); if (flick) toast(P.length === 3 ? 'Move left, middle, right over the picture to see each.' : 'Hold F, or point at the picture, to see the other.'); }, fit: () => { reset(); place(); }, real: () => { real = true; z = 1; place(); }, flip: () => flip(s) })[a]?.();
    if (isOpen()) $('#c-stage')?.focus({ preventScroll: true });
  }
  /* F holds the second in the place of the first, G the third */
  let keyHeld = false, lent = false;
  const hold = i => { if (i >= P.length) return; keyHeld = true; if (!flick) { flick = lent = true; held = i; render(); } showPane(i); };
  const release = () => { if (!keyHeld) return; keyHeld = false; held = 0; if (lent) { lent = flick = false; render(); } else showPane(0); };
  function key(e) {
    if (e.target.matches?.('input')) { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.target.blur(); $('#c-stage').focus({ preventScroll: true }); } return; }
    const k = e.key.toLowerCase(), three = P.length === 3, on = e.target.matches?.('button') && (k === ' ' || k === 'enter'), did = () => e.preventDefault();
    if (k === 'f' || k === 'g') { did(); if (!e.repeat) hold(k === 'f' ? 1 : 2); return; }
    if (k === '+' || k === '=') return zoom(1.25); if (k === '-') return zoom(.8); if (on) return;
    const best = { arrowleft: 0, '1': 0, arrowright: P.length - 1, '2': 1, ...(three ? { arrowdown: 1, '3': 2 } : {}) }[k];
    if (best !== undefined) { did(); return judge(best); }
    const map = { arrowup: 'all', escape: 'close', enter: 'next', j: 'next', arrowdown: 'next', k: 'prev', s: 'swap', w: 'fit', r: 'real', p: 'play', ',': 'back1', '.': 'fwd1', backspace: 'undo', z: 'undo', t: want === 3 ? 'two' : 'three' };
    if (k === 'delete') { did(); if (!e.repeat) judge('none'); return; }
    if (k === ' ') { did(); return flip(P.length - 1); } if (map[k]) { did(); act(map[k]); }
  }
  addEventListener('keyup', e => { if (isOpen() && 'fg'.includes(e.key.toLowerCase())) release(); });
  addEventListener('resize', () => isOpen() && place());
  return { open, close, isOpen, key };
})();
