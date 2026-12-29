'use strict';
/**
 * Clips — is this video a piece cut out of that longer one?
 *
 * A clip is no copy: the longer video holds more. So clips are looked for apart from
 * the pairs of alike files, in three steps:
 *   timeline  every video is looked at once: a picture every few seconds over its whole
 *             length, and more closely in at most WINDOWS stretches of it
 *   search    the close stretches of one video are looked up in the pictures of all longer
 *             ones. Pictures that share details vote for "this starts at that second"
 *   verify    the best guesses are laid side by side at the same moments: they must show
 *             the same picture, and what moves must move the same way at the same time
 * The last step is what tells a clip from another recording of the same room or show.
 * Runs in the workers of matcher.js.
 */
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { spawn } = require('child_process');
const sharp = require('sharp');
const { pointsOf, viewOf, VIEW_BYTES, GREY } = require('./fingerprint');
const { keyOf, CROWDED, SAME_DETAIL, TABLES, KEYS } = require('./candidates');
const { Views, compare, showsSomething, popcount } = require('./similarity');
const { runFfmpeg, videoInfo, frameAt, noRoom, NO_ROOM } = require('./ffmpeg');
const { packPair } = require('./pairs');
const Grouping = require('../../ui/js/grouping');

const VERSION  = 1;          // raise when a stored timeline can no longer be used
const SPOTS    = 64;         // details kept per picture
const EVERY    = 2;          // seconds between two pictures of the whole length
const SPARSE   = 3;          // key pictures further apart than this on average are too few
const CLOSER   = 2;          // pictures a second in the close stretches
const WINDOWS  = 4, WINDOW = 15;
const SHORTER  = 0.9;        // a video is only a clip of one that is clearly longer
const SHORTEST = 1;          // seconds; anything shorter is a flash, not a clip
const FIT = 'scale=320:320:force_original_aspect_ratio=decrease';

const isShorter = (a, b) => a > 0 && b > 0 && a < b * SHORTER;

// ── Pictures out of ffmpeg ───────────────────────────────────────────────────

/** A picture at the start of buf, as { from, end } and its size. Null when it is not all there yet. */
const CUT = {
  pgm(buf) {
    const head = /^P5\s(\d+)\s(\d+)\s255\s/.exec(buf.toString('latin1', 0, 32));
    if (!head) return null;
    const width = +head[1], height = +head[2], from = head[0].length, end = from + width * height;
    return buf.length < end ? null : { from, end, width, height };
  },
  png(buf) {
    for (let at = 8; at + 12 <= buf.length;) {
      const next = at + 12 + buf.readUInt32BE(at);
      if (buf.toString('latin1', at + 4, at + 8) === 'IEND') return { from: 0, end: next };
      at = next;
    }
    return null;
  },
};

