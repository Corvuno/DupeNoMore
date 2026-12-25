'use strict';
/**
 * Candidates — which pairs of pictures are worth laying on top of each other.
 *
 * Comparing every pair fully would take days on a large library, so three quick
 * looks pick the pairs:
 *   whole:  every pair is compared as an 8×8 picture, in all eight turns and
 *           mirrors. Most pairs are ruled out by a bound that costs a few steps.
 *   points: pictures that share described detail points are looked up in tables,
 *           which finds crops, borders and pasted-in pictures.
 *   colours: the pictures with the most alike colours, so that check can be used alone.
 * Every picture gets its own best ones from each look, wherever it is in the list. What
 * that still leaves out is caught by friends(): two pictures that are both like a third
 * are compared with each other as well.
 */

const { MAX_POINTS, OFF_GREY, OFF_DESC, OFF_MIRROR, OFF_COLOUR, COLOURS } = require('./fingerprint');
const { popcount } = require('./similarity');

const SIDE = 8, CELLS = SIDE * SIDE;
const TABLES = 4, KEY_BITS = 18, KEYS = 1 << KEY_BITS;
const CROWDED = 4000;        // details this common say nothing about a picture
const SAME_DETAIL = 48;      // descriptions at most this many of 256 bits apart are the same detail

// The eight turns and mirrors of an 8×8 picture, as lists of cells
const TURNS8 = [];
for (let mirror = 0; mirror < 2; mirror++) for (let t = 0; t < 4; t++) {
  const map = new Uint8Array(CELLS);
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
    let a = mirror ? SIDE - 1 - x : x, b = y;
    for (let k = 0; k < t; k++) [a, b] = [b, SIDE - 1 - a];
    map[y * SIDE + x] = b * SIDE + a;
  }
  TURNS8.push(map);
}
// Cells that swap places under those turns; their sum stays the same whatever way a picture is turned
const ORBIT = new Uint8Array(CELLS), ORBIT_SIZE = [];
{
  const seen = new Map();
  for (let c = 0; c < CELLS; c++) {
    const key = Math.min(...TURNS8.map(m => m[c]));
    if (!seen.has(key)) { seen.set(key, seen.size); ORBIT_SIZE.push(0); }
    ORBIT[c] = seen.get(key); ORBIT_SIZE[ORBIT[c]]++;
  }
}
const ORBITS = ORBIT_SIZE.length;
const REC = CELLS + ORBITS + 1;     // floats kept per picture

/** Prepare picture i for the whole-picture look: write its record into out. */
function prepareWhole(V, i, out) {
  const o = i * V.bytes, w = V.u8[o], h = V.u8[o + 1], at = i * REC;
  const cell = new Float64Array(CELLS), hits = new Float64Array(CELLS);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = ((y * SIDE / h) | 0) * SIDE + ((x * SIDE / w) | 0);
    cell[c] += V.u8[o + OFF_GREY + y * w + x]; hits[c]++;
  }
  let mean = 0;
  for (let c = 0; c < CELLS; c++) { cell[c] = hits[c] ? cell[c] / hits[c] : 0; mean += cell[c] / CELLS; }
  let len = 0;
  for (let c = 0; c < CELLS; c++) { cell[c] -= mean; len += cell[c] * cell[c]; }
  len = Math.sqrt(len);
  if (len < 8) { out.fill(0, at, at + REC); return; }     // blank: matches nothing
  const orbit = new Float64Array(ORBITS);
  for (let c = 0; c < CELLS; c++) { out[at + c] = cell[c] / len; orbit[ORBIT[c]] += cell[c] / len; }
  let kept = 0;
  for (let k = 0; k < ORBITS; k++) { const v = orbit[k] / Math.sqrt(ORBIT_SIZE[k]); out[at + CELLS + k] = v; kept += v * v; }
  out[at + CELLS + ORBITS] = Math.sqrt(Math.max(0, 1 - kept));
}

/** The pictures that look most like i as a whole: [[likeness, j], …], at most keep. */
function wholeLookalikes(R, n, i, least, keep) {
  const a = i * REC, found = [];
  const rest = R[a + CELLS + ORBITS];
  let floor = least;
  for (let j = 0; j < n; j++) {
    if (j === i) continue;
    const b = j * REC;
    let bound = rest * R[b + CELLS + ORBITS];
    for (let k = CELLS; k < CELLS + ORBITS; k++) bound += R[a + k] * R[b + k];
    if (bound < floor) continue;
    let best = 0;
    for (const map of TURNS8) {
      let dot = 0;
      for (let c = 0; c < CELLS; c++) dot += R[a + c] * R[b + map[c]];
      if (dot > best) best = dot;
    }
    if (best < floor) continue;
    found.push([best, j]);
    if (found.length >= keep * 4) { found.sort((p, q) => q[0] - p[0]); found.length = keep; floor = found[keep - 1][0]; }
  }
  found.sort((p, q) => q[0] - p[0]);
  if (found.length > keep) found.length = keep;
  return found;
}

/** The pictures with the colours most like those of i: [[likeness, j], …], at most keep. */
function colourLookalikes(V, i, least, keep) {
  const u8 = V.u8, a = i * V.bytes + OFF_COLOUR, found = [], used = [];
  for (let k = 0; k < COLOURS; k++) if (u8[a + k]) used.push(k);          // most pictures have few colours
  let floor = least * 255 * 255;
  for (let j = 0; j < V.count; j++) {
    if (j === i) continue;
    const b = j * V.bytes + OFF_COLOUR;
    let sum = 0;
    for (const k of used) sum += u8[a + k] * u8[b + k];
    if (sum < floor) continue;
    found.push([sum, j]);
    if (found.length >= keep * 4) { found.sort((p, q) => q[0] - p[0]); found.length = keep; floor = found[keep - 1][0]; }
  }
  found.sort((p, q) => q[0] - p[0]);
  if (found.length > keep) found.length = keep;
  return found;
}

