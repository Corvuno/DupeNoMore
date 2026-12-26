'use strict';
/**
 * Quality — what a picture file really holds, whatever its number of pixels.
 *
 * measure() looks at patches spread over the picture and writes down how much there is at
 * every fineness, how strong the 8×8 blocks of JPEG are, and how rough the even areas are.
 */
const N = 128, BINS = 16, SPREAD = 5;

const WINDOW = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / N));
const COS = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos(2 * Math.PI * i / N));
const SIN = Float64Array.from({ length: N / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / N));

// Fourier transform in place of n numbers, step apart
function fft(re, im, at, step) {
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const p = at + i * step, q = at + j * step, a = re[p], b = im[p];
      re[p] = re[q]; im[p] = im[q]; re[q] = a; im[q] = b;
    }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1, turn = N / len;
    for (let i = 0; i < N; i += len) for (let k = 0; k < half; k++) {
      const p = at + (i + k) * step, q = p + half * step, c = COS[k * turn], s = SIN[k * turn];
      const a = re[q] * c - im[q] * s, b = re[q] * s + im[q] * c;
      re[q] = re[p] - a; im[q] = im[p] - b; re[p] += a; im[p] += b;
    }
  }
}

/** The picture without an even border: [left, top, width, height]. */
function content(px, w, h) {
  const even = (from, step, count) => {
    let lo = 255, hi = 0;
    for (let k = 0, i = from; k < count; k++, i += step) { if (px[i] < lo) lo = px[i]; if (px[i] > hi) hi = px[i]; }
    return hi - lo < 14;
  };
  let top = 0, bottom = h, left = 0, right = w;
  while (top < bottom && even(top * w, 1, w)) top++;
  while (bottom > top && even((bottom - 1) * w, 1, w)) bottom--;
  while (left < right && even(left, w, h)) left++;
  while (right > left && even(right - 1, w, h)) right--;
  return right - left < 32 || bottom - top < 32 ? [0, 0, w, h] : [left, top, right - left, bottom - top];
}

/** px: grey pixels. Returns { box, bands, blocks, rough }. */
function measure(px, w, h) {
  const box = content(px, w, h), [left, top, cw, ch] = box;
  const re = new Float64Array(N * N), im = new Float64Array(N * N);
  const bands = new Float64Array(BINS), across = Math.min(SPREAD, Math.max(1, Math.floor(cw / 64))), down = Math.min(SPREAD, Math.max(1, Math.floor(ch / 64)));
  for (let ty = 0; ty < down; ty++) for (let tx = 0; tx < across; tx++) {
    const x0 = left + Math.round((cw - N) * (across > 1 ? tx / (across - 1) : 0.5)), y0 = top + Math.round((ch - N) * (down > 1 ? ty / (down - 1) : 0.5));
    let mean = 0;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      // A small picture is mirrored at its edges
      let sx = x0 + x - left, sy = y0 + y - top;
      sx = Math.abs(sx); sy = Math.abs(sy); if (sx >= cw) sx = 2 * cw - 2 - sx; if (sy >= ch) sy = 2 * ch - 2 - sy;
      mean += re[y * N + x] = px[(top + Math.max(0, sy)) * w + left + Math.max(0, sx)];
    }
    mean /= N * N;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) re[y * N + x] = (re[y * N + x] - mean) * WINDOW[x] * WINDOW[y];
    im.fill(0);
    for (let y = 0; y < N; y++) fft(re, im, y * N, 1);
    for (let x = 0; x < N; x++) fft(re, im, x, N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const f = Math.max(Math.min(x, N - x), Math.min(y, N - y));
      if (f) bands[Math.min(BINS - 1, Math.floor(f * BINS / (N / 2)))] += re[y * N + x] ** 2 + im[y * N + x] ** 2;
    }
  }
  const tiles = across * down;
  const log = v => Math.round(100 * Math.log2(1 + v / (tiles * N * N))) / 100;

  // Steps between neighbours, by place in a grid of eight: JPEG leaves a bigger one at its blocks
  const step = new Float64Array(8), counts = new Float64Array(8), skip = Math.max(1, Math.floor(ch / 400));
  for (let y = top; y < top + ch; y += skip) for (let x = left + 1; x < left + cw - 2; x++) {
    const o = y * w + x, bend = Math.abs(px[o - 1] - 3 * px[o] + 3 * px[o + 1] - px[o + 2]);
    if (bend < 40) { step[x & 7] += bend; counts[x & 7]++; }
  }
  const mean = [...step].map((s, k) => s / (counts[k] || 1)).sort((a, b) => a - b);
  const blocks = Math.round(100 * (mean[7] + 0.05) / ((mean[2] + mean[3] + mean[4]) / 3 + 0.05)) / 100;

  // How rough each 8×8 patch is, from the evenest to the busiest
  const rough = [], sy = Math.max(8, Math.floor(ch / 80)), sx = Math.max(8, Math.floor(cw / 80));
  for (let y = top + 1; y + 9 < top + ch; y += sy) for (let x = left + 1; x + 9 < left + cw; x += sx) {
    let sum = 0;
    for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
      const o = (y + j) * w + x + i, l = 4 * px[o] - px[o - 1] - px[o + 1] - px[o - w] - px[o + w];
      sum += l * l;
    }
    rough.push(Math.sqrt(sum / 64));
  }
  rough.sort((a, b) => a - b);
  const at = q => Math.round(100 * (rough[Math.floor(q * (rough.length - 1))] || 0)) / 100;
  return { box, bands: [...bands].map(log), blocks, rough: [0.1, 0.25, 0.5, 0.75, 0.9].map(at) };
}

/** How coarse a JPEG was saved: the average step in its brightness table; 0 for other files. */
function jpegStep(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return 0;
  for (let at = 2; at + 4 < buf.length && buf[at] === 0xff;) {
    const kind = buf[at + 1], size = buf.readUInt16BE(at + 2);
    if (kind === 0xda) break;
    if (kind === 0xdb && (buf[at + 4] & 15) === 0) {
      const wide = buf[at + 4] >> 4;
      let sum = 0;
      for (let k = 0; k < 64; k++) sum += wide ? buf.readUInt16BE(at + 5 + k * 2) : buf[at + 5 + k];
      return Math.round(sum / 64 * 10) / 10;
    }
    at += 2 + size;
  }
  return 0;
}

module.exports = { measure, jpegStep, BINS };
