'use strict';
/** Comparing, the heavy part of matching, run on every CPU core. Driven by matcher.js. */
const { parentPort, workerData } = require('worker_threads');
const sharp  = require('sharp');
const { VIEW_BYTES } = require('./fingerprint');
const { Views, compare, compareVideos } = require('./similarity');
const { prepareWhole, wholeLookalikes, colourLookalikes, buildTable, pointLookalikes } = require('./candidates');
const { packPair, worthSaving } = require('./pairs');
const clips = require('./clips');

sharp.concurrency(1);      // one thread per picture: the pool already keeps every core busy
sharp.cache(false);

const { ffmpeg } = workerData;
let shared = null, V = null, scratch = null, index = null;
const facts = (a, b, alike) => shared.frames > 1 ? compareVideos(V, a, b, shared.frames) : compare(V, a, b, alike);

const jobs = {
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
