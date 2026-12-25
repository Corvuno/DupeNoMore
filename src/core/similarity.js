'use strict';
/**
 * Similarity — one number from 0 to 1 for how much two pictures are the same.
 *
 * 1. Find the ways one picture may lay on top of the other: as a whole (turned
 *    and mirrored in all eight ways) and, from matching detail points, at any
 *    place, size and angle. That covers copies that are resized, turned,
 *    mirrored, cropped or put in a border without treating them as separate cases.
 * 2. Lay it on top and compare what overlaps, in light and dark (so colour and
 *    brightness changes hardly count).
 * 3. The best way of laying it on top gives the score.
 */

const { GREY, OFF_GREY, OFF_POINTS, OFF_DESC, OFF_MIRROR } = require('./fingerprint');

const GRID = 32;             // overlap is compared on GRID × GRID spots
const MIN_INLIERS = 9;       // detail points that must agree on one way of laying on top
const MAX_BITS = 70;         // two descriptions further apart than this are not the same detail

function popcount(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** A store of packed views: one big buffer, readable from every worker. */
class Views {
  constructor(shared, bytes, count = shared.byteLength / bytes) {
    this.bytes = bytes;
    this.u8 = new Uint8Array(shared); this.u16 = new Uint16Array(shared); this.u32 = new Uint32Array(shared);
    this.count = count;
  }
  points(i) { return this.u16[i * this.bytes / 2 + 1]; }
}

const wa = new Float32Array(GRID * GRID), wb = new Float32Array(GRID * GRID);

function sample(u8, off, w, h, x, y) {
  // x, y in 0..1 of the picture; bilinear
  let px = x * w - 0.5, py = y * h - 0.5;
  if (px < 0) px = 0; else if (px > w - 1) px = w - 1;
  if (py < 0) py = 0; else if (py > h - 1) py = h - 1;
  const x0 = px | 0, y0 = py | 0, x1 = x0 < w - 1 ? x0 + 1 : x0, y1 = y0 < h - 1 ? y0 + 1 : y0;
  const fx = px - x0, fy = py - y0;
  const a = u8[off + y0 * w + x0], b = u8[off + y0 * w + x1], c = u8[off + y1 * w + x0], d = u8[off + y1 * w + x1];
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

function correlation(a, b, n) {
  let sa = 0, sb = 0;
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; }
  sa /= n; sb /= n;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n; i++) { const p = a[i] - sa, q = b[i] - sb; ab += p * q; aa += p * p; bb += q * q; }
  // An even area has no picture to compare; blank pictures only match byte for byte
  if (aa / n < 1 || bb / n < 1) return 0;
  return ab / Math.sqrt(aa * bb);
}

const ha = new Float32Array(GRID * GRID), hb = new Float32Array(GRID * GRID);
// Difference between each spot and its surroundings: ignores "bright sky above dark ground"
function details(src, dst) {
  const r = 3;
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
    let s = 0, n = 0;
    for (let dy = -r; dy <= r; dy++) {
      const yy = y + dy; if (yy < 0 || yy >= GRID) continue;
      for (let dx = -r; dx <= r; dx++) { const xx = x + dx; if (xx < 0 || xx >= GRID) continue; s += src[yy * GRID + xx]; n++; }
    }
    dst[y * GRID + x] = src[y * GRID + x] - s / n;
  }
}

/**
 * Lay view j on view i and compare the overlap. m maps a spot in i (0..1) to a
 * spot in j (0..1): [xx, xy, x0, yx, yy, y0].
 */
function overlay(V, i, j, m) {
  // The part of i that j covers: bounding box of the covered spots
  let minX = 1, maxX = 0, minY = 1, maxY = 0, inside = 0;
  const N = 24;
  for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
    const x = (gx + 0.5) / N, y = (gy + 0.5) / N;
    const u = m[0] * x + m[1] * y + m[2], v = m[3] * x + m[4] * y + m[5];
    if (u < 0 || u > 1 || v < 0 || v > 1) continue;
    inside++;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  if (!inside) return 0;
  const partI = inside / (N * N);
  const partJ = partI * Math.abs(m[0] * m[4] - m[1] * m[3]);   // same area, seen from j
  const cover = Math.min(1, Math.max(partI, partJ));
  if (cover < 0.4) return 0;
  const half = 0.5 / N;
  minX -= half; maxX += half; minY -= half; maxY += half;

  const oi = i * V.bytes, oj = j * V.bytes, u8 = V.u8;
  const wi = u8[oi], hi = u8[oi + 1], wj = u8[oj], hj = u8[oj + 1];
  // Stay a pixel away from the rim: in a small picture the pixels there are mixed
  // with whatever lies next to the overlap, such as a dark border round a light drawing
  const rimX = Math.max(1 / wi, 1 / (Math.hypot(m[0] * wj, m[3] * hj))), rimY = Math.max(1 / hi, 1 / (Math.hypot(m[1] * wj, m[4] * hj)));
  if (maxX - minX > 6 * rimX) { minX += rimX; maxX -= rimX; }
  if (maxY - minY > 6 * rimY) { minY += rimY; maxY -= rimY; }
  let n = 0;
  for (let gy = 0; gy < GRID; gy++) for (let gx = 0; gx < GRID; gx++) {
    const x = minX + (maxX - minX) * (gx + 0.5) / GRID, y = minY + (maxY - minY) * (gy + 0.5) / GRID;
    const u = m[0] * x + m[1] * y + m[2], v = m[3] * x + m[4] * y + m[5];
    wa[n] = sample(u8, oi + OFF_GREY, wi, hi, x, y);
    wb[n] = sample(u8, oj + OFF_GREY, wj, hj, u, v);
    n++;
  }
  const whole = correlation(wa, wb, n);
  if (whole < 0.3) return 0;
  details(wa, ha); details(wb, hb);
  const fine = correlation(ha, hb, n);
  return { whole, fine, cover };
}

