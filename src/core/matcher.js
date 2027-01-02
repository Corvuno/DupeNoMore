'use strict';
/**
 * Matcher — reads files and works out which ones are the same picture or video.
 *
 * There are no settings. read() takes a fingerprint of every file, compare() finds the
 * pairs worth comparing and runs every check on them. Nothing is decided here: which
 * checks count, and how strict, is set on the finished result (ui/js/grouping.js).
 * Pictures and videos go through the same steps; a video is simply a row of pictures.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const { VIEW_BYTES } = require('./fingerprint');
const { TABLES, KEYS, REC, MAX_POINTS, friends } = require('./candidates');
const { alikeEnough } = require('./pairs');
const { findFfmpeg } = require('./ffmpeg');
const { Readers } = require('./readers');
const { buildIndex, isShorter, worthChecking, TABLES: CLIP_TABLES } = require('./clips');
const { WIDTH } = require('../../ui/js/grouping');

const VIDEO_FRAMES = 12;
const END = 4096;                // how much of the end of a file is looked at first
const PATIENCE = 3 * 60000;      // for opening one picture
const FINAL = new Set(['ENOENT', 'EACCES', 'EPERM']);      // trying again won't help
// What a scan saved is used again after an update, as long as it would come out the same. Give the
// one that is about it another value (anything new) when the outcome changes, and only then: it
// makes a scan that broke off do that part again, which can take hours. steps.test.js watches this.
const MADE_BY = { comparing: '5f5b8bd5a2fa4f7a3c6151b08d9afaed', clips: '5f5b8bd5a2fa4f7a3c6151b08d9afaed' };
const LOOK = { whole: { least: 0.8, keep: 40 }, points: { least: 6, keep: 30 }, colours: { least: 0.9, keep: 15 } };

const WITH_VIDEO = new Set(['timeline', 'clip']);       // jobs that play a video

class Pool {
  constructor(size, workerData) {
    this.pace = { files: size, videos: size };
    this.waiting = []; this.calls = new Map(); this.next = 1; this.closed = false;
    this.workers = Array.from({ length: size }, () => {
      const w = new Worker(path.join(__dirname, 'matchWorker.js'), { workerData });
      w.on('message', m => this._done(w, m));
      w.on('error', e => { this.close(e); });
      return w;
    });
    this.idle = [...this.workers];
  }
  run(job, args, transfer) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('Stopped'));
      this.waiting.push({ job, args, transfer, resolve, reject });
      this._pump();
    });
  }
  _pump() {
    while (this.idle.length && this.waiting.length && this._room(this.waiting[0])) this._send(this.idle.pop(), this.waiting.shift());
  }
  _room(call) {
    const calls = [...this.calls.values()].filter(c => !c.broadcast);
    return calls.length < this.pace.files && (!WITH_VIDEO.has(call.job) || calls.filter(c => WITH_VIDEO.has(c.job)).length < this.pace.videos);
  }
  _send(w, call) {
    const id = this.next++;
    this.calls.set(id, call);
    w.postMessage({ id, job: call.job, args: call.args }, call.transfer || []);
  }
  _done(w, { id, result, error, code }) {
    const call = this.calls.get(id);
    if (!call) return;
    this.calls.delete(id);
    if (error !== undefined) call.reject(Object.assign(new Error(error), { code })); else call.resolve(result);
    if (call.broadcast) return;
    this.idle.push(w);
    this._pump();
  }
  /** Run a job once on every worker (only while nothing else is running). */
  each(job, args) {
    return Promise.all(this.workers.map(w => new Promise((resolve, reject) => this._send(w, { job, args, resolve, reject, broadcast: true }))));
  }
  close(why = new Error('Stopped')) {
    if (this.closed) return;
    this.closed = true;
    for (const c of [...this.calls.values(), ...this.waiting]) c.reject(why);
    this.calls.clear(); this.waiting = [];
    this.workers.forEach(w => w.terminate());
  }
}

/** Run fn over 0..count in steps, a few at a time, waiting at gate() between steps (pause, stop). */
async function inSteps(count, step, width, gate, fn) {
  let at = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    for (;;) {
      await gate();
      if (at >= count) return;
      const from = at; at = Math.min(count, at + step);
      await fn(from, at);
    }
  }));
}