// Which bits of a description make the key in each table (fixed)
const KEY_AT = (() => {
  let seed = 99;
  const rnd = () => (seed = (seed * 16807) % 2147483647);
  return Array.from({ length: TABLES }, () => {
    const pick = new Set();
    while (pick.size < KEY_BITS) pick.add(rnd() % 256);
    return [...pick];
  });
})();
function keyOf(u32, at, t) {
  let key = 0;
  const bits = KEY_AT[t];
  for (let b = 0; b < KEY_BITS; b++) key |= ((u32[at + (bits[b] >> 5)] >>> (bits[b] & 31)) & 1) << b;
  return key;
}

/** Fill table t: starts[key]..starts[key+1] in items are the details (picture * MAX_POINTS + point) with that key. */
function buildTable(V, t, starts, items) {
  const n = V.count, count = new Uint32Array(KEYS);
  const each = fn => {
    for (let i = 0; i < n; i++) {
      const np = V.points(i), d = (i * V.bytes + OFF_DESC) / 4;
      for (let p = 0; p < np; p++) fn(keyOf(V.u32, d + p * 8, t), i * MAX_POINTS + p);
    }
  };
  each(k => { count[k]++; });
  let sum = 0;
  for (let k = 0; k < KEYS; k++) { starts[k] = sum; sum += count[k]; count[k] = starts[k]; }
  starts[KEYS] = sum;
  each((k, at) => { items[count[k]++] = at; });
}

/**
 * The pictures that share the most telling details with i: [[weight, j], …].
 * A detail that many pictures have (text, a repeated pattern) weighs less than a rare one.
 * votes, last, weight: scratch, length n, all zero.
 */
function pointLookalikes(V, tables, i, least, keep, { votes, last, weight }) {
  const np = V.points(i), touched = [], hits = [], u32 = V.u32, words = V.bytes / 4, desc = OFF_DESC / 4;
  let mark = 0;
  for (const side of [OFF_DESC, OFF_MIRROR]) {
    const d = (i * V.bytes + side) / 4;
    for (let p = 0; p < np; p++) {
      const a = d + p * 8;
      mark++;                                    // each detail of i counts once per picture
      hits.length = 0;
      for (let t = 0; t < TABLES; t++) {
        const { starts, items } = tables[t], k = keyOf(u32, a, t);
        const from = starts[k], to = starts[k + 1];
        if (to - from > CROWDED) continue;
        for (let z = from; z < to; z++) {
          const item = items[z], j = Math.floor(item / MAX_POINTS);
          if (j === i || last[j] === mark) continue;
          // Sharing a key is only a hint: compare the whole description
          const b = j * words + desc + (item % MAX_POINTS) * 8;
          let bits = popcount(u32[a] ^ u32[b]) + popcount(u32[a + 1] ^ u32[b + 1]) + popcount(u32[a + 2] ^ u32[b + 2]) + popcount(u32[a + 3] ^ u32[b + 3]);
          if (bits > SAME_DETAIL) continue;
          bits += popcount(u32[a + 4] ^ u32[b + 4]) + popcount(u32[a + 5] ^ u32[b + 5]) + popcount(u32[a + 6] ^ u32[b + 6]) + popcount(u32[a + 7] ^ u32[b + 7]);
          if (bits > SAME_DETAIL) continue;
          last[j] = mark;
          hits.push(j);
        }
      }
      const rare = 1 / Math.sqrt(hits.length);
      for (const j of hits) {
        if (!votes[j]++) touched.push(j);
        weight[j] += rare;
      }
    }
  }
  const found = [];
  for (const j of touched) { if (votes[j] >= least) found.push([weight[j], j]); votes[j] = last[j] = weight[j] = 0; }
  found.sort((p, q) => q[0] - p[0]);
  if (found.length > keep) found.length = keep;
  return found;
}

const TOGETHER = 1000;       // up to this many pictures, all of them are compared with each other
const HUBS = 100;            // in a larger set, each one is compared with the best connected ones

/**
 * Pairs that no look came up with, though the two hang together through others that are alike.
 * links: [[a, b], …] of alike pictures; seen(a, b): already compared. Returns [[a, b], …], a < b.
 */
function friends(links, seen) {
  const root = new Map(), degree = new Map();
  const find = i => { while (root.get(i) !== i) { root.set(i, root.get(root.get(i))); i = root.get(i); } return i; };
  for (const pair of links) for (const i of pair) { if (!root.has(i)) root.set(i, i); degree.set(i, (degree.get(i) || 0) + 1); }
  for (const [a, b] of links) { const p = find(a), q = find(b); if (p !== q) root.set(Math.max(p, q), Math.min(p, q)); }
  const sets = new Map();
  for (const i of [...root.keys()].sort((x, y) => x - y)) { const r = find(i); if (!sets.has(r)) sets.set(r, []); sets.get(r).push(i); }
  const missing = [];
  for (const set of sets.values()) {
    const hubs = set.length <= TOGETHER ? set : [...set].sort((x, y) => degree.get(y) - degree.get(x) || x - y).slice(0, HUBS);
    const isHub = new Set(hubs);
    for (const h of hubs) for (const i of set) {
      if (i === h || (isHub.has(i) && i < h) || seen(Math.min(h, i), Math.max(h, i))) continue;
      missing.push([Math.min(h, i), Math.max(h, i)]);
    }
  }
  return missing;
}

module.exports = { friends, keyOf, CROWDED, SAME_DETAIL, prepareWhole, wholeLookalikes, colourLookalikes, buildTable, pointLookalikes, REC, TABLES, KEYS, MAX_POINTS };