const combine = o => o ? Math.max(0, (o.whole + o.fine) / 2) * (0.6 + 0.4 * Math.min(1, o.cover / 0.9)) : 0;

const WHOLE = [
  [1, 0, 0, 0, 1, 0], [-1, 0, 1, 0, 1, 0], [1, 0, 0, 0, -1, 1], [-1, 0, 1, 0, -1, 1],
  [0, 1, 0, 1, 0, 0], [0, -1, 1, 1, 0, 0], [0, 1, 0, -1, 0, 1], [0, -1, 1, -1, 0, 1]
];

/** The way the detail points of i and j agree on, or null. mirror: j seen in a mirror. */
function align(V, i, j, mirror) {
  const ni = V.points(i), nj = V.points(j);
  if (ni < MIN_INLIERS || nj < MIN_INLIERS) return null;
  const { u32, u16 } = V;
  const di = (i * V.bytes + OFF_DESC) / 4, dj = (j * V.bytes + (mirror ? OFF_MIRROR : OFF_DESC)) / 4;
  const pi = (i * V.bytes + OFF_POINTS) / 2, pj = (j * V.bytes + OFF_POINTS) / 2;
  const hw = i * V.bytes / 2, jw = j * V.bytes / 2;
  const Wi = u16[hw + 2], Hi = u16[hw + 3], Wj = u16[jw + 2], Hj = u16[jw + 3];

  const ax = [], ay = [], bx = [], by = [];
  for (let p = 0; p < ni; p++) {
    let best = 999, second = 999, at = -1;
    const a = di + p * 8;
    for (let q = 0; q < nj; q++) {
      const b = dj + q * 8;
      let d = popcount(u32[a] ^ u32[b]) + popcount(u32[a + 1] ^ u32[b + 1]) + popcount(u32[a + 2] ^ u32[b + 2]);
      if (d > 45 || d >= second) continue;
      d += popcount(u32[a + 3] ^ u32[b + 3]) + popcount(u32[a + 4] ^ u32[b + 4]) + popcount(u32[a + 5] ^ u32[b + 5]) +
           popcount(u32[a + 6] ^ u32[b + 6]) + popcount(u32[a + 7] ^ u32[b + 7]);
      if (d < best) { second = best; best = d; at = q; } else if (d < second) second = d;
    }
    if (best > MAX_BITS || at < 0) continue;
    ax.push(u16[pi + p * 2] / 64); ay.push(u16[pi + p * 2 + 1] / 64);
    const x = u16[pj + at * 2] / 64;
    bx.push(mirror ? Wj - x : x); by.push(u16[pj + at * 2 + 1] / 64);
  }
  const n = ax.length;
  if (n < MIN_INLIERS) return null;

  // Every two matches propose a move + size + angle; keep the one most points agree with
  let bestCount = 0, best = null;
  const tol = 6 * 6;
  let seed = 7;
  const tries = Math.min(160, n * (n - 1) / 2);
  for (let t = 0; t < tries; t++) {
    seed = (seed * 16807) % 2147483647; const p = seed % n;
    seed = (seed * 16807) % 2147483647; const q = seed % n;
    const dx = ax[q] - ax[p], dy = ay[q] - ay[p], len = dx * dx + dy * dy;
    if (len < 400) continue;
    const ex = bx[q] - bx[p], ey = by[q] - by[p];
    const c = (dx * ex + dy * ey) / len, s = (dx * ey - dy * ex) / len;
    const size = c * c + s * s;
    if (size < 0.06 || size > 16) continue;
    const tx = bx[p] - c * ax[p] + s * ay[p], ty = by[p] - s * ax[p] - c * ay[p];
    let k = 0;
    for (let z = 0; z < n; z++) {
      const ux = c * ax[z] - s * ay[z] + tx - bx[z], uy = s * ax[z] + c * ay[z] + ty - by[z];
      if (ux * ux + uy * uy < tol * Math.max(1, size)) k++;
    }
    if (k > bestCount) { bestCount = k; best = [c, -s, tx, s, c, ty]; }
  }
  if (bestCount < MIN_INLIERS) return null;

  // Refine with all agreeing points; this also allows a stretched copy
  for (let round = 0; round < 3; round++) {
    const size = Math.abs(best[0] * best[4] - best[1] * best[3]);
    const fit = leastSquares(ax, ay, bx, by, best, tol * Math.max(1, size));
    if (!fit) break;
    best = fit.m; bestCount = fit.count;
  }
  const area = Math.abs(best[0] * best[4] - best[1] * best[3]);
  if (bestCount < MIN_INLIERS || area < 0.04 || area > 25) return null;
  // From frame pixels to 0..1, and out of the mirror again
  const k = mirror ? -1 : 1, off = mirror ? 1 : 0;
  return { count: bestCount, m: [
    k * best[0] * Wi / Wj, k * best[1] * Hi / Wj, off + k * best[2] / Wj,
    best[3] * Wi / Hj, best[4] * Hi / Hj, best[5] / Hj
  ] };
}