/** Move records within buf so that record k becomes what was record from[k]. */
function arrange(buf, bytes, from) {
  const at = new Map(), holds = new Map();         // where a record is now, and what a place holds, once moved
  const spare = new Uint8Array(bytes);
  from.forEach((want, k) => {
    const here = at.get(want) ?? want, now = holds.get(k) ?? k;
    if (here !== k) {
      spare.set(buf.subarray(k * bytes, (k + 1) * bytes));
      buf.copyWithin(k * bytes, here * bytes, (here + 1) * bytes);
      buf.set(spare, here * bytes);
      at.set(now, here); holds.set(here, now);
    }
    at.delete(want); holds.delete(k);
  });
}

const keyOf = (part, what) => crypto.createHash('md5').update(MADE_BY[part] + JSON.stringify(what)).digest('hex');

class Matcher {
  /**
   * gate: awaited between pieces of work; it waits while paused and throws when stopped.
   * steps: what an earlier try at this scan finished, see checkpoint.js.
   */
  constructor({ gate = async () => {}, cores = os.cpus().length, steps = { do: (name, work) => work() } } = {}) {
    this.gate = gate; this.steps = steps;
    this.cores = Math.max(1, Math.min(32, cores));
    this.ffmpeg = findFfmpeg();
    this.pool = new Pool(this.cores, { ffmpeg: this.ffmpeg });
    this.readers = new Readers(this.cores);
    this.bad = new Set();            // files that can't be opened without crashing or hanging
  }
  close() { this.pool.close(); this.readers.close(); }

  /** How much is done at once: all the processor can do, or little, which leaves disk and memory to other programs. */
  pace(background) {
    const share = part => (background ? Math.max(1, Math.floor(this.cores / part)) : this.cores);
    for (const p of [this.pool, this.readers]) { p.pace = { files: share(4), videos: share(8) }; p._pump(); }
  }

  /** What is found up to now: exact copies while reading, everything after that. */
  soFar() {
    const same = [];
    for (const s of this.store || []) {
      const first = new Map();
      s.list.forEach((f, i) => { const x = s.facts[i]; if (x && !x.error) first.has(x.md5) ? same.push([first.get(x.md5), f.path]) : first.set(x.md5, f.path); });
    }
    return { same, pairs: [] };
  }

  /** Run a job that opens a file. */
  async _open(job, { video, ...args }) {
    try { return await this.readers.run(job, { ...args, video, ffmpeg: this.ffmpeg }, video ? 0 : PATIENCE); }
    catch (e) { if (['CRASHED', 'TOO_LONG'].includes(e.code)) this.bad.add(args.file); throw e; }
  }

  /**
   * Read every file. files: [{ path, mtime, size, video }]; cache: hashCache or null.
   * done(file, facts, fromCache) is called per file; facts.error when it could not be read at all.
   * dir: where to keep the timelines of videos, so that each is gone through only once.
   * A file that failed while others were being read is tried again after them, on its own.
   */
  async read(files, cache, done, dir = null) {
    const kinds = [files.filter(f => !f.video), files.filter(f => f.video)];
    this.store = kinds.map((list, k) => {
      const frames = k ? VIDEO_FRAMES : 1;
      return { frames, list, facts: new Array(list.length), views: new SharedArrayBuffer(list.length * frames * VIEW_BYTES) };
    });
    for (const s of this.store) {
      const bytes = s.frames * VIEW_BYTES, again = [];
      const one = async (i, last) => {
        const f = s.list[i], place = Buffer.from(s.views, i * bytes, bytes);
        let facts = cache?.get(f.path, f.mtime, f.size, place), known = !!facts;
        // Files that showed no picture are worth another try once ffmpeg is there
        if (facts?.views < 0 && this.ffmpeg) { facts = null; known = false; }
        if (facts?.views <= 0) facts = { ...facts, views: 0, problem: 'it could not be opened as a picture' };
        if (!facts) {
          try {
            const { prints, ...rest } = await this._open('read', { file: f.path, video: f.video, frames: s.frames, dir });
            facts = rest;
            if (prints) place.set(prints);
            cache?.set(f.path, f.mtime, f.size, facts.problem && !this.ffmpeg ? { ...facts, views: -1 } : facts, place);
          } catch (e) {
            if (this.readers.closed) throw e;
            if (!last && !this.bad.has(f.path) && !FINAL.has(e.code)) { again.push(i); return; }
            facts = { error: e.message, code: e.code };
            // Exact copies of it can still be found. Not kept in the cache, so a next scan tries it again
            if (!FINAL.has(e.code)) try { facts = { md5: await this.readers.run('code', { file: f.path }), views: 0, problem: e.message }; } catch {}
            if (this.readers.closed) throw e;
          }
        }
        s.facts[i] = facts;
        done?.(f, facts, known);
      };
      await inSteps(s.list.length, 1, this.cores * 2, this.gate, i => one(i, false));
      await inSteps(again.length, 1, 1, this.gate, k => one(again[k], true));
    }
  }

