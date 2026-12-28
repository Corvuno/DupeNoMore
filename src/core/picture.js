'use strict';
/**
 * Picture — open any supported picture file, whatever its format.
 *
 * sharp reads the common formats. The rest is turned into something sharp reads:
 * iPhone photos (HEIC), Windows bitmaps, the preview that every camera RAW file
 * carries, and, when ffmpeg is installed, whatever ffmpeg can open.
 */
const fs    = require('fs');
const path  = require('path');
const sharp = require('sharp');
const { runFfmpeg } = require('./ffmpeg');

const OPTIONS = { failOn: 'none', limitInputPixels: false };
const RAW = new Set(['raw','cr2','cr3','nef','orf','arw','dng','rw2','raf','srw','x3f','3fr','mef','mrw','pef']);

const plain = buf => sharp(buf, OPTIONS);

async function heic(buf) {
  if (buf.toString('latin1', 4, 8) !== 'ftyp') return null;
  const { width, height, data } = await require('heic-decode')({ buffer: buf });
  return sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 }, limitInputPixels: false });
}

function bitmap(buf) {
  if (buf.toString('latin1', 0, 2) !== 'BM') return null;
  const start = buf.readUInt32LE(10), head = buf.readUInt32LE(14);
  const width = buf.readInt32LE(18), tall = buf.readInt32LE(22), height = Math.abs(tall);
  const bits = buf.readUInt16LE(28), packing = buf.readUInt32LE(30);
  if (![8, 24, 32].includes(bits) || (packing !== 0 && !(packing === 3 && bits === 32))) return null;
  const row = Math.ceil(width * bits / 32) * 4, out = Buffer.alloc(width * height * 3), palette = 14 + head;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let p = start + (tall > 0 ? height - 1 - y : y) * row + x * bits / 8;
    if (bits === 8) p = palette + buf[p] * 4;
    const o = (y * width + x) * 3;
    out[o] = buf[p + 2]; out[o + 1] = buf[p + 1]; out[o + 2] = buf[p];
  }
  return sharp(out, { raw: { width, height, channels: 3 }, limitInputPixels: false });
}

/**
 * Size of the JPEG that starts at `at`, 0 when none does. The three bytes a JPEG starts with
 * turn up by chance too, over a thousand times in some Photoshop files, and sharp can crash on
 * what follows. So the headers are checked here, and sharp only gets what really is a JPEG.
 */
function jpegAt(buf, at) {
  for (let p = at + 2; p + 10 < buf.length;) {
    if (buf[p] !== 0xff) return 0;
    const kind = buf[p + 1], long = buf.readUInt16BE(p + 2);
    if (kind === 0xff) { p++; continue; }                        // padding
    if (kind >= 0xc0 && kind <= 0xc2) {                          // the kinds of JPEG that sharp opens
      const parts = buf[p + 9];
      return [1, 3, 4].includes(parts) && long === 8 + 3 * parts ? buf.readUInt16BE(p + 5) * buf.readUInt16BE(p + 7) : 0;
    }
    // Before the size only tables, settings and notes can come
    if (!(kind === 0xc4 || kind === 0xdb || kind === 0xdd || kind === 0xfe || (kind >= 0xe0 && kind <= 0xef)) || long < 2) return 0;
    p += 2 + long;
  }
  return 0;
}

// The biggest JPEG inside a camera RAW or Photoshop file that can really be opened
async function preview(buf) {
  const inside = [];
  for (let at = buf.indexOf('ffd8ff', 0, 'hex'); at >= 0 && inside.length < 50; at = buf.indexOf('ffd8ff', at + 3, 'hex')) {
    const size = jpegAt(buf, at);
    if (size) inside.push({ at, size });
  }
  inside.sort((a, b) => b.size - a.size);
  for (const { at } of inside) {
    try { await plain(buf.subarray(at)).resize(8, 8).raw().toBuffer(); return plain(buf.subarray(at)); } catch {}
  }
  return null;
}

async function viaFfmpeg(file, bin) {
  if (!bin) return null;
  const { out } = await runFfmpeg(bin, ['-loglevel', 'error', '-i', file, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1']);
  return out.length ? plain(out) : null;
}

/**
 * Open the picture and hand it to use(image) as a sharp image. If one way of
 * opening it fails, the next is tried. Resolves to { result, width, height, exif_date };
 * rejects when nothing can open it.
 */
async function withPicture(file, bytes, use, ffmpeg) {
  const buf = bytes || await fs.promises.readFile(file);
  const first = RAW.has(path.extname(file).slice(1).toLowerCase()) ? [preview, plain] : [plain, heic, bitmap, preview];
  let failure = null, facts = {};
  try { facts = await plain(buf).metadata(); } catch {}
  for (const way of [...first, () => viaFfmpeg(file, ffmpeg)]) {
    try {
      const image = await way(buf);
      if (!image) continue;
      const m = await image.clone().metadata();
      const result = await use(image);
      const turned = m.orientation >= 5;
      return { result, width: turned ? m.height : m.width, height: turned ? m.width : m.height, exif_date: takenOn(m.exif || facts.exif) };
    } catch (e) { failure = failure || e; }
  }
  throw failure || new Error('Unsupported picture format');
}

function takenOn(exif) {
  const m = exif && /(\d{4}):(\d{2}):(\d{2})/.exec(exif.toString('latin1'));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

module.exports = { withPicture };