function leastSquares(ax, ay, bx, by, m, tol) {
  let n = 0, sx = 0, sy = 0, xx = 0, xy = 0, yy = 0, u = 0, v = 0, xu = 0, yu = 0, xv = 0, yv = 0;
  for (let i = 0; i < ax.length; i++) {
    const ex = m[0] * ax[i] + m[1] * ay[i] + m[2] - bx[i], ey = m[3] * ax[i] + m[4] * ay[i] + m[5] - by[i];
    if (ex * ex + ey * ey >= tol) continue;
    const x = ax[i], y = ay[i], p = bx[i], q = by[i];
    n++; sx += x; sy += y; xx += x * x; xy += x * y; yy += y * y;
    u += p; v += q; xu += x * p; yu += y * p; xv += x * q; yv += y * q;
  }
  if (n < 6) return null;
  const cxx = xx - sx * sx / n, cxy = xy - sx * sy / n, cyy = yy - sy * sy / n;
  const det = cxx * cyy - cxy * cxy;
  if (det < 1e-3 * cxx * cyy) return null;                     // points on one line say nothing
  const cxu = xu - sx * u / n, cyu = yu - sy * u / n, cxv = xv - sx * v / n, cyv = yv - sy * v / n;
  const a = (cxu * cyy - cyu * cxy) / det, b = (cyu * cxx - cxu * cxy) / det;
  const c = (cxv * cyy - cyv * cxy) / det, d = (cyv * cxx - cxv * cxy) / det;
  return { count: n, m: [a, b, (u - a * sx - b * sy) / n, c, d, (v - c * sx - d * sy) / n] };
}

/**
 * How much views i and j are the same picture, 0..1. alike: they only look alike as a
 * whole and share no details, so searching for a way to fit them is only worth it when
 * laying them straight on top of each other already shows something.
 */
function similarity(V, i, j, trace, alike) {
  let best = 0, how = null;
  const consider = (m, tag) => {
    const o = overlay(V, i, j, m), s = combine(o);
    if (s > best) { best = s; how = { tag, ...o }; }
  };
  WHOLE.forEach((m, k) => consider(m, 'whole' + k));
  if (best < 0.97 && !(alike && best < 0.35)) {
    for (const mirror of [false, true]) {
      const a = align(V, i, j, mirror);
      if (a) consider(a.m, (mirror ? 'mirror' : 'points') + a.count);
    }
  }
  if (trace) trace.how = how;
  return best;
}

/**
 * How much videos a and b are the same. Each is a row of `frames` views, taken
 * evenly over its length. A frame may match one a little earlier or later, so a
 * trimmed intro or a different encoder doesn't matter. Empty and black frames say nothing.
 */
function videoSimilarity(V, a, b, frames) {
  const known = new Map();
  const at = (i, j) => {
    const k = i * frames + j;
    if (!known.has(k)) known.set(k, similarity(V, a * frames + i, b * frames + j));
    return known.get(k);
  };
  const oneWay = (own, get) => {
    let sum = 0, n = 0;
    for (let i = 0; i < frames; i++) {
      if (!showsSomething(V, own * frames + i)) continue;
      let best = 0;
      for (const d of [0, 1, -1, 2, -2]) {
        if (i + d < 0 || i + d >= frames) continue;
        best = Math.max(best, get(i, i + d));
        if (best > 0.9) break;
      }
      sum += best; n++;
    }
    return n ? sum / n : 0;
  };
  const first = oneWay(a, at);
  return first < 0.3 ? first : (first + oneWay(b, (j, i) => at(i, j))) / 2;
}

function showsSomething(V, i) {
  const o = i * V.bytes, n = V.u8[o] * V.u8[o + 1];
  let sum = 0, sq = 0;
  for (let k = 0; k < n; k++) { const v = V.u8[o + OFF_GREY + k]; sum += v; sq += v * v; }
  return n > 0 && sq / n - (sum / n) * (sum / n) > 16;
}

module.exports = { Views, similarity, videoSimilarity, align, popcount };