/** Run ffmpeg and call each({ width, height, data }, index) for every picture it writes to pipe:1. Resolves to what it said. */
async function pictures(bin, args, timeout, { kind, each }) {
  let child;
  try { child = spawn(bin, ['-hide_banner', '-nostdin', '-threads', '1', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { throw noRoom(e.message); }
  const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
  let log = '', failed = null;
  child.stderr.on('data', d => { log += d; });
  const ended = new Promise(r => { child.on('close', r); child.on('error', e => { failed = e; r(); }); });
  try { await cutUp(child.stdout, kind, each); await ended; }
  finally { clearTimeout(timer); child.kill('SIGKILL'); }
  if (failed || NO_ROOM.test(log)) throw noRoom(failed?.message);
  return log;
}

async function cutUp(parts, kind, each) {
  let rest = Buffer.alloc(0), count = 0;
  for await (const part of parts) {
    rest = rest.length ? Buffer.concat([rest, part]) : part;
    for (let cut; (cut = CUT[kind](rest)); rest = rest.subarray(cut.end)) {
      await each({ width: cut.width, height: cut.height, data: Buffer.from(rest.subarray(cut.from, cut.end)) }, count++);
    }
  }
}

const HOUR = 3600 * 1000;
const PASS = ['-fps_mode', 'passthrough'], PASS_OLD = ['-vsync', '0'];      // "every picture once", before ffmpeg 5.1
const pgm = ['-an', '-sn', '-dn', '-f', 'image2pipe', '-c:v', 'pgm'];

/**
 * Go through a video from start to end, once, and take several rows of pictures from it. The first
 * comes in while ffmpeg runs, so that is the place for the biggest. The others go by way of a
 * temporary file: on Windows ffmpeg can write to one pipe only.
 * rows: { name: { filter, kind, each, every } }; every: all pictures the filter lets through, not at a fixed pace.
 * Resolves to the moments of the pictures by row: at in seconds, and whole steps of the video's own clock.
 */
async function goThrough(bin, file, rows, before = []) {
  const names = Object.keys(rows), dir = names.length > 1 ? fs.mkdtempSync(path.join(os.tmpdir(), 'dupenomore-')) : null;
  const graph = (names.length > 1 ? `[0:v:0]split=${names.length}${names.map(n => `[i${n}]`).join('')};` : '')
    + names.map(n => `[${names.length > 1 ? 'i' + n : '0:v:0'}]${rows[n].filter},showinfo@${n}[o${n}]`).join(';');
  const run = pass => pictures(bin, ['-loglevel', 'info', '-y', '-filter_complex_threads', '1', ...before, '-i', file, '-filter_complex', graph, ...names.flatMap((n, k) => [
    '-map', `[o${n}]`, ...(rows[n].every ? pass : []), ...(rows[n].kind === 'png' ? ['-threads', '1', '-f', 'image2pipe', '-c:v', 'png'] : pgm), k ? path.join(dir, n) : 'pipe:1'])], HOUR, rows[names[0]]);
  let log;
  try {
    log = await run(PASS);
    if (/Unrecognized option 'fps_mode'/.test(log)) log = await run(PASS_OLD);
    for (const n of names.slice(1)) if (fs.existsSync(path.join(dir, n))) await cutUp([fs.readFileSync(path.join(dir, n))], rows[n].kind, rows[n].each);
  } finally { if (dir) fs.rmSync(dir, { recursive: true, force: true }); }
  const found = Object.fromEntries(names.map(n => [n, { at: [], steps: [], step: 0 }]));
  for (const [, n, over, under] of log.matchAll(/^\[showinfo@(\w+) .*?config in time_base:\s*(\d+)\/(\d+)/gm)) found[n].step = over / under;
  for (const [, n, steps, at] of log.matchAll(/^\[showinfo@(\w+) .*?\bpts:\s*(-?\d+)\s+pts_time:\s*([-\d.e]+)/gm)) { found[n].at.push(+at); found[n].steps.push(+steps); }
  return found;
}

// ── Timeline ─────────────────────────────────────────────────────────────────
// Kept as one block of whole numbers: version, length in ms, pictures over the whole
// length, pictures in the close stretches; then per picture its moment in ms and its
// number of details; then the details themselves, and those of the close stretches once
// more as a mirror would show them.

const ROOM = WINDOWS * WINDOW;           // seconds; up to here all of a video is looked at closely

/**
 * Everything the app wants to know of a video, reading it as few times as can be:
 * { width, height, shots, timeline }. shots: `count` pictures spread over it, as PNG or null.
 * timeline: null when it can't be played. Of up to ROOM seconds everything is worked out once.
 * In a longer one the single pictures and close stretches are jumped to, which is less work,
 * unless its key pictures are too few and it has to be gone through anyway.
 */
async function lookThrough(bin, file, count) {
  const { seconds, width, height } = await videoInfo(bin, file);
  const at = Array.from({ length: count }, (_, k) => seconds * (k + 0.5) / count), shots = new Array(count).fill(null);
  const found = { width, height, shots, timeline: null };
  const rest = async () => { for (let k = 0; k < count; k++) shots[k] ||= await frameAt(bin, file, at[k], 320, 1); return found; };
  if (!seconds) return rest();
  if (seconds < SHORTEST) { found.timeline = pack(seconds, [], []); return rest(); }      // its length still counts

  const whole = [], keys = [], close = [];
  const step = Math.max(EVERY, seconds / 5400), enough = seconds / Math.max(SPARSE, step * 1.5);
  const points = into => async (p, k) => { into[k] = { points: await pointsOf(p.data, p.width, p.height, SPOTS) }; };
  const nearby = from => async (p, k) => { close.push({ at: from + k / CLOSER, points: await pointsOf(p.data, p.width, p.height, SPOTS) }); };
  const row = into => ({ kind: 'pgm', every: true, each: points(into), filter: `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${step - 0.05})',${FIT}` });
  const timed = (list, moments) => { list.forEach((p, k) => { p.at = moments.at[k] ?? null; }); return list; };
  // The picture shown at each moment, exactly as jumping there would give it
  const taken = [], shown = at.map(t => `gte(pts,round(${t.toFixed(3)}/TB))*(isnan(prev_pts)+lt(prev_pts,round(${t.toFixed(3)}/TB)))`).join('+');
  const single = { kind: 'png', every: true, each: (p, k) => { taken[k] = p.data; }, filter: `select='${shown}',scale=320:-2` };
  const place = ({ steps, step }) => step && at.forEach((t, k) => { const i = steps.findIndex(p => p >= Math.round(+t.toFixed(3) / step)); if (i >= 0) shots[k] = taken[i] || null; });

  // Key pictures can be read without working out everything between them
  timed(keys, (await goThrough(bin, file, { keys: row(keys) }, ['-skip_frame', 'nokey'])).keys);
  const rows = {};
  if (seconds <= ROOM) rows.close = { kind: 'pgm', filter: `fps=${CLOSER},${FIT}`, each: nearby(0) };
  if (keys.length < enough) rows.all = row(whole);
  if (Object.keys(rows).length) {
    const moments = await goThrough(bin, file, count ? { ...rows, shots: single } : rows);
    if (count) place(moments.shots);
    if (rows.all) timed(whole, moments.all);
  }
  const starts = seconds <= ROOM ? [0] : Array.from({ length: WINDOWS }, (_, k) => (seconds - WINDOW) * (k + 0.5) / WINDOWS);
  if (!close.length) for (const from of starts) {
    await pictures(bin, ['-loglevel', 'error', '-ss', from.toFixed(3), '-t', String(seconds <= ROOM ? ROOM : WINDOW), '-i', file, '-map', '0:v:0', '-vf', `fps=${CLOSER},${FIT}`, ...pgm, 'pipe:1'],
      HOUR, { kind: 'pgm', each: nearby(from) });
  }
  const best = keys.length >= enough || keys.length >= whole.length ? keys : whole;
  found.timeline = pack(seconds, best.filter(p => p.at !== null), close);
  return rest();
}

function pack(seconds, whole, close) {
  const count = l => l.reduce((n, p) => n + p.points.length, 0);
  const out = new Uint32Array(4 + 2 * (whole.length + close.length) + 8 * (count(whole) + 2 * count(close)));
  out.set([VERSION, Math.round(seconds * 1000), whole.length, close.length]);
  let at = 4;
  for (const p of [...whole, ...close]) { out[at++] = Math.max(0, Math.round(p.at * 1000)); out[at++] = p.points.length; }
  for (const [list, side] of [[whole, 'desc'], [close, 'desc'], [close, 'mirror']]) for (const p of list) for (const d of p.points) { out.set(d[side], at); at += 8; }
  return out;
}

function unpack(u32) {
  const [, ms, nWhole, nClose] = u32;
  let at = 4 + 2 * (nWhole + nClose);
  const frames = (from, n) => Array.from({ length: n }, (_, k) => ({ at: u32[4 + 2 * (from + k)] / 1000, points: u32[5 + 2 * (from + k)] }));
  const whole = frames(0, nWhole), close = frames(nWhole, nClose);
  for (const f of whole) { f.desc = at; at += f.points * 8; }
  for (const f of close) { f.desc = at; at += f.points * 8; }
  for (const f of close) { f.mirror = at; at += f.points * 8; }
  return { u32, seconds: ms / 1000, whole, close };
}

/** The exact-copy codes of the videos whose timeline is kept in dir. */
const keptIn = dir => { try { return new Set(fs.readdirSync(dir).filter(f => f.endsWith('.bin')).map(f => f.slice(0, -4))); } catch { return new Set(); } };

/** The timeline of a video, from the folder of earlier ones when it is there. Null when it can't be played. */
async function timelineOf(bin, file, md5, dir) {
  if (dir) try {
    const b = fs.readFileSync(path.join(dir, md5 + '.bin')), u32 = new Uint32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
    if (u32[0] === VERSION) return u32;
  } catch {}
  const { timeline } = await lookThrough(bin, file, 0);
  keep(dir, md5, timeline);
  return timeline;
}

function keep(dir, md5, timeline) {
  if (dir && timeline) try {
    const kept = path.join(dir, md5 + '.bin'), tmp = `${kept}.${process.pid}.new`;      // a copy of the video may be read at the same time
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, timeline);
    fs.renameSync(tmp, kept);
  } catch {}
}

// ── Search ───────────────────────────────────────────────────────────────────

const share = (Type, n) => new Type(new SharedArrayBuffer(Math.max(1, n) * Type.BYTES_PER_ELEMENT));

/** One index over the whole length of all videos. timelines: packed, null for videos without one. */
function buildIndex(timelines) {
  const all = timelines.map(t => t && unpack(t));
  const frames = all.flatMap((t, video) => t ? t.whole.map(f => ({ ...f, video, u32: t.u32 })) : []);
  const spots = frames.reduce((n, f) => n + f.points, 0);
  const index = {
    seconds: share(Float32Array, all.length), video: share(Uint32Array, frames.length), at: share(Float32Array, frames.length),
    desc: share(Uint32Array, spots * 8), frameOf: share(Uint32Array, spots), spots,
    tables: Array.from({ length: TABLES }, () => ({ starts: share(Uint32Array, KEYS + 1), items: share(Uint32Array, spots) })),
  };
  all.forEach((t, k) => { index.seconds[k] = t ? t.seconds : 0; });
  let s = 0;
  frames.forEach((f, k) => {
    index.video[k] = f.video; index.at[k] = f.at;
    index.desc.set(f.u32.subarray(f.desc, f.desc + f.points * 8), s * 8);
    index.frameOf.fill(k, s, s + f.points);
    s += f.points;
  });
  return index;
}

function fillTable(index, t) {
  const { starts, items } = index.tables[t], keys = new Uint32Array(index.spots), next = new Uint32Array(KEYS);
  for (let s = 0; s < index.spots; s++) next[keys[s] = keyOf(index.desc, s * 8, t)]++;
  let sum = 0;
  for (let k = 0; k < KEYS; k++) { starts[k] = sum; sum += next[k]; next[k] = starts[k]; }
  starts[KEYS] = sum;
  for (let s = 0; s < index.spots; s++) items[next[keys[s]]++] = s;
}

const TOGETHER = 4;          // details two pictures must share to count as the same moment
const LEAST    = 60;         // votes below this are chance: a real moment gets hundreds
const FAINT    = 0.04;       // and so are those far below the best guess
const GUESSES  = 12;         // places looked at closely per video
const OVERHANG = 0.2;        // how much of a clip may stick out, such as a title added to it

/** Where in longer videos the video q may come from: [{ video, start }, …], likeliest first. */
function guesses(index, q, timeline) {
  const { u32, seconds, close } = unpack(timeline), votes = new Map();
  for (const f of close) for (const side of ['desc', 'mirror']) {
    const hits = new Map();
    for (let p = 0; p < f.points; p++) {
      const a = f[side] + p * 8, seen = new Set();
      for (let t = 0; t < TABLES; t++) {
        const { starts, items } = index.tables[t], k = keyOf(u32, a, t);
        if (starts[k + 1] - starts[k] > CROWDED) continue;
        for (let z = starts[k]; z < starts[k + 1]; z++) {
          const s = items[z], frame = index.frameOf[s];
          if (seen.has(frame) || !isShorter(seconds, index.seconds[index.video[frame]])) continue;
          let bits = 0;
          for (let w = 0; w < 8 && bits <= SAME_DETAIL; w++) bits += popcount(u32[a + w] ^ index.desc[s * 8 + w]);
          if (bits > SAME_DETAIL) continue;
          seen.add(frame);
          hits.set(frame, (hits.get(frame) || 0) + 1);
        }
      }
    }
    for (const [frame, n] of hits) {
      if (n < TOGETHER) continue;
      const video = index.video[frame], start = index.at[frame] - f.at;
      if (start < -OVERHANG * seconds || start + seconds > index.seconds[video] + OVERHANG * seconds) continue;
      const id = video * 2 + (side === 'mirror' ? 1 : 0), bin = Math.round(start);
      if (!votes.has(id)) votes.set(id, new Map());
      const bins = votes.get(id), b = bins.get(bin) || { weight: 0, sum: 0 };
      // The very same moment shares far more details than one that only looks like it
      b.weight += n * n; b.sum += n * n * start;
      bins.set(bin, b);
    }
  }
  const found = [];
  for (const [id, bins] of votes) {
    const near = [...bins].map(([bin, b]) => {
      const around = [b, bins.get(bin - 1), bins.get(bin + 1)].filter(Boolean);
      const weight = around.reduce((n, x) => n + x.weight, 0);
      return { video: id >> 1, bin, weight, start: around.reduce((n, x) => n + x.sum, 0) / weight };
    }).sort((x, y) => y.weight - x.weight);
    const taken = [];
    for (const g of near) {
      if (taken.length === 3) break;
      if (taken.every(x => Math.abs(x.bin - g.bin) > 2)) taken.push(g);
    }
    found.push(...taken);
  }
  const most = found.reduce((n, g) => Math.max(n, g.weight), 0);
  return found.sort((x, y) => y.weight - x.weight).filter(g => g.weight >= Math.max(LEAST, most * FAINT)).slice(0, GUESSES).map(({ video, start, weight }) => ({ video, start, weight }));
}

const STRONG = 300;          // votes from which a place is looked at also when another one is likelier
/**
 * The guesses that are worth the time of verify(), which opens both videos again and again.
 * The likeliest longer video always is. Of the others most are chance: among 24,212 pairs of a
 * scan of 4,070 videos 137 were clips, and none of those had fewer votes than 812 unless it was
 * the likeliest.
 */
const worthChecking = found => found.filter(g => g.video === found[0].video || g.weight >= STRONG);

// ── Verify ───────────────────────────────────────────────────────────────────

const PLACES = 8;            // moments of the clip that are held against the longer video
const RATE   = 10;           // pictures a second there
const SPAN   = 1, AROUND = 1.2;   // seconds of the clip, and how much more of the longer video on both sides
const GRID   = 24;
const MOVES  = 3;            // grey levels; with less change, noise and film grain can hide the movement
const SAME_MOVE = 0.6;       // from here on two movements are the same movement
const CLEAR  = 0.85;         // and from here on one moment of it is proof enough
const OFF    = 0.35;         // seconds two moments may disagree about where the clip starts
const ENOUGH = 0.75;         // share of the moments that must be found back

/** Colour pictures from a stretch of a video, small enough to compare. */
async function stretch(bin, file, from, seconds) {
  const { out } = await runFfmpeg(bin, ['-loglevel', 'error', '-ss', from.toFixed(3), '-t', seconds.toFixed(3), '-i', file, '-map', '0:v:0',
    '-an', '-sn', '-vf', `fps=${RATE},${FIT}`, '-threads', '1', '-f', 'image2pipe', '-c:v', 'ppm', 'pipe:1'], 120000);
  const list = [];
  for (let at = 0; at < out.length;) {
    const head = /^P6\s(\d+)\s(\d+)\s255\s/.exec(out.toString('latin1', at, at + 32));
    if (!head) break;
    const width = +head[1], height = +head[2], start = at + head[0].length, end = start + width * height * 3;
    if (end > out.length) break;
    list.push(sharp(out.subarray(start, end), { raw: { width, height, channels: 3 } }));
    at = end;
  }
  return list;
}

const small = image => image.clone().greyscale().resize(GREY, GREY, { fit: 'inside' }).raw().toBuffer({ resolveWithObject: true });

/** The part of a small picture under GRID × GRID spots of the clip; m maps the clip onto it. */
function spotsOf({ data, info }, m, out, at) {
  const { width: w, height: h } = info;
  let n = 0;
  for (let gy = 0; gy < GRID; gy++) for (let gx = 0; gx < GRID; gx++, n++) {
    const x = (gx + 0.5) / GRID, y = (gy + 0.5) / GRID, u = m[0] * x + m[1] * y + m[2], v = m[3] * x + m[4] * y + m[5];
    if (u < 0 || u > 1 || v < 0 || v > 1) { out[at + n] = NaN; continue; }
    const px = Math.min(w - 1.001, Math.max(0, u * w - 0.5)), py = Math.min(h - 1.001, Math.max(0, v * h - 0.5));
    const x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0, o = y0 * w + x0;
    out[at + n] = (data[o] * (1 - fx) + data[o + 1] * fx) * (1 - fy) + (data[o + w] * (1 - fx) + data[o + w + 1] * fx) * fy;
  }
}

const CELLS = GRID * GRID;
/** How alike two rows of `len` pictures move: what changes against their own average picture. */
function movement(a, fromA, b, fromB, len) {
  let ab = 0, aa = 0, bb = 0, n = 0;
  for (let c = 0; c < CELLS; c++) {
    let ma = 0, mb = 0;
    for (let k = 0; k < len; k++) { ma += a[(fromA + k) * CELLS + c]; mb += b[(fromB + k) * CELLS + c]; }
    if (Number.isNaN(ma) || Number.isNaN(mb)) continue;
    ma /= len; mb /= len;
    for (let k = 0; k < len; k++) { const p = a[(fromA + k) * CELLS + c] - ma, q = b[(fromB + k) * CELLS + c] - mb; ab += p * q; aa += p * p; bb += q * q; }
    n += len;
  }
  return n ? { alike: ab / Math.sqrt(aa * bb || 1), size: Math.sqrt(Math.min(aa, bb) / n) } : { alike: 0, size: 0 };
}

const IDENTITY = [1, 0, 0, 0, 1, 0];
const facts = c => packPair(0, 0, c);
const scoreOf = c => Grouping.scoreOf(facts(c));

/** One moment of the clip held against the longer video. Null when the clip shows nothing there. */
async function moment(bin, clip, long, at, start, length) {
  const from = Math.max(0, Math.min(length - SPAN, at - SPAN / 2)), longFrom = Math.max(0, from + start - AROUND);
  const [own, other] = await Promise.all([stretch(bin, clip, from, SPAN), stretch(bin, long, longFrom, SPAN + 2 * AROUND)]);
  if (own.length < 3) return null;
  const mid = own.length >> 1, views = [await viewOf(own[mid].clone())];
  const bytes = new ArrayBuffer(VIEW_BYTES * 8), V = new Views(bytes, VIEW_BYTES, 8);
  const put = (view, k) => new Uint8Array(bytes, k * VIEW_BYTES, VIEW_BYTES).set(view);
  put(views[0], 0);
  if (!showsSomething(V, 0)) return null;
  if (other.length <= own.length) return { found: false, view: views[0] };

  // Around the expected moment first; a cut close by can put it in the next shot
  const expected = Math.min(other.length - 1, Math.round((from - longFrom + start) * RATE) + mid);
  let best = null;
  for (const d of [0, 5, -5]) {
    const k = expected + d;
    if (k < 0 || k >= other.length) continue;
    put(await viewOf(other[k].clone()), 1);
    const c = compare(V, 0, 1);
    if (!best || c.fit > best.fit) best = c;
    if (best.fit > 0.7) break;
  }
  if (!best?.way || best.fit < 0.35) return { found: false, view: views[0] };

  // Slide the clip along the longer video until what moves in both moves together
  const A = new Float32Array(own.length * CELLS), B = new Float32Array(other.length * CELLS);
  const [ownSmall, otherSmall] = await Promise.all([own, other].map(l => Promise.all(l.map(small))));
  ownSmall.forEach((p, k) => spotsOf(p, IDENTITY, A, k * CELLS));
  const slide = way => {
    otherSmall.forEach((p, k) => spotsOf(p, way, B, k * CELLS));
    let top = { alike: -1, size: 0, lag: expected - mid };
    for (let k = 0; k + own.length <= other.length; k++) {
      const m = movement(A, 0, B, k, own.length);
      if (m.alike > top.alike) top = { ...m, lag: k };
    }
    return top;
  };
  let move = slide(best.way);
  // While the camera moves, two pictures of different moments lie a little shifted. Lay them on
  // top of each other again at the moment that fits best so far, as long as that helps
  for (let round = 0; round < 3 && move.alike < CLEAR && move.size >= MOVES; round++) {
    put(await viewOf(other[move.lag + mid].clone()), 1);
    const way = compare(V, 0, 1).way, next = way && slide(way);
    if (!next || next.alike <= move.alike + 0.01) break;
    move = next;
  }
  const moving = move.alike >= SAME_MOVE && (move.size >= 0.8 || (move.size >= 0.4 && move.alike >= 0.75));
  let lag = move.lag;
  if (!moving) lag = Math.max(0, Math.min(other.length - own.length, expected - mid));
  put(await viewOf(other[Math.min(other.length - 1, lag + mid)].clone()), 1);
  const c = compare(V, 0, 1);
  return { found: (scoreOf(c) >= Grouping.FLOOR && (moving || move.size < MOVES)) || (move.alike >= CLEAR && move.size >= MOVES), moving, move: move.alike, size: move.size, start: longFrom + lag / RATE - from, c, view: views[0] };
}

/** How many of these pictures are clearly different from each other. */
function different(views) {
  const bytes = new ArrayBuffer(VIEW_BYTES * views.length), V = new Views(bytes, VIEW_BYTES, views.length), kept = [];
  views.forEach((v, k) => {
    new Uint8Array(bytes, k * VIEW_BYTES, VIEW_BYTES).set(v);
    if (kept.every(j => scoreOf(compare(V, j, k)) < Grouping.FLOOR)) kept.push(k);
  });
  return kept.length;
}

const middle = l => [...l].sort((x, y) => x - y)[l.length >> 1];

/**
 * Hold a clip against a longer video at the guessed start. Null when it isn't from there, else
 * { c: the checks as compare() gives them, start: seconds, moments, found, movement: 0..1 }.
 */
async function verify(bin, clip, long, start, length, again = true) {
  const n = Math.min(PLACES, Math.max(3, Math.round(length / 1.5))), seen = [];
  // The guess can be off by a second. Once movement shows the exact moment, start over from there
  const over = m => again && m && Math.abs(m.start - start) > 0.15 ? verify(bin, clip, long, m.start, length, false) : null;
  const surest = () => seen.filter(m => m.found && m.moving).reduce((p, q) => !p || q.move > p.move ? q : p, null);
  // From the middle outwards: a wrong guess shows at once, and an added title comes last
  const order = Array.from({ length: n }, (_, k) => k).sort((x, y) => Math.abs(x - n / 2 + 0.5) - Math.abs(y - n / 2 + 0.5));
  for (const k of order) {
    const m = await moment(bin, clip, long, (k + 0.5) * length / n, start, length);
    if (m) seen.push(m);
    if (again && m?.found && m.moving && m.move >= CLEAR && Math.abs(m.start - start) > 0.15) return over(m);
    const missed = seen.filter(x => !x.found).length;
    if (missed > Math.max(1, n * (1 - ENOUGH)) || (missed === 2 && seen.length === 2)) return over(surest());
  }
  const moving = seen.filter(m => m.found && m.moving);
  const begin = moving.length ? middle(moving.map(m => m.start)) : start;
  // What moves in a moment has to move the same way, at the moment the others point to
  const good = seen.filter(m => m.found && (!m.moving || Math.abs(m.start - begin) <= OFF));
  if (!good.length || good.length < seen.length * ENOUGH) return over(surest());
  // Something must tie it to this moment: movement, or several different pictures in the same order
  const same = good.filter(m => m.moving), tied = same.reduce((n, m) => n + (m.move >= CLEAR ? 2 : 1), 0);
  if (tied < 2 && different(good.map(m => m.view)) < 3) return null;
  const mean = name => { const l = good.map(m => m.c[name]).filter(v => v !== null); return l.length ? l.reduce((x, y) => x + y, 0) / l.length : null; };
  const { turn, mirrored } = good[0].c;
  // The same movement at the same moments, several times over, is as sure as it gets
  const movement = same.length > 1 ? same.reduce((n, m) => n + m.move, 0) / same.length : 0;
  return { start: Math.max(0, begin), moments: seen.length, found: good.length, movement,
    c: { look: mean('look'), detail: mean('detail'), spots: mean('spots'), colours: mean('colours'), partI: mean('partI'), partJ: mean('partJ'), turn, mirrored } };
}

module.exports = { isShorter, keptIn, keep, lookThrough, timelineOf, buildIndex, fillTable, guesses, worthChecking, verify, moment, TABLES };
