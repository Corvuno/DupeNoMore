'use strict';
/**
 * Similarity — how two pictures compare, one answer per check.
 *
 * First the best way to lay one picture on top of the other is found: as a whole
 * (turned and mirrored in all eight ways) and, from matching detail points, at any
 * place, size and angle. What overlaps is then compared by separate checks:
 *   look     light and dark areas, as a whole
 *   detail   lines and edges: each spot against its surroundings
 *   spots    the share of recognisable points that are found back in the same place
 *   colours  which colours are in it and how much, wherever they are
 * The checks are kept apart on purpose. Which of them must agree, and how strongly,
 * is decided afterwards, on the finished result (ui/js/grouping.js).
 */

const { GREY, OFF_GREY, OFF_POINTS, OFF_DESC, OFF_MIRROR, OFF_COLOUR, COLOURS } = require('./fingerprint');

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

  // On a scrap of a picture almost anything can be made to fit
  if (Math.min(partI, partJ) < 0.1) return 0;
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
  return { look: whole, detail: Math.max(0, fine), partI, partJ: Math.min(1, partJ), cover };
}

// Only to choose between ways of laying one on top of the other
const fit = o => o ? (o.look + o.detail) / 2 * (0.6 + 0.4 * Math.min(1, o.cover / 0.9)) : 0;

const NEAR = 6;              // a point is "in the same place" within this many frame pixels
const FEW_SPOTS = 12;        // with fewer points in the overlap this check can't tell

/** Share of the points in the overlap that the other picture has in the same place, or null. */
function sharedSpots(V, i, j, m) {
  const { u16, u32 } = V;
  const base = k => k * V.bytes, W = k => u16[base(k) / 2 + 2], H = k => u16[base(k) / 2 + 3];
  const Wi = W(i), Hi = H(i), Wj = W(j), Hj = H(j);
  const mirrored = m[0] * m[4] - m[1] * m[3] < 0;
  const di = (base(i) + OFF_DESC) / 4, dj = (base(j) + (mirrored ? OFF_MIRROR : OFF_DESC)) / 4;
  const pi = (base(i) + OFF_POINTS) / 2, pj = (base(j) + OFF_POINTS) / 2, ni = V.points(i), nj = V.points(j);
  // From frame pixels of i to frame pixels of j
  const a = m[0] * Wj / Wi, b = m[1] * Wj / Hi, c = m[2] * Wj, d = m[3] * Hj / Wi, e = m[4] * Hj / Hi, f = m[5] * Hj;
  const size = Math.sqrt(Math.abs(a * e - b * d)), near = NEAR * Math.max(1, size), rim = 17;
  // How many points of i are found back in j, when i is laid on it shifted by sx, sy
  const taken = new Uint8Array(nj);
  let inI = 0;
  const foundAt = (sx, sy) => {
    let found = 0;
    inI = 0;
    taken.fill(0);                             // every point of j is found back at most once
    for (let p = 0; p < ni; p++) {
      const x = u16[pi + p * 2] / 64, y = u16[pi + p * 2 + 1] / 64;
      const u = a * x + b * y + c, v = d * x + e * y + f;
      // Close to the edge no points are looked for, so none can be missing there
      if (u < rim || v < rim || u > Wj - rim || v > Hj - rim) continue;
      inI++;
      for (let q = 0; q < nj; q++) {
        if (taken[q]) continue;
        const dx = u16[pj + q * 2] / 64 - u - sx, dy = u16[pj + q * 2 + 1] / 64 - v - sy;
        if (dx * dx + dy * dy > near * near) continue;
        let bits = 0;
        for (let k = 0; k < 8; k++) bits += popcount(u32[di + p * 8 + k] ^ u32[dj + q * 8 + k]);
        if (bits <= MAX_BITS) { taken[q] = 1; found++; break; }
      }
    }
    return found;
  };
  // In grass or a tiled pattern points fit anywhere. What is still found with the pictures
  // shifted is luck, so it doesn't count.
  const away = 2.5 * near;
  const luck = (foundAt(away, 0) + foundAt(-away, 0) + foundAt(0, away) + foundAt(0, -away)) / 4;
  const found = foundAt(0, 0);
  let inJ = 0;
  const det = a * e - b * d;
  for (let q = 0; q < nj; q++) {
    const u = u16[pj + q * 2] / 64 - c, v = u16[pj + q * 2 + 1] / 64 - f;
    const x = (e * u - b * v) / det, y = (a * v - d * u) / det;
    if (x >= rim && y >= rim && x <= Wi - rim && y <= Hi - rim) inJ++;
  }
  // The picture with the fewest points there sets the measure: a smaller one simply shows fewer
  const n = Math.min(inI, inJ);
  return n < FEW_SPOTS ? null : Math.min(1, Math.max(0, (found - luck) / (n - luck || 1)));
}

