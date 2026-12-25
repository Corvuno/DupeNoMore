'use strict';
/**
 * Matcher — reads files and works out which ones are the same picture or video.
 *
 * There are no settings. read() takes a fingerprint of every file, compare() finds the
 * pairs worth comparing and runs every check on them. Nothing is decided here: which
 * checks count, and how strict, is set on the finished result (ui/js/grouping.js).
 * Pictures and videos go through the same steps; a video is simply a row of pictures.
 */
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { VIEW_BYTES } = require('./fingerprint');
const { TABLES, KEYS, REC, MAX_POINTS, friends } = require('./candidates');
const { alikeEnough } = require('./pairs');
const { findFfmpeg } = require('./ffmpeg');
const { WIDTH } = require('../../ui/js/grouping');

const VIDEO_FRAMES = 12;
const LOOK = { whole: { least: 0.8, keep: 40 }, points: { least: 6, keep: 30 }, colours: { least: 0.9, keep: 15 } };

class Pool {
  constructor(size, workerData) {
    this.waiting = []; this.calls = new Map(); this.next = 1; this.closed = false;
    this.workers = Array.from({ length: size }, () => {
      const w = new Worker(path.join(__dirname, 'matchWorker.js'), { workerData });
      w.on('message', m => this._done(w, m));
      w.on('error', e => { for (const c of this.calls.values()) c.reject(e); this.close(); });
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
    while (this.idle.length && this.waiting.length) this._send(this.idle.pop(), this.waiting.shift());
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
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const c of [...this.calls.values(), ...this.waiting]) c.reject(new Error('Stopped'));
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

class Matcher {
  /** gate: awaited between pieces of work; it waits while paused and throws when stopped. */
  constructor({ gate = async () => {}, cores = os.cpus().length } = {}) {
    this.gate = gate;
    this.cores = Math.max(1, Math.min(32, cores));
    this.ffmpeg = findFfmpeg();
    this.pool = new Pool(this.cores, { ffmpeg: this.ffmpeg });
  }
  close() { this.pool.close(); }

  /**
   * Read every file. files: [{ path, mtime, size, video }]; cache: hashCache or null.
   * done(file, facts, fromCache) is called per file; facts.error when it could not be read at all.
   */
  async read(files, cache, done) {
    const kinds = [files.filter(f => !f.video), files.filter(f => f.video)];
    this.store = kinds.map((list, k) => {
      const frames = k ? VIDEO_FRAMES : 1;
      return { frames, list, facts: new Array(list.length), views: new SharedArrayBuffer(list.length * frames * VIEW_BYTES) };
    });
    for (const s of this.store) {
      const bytes = s.frames * VIEW_BYTES;
      await inSteps(s.list.length, 1, this.cores * 2, this.gate, async i => {
        const f = s.list[i], place = Buffer.from(s.views, i * bytes, bytes);
        let facts = cache?.get(f.path, f.mtime, f.size, place), known = !!facts;
        // Files that showed no picture are worth another try once ffmpeg is there
        if (facts?.views < 0 && this.ffmpeg) { facts = null; known = false; }
        if (facts?.views <= 0) facts = { ...facts, views: 0, problem: 'it could not be opened as a picture' };
        if (!facts) {
          try {
            const { prints, ...rest } = await this.pool.run('read', { file: f.path, video: f.video, frames: s.frames });
            facts = rest;
            if (prints) place.set(prints);
            cache?.set(f.path, f.mtime, f.size, facts.problem && !this.ffmpeg ? { ...facts, views: -1 } : facts, place);
          } catch (e) {
            if (this.pool.closed) throw e;
            facts = { error: e.message, code: e.code };
          }
        }
        s.facts[i] = facts;
        done?.(f, facts, known);
      });
    }
  }

  /**
   * Compare everything that was read.
   * Resolves to { same: [[path, path], …] (byte for byte), pairs: [[path, path, …numbers], …] }.
   */
  async compare(progress) {
    const same = [], pairs = [];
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
      const items = from.map(i => s.list[i].path);
      arrange(new Uint8Array(s.views), s.frames * VIEW_BYTES, from);
      for (const [a, b, ...rest] of await this._compareItems(s, items.length, share => progress?.(Math.round(before + share * s.list.length), total))) {
        pairs.push([items[a], items[b], ...rest]);
      }
      before += s.list.length;
      s.views = null;
    }
    return { same, pairs };
  }

  async _compareItems(s, size, progress) {
    if (size < 2) return [];
    const { pool, gate, cores } = this, n = size * s.frames, F = Float32Array.BYTES_PER_ELEMENT;
    const tables = Array.from({ length: TABLES }, () => ({
      starts: new Uint32Array(new SharedArrayBuffer((KEYS + 1) * 4)),
      items:  new Uint32Array(new SharedArrayBuffer(n * MAX_POINTS * 4)),
    }));
    await pool.each('use', { views: s.views, count: n, frames: s.frames, whole: new Float32Array(new SharedArrayBuffer(n * REC * F)), tables });
    await inSteps(n, 500, cores, gate, (from, to) => pool.run('prepare', { from, to }));
    await inSteps(TABLES, 1, cores, gate, t => pool.run('table', { t }));

    const detail = new Set(), alike = new Set();
    await inSteps(n, 32, cores, gate, async (from, to) => {
      const found = await pool.run('look', { from, to, ...LOOK });
      found.detail.forEach(p => detail.add(p));
      found.alike.forEach(p => alike.add(p));
      progress(0.3 * to / n);
    });
    detail.forEach(p => alike.delete(p));
    const pairs = [];
    let all = detail.size + alike.size, done = 0;
    const run = (list, only) => inSteps(list.length, s.frames > 1 ? 4 : 200, cores, gate, async (from, to) => {
      const rows = await pool.run('compare', { pairs: list.slice(from, to), size, alike: only });
      for (let i = 0; i < rows.length; i += WIDTH) pairs.push([...rows.subarray(i, i + WIDTH)]);
      done += to - from;
      progress(0.3 + 0.7 * done / all);
    });
    await run(Float64Array.from(detail), false);
    await run(Float64Array.from(alike), true);
    const more = friends(pairs.filter(alikeEnough), (a, b) => detail.has(a * size + b) || alike.has(a * size + b));
    all += more.length;
    await run(Float64Array.from(more, ([a, b]) => a * size + b), false);
    this.compared = (this.compared || 0) + detail.size + alike.size + more.length;
    // Workers finish in any order; sort so the same files always give the same result
    return pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  }
}

module.exports = { Matcher, VIDEO_FRAMES };
