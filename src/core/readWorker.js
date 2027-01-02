'use strict';
/** Opens files, one at a time, in a process of its own. Driven by readers.js. */
const fs     = require('fs');
const crypto = require('crypto');
const sharp  = require('sharp');
const { viewOf, VIEW_BYTES } = require('./fingerprint');
const { withPicture } = require('./picture');
const { frameAt } = require('./ffmpeg');
const { lookThrough, keep } = require('./clips');
const { measureFile } = require('./quality');

sharp.concurrency(1);      // one thread per picture: there is a reader for every core
sharp.cache(false);

const jobs = {
  /** Read one file: its exact-copy code, facts and fingerprints. dir: where to keep what clips.js needs of a video. */
  async read({ file, video, frames, ffmpeg, dir }) {
    if (!video) {
      const bytes = await fs.promises.readFile(file);
      const md5 = crypto.createHash('md5').update(bytes).digest('hex');
      try {
        const p = await withPicture(file, bytes, viewOf, ffmpeg);
        return { md5, width: p.width, height: p.height, exif_date: p.exif_date, views: 1, prints: p.result };
      } catch (e) { return { md5, views: 0, problem: e.message }; }
    }
    if (!ffmpeg) return { md5: await jobs.code({ file }), views: 0, problem: 'ffmpeg is not installed' };
    // Side by side, so that the disk gives the file once for both
    const [code, looked] = await Promise.allSettled([jobs.code({ file }), lookThrough(ffmpeg, file, frames)]);
    if (code.status === 'rejected') throw code.reason;
    if (looked.status === 'rejected') throw looked.reason;
    const md5 = code.value, { width, height, shots, timeline } = looked.value, prints = Buffer.alloc(frames * VIEW_BYTES);
    keep(dir, md5, timeline);
    let views = 0;
    for (const [k, png] of shots.entries()) {
      if (!png) continue;                       // stays empty, which matches nothing
      (await viewOf(sharp(png))).copy(prints, k * VIEW_BYTES);
      views++;
    }
    if (!views) return { md5, width, height, views: 0, problem: 'no pictures could be read from this video' };
    return { md5, width, height, views: frames, prints };
  },

  /** What a picture really holds, see quality.js. Null when it can't be opened as a picture. */
  async measure({ file, ffmpeg }) {
    try {
      const bytes = await fs.promises.readFile(file);
      return (await withPicture(file, bytes, image => measureFile(image, bytes, /\.hei[cf]$/i.test(file) ? 'heif' : undefined), ffmpeg)).result;
    } catch { return null; }
  },

  /** Only the exact-copy code, for a file that can't be opened. */
  async code({ file }) {
    const hash = crypto.createHash('md5');
    for await (const part of fs.createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(part);
    return hash.digest('hex');
  },

  /** The code of the last `size` bytes of a file. Empty when those are all the same, as in a file that ends in zeros. */
  async end({ file, size }) {
    const from = await fs.promises.open(file);
    try {
      const hash = crypto.createHash('md5'), buf = Buffer.alloc(Math.min(size, 1 << 20));
      let at = (await from.stat()).size - size, first = null, varied = false;
      if (at < 0) return '';
      for (let left = size; left > 0;) {
        const { bytesRead } = await from.read(buf, 0, Math.min(left, buf.length), at);
        if (!bytesRead) return '';
        const part = buf.subarray(0, bytesRead);
        first ??= part[0];
        varied = varied || part.some(b => b !== first);
        hash.update(part); at += bytesRead; left -= bytesRead;
      }
      return varied ? hash.digest('hex') : '';
    } finally { await from.close(); }
  },

  /** The picture as a JPEG that a browser can show; edge: the longest side, 0 for its real size. at: a moment in a video. */
  async thumb({ file, video, at, edge, quality, ffmpeg }) {
    if (video) {
      const png = ffmpeg && await frameAt(ffmpeg, file, at, edge || 4000);
      return png ? sharp(png).jpeg({ quality }).toBuffer() : null;
    }
    const small = image => (edge ? image.rotate().resize(edge, edge, { fit: 'inside', withoutEnlargement: true }) : image.rotate())
      .flatten({ background: '#808080' }).jpeg({ quality }).toBuffer();
    return (await withPicture(file, null, small, ffmpeg)).result;
  },
};

process.on('message', async ({ job, args }) => {
  let answer;
  try { answer = { result: await jobs[job](args) }; }
  catch (e) { answer = { error: e.message, code: e.code }; }
  if (process.connected) process.send(answer);
});
process.on('disconnect', () => process.exit());      // the app is gone
