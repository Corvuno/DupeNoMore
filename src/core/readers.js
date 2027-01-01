'use strict';
/**
 * Readers: opens files in processes of their own.
 *
 * What decodes pictures is native code, and a file it can't handle may take the whole
 * process down with it. So no file is ever opened as a picture inside the app itself: a
 * reader that dies is replaced, and the scan goes on. A reader has one file at a time,
 * so it is certain which file it died on.
 */
const path = require('path');
const { fork } = require('child_process');

const TRIES = 2, IDLE = 30000;

class Readers {
  constructor(size, worker = path.join(__dirname, 'readWorker.js')) {
    this.size = size; this.worker = worker; this.waiting = []; this.all = new Set(); this.idle = []; this.closed = false;
    this.pace = { files: size, videos: size };       // how many at once, see Matcher.pace()
  }

  /**
   * Run a job of readWorker.js. limit: milliseconds it may take, 0 for no limit.
   * Rejects with code CRASHED when the file takes the reader down twice, TOO_LONG when time is up.
   */
  run(job, args, limit = 0) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('Stopped'));
      this.waiting.push({ job, args, limit, resolve, reject, tries: 0 });
      this._pump();
    });
  }

  close(why = new Error('Stopped')) {
    if (this.closed) return;
    this.closed = true;
    const calls = [...[...this.all].map(r => r.call).filter(Boolean), ...this.waiting];
    this.waiting = [];
    for (const r of this.all) { r.call = null; this._drop(r); }
    for (const c of calls) c.reject(why);
  }

  _pump() {
    while (this.waiting.length && (this.idle.length || this.all.size < this.size) && this._room(this.waiting[0])) {
      let r;
      try { r = this.idle.pop() || this._open(); }
      catch (e) {                                // Windows has no room for another process: the ones there are go on
        if (this.all.size) return;
        this.waiting.shift().reject(e);
        continue;
      }
      this._give(r, this.waiting.shift());
    }
  }

  _room(call) {
    const calls = [...this.all].map(r => r.call).filter(Boolean);
    return calls.length < this.pace.files && (!call.args.video || calls.filter(c => c.args.video).length < this.pace.videos);
  }

  _open() {
    const child = fork(this.worker, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
    const r = { child, call: null, timer: null };
    child.on('message', ({ result, error, code }) => {
      const call = this._free(r);
      if (!call) return;
      this.idle.push(r);
      r.timer = setTimeout(() => this._drop(r), IDLE); r.timer.unref();
      if (error !== undefined) call.reject(Object.assign(new Error(error), { code })); else call.resolve(result);
      this._pump();
    });
    child.on('exit', () => this._died(r));
    child.on('error', e => this._died(r, e));
    child.unref();
    this.all.add(r);
    return r;
  }

  _give(r, call) {
    clearTimeout(r.timer); r.timer = null;
    r.call = call; call.tries++;
    r.child.ref(); r.child.channel?.ref();
    if (call.limit) r.timer = setTimeout(() => {
      const late = this._free(r);
      this._drop(r);
      late?.reject(Object.assign(new Error('opening it took too long'), { code: 'TOO_LONG' }));
      this._pump();
    }, call.limit);
    r.child.send({ job: call.job, args: call.args }, e => { if (e) this._died(r, e); });
  }

  /** The reader has nothing to do any more, and doesn't keep the app from closing. */
  _free(r) {
    const { call } = r;
    clearTimeout(r.timer); r.timer = null; r.call = null;
    r.child.unref(); r.child.channel?.unref();
    return call;
  }

  _drop(r) {
    clearTimeout(r.timer);
    this.all.delete(r); this.idle = this.idle.filter(x => x !== r);
    r.child.kill('SIGKILL');
  }

  _died(r, error) {
    if (!this.all.has(r)) return;
    const call = this._free(r);
    this._drop(r);
    if (call && call.tries < TRIES) this.waiting.unshift(call);
    else call?.reject(error || Object.assign(new Error('it crashes the program that opens it'), { code: 'CRASHED' }));
    this._pump();
  }
}

module.exports = { Readers };