  /**
   * Measure what pictures really hold, for choosing the best of a group. files: [{ path, md5 }].
   * Resolves to a Map of exact-copy code to quality; what an earlier scan measured is reused,
   * except of a GIF from before its length was looked at.
   */
  async measure(files, cache, progress = () => {}) {
    const found = new Map(), todo = new Map();
    for (const f of files) if (f.md5 && !this.bad.has(f.path) && !found.has(f.md5) && !todo.has(f.md5)) {
      const known = cache?.getQuality(f.md5);
      if (known && (known.lasts !== undefined || !/\.gif$/i.test(f.path))) found.set(f.md5, known); else todo.set(f.md5, f.path);
    }
    const list = [...todo];
    let done = 0;
    await inSteps(list.length, 1, this.cores, this.gate, async i => {
      const [md5, file] = list[i], quality = await this._safely(this._open('measure', { file }));
      if (quality) { found.set(md5, quality); cache?.setQuality(md5, quality); }
      progress(++done, list.length);
    });
    return found;
  }

  /**
   * Find what damaged files are the rest of, after read(): a file that lost its start, as in a copy that
   * went wrong, ends byte for byte like the whole one. Only ends are read, and each only once ever.
   * Resolves to { unopened: [path, …], rests: [[damaged file, whole file, bytes missing], …] }.
   */
  async remains(cache, progress = () => {}) {
    const unopened = [], bad = new Map(), good = new Map(), rests = [], ends = new Map();
    for (const s of this.store) s.list.forEach((f, i) => {
      const x = s.facts[i];
      // Without ffmpeg nothing is known about a video
      if (!x?.md5 || x.error || (!x.views && f.video && !this.ffmpeg)) return;
      if (!x.views) unopened.push(f.path);
      const to = x.views ? good : bad;
      if (!to.has(x.md5)) to.set(x.md5, { path: f.path, size: f.size, md5: x.md5 });      // of exact copies the first counts
    });
    const broken = [...bad.values()].filter(f => f.size >= END * 2), least = Math.min(...broken.map(f => f.size));
    const list = [...broken, ...[...good.values()].filter(f => f.size > least)];
    if (!broken.length) return { unopened, rests };
    const endOf = (f, size) => this._safely(this.readers.run('end', { file: f.path, size }, PATIENCE));
    let done = 0;
    await inSteps(list.length, 1, this.cores, this.gate, async i => {
      const f = list[i];
      f.end = cache?.getTail(f.md5) ?? null;
      if (f.end === null) { f.end = await endOf(f, END); if (f.end !== null) cache?.setTail(f.md5, f.end); }
      if (f.end && good.has(f.md5)) ends.set(f.end, [...(ends.get(f.end) || []), f]);
      progress(++done, list.length);
    });
    await inSteps(broken.length, 1, this.cores, this.gate, async i => {
      const f = broken[i], like = (ends.get(f.end) || []).filter(w => w.size > f.size).sort((a, b) => a.size - b.size || (a.md5 < b.md5 ? -1 : 1));
      for (const whole of like.slice(0, 20)) if (await endOf(whole, f.size) === f.md5) { rests.push([f.path, whole.path, whole.size - f.size]); break; }
    });
    return { unopened, rests: rests.sort((a, b) => (a[0] < b[0] ? -1 : 1)) };
  }

