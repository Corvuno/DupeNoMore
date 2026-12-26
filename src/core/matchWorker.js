'use strict';
/** The heavy part of matching, run on every CPU core. Driven by matcher.js. */
const { parentPort, workerData } = require('worker_threads');
const fs     = require('fs');
const crypto = require('crypto');
const sharp  = require('sharp');
const { viewOf, VIEW_BYTES } = require('./fingerprint');
const { withPicture } = require('./picture');
const { frameAt, videoInfo } = require('./ffmpeg');
const { Views, compare, compareVideos } = require('./similarity');
const { prepareWhole, wholeLookalikes, colourLookalikes, buildTable, pointLookalikes } = require('./candidates');
const { packPair, worthSaving } = require('./pairs');
const clips = require('./clips');
const { measurePicture } = require('./quality');

sharp.concurrency(1);      // one thread per picture: the pool already keeps every core busy
sharp.cache(false);

const { ffmpeg } = workerData;
let shared = null, V = null, scratch = null, index = null;
const facts = (a, b, alike) => shared.frames > 1 ? compareVideos(V, a, b, shared.frames) : compare(V, a, b, alike);

const jobs = {
  /** Read one file: its exact-copy code, facts and fingerprints. */
  async read({ file, video, frames }) {
    if (!video) {
      const bytes = await fs.promises.readFile(file);
      const md5 = crypto.createHash('md5').update(bytes).digest('hex');
      try {
        const p = await withPicture(file, bytes, viewOf, ffmpeg);
        return { md5, width: p.width, height: p.height, exif_date: p.exif_date, views: 1, prints: p.result };
      } catch (e) { return { md5, views: 0, problem: e.message }; }
    }
    const hash = crypto.createHash('md5');
    for await (const part of fs.createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(part);
    const md5 = hash.digest('hex');
    if (!ffmpeg) return { md5, views: 0, problem: 'ffmpeg is not installed' };
    const info = await videoInfo(ffmpeg, file), prints = Buffer.alloc(frames * VIEW_BYTES);
    let views = 0;
    for (let k = 0; k < frames; k++) {
      const png = await frameAt(ffmpeg, file, info.seconds * (k + 0.5) / frames, 320);
      if (!png) continue;                       // stays empty, which matches nothing
      (await viewOf(sharp(png))).copy(prints, k * VIEW_BYTES);
      views++;
    }
    if (!views) return { md5, width: info.width, height: info.height, views: 0, problem: 'no pictures could be read from this video' };
    return { md5, width: info.width, height: info.height, views: frames, prints };
  },

  /** What a picture really holds, see quality.js. Null when it can't be opened as a picture. */
  async measure({ file }) {
    try {
      const bytes = await fs.promises.readFile(file);
      return (await withPicture(file, bytes, image => measurePicture(image, bytes.length, /\.hei[cf]$/i.test(file) ? 'heif' : undefined), ffmpeg)).result;
    } catch { return null; }
  },

  use(s) {
    shared = s; V = new Views(s.views, VIEW_BYTES, s.count);
    scratch = { votes: new Uint32Array(V.count), last: new Uint32Array(V.count), weight: new Float32Array(V.count) };
  },
  prepare({ from, to }) { for (let i = from; i < to; i++) prepareWhole(V, i, shared.whole); },
  table({ t }) { buildTable(V, t, shared.tables[t].starts, shared.tables[t].items); },

  /** Pairs worth comparing (a * size + b), split by why: they share details, or look or are coloured alike as a whole. */
  look({ from, to, whole, points, colours }) {
    const n = V.count, f = shared.frames, size = n / f;
    const take = (found, i, into) => {
      for (const [, j] of found) {
        const a = Math.floor(i / f), b = Math.floor(j / f);
        if (a !== b) into.add(Math.min(a, b) * size + Math.max(a, b));
      }
    };
    const detail = new Set(), alike = new Set();
    for (let i = from; i < to; i++) {
      take(pointLookalikes(V, shared.tables, i, points.least, points.keep, scratch), i, detail);
      take(wholeLookalikes(shared.whole, n, i, whole.least, whole.keep), i, alike);
      if (f === 1) take(colourLookalikes(V, i, colours.least, colours.keep), i, alike);
    }
    return { detail: Float64Array.from(detail), alike: Float64Array.from(alike) };
  },

  /** Every check for these pairs, packed as in pairs.js. */
  compare({ pairs, size, alike }) {
    const out = [];
    for (const p of pairs) {
      const a = Math.floor(p / size), b = p % size, row = packPair(a, b, facts(a, b, alike));
      if (worthSaving(row)) out.push(...row);
    }
    return Int32Array.from(out);
  },

  /** The steps of clips.js: what a video shows over its length, the index over all of them, and one video looked up in it. */
  timeline: ({ file, md5, dir }) => clips.timelineOf(ffmpeg, file, md5, dir),
  clipIndex(i) { index = i; },
  clipTable({ t }) { clips.fillTable(index, t); },
  guesses: ({ video, timeline }) => clips.guesses(index, video, timeline),
  async clip({ clip, long, starts, seconds }) {
    for (const start of starts) {
      const found = await clips.verify(ffmpeg, clip, long, start, seconds);
      if (found) return { numbers: packPair(0, 0, found.c).slice(2), start: Math.round(found.start * 10) / 10, movement: Math.round(found.movement * 100) };
    }
    return null;
  },
};

parentPort.on('message', async ({ id, job, args }) => {
  try { parentPort.postMessage({ id, result: await jobs[job](args) }); }
  catch (e) { parentPort.postMessage({ id, error: e.message, code: e.code }); }
});
