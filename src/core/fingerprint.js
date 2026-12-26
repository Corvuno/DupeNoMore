'use strict';
/**
 * Fingerprint — what the matcher needs to know about one picture.
 *
 * One fingerprint serves every kind of copy, so there is nothing to switch on:
 *   - a small grey picture (long side GREY px, true proportions), used to
 *     compare two pictures once they are laid on top of each other;
 *   - up to MAX_POINTS detail points, each with a 256-bit description of its
 *     surroundings, used to find HOW two pictures lay on top of each other
 *     (moved, scaled, turned, cropped, inside a border). Every point is also
 *     described as it would look in a mirror;
 *   - which colours are in it and how much of each, whatever way it is turned.
 *
 * Packed layout (little endian), VIEW_BYTES long:
 *   0  u8  grey width     1  u8 grey height
 *   2  u16 point count    4  u16 frame width   6 u16 frame height
 *   8  grey bytes (GREY*GREY reserved)
 *   P  points: x u16, y u16 (1/64 px in the frame)  × MAX_POINTS
 *   D  descriptions: 8 × u32 × MAX_POINTS
 *   M  mirrored descriptions: 8 × u32 × MAX_POINTS
 *   C  colours: COLOURS × u8, the square root of each colour's share × 255
 */

const sharp = require('sharp');

const FRAME      = 320;   // long side of the picture the detail points are found on
const GREY       = 64;    // long side of the stored grey picture
const MAX_POINTS = 128;
const LEVELS     = 6;     // sizes at which points are looked for
const STEP       = 1.25;  // each size is this much smaller than the previous one
const EDGE       = 17;    // points closer to the edge have no complete surroundings
const RADIUS     = 13;
const TURNS      = 32;

const OFF_GREY   = 8;
const OFF_POINTS = OFF_GREY + GREY * GREY;
const OFF_DESC   = OFF_POINTS + MAX_POINTS * 4;
const OFF_MIRROR = OFF_DESC + MAX_POINTS * 32;
const OFF_COLOUR = OFF_MIRROR + MAX_POINTS * 32;
const LIGHTS = 3, HUES = 5;                // steps from dark to light, green to red and blue to yellow
const COLOURS = LIGHTS * HUES * HUES;
const VIEW_BYTES = Math.ceil((OFF_COLOUR + COLOURS) / 4) * 4;

// Which 256 pairs of pixels are compared to describe a point, as x1 y1 x2 y2 from
// -RADIUS to RADIUS, one base-36 digit each. They were picked from thousands of
// random pairs on 161 drawings, photos and artworks, so that each pair is true about
// half the time and says something the others don't; random pairs make details of
// different pictures look alike. Changing them makes stored fingerprints useless,
// so raise FINGERPRINT_VERSION when touching this.
const FINGERPRINT_VERSION = 3;
const PAIRS =
  'hpgflmki6397ojndk7kgaf9mdcdi1d6fg6gcb2ce9a8lg4hp456l6h4lo7pebjbojdlj5i684e38gjgf6i8eh4hl949omgpdhbj2' +
  'mml7g7hmlbp91c2j1d39eaep9e63did1f7fi2g6c899gbjb4f4f8b1c82768dod22i6ikdphbmb1hhhcheha1a36n7lcdmd5ngoa' +
  'mjofb7bp4b7gfjh25c68h1g5kiph3f5kbhba8c391b1f2764bfc672bkjkn7k5lb9lb6787286al984m7obj2j746d8ij5oj2c88' +
  'iok56b754k8lj8pd9ibdgkjnk3o73kag6d7ncfdk6m92cfdbb3dld9edjmle9dah7g95fke9i7o71g7ng1eodnfgc5eo5d9dapd1' +
  '919inkigai4636a6bldp679pe5cpiend299m91doc7e2ijmie2gkh1jhionkffj5g7ll6manc6bah1k4half63b284c7kahheb9p' +
  'l4gjfhil9a7e5994f7k32dai7n6jd2ho7abde8ck44coffebg5elefgahkoc6galf3icf2kma1f16aa889b1d3g67od5ikgphpd8' +
  'ekh9ble4g5l6a6dmc4h19ndn7ldgfpmmjjfcepi5gkjhphgca1fjl9i6g1phe6hgb63iahdlclho1eb19fcb8kc29bdoee44bp8i' +
  'l8gbcngle9b6jcfpgfkfbeh1d5ai86djbaegkjgjb78bgfdj2dcpb9f559ckbg6fj2c1g5chbcfjeio87jd7f9jdd91dace7ckj2' +
  '78d5hgc2pefpdljkm8fnel63ck5ie14mci9f9idjocf88cdfg7boc26f2ifpf296c5j6do77ehigfg952jfbgkc728eijoc5d1oc' +
  'aoj2ajgl82hnbhgc9jg12bf1chl4fp27eaja82ibbjgh64h5lcejaae9mhe6clm5apkgddheb3mm6mhjd6lb9eionkcghdc81efi' +
  '8kgao7b2ea6bimb9g7c8bkh7';