  /**
   * Compare everything that was read.
   * Resolves to { same: [[path, path], …] (byte for byte), pairs: [[path, path, …numbers], …] }.
   */
  async compare(progress) {
    const same = [], pairs = [];
    let items = [];
    // What is found up to now, for looking at the results while the scan goes on
    this.soFar = () => ({ same, pairs: pairs.concat((this.finding || []).map(([a, b, ...rest]) => [items[a], items[b], ...rest])) });
    const total = this.store.reduce((n, s) => n + s.list.length, 0);
    let before = 0;
    for (const s of this.store) {
      const first = new Map(), from = [];
      s.list.forEach((f, i) => {
        const x = s.facts[i];
        if (!x || x.error) return;
        if (first.has(x.md5)) { same.push([first.get(x.md5), f.path]); return; }
        first.set(x.md5, f.path);                 // exact copies are compared once
        if (x.views) from.push(i);
      });
      // In an order that comes from what is in the files, so names and folders can't change the outcome
      from.sort((i, j) => s.facts[i].md5 < s.facts[j].md5 ? -1 : 1);
      items = from.map(i => s.list[i].path);
      arrange(new Uint8Array(s.views), s.frames * VIEW_BYTES, from);
      const length = items.map(p => s.seconds?.get(p) || 0);
      const about = keyOf('comparing', [s.frames, LOOK, from.map(i => s.facts[i].md5), length]);
      const apart = (a, b) => isShorter(length[a], length[b]) || isShorter(length[b], length[a]);
      for (const [a, b, ...rest] of await this._compareItems(s, items.length, about, apart, share => progress?.(Math.round(before + share * s.list.length), total))) {
        pairs.push([items[a], items[b], ...rest]);
      }
      this.finding = null;
      before += s.list.length;
      s.views = null;
    }
    return { same, pairs };
  }

  /**
   * Look at every video over its whole length (clips.js). Do this between read() and compare(),
   * which then leaves out pairs of clearly different length: those are no copies of each
   * other, however alike they look. dir: where this is kept between scans.
   */
  async timelines(dir, progress = () => {}) {
    const { pool, gate, cores } = this, s = this.store[1], codes = new Set(), videos = this.videos = [];
    s.list.forEach((f, i) => {
      const x = s.facts[i];
      if (!x?.views || x.error || codes.has(x.md5)) return;      // of byte-for-byte copies the first counts
      codes.add(x.md5);
      videos.push({ path: f.path, md5: x.md5, seconds: 0, timeline: null });
    });
    if (!this.ffmpeg || videos.length < 2) return;
    let done = 0;
    const again = [], look = async (v, last) => {
      try { v.timeline = await pool.run('timeline', { file: v.path, md5: v.md5, dir }); }
      catch (e) {
        if (pool.closed) throw e;
        if (!last) { again.push(v); return; }
      }
      if (v.timeline) v.seconds = v.timeline[1] / 1000;
      progress(++done, videos.length, v.path);
    };
    await inSteps(videos.length, 1, cores, gate, i => look(videos[i], false));
    await inSteps(again.length, 1, 1, gate, k => look(again[k], true));
    s.seconds = new Map(videos.map(v => [v.path, v.seconds]));
  }

  // One video that can't be played must not end the scan
  _safely(job) { return job.catch(e => { if (this.pool.closed || this.readers.closed) throw e; return null; }); }

