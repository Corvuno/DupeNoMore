'use strict';
/**
 * How long the reading still takes.
 *
 * Files are far from equal: one video can take longer than a thousand pictures, and what an
 * earlier scan read takes no time at all. So this counts work, not files. The work of a file
 * is its size, plus what it takes to open it whatever its size, put in bytes as well. It only
 * holds what really has to be done, and the speed is that of the last while.
 *
 * A video costs as much as reading 7 MB more, measured on a scan of 4,300 videos (137 GB) on
 * a hard disk; a picture takes a fraction of that.
 */
const EXTRA  = { picture: 200e3, video: 7e6 };
const WINDOW = 10 * 60000, LEAST = 20000;      // the last while; and how long to look before saying anything
const ENOUGH = 40;                             // files to go by, so that one big video doesn't set the speed

const workOf = f => (f.size || 0) + EXTRA[f.video ? 'video' : 'picture'];

class TimeLeft {
  /** clock: milliseconds the scan has been at work, without its pauses. */
  constructor(clock) { this.clock = clock; this.todo = new Map(); this.work = 0; this.past = [[clock(), 0]]; this.did = 0; }

  /** Something that has to be done. what: any name for it. */
  add(what, file) { this.drop(what); const w = workOf(file); this.todo.set(what, w); this.work += w; }
  /** It turned out not to be needed. */
  drop(what) { this.work -= this.todo.get(what) || 0; this.todo.delete(what); }
  /** It is done. What was never added, such as a file that was known already, says nothing about the speed. */
  done(what) {
    const w = this.todo.get(what);
    if (w === undefined) return;
    this.drop(what);
    this.did += w;
    const now = this.clock();
    this.past.push([now, this.did]);
    while (this.past.length > ENOUGH && this.past[1][0] < now - WINDOW) this.past.shift();
  }

  /** Milliseconds left, and files a second; null as long as there is too little to go by. */
  look() {
    const [from, before] = this.past[0], took = this.clock() - from, files = this.past.length - 1;
    if (!this.todo.size) return { left: 0, rate: null };
    if (took < LEAST || !files) return { left: null, rate: null };
    return { left: Math.round(this.work * took / (this.did - before)), rate: files / took * 1000 };
  }
}

module.exports = { TimeLeft };