const PATTERN = Array.from({ length: 256 }, (_, i) =>
  [...PAIRS.slice(i * 4, i * 4 + 4)].map(d => parseInt(d, 36) - RADIUS));
const turned = mirror => {
  const out = new Int8Array(TURNS * 256 * 4);
  for (let t = 0; t < TURNS; t++) {
    const a = t * 2 * Math.PI / TURNS, c = Math.cos(a), s = Math.sin(a);
    PATTERN.forEach(([x1, y1, x2, y2], i) => {
      const k = (t * 256 + i) * 4, m = mirror ? -1 : 1;
      out[k]     = Math.round(m * (x1 * c - y1 * s)); out[k + 1] = Math.round(x1 * s + y1 * c);
      out[k + 2] = Math.round(m * (x2 * c - y2 * s)); out[k + 3] = Math.round(x2 * s + y2 * c);
    });
  }
  return out;
};
const PLAIN  = turned(false);
const MIRROR = turned(true);

function blur(src, w, h) {
  // Two passes of a 5-wide box ≈ a soft blur; keeps single noisy pixels out of the descriptions
  let a = src;
  for (let pass = 0; pass < 2; pass++) {
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const r = y * w;
      for (let x = 0; x < w; x++) {
        const l2 = x > 1 ? x - 2 : 0, l1 = x > 0 ? x - 1 : 0, r1 = x < w - 1 ? x + 1 : w - 1, r2 = x < w - 2 ? x + 2 : w - 1;
        tmp[r + x] = (a[r + l2] + a[r + l1] + a[r + x] + a[r + r1] + a[r + r2]) / 5;
      }
    }
    for (let y = 0; y < h; y++) {
      const u2 = (y > 1 ? y - 2 : 0) * w, u1 = (y > 0 ? y - 1 : 0) * w, c = y * w,
            d1 = (y < h - 1 ? y + 1 : h - 1) * w, d2 = (y < h - 2 ? y + 2 : h - 1) * w;
      for (let x = 0; x < w; x++) out[c + x] = (tmp[u2 + x] + tmp[u1 + x] + tmp[c + x] + tmp[d1 + x] + tmp[d2 + x]) / 5;
    }
    a = out;
  }
  return a;
}

// Corner strength of every pixel (Shi-Tomasi: strong change in two directions)
function cornerStrength(img, w, h) {
  const xx = new Float32Array(w * h), yy = new Float32Array(w * h), xy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = img[i + 1] - img[i - 1], gy = img[i + w] - img[i - w];
    xx[i] = gx * gx; yy[i] = gy * gy; xy[i] = gx * gy;
  }
  const a = blur(xx, w, h), b = blur(yy, w, h), c = blur(xy, w, h);
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) {
    const t = (a[i] + b[i]) / 2, d = (a[i] - b[i]) / 2;
    out[i] = t - Math.sqrt(d * d + c[i] * c[i]);
  }
  return out;
}

function findPoints(img, w, h, scale, want, out) {
  if (w < 2 * EDGE + 4 || h < 2 * EDGE + 4) return;
  const smooth = blur(img, w, h);
  const strength = cornerStrength(img, w, h);
  const found = [];
  for (let y = EDGE; y < h - EDGE; y++) for (let x = EDGE; x < w - EDGE; x++) {
    const i = y * w + x, v = strength[i];
    if (v < 4) continue;
    if (v <= strength[i - 1] || v < strength[i + 1] || v <= strength[i - w] || v < strength[i + w] ||
        v <= strength[i - w - 1] || v < strength[i + w + 1] || v <= strength[i - w + 1] || v < strength[i + w - 1]) continue;
    found.push([v, x, y]);
  }
  found.sort((p, q) => q[0] - p[0]);
  // Spread the points out: a crop must keep enough of them wherever it is taken
  const cells = 6, perCell = Math.max(2, Math.ceil(want * 2.2 / (cells * cells)));
  const used = new Uint8Array(cells * cells);
  let n = 0;
  for (const [v, x, y] of found) {
    if (n >= want) break;
    const cell = Math.floor((y - EDGE) * cells / (h - 2 * EDGE)) * cells + Math.floor((x - EDGE) * cells / (w - 2 * EDGE));
    if (used[cell] >= perCell) continue;
    used[cell]++; n++;
    // Direction of the surroundings: from the point to its brightness centre
    let mx = 0, my = 0;
    for (let dy = -RADIUS; dy <= RADIUS; dy++) for (let dx = -RADIUS; dx <= RADIUS; dx++) {
      if (dx * dx + dy * dy > RADIUS * RADIUS) continue;
      const p = smooth[(y + dy) * w + x + dx];
      mx += dx * p; my += dy * p;
    }
    out.push({ x: x * scale, y: y * scale, v,
      desc:   describe(smooth, w, x, y, Math.atan2(my, mx), PLAIN),
      mirror: describe(smooth, w, x, y, Math.atan2(my, -mx), MIRROR) });
  }
}