  /**
   * Find the videos that are a piece of a longer one, after timelines(). Resolves to
   * { clips: [[path of the clip, path of the longer video, …numbers, start, seconds, movement], …],
   *   seconds: Map of path to length }.
   * progress(done, total, saved) counts the places looked at; saved: how many of them an earlier try did.
   */
  async clips(progress = () => {}) {
    const { pool, gate, cores, steps, videos = [] } = this, n = videos.length, clips = [];
    this.looked = [];                            // for the proof
    if (videos.filter(v => v.timeline).length < 2) return { clips, seconds: new Map() };
    const about = keyOf('clips', videos.map(v => [v.md5, v.seconds]));
    const index = buildIndex(videos.map(v => v.timeline));
    await pool.each('clipIndex', index);
    await inSteps(CLIP_TABLES, 1, cores, gate, t => pool.run('clipTable', { t }));

    const tries = new Map();
    await inSteps(n, 1, cores, gate, async video => {
      if (!videos[video].timeline) return;
      const found = await steps.do(`${about} guesses ${video}`, () => pool.run('guesses', { video, timeline: videos[video].timeline }));
      for (const g of worthChecking(found)) {
        const id = video * n + g.video;
        tries.set(id, [...(tries.get(id) || []), g]);
      }
    });
    const list = [...tries], nameOf = id => `${about} clip ${id}`;
    let done = 0;
    const saved = list.filter(([id]) => steps.has?.(nameOf(id))).length;
    // Those first, so that the time left goes by real work
    list.sort(([a], [b]) => (steps.has?.(nameOf(b)) || false) - (steps.has?.(nameOf(a)) || false));
    progress(0, list.length, saved);
    await inSteps(list.length, 1, cores, gate, async k => {
      const [id, places] = list[k], clip = videos[Math.floor(id / n)], long = videos[id % n];
      const hit = await steps.do(nameOf(id), () => this._safely(pool.run('clip', { clip: clip.path, long: long.path, starts: places.map(p => p.start), seconds: clip.seconds })));
      this.looked.push({ clip: clip.path, long: long.path, places, hit: hit?.start ?? null });
      if (hit) clips.push([clip.path, long.path, ...hit.numbers, hit.start, Math.round(clip.seconds * 10) / 10, hit.movement]);
      progress(++done, list.length, saved);
    });
    clips.sort((p, q) => p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : p[1] < q[1] ? -1 : 1);
    return { clips, seconds: this.store[1].seconds };
  }

  async _compareItems(s, size, about, apart, progress) {
    if (size < 2) return [];
    const { pool, gate, cores, steps } = this, n = size * s.frames, F = Float32Array.BYTES_PER_ELEMENT;
    const tables = Array.from({ length: TABLES }, () => ({
      starts: new Uint32Array(new SharedArrayBuffer((KEYS + 1) * 4)),
      items:  new Uint32Array(new SharedArrayBuffer(n * MAX_POINTS * 4)),
    }));
    await pool.each('use', { views: s.views, count: n, frames: s.frames, whole: new Float32Array(new SharedArrayBuffer(n * REC * F)), tables });
    await inSteps(n, 500, cores, gate, (from, to) => pool.run('prepare', { from, to }));
    await inSteps(TABLES, 1, cores, gate, t => pool.run('table', { t }));

    const detail = new Set(), alike = new Set();
    await inSteps(n, 32, cores, gate, async (from, to) => {
      const found = await steps.do(`${about} look ${from}`, () => pool.run('look', { from, to, ...LOOK }));
      found.detail.forEach(p => { if (!apart(Math.floor(p / size), p % size)) detail.add(p); });
      found.alike.forEach(p => { if (!apart(Math.floor(p / size), p % size)) alike.add(p); });
      progress(0.3 * to / n);
    });
    detail.forEach(p => alike.delete(p));
    const pairs = this.finding = [];
    let all = detail.size + alike.size, done = 0;
    // Sorted, so the same steps come back when a scan goes on after it broke off
    const run = (list, name, only = false) => list.sort() && inSteps(list.length, s.frames > 1 ? 4 : 200, cores, gate, async (from, to) => {
      const rows = await steps.do(`${about} ${name} ${from}`, () => pool.run('compare', { pairs: list.slice(from, to), size, alike: only }));
      for (let i = 0; i < rows.length; i += WIDTH) pairs.push([...rows.subarray(i, i + WIDTH)]);
      done += to - from;
      progress(0.3 + 0.7 * done / all);
    });
    await run(Float64Array.from(detail), 'detail');
    await run(Float64Array.from(alike), 'alike', true);
    const more = friends(pairs.filter(alikeEnough), (a, b) => detail.has(a * size + b) || alike.has(a * size + b) || apart(a, b));
    all += more.length;
    await run(Float64Array.from(more, ([a, b]) => a * size + b), 'friends');
    this.compared = (this.compared || 0) + detail.size + alike.size + more.length;
    // Workers finish in any order; sort so the same files always give the same result
    return pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  }
}

module.exports = { Matcher, VIDEO_FRAMES };
