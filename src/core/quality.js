'use strict';
/**
 * Quality — what a picture file really holds, whatever its number of pixels.
 *
 * measure() looks at patches spread over the picture and writes down how much there is at
 * every fineness, how strong the 8×8 blocks of JPEG are, and how rough the even areas are.
 * worth() weighs that into one number. It only means something between versions of the same
 * picture: the higher one is closest to the original. Used by ui/js/autoselect.js.
 */
const QUALITY_VERSION = 4;    // raise when the number changes, so what was remembered is measured again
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

// The cosine transform JPEG works with
const DCT = Array.from({ length: 8 }, (_, u) => Float64Array.from({ length: 8 }, (__, x) => (u ? 0.5 : Math.SQRT1_2 / 2) * Math.cos((2 * x + 1) * u * Math.PI / 16)));

/**
 * The share of fine detail that JPEG threw away, now or before, also when the file is a PNG by now.
 * JPEG drops it per block of 8×8, so in blocks on its grid far more of it is exactly nothing
 * than in blocks next to the grid. 0 when there is no such grid.
 */
function dropped(px, w, h) {
  const across = Math.floor(w / 8) - 1, down = Math.floor(h / 8) - 1;
  if (across < 4 || down < 4) return 0;
  const half = new Float64Array(64);
  const share = (ox, oy, every) => {
    let none = 0, all = 0;
    for (let by = 0; by < down; by += every) for (let bx = 0; bx < across; bx += every) {
      const at = (by * 8 + oy) * w + bx * 8 + ox;
      let lo = 255, hi = 0;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const v = px[at + y * w + x]; if (v < lo) lo = v; if (v > hi) hi = v; }
      if (hi - lo < 12 || hi > 253 || lo < 2) continue;      // no detail to lose, or cut off at white or black, which adds some
      for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) {
        let sum = 0;
        for (let x = 0; x < 8; x++) sum += DCT[u][x] * px[at + y * w + x];
        half[y * 8 + u] = sum;
      }
      for (let u = 1; u < 8; u++) for (let v = Math.max(1, 6 - u); v < 8; v++) {
        let sum = 0;
        for (let y = 0; y < 8; y++) sum += DCT[v][y] * half[y * 8 + u];
        all++; if (Math.abs(sum) < 1.2) none++;
      }
    }
    return all < 300 ? null : none / all;
  };
  // A sample is enough, unless hardly any block in it says something
  let every = Math.max(1, Math.floor(Math.sqrt(across * down / 900))), on = share(0, 0, every);
  if (on === null && every > 1) on = share(0, 0, every = 1);
  return on !== null && on - (share(3, 5, every) ?? on) > 0.06 ? Math.round(1000 * on) / 1000 : 0;
}

/** px: grey pixels. Returns { box, bands, blocks, rough, dropped }. */
function measure(px, w, h) {
  const box = content(px, w, h), [left, top, cw, ch] = box;
  const re = new Float64Array(N * N), im = new Float64Array(N * N);
  const bands = new Float64Array(BINS), across = Math.min(SPREAD, Math.max(1, Math.floor(cw / 64))), down = Math.min(SPREAD, Math.max(1, Math.floor(ch / 64)));
  for (let ty = 0; ty < down; ty++) for (let tx = 0; tx < across; tx++) {
    const x0 = left + Math.round((cw - N) * (across > 1 ? tx / (across - 1) : 0.5)), y0 = top + Math.round((ch - N) * (down > 1 ? ty / (down - 1) : 0.5));
    let average = 0;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      // A small picture is mirrored at its edges
      let sx = x0 + x - left, sy = y0 + y - top;
      sx = Math.abs(sx); sy = Math.abs(sy); if (sx >= cw) sx = 2 * cw - 2 - sx; if (sy >= ch) sy = 2 * ch - 2 - sy;
      average += re[y * N + x] = px[(top + Math.max(0, sy)) * w + left + Math.max(0, sx)];
    }
    average /= N * N;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) re[y * N + x] = (re[y * N + x] - average) * WINDOW[x] * WINDOW[y];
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
  const each = [...step].map((s, k) => s / (counts[k] || 1)).sort((a, b) => a - b);
  const blocks = Math.round(100 * (each[7] + 0.05) / (mean(each, 2, 5) + 0.05)) / 100;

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
  return { box, bands: [...bands].map(log), blocks, rough: [0.1, 0.25, 0.5, 0.75, 0.9].map(at), dropped: dropped(px, w, h) };
}

