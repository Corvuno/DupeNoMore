'use strict';
/* Plays the files of the compare view at the same moment. One clock runs, and every file follows it; while one
   isn't ready the clock waits, so they never drift apart.
   A file's place on the clock: a clip starts where it starts in its longer video. The app then lines the files up
   to the picture, and the user can shift one. */
const Player = (() => {
  const PIECE = 30, FRAME = .04, known = new Map(), shifted = new Map(), lined = new Map(), src = new Map();
  let on = [], t = 0, playing = false, slow = false, started = false, last = 0, raf = 0, slowSince = 0, changed = () => {}, lay = () => {};
  const url = (what, p, more = '') => '/api/' + what + '?path=' + encodeURIComponent(p) + more;

  const canMove = p => isVideo(p) || /\.(gif|webp)$/i.test(p);
  /* How long a file is; null while it is asked */
  function facts(f) {
    if (!canMove(f.path)) return { seconds: 0 };
    if (known.has(f.path)) return known.get(f.path);
    known.set(f.path, f.seconds ? { seconds: f.seconds } : null);
    if (!f.seconds) API.get(url('moving', f.path).slice(4)).catch(() => ({ seconds: 0 })).then(x => { known.set(f.path, x); const o = on.find(o => o.path === f.path); if (o && x.seconds) { o.seconds = x.seconds; if (on.every(o => known.get(o.path) !== null)) lineUp(); t = firstLook(); if (started) load(); changed(); } });
    return known.get(f.path);
  }
  const moving = () => on.filter(o => o.seconds && !src.get(o.path)?.dead);
  const from = o => o.start + (shifted.get(o.path) || 0), till = o => from(o) + o.seconds;
  const all = () => { const m = moving(); return [Math.min(...m.map(from)), Math.max(...m.map(till))]; };
  const common = () => { const m = moving(), a = Math.max(...m.map(from)), b = Math.min(...m.map(till)); return b - a > .2 ? [a, b] : all(); };
  /* What the line shows: everything, or around a clip that would be a speck in a long film */
  function view() { const [a, b] = all(), [c, d] = common(), side = (d - c) / 2; return b - a > 6 * (d - c) ? [Math.max(a, c - side), Math.min(b, d + side)] : [a, b]; }
  /* Not the very first picture, which is often black */
  const firstLook = () => { const [a, b] = common(); return moving().some(o => !isVideo(o.path)) ? a : a + Math.min(10, (b - a) / 10); };

  /* Every other file held against the first; what comes back is kept for as long as the page is open */
  function lineUp() {
    const [a, ...rest] = moving();
    rest.forEach(o => {
      const key = a.path + '|' + o.path, set = x => { if (x !== null) o.start = a.start + x; }, arrived = start => {
        lined.set(key, start); const lead = moving()[0], now = on.find(x => x.path === o.path); if (start === null || !now || lead?.path !== a.path) return;
        now.start = lead.start + start; const [c, d] = common(); t = Math.max(c, Math.min(d - .05, t)); changed();
      };
      if (lined.has(key)) return set(lined.get(key)); if ([a, o].some(x => /webp$/i.test(x.path))) return;
      lined.set(key, null);
      API.get(url('line-up', a.path, '&with=' + encodeURIComponent(o.path) + '&guess=' + (o.start - a.start) + '&la=' + a.seconds + '&lb=' + o.seconds).slice(4)).then(x => arrived(x.start)).catch(() => lined.delete(key));
    });
  }
  /* The clock goes on where it was when that still makes sense */
  function show(files, panes, stay) {
    const was = on; on = files.map((f, i) => ({ path: f.path, start: f.clip?.start || 0, seconds: facts(f)?.seconds || 0, pane: panes[i] }));
    for (const [p, s] of src) if (!on.some(o => o.path === p)) { s.end(); src.delete(p); }
    if (!moving().length) { playing = false; return; }
    lineUp(); const [a, b] = common(); if (!stay || !was.length || t < a || t > b) t = firstLook();
    if (started) load();
  }
  const momentOf = p => { const o = on.find(x => x.path === p); return o?.seconds && isVideo(p) ? Math.max(0, Math.min(o.seconds - .1, t - from(o))) : 0; };
  function load() {
    started = true;
    moving().forEach(o => { let s = src.get(o.path); if (!s) src.set(o.path, s = isVideo(o.path) ? film(o) : pictures(o)); if (s.el.parentNode !== o.pane) o.pane.append(s.el); });
    lay(); if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
  }

  /* A video: as it is when the browser can play it, or else in pieces the app makes */
  function film(o) {
    const v = document.createElement('video'); v.className = 'mv'; v.muted = true; v.playsInline = true; v.preload = 'auto';
    let base = 0, pieces = false, next = -1;
    const s = { el: v, dead: false, painted: false, end() { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); } };
    const open = k => { base = k * PIECE; s.painted = false; v.src = url('piece', o.path, '&from=' + base); };
    const fail = () => {
      if (s.dead || !v.getAttribute('src')) return;
      if (!pieces) { pieces = true; return open(Math.floor(Math.max(0, t - from(o)) / PIECE)); }
      s.dead = true; v.remove(); o.pane.classList.remove('live', 'away'); fetch(v.src).then(r => r.ok ? null : r.json()).then(x => toast(x?.error || 'This video can\'t be played')).catch(() => {}); changed();
    };
    v.onerror = fail; v.onloadedmetadata = () => { if (!v.videoWidth) fail(); }; v.onseeked = v.onloadeddata = () => { s.painted = v.readyState > 1; };
    v.src = url('stream', o.path);
    /* Go to moment m; true when it is there */
    s.follow = (m, run, rate) => {
      if (pieces) {
        const k = Math.floor(m / PIECE); if (k * PIECE !== base) open(k);
        if (run && m % PIECE > PIECE - 12 && next !== k + 1 && (k + 1) * PIECE < o.seconds) { next = k + 1; fetch(url('piece', o.path, '&from=' + next * PIECE)).then(r => r.blob()).catch(() => {}); }
        m -= base;
      }
      if (v.readyState < 1) return false;
      m = Math.min(m, Math.max(0, v.duration - .02)); const off = v.currentTime - m;
      if (!run) { if (!v.paused) v.pause(); if (!v.seeking && Math.abs(off) > .01) v.currentTime = m; return !v.seeking; }
      if (v.seeking) return false;
      if (Math.abs(off) > .15) { v.currentTime = m; return false; }
      if (v.readyState < 3 && !v.ended && m < v.duration - .3) return false;
      v.playbackRate = Math.max(.0625, rate * (1 - Math.max(-.5, Math.min(.5, off * 3)))); if (v.paused && !v.ended) v.play().catch(() => {});
      return true;
    };
    s.wait = () => { if (!v.paused) v.pause(); };
    return s;
  }
  /* A GIF or WebP: its pictures one by one, since a browser only plays those by itself, from the start */
  function pictures(o) {
    const c = document.createElement('canvas'), { delays } = known.get(o.path), ends = []; c.className = 'mv'; delays.reduce((a, d) => (ends.push((a + d) / 1000), a + d), 0);
    let dec = null, at = -1, want = -1, busy = false;
    const s = { el: c, dead: false, painted: false, wait() {}, end() { s.gone = true; dec?.close(); c.remove(); } };
    const fail = () => { if (s.gone) return; s.dead = true; c.remove(); o.pane.classList.remove('live', 'away'); toast('This browser can\'t play ' + base(o.path) + ' in step'); changed(); };
    fetch(url('stream', o.path)).then(r => r.arrayBuffer()).then(data => { if (!s.gone) { dec = new ImageDecoder({ data, type: /webp$/i.test(o.path) ? 'image/webp' : 'image/gif' }); return dec.tracks.ready; } }).then(draw).catch(fail);
    async function draw() {
      if (!dec || busy || want === at || want < 0) return; busy = true; const k = want;
      try { const { image } = await dec.decode({ frameIndex: k }); if (c.width !== image.displayWidth || c.height !== image.displayHeight) { c.width = image.displayWidth; c.height = image.displayHeight; } const x = c.getContext('2d'); x.clearRect(0, 0, c.width, c.height); x.drawImage(image, 0, 0); image.close(); at = k; s.painted = true; }
      catch (e) { busy = false; return s.gone || fail(); }
      busy = false; if (want !== at) draw();
    }
    s.follow = m => { const k = ends.findIndex(e => m < e); want = k < 0 ? ends.length - 1 : k; draw(); return s.painted && Math.abs(at - want) < 3; };
    return s;
  }

  function tick(now) {
    raf = 0; const m = moving(); if (!started || !m.length) return;
    const dt = Math.min(.1, (now - last) / 1000), rate = slow ? .25 : 1; last = now;
    const inside = o => t >= from(o) - .02 && t <= till(o) + .02, there = m.map(o => src.get(o.path)?.follow(Math.max(0, Math.min(o.seconds - .03, t - from(o))), playing && inside(o), rate) ?? false);
    m.forEach(o => { const s = src.get(o.path); if (s?.painted) o.pane.classList.add('live'); o.pane.classList.toggle('away', !inside(o)); });
    const ready = there.every(Boolean);
    if (ready) slowSince = 0; else slowSince ||= now;
    if (playing) {
      if (ready) { const [a, b] = common(), was = t; t += dt * rate; if ((was < b && t >= b) || t >= all()[1]) t = a; }
      else m.forEach((o, i) => there[i] && src.get(o.path).wait());
    }
    heads(); raf = requestAnimationFrame(tick);
  }
  const clk = s => { s = Math.max(0, s); const h = Math.floor(s / 3600), mi = Math.floor(s / 60) % 60; return (h ? h + ':' + String(mi).padStart(2, '0') : mi) + ':' + (s % 60).toFixed(1).padStart(4, '0'); };
  const pc = (v, [a, b]) => (v - a) / (b - a) * 100;
  function heads() {
    const line = $('#c-play [data-seek]'); if (!line || !moving().length) return;
    const v = view(), [a, b] = all(), txt = slowSince && performance.now() - slowSince > 500 ? 'Loading…' : '<b>' + clk(t - a) + '</b> / ' + clk(b - a), c = $('#c-clock');
    $('s', line).style.left = Math.max(0, Math.min(100, pc(t, v))) + '%'; if (c._was !== txt) { c._was = txt; c.innerHTML = txt; }
  }
  const words = () => (playing ? icon('pause') + 'Pause' : icon('play') + 'Play') + ' <kbd>P</kbd>';
  /* The row with play, the line and the offsets; nothing for pictures that don't move */
  function bar(names) {
    const m = moving(); if (!m.length) return '';
    const v = view(), one = (o, k) => { const l = Math.max(0, pc(from(o), v)), r = Math.min(100, pc(till(o), v)); return '<u class="u' + k + '" style="left:' + l + '%;width:' + Math.max(.3, r - l) + '%"></u>'; };
    return '<button class="play" data-c="play">' + words() + '</button><button class="sq" data-c="back1" title="Previous frame" aria-label="Previous frame">' + icon('back1') + '</button><button class="sq" data-c="fwd1" title="Next frame" aria-label="Next frame">' + icon('fwd1') + '</button><button data-c="slow" class="' + (slow ? 'on' : '') + '" aria-pressed="' + slow + '">Slow</button>'
      + '<div class="c-line m' + m.length + '" data-seek>' + m.map(one).join('') + '<s></s></div><span id="c-clock"></span>'
      + (m.length < 2 ? '' : m.slice(1).map(o => '<label>' + (m.length > 2 ? 'Offset ' + names[on.indexOf(o)].toLowerCase() : 'Offset') + '<input type="number" step="0.04" data-off="' + on.indexOf(o) + '" value="' + (Math.round((from(o) - from(m[0])) * 100) / 100) + '"> s</label>').join(''));
  }
  function toggle(v = !playing) { if (!moving().length) return; playing = v; if (v) load(); const b = $('#c-play .play'); if (b) b.innerHTML = words(); }
  function seek(to) { const [a, b] = all(); t = Math.max(a, Math.min(b - .03, to)); load(); heads(); }
  const nudge = k => { if (!moving().length) return; toggle(false); seek(t + k * FRAME); };
  const offset = (i, v) => { const o = on[i], m = moving(); if (!o || !Number.isFinite(v)) return; shifted.set(o.path, from(m[0]) + v - o.start); const [a, b] = all(); t = Math.max(a, Math.min(b, t)); load(); changed(); };
  function drag(e, line) {
    const r = line.getBoundingClientRect(), v = view(), was = playing, go = e => seek(v[0] + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (v[1] - v[0]));
    toggle(false); go(e); line.setPointerCapture(e.pointerId); line.onpointermove = go; line.onpointerup = line.onpointercancel = () => { line.onpointermove = line.onpointerup = line.onpointercancel = null; if (was) toggle(true); };
  }
  function stop() { playing = slow = started = false; cancelAnimationFrame(raf); raf = 0; src.forEach(s => s.end()); src.clear(); on = []; }
  return { show, bar, heads, toggle, nudge, offset, drag, stop, momentOf, slow: () => { slow = !slow; }, onChange: (f, place) => { changed = f; lay = place; } };
})();