/** Same colours in the same amounts, 0..1, whatever way the pictures lie. */
function sameColours(V, i, j) {
  const a = i * V.bytes + OFF_COLOUR, b = j * V.bytes + OFF_COLOUR;
  let sum = 0;
  for (let k = 0; k < COLOURS; k++) sum += V.u8[a + k] * V.u8[b + k];
  return Math.min(1, sum / (255 * 255));
}

/** How j lies on i: turned by how many degrees, and mirrored or not. */
function lies(V, i, j, m) {
  const f = k => k * V.bytes / 2, Wi = V.u16[f(i) + 2], Hi = V.u16[f(i) + 3], Wj = V.u16[f(j) + 2], Hj = V.u16[f(j) + 3];
  const mirrored = m[0] * m[4] - m[1] * m[3] < 0, flip = mirrored ? -1 : 1;
  let turn = Math.round(Math.atan2(flip * m[3] * Hj / Wi, flip * m[0] * Wj / Wi) * 180 / Math.PI);
  if (turn < 0) turn += 360;
  return { mirrored, turn: turn < 4 || turn > 356 ? 0 : turn };
}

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
 * Compare views i and j: { look, detail, spots, colours, partI, partJ, turn, mirrored, fit }.
 * The first four are 0..1; spots is null when there are too few points to tell. partI and
 * partJ say how much of each picture is in the overlap, way how a spot in i maps to one in j. alike: they only look alike as a
 * whole and share no details, so searching for a way to fit them is only worth it when
 * laying them straight on top of each other already shows something.
 */
function compare(V, i, j, alike) {
  let best = 0, how = null, way = null;
  const consider = m => {
    const o = overlay(V, i, j, m), s = fit(o);
    // The plain way comes first: a symmetrical picture is not called mirrored or turned
    if (s > best + (way ? 0.005 : 0)) { best = s; how = o; way = m; }
  };
  WHOLE.forEach(consider);
  if (best < 0.97 && !(alike && best < 0.35)) {
    for (const mirror of [false, true]) {
      const a = align(V, i, j, mirror);
      if (a) consider(a.m);
    }
  }
  const colours = sameColours(V, i, j);
  if (!how) return { look: 0, detail: 0, spots: 0, colours, partI: 0, partJ: 0, turn: 0, mirrored: false, fit: 0, way: null };
  return { look: how.look, detail: how.detail, spots: sharedSpots(V, i, j, way), colours,
    partI: how.partI, partJ: how.partJ, ...lies(V, i, j, way), fit: best, way };
}

/**
 * Compare videos a and b. Each is a row of `frames` views, taken evenly over its length.
 * A frame may match one a little earlier or later, so a trimmed intro or a different
 * encoder doesn't matter. Empty and black frames say nothing. The answers are averages.
 */
function compareVideos(V, a, b, frames) {
  const known = new Map();
  const at = (i, j) => {
    const k = i * frames + j;
    if (!known.has(k)) known.set(k, compare(V, a * frames + i, b * frames + j));
    return known.get(k);
  };
  const picks = [];
  const oneWay = (own, get) => {
    let sum = 0, n = 0;
    for (let i = 0; i < frames; i++) {
      if (!showsSomething(V, own * frames + i)) continue;
      let best = null;
      for (const d of [0, 1, -1, 2, -2]) {
        if (i + d < 0 || i + d >= frames) continue;
        const c = get(i, i + d);
        if (!best || c.fit > best.fit) best = c;
        if (best.fit > 0.9) break;
      }
      picks.push(best); sum += best.fit; n++;
    }
    return n ? sum / n : 0;
  };
  if (oneWay(a, at) >= 0.3) oneWay(b, (j, i) => at(i, j));
  const mean = name => {
    const l = picks.map(p => p[name]).filter(v => v !== null);
    return l.length ? l.reduce((x, y) => x + y, 0) / l.length : null;
  };
  const top = picks.reduce((p, q) => !p || q.fit > p.fit ? q : p, null);
  return { look: mean('look') || 0, detail: mean('detail') || 0, spots: mean('spots'), colours: mean('colours') || 0,
    partI: mean('partI') || 0, partJ: mean('partJ') || 0, turn: top?.turn || 0, mirrored: !!top?.mirrored, fit: mean('fit') || 0 };
}

function showsSomething(V, i) {
  const o = i * V.bytes, n = V.u8[o] * V.u8[o + 1];
  let sum = 0, sq = 0;
  for (let k = 0; k < n; k++) { const v = V.u8[o + OFF_GREY + k]; sum += v; sq += v * v; }
  return n > 0 && sq / n - (sum / n) * (sum / n) > 16;
}

module.exports = { Views, showsSomething, compare, compareVideos, sameColours, popcount };