const mean = (list, from, to) => list.slice(from, to).reduce((a, b) => a + b, 0) / (to - from);
const EVERYTHING = new Set(['png', 'gif', 'tiff', 'raw', 'ppm', 'svg']);      // formats that throw nothing away
const MODERN = new Set(['webp', 'heif', 'jxl', 'avif', 'jp2']);               // the same quality in fewer bytes than JPEG

/**
 * One number for what was measured. The weights come from versions of 291 public pictures of
 * which it is known how close each is to the original (tests/proof/versions.py).
 * bytes: size of the file, format: as sharp names it.
 */
function worth({ box, bands, blocks, rough, dropped }, bytes, format) {
  const [, , w, h] = box, log = Math.log2, lossless = EVERYTHING.has(format);
  const low = mean(bands, 1, 4), step = k => mean(bands, k, k + 2) - (k === 4 ? low : mean(bands, k - 2, k));
  // Saving without loss is worth nothing any more once JPEG threw the detail away before
  const intact = lossless ? 1 - Math.min(1, Math.max(0, (dropped - 0.9) / 0.08)) : 0;
  const parts = [
    [4.86, log(Math.max(w, h))],                                               // size, without an even border
    [-2.4, Math.min(2, log(blocks))],                                           // blocks left by JPEG
    [0.79, lossless ? 1 + 3 * intact : Math.min(4, log(bytes * 8 / (w * h)))], // room the file takes per pixel
    [-0.24, MODERN.has(format) ? 1 : 0], [1.48, intact],
    // How the detail goes on from coarse to fine. An enlarged or blurred picture falls off early.
    [0.66, step(4)], [0.8, step(6)], [0.5, step(8)], [-0.61, step(10)], [1.69, step(12)], [-0.62, step(14)],
    [1.07, log(0.3 + rough[0])], [0.87, log(0.3 + rough[4]) - log(0.3 + rough[0])],
  ];
  return Math.round(100 * parts.reduce((sum, [weight, x]) => sum + weight * x, 0)) / 100;
}

/** image: a sharp image, bytes: the size of its file, into: gets all that was measured (for the proof). Resolves to { worth, colour, filled }: filled is the share of it inside an even border. */
async function measurePicture(image, bytes, format, into) {
  const { data, info } = await image.clone().removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true });
  const small = await image.clone().removeAlpha().resize(48, 48, { fit: 'fill' }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  let colour = 0;
  if (small.info.channels >= 3) for (let i = 0; i < small.data.length; i += small.info.channels) {
    const [r, g, b] = [small.data[i], small.data[i + 1], small.data[i + 2]];
    colour += (Math.max(r, g, b) - Math.min(r, g, b)) / (48 * 48);
  }
  const px = info.channels === 1 ? data : data.filter((v, i) => i % info.channels === 0);
  const found = measure(px, info.width, info.height);
  into?.(found);
  return { worth: worth(found, bytes, format || (await image.metadata()).format), colour: Math.round(colour),
    filled: Math.round(100 * found.box[2] * found.box[3] / (info.width * info.height)) / 100 };
}

/**
 * The same for a file with its bytes, which can be one that moves (GIF, WebP). Its first picture can be empty or
 * blurred, so three along the way are measured and the middle one counts. lasts: how many seconds it moves, 0 for a
 * still picture.
 */
async function measureFile(image, bytes, format) {
  const { pages = 1, delay = [], format: kind } = await image.metadata();
  if (pages < 2) return { ...await measurePicture(image, bytes.length, format), lasts: 0 };
  // Browsers show a picture without a real time for a tenth of a second
  const lasts = Math.round(Array.from({ length: pages }, (_, i) => delay[i] > 10 ? delay[i] : 100).reduce((a, b) => a + b, 0) / 10) / 100;
  const found = [];
  for (const page of new Set([0, 1, 2].map(k => Math.floor(k * pages / 3)))) {
    try { found.push(await measurePicture(require('sharp')(bytes, { page, failOn: 'none', limitInputPixels: false }), bytes.length / pages, format || kind)); } catch { /* a damaged part */ }
  }
  if (!found.length) return { ...await measurePicture(image, bytes.length / pages, format || kind), lasts };
  found.sort((a, b) => a.worth - b.worth);
  return { ...found[found.length >> 1], colour: Math.max(...found.map(f => f.colour)), lasts };
}

module.exports = { measure, worth, measurePicture, measureFile, QUALITY_VERSION };