function describe(img, w, x, y, angle, table) {
  let t = Math.round(angle * TURNS / (2 * Math.PI)) % TURNS;
  if (t < 0) t += TURNS;
  const d = new Uint32Array(8), base = y * w + x;
  let k = t * 1024;
  for (let i = 0; i < 256; i++, k += 4) {
    if (img[base + table[k + 1] * w + table[k]] < img[base + table[k + 3] * w + table[k + 2]]) d[i >> 5] |= 1 << (i & 31);
  }
  return d;
}

// image: a sharp image. Returns a packed view.
async function viewOf(image) {
  // .rotate() applies the camera's "turn me" note; transparent parts become white
  const { data: rgb, info } = await image.rotate().flatten({ background: '#ffffff' })
    .resize(FRAME, FRAME, { fit: 'inside' }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: info.channels };
  const grey = await sharp(rgb, { raw }).greyscale().raw().toBuffer();
  const view = await packView(grey, info.width, info.height);
  coloursOf(rgb, info.channels).copy(view, OFF_COLOUR);
  return view;
}

const LINEAR = Float32Array.from({ length: 256 }, (_, v) => v <= 10 ? v / 3294.6 : Math.pow((v / 255 + 0.055) / 1.055, 2.4));

// Share of each colour. Every pixel is spread over the colours it lies between, so a
// slightly different shade gives a slightly different result and never a jump.
function coloursOf(rgb, channels) {
  const share = new Float64Array(COLOURS), n = rgb.length / channels;
  const spread = (v, steps) => { const x = Math.min(steps - 1, Math.max(0, v * (steps - 1))), i = Math.min(steps - 2, x | 0); return [i, x - i]; };
  for (let k = 0; k < n; k += 5) {
    const o = k * channels, r = LINEAR[rgb[o]], g = LINEAR[rgb[o + (channels > 2 ? 1 : 0)]], b = LINEAR[rgb[o + (channels > 2 ? 2 : 0)]];
    // Oklab: equal steps look equally different to the eye
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const [li, lf] = spread(0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, LIGHTS);
    const [ai, af] = spread((1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s) / 0.36 + 0.5, HUES);
    const [bi, bf] = spread((0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s) / 0.36 + 0.5, HUES);
    for (let c = 0; c < 8; c++) {
      const x = c & 1, y = (c >> 1) & 1, z = c >> 2;
      share[((li + x) * HUES + ai + y) * HUES + bi + z] += (x ? lf : 1 - lf) * (y ? af : 1 - af) * (z ? bf : 1 - bf);
    }
  }
  const total = share.reduce((p, q) => p + q, 0) || 1;
  return Buffer.from(share.map(v => Math.round(Math.sqrt(v / total) * 255)));
}

/** The detail points of a grey picture, at most `want`, spread over all sizes. */
async function pointsOf(data, w, h, want) {
  const points = [];
  let total = 0;
  for (let l = 0; l < LEVELS; l++) total += Math.pow(STEP, -l);
  for (let l = 0, scale = 1; l < LEVELS; l++, scale *= STEP) {
    const lw = Math.round(w / scale), lh = Math.round(h / scale);
    const px = l === 0 ? data : await sharp(data, { raw: { width: w, height: h, channels: 1 } })
      .resize(lw, lh, { fit: 'fill' }).greyscale().raw().toBuffer();
    findPoints(px, lw, lh, scale, Math.round(want * Math.pow(STEP, -l) / total), points);
  }
  return points.slice(0, want);
}

async function packView(data, w, h) {
  const buf = Buffer.alloc(VIEW_BYTES);
  const g = await sharp(data, { raw: { width: w, height: h, channels: 1 } })
    .resize(GREY, GREY, { fit: 'inside' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  buf[0] = g.info.width; buf[1] = g.info.height;
  g.data.copy(buf, OFF_GREY);

  const points = await pointsOf(data, w, h, MAX_POINTS);
  const n = points.length;
  buf.writeUInt16LE(n, 2); buf.writeUInt16LE(w, 4); buf.writeUInt16LE(h, 6);
  for (let i = 0; i < n; i++) {
    const p = points[i];
    buf.writeUInt16LE(Math.round(p.x * 64), OFF_POINTS + i * 4);
    buf.writeUInt16LE(Math.round(p.y * 64), OFF_POINTS + i * 4 + 2);
    for (let k = 0; k < 8; k++) {
      buf.writeUInt32LE(p.desc[k],   OFF_DESC   + i * 32 + k * 4);
      buf.writeUInt32LE(p.mirror[k], OFF_MIRROR + i * 32 + k * 4);
    }
  }
  return buf;
}

module.exports = { viewOf, pointsOf, VIEW_BYTES, GREY, FRAME, MAX_POINTS, OFF_GREY, OFF_POINTS, OFF_DESC, OFF_MIRROR, OFF_COLOUR, COLOURS, FINGERPRINT_VERSION };
