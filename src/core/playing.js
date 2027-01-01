'use strict';
/**
 * What the compare view needs to play files beside each other.
 *   facts(file)        how long it is, and of a GIF or WebP how long each picture in it stays
 *   piece(file, from)  a part of a video as a file any browser plays: for AVI, WMV and others it can't play itself
 *   lineUp(a, b, guess) where b starts in a, to the picture: two copies seldom start at the same moment, and the
 *                      start of a clip is found by the scan to within about a second
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { findFfmpeg, runFfmpeg, videoInfo } = require('./ffmpeg');

const PIECE = 30;      // seconds; short, so that a jump to anywhere in a long film shows within a moment
const KEEP = 24;       // pieces kept on disk
const DIR = path.join(os.tmpdir(), 'dupenomore-play-' + process.pid);

async function facts(file) {
  if (/\.(gif|webp)$/i.test(file)) {
    const { pages = 1, delay = [] } = await sharp(file, { limitInputPixels: false }).metadata();
    if (pages < 2) return { seconds: 0 };
    // Browsers show a picture that asks for 10 ms or less for 100 ms
    const delays = Array.from({ length: pages }, (_, i) => (delay[i] > 10 ? delay[i] : 100));
    return { seconds: delays.reduce((a, b) => a + b, 0) / 1000, delays };
  }
  const bin = findFfmpeg();
  return { seconds: bin ? (await videoInfo(bin, file)).seconds : 0 };
}

// Not every ffmpeg has the same ones; the first that works is used from then on
const WAYS = [
  ['mp4', ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']],
  ['mp4', ['-c:v', 'libopenh264', '-b:v', '12M', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']],
  ['mp4', ['-c:v', 'h264_mf', '-b:v', '12M', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']],
  ['webm', ['-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-crf', '8', '-b:v', '12M', '-pix_fmt', 'yuv420p']],
];
let way = 0;
const made = new Map();      // key to promise of { file, type }

async function make(file, from, key) {
  const bin = findFfmpeg();
  if (!bin) throw Object.assign(new Error('This video needs ffmpeg to be played'), { status: 422 });
  fs.mkdirSync(DIR, { recursive: true });
  for (let k = way; k < WAYS.length; k++) {
    const [type, how] = WAYS[k], out = path.join(DIR, key + '.' + type);
    const r = await runFfmpeg(bin, ['-loglevel', 'error', '-y', '-ss', from.toFixed(3), '-i', file, '-t', String(PIECE), '-map', '0:v:0', '-an', '-sn', '-vf', 'scale=trunc(iw*sar/2)*2:trunc(ih/2)*2,setsar=1', ...how, out], 120000);
    if (r.code === 0 && fs.existsSync(out) && fs.statSync(out).size > 500) { way = k; return { file: out, type: 'video/' + type }; }
    fs.rmSync(out, { force: true });
  }
  throw Object.assign(new Error('This video can\'t be played'), { status: 422 });
}

function piece(file, from) {
  const { size, mtimeMs } = fs.statSync(file), key = crypto.createHash('md5').update([file, size, mtimeMs, from].join('|')).digest('hex');
  let job = made.get(key);
  if (job) made.delete(key);
  else { job = make(file, from, key); job.catch(() => made.delete(key)); }
  made.set(key, job);      // last used, last thrown away
  for (const [old, j] of made) {
    if (made.size <= KEEP) break;
    made.delete(old); j.then(x => fs.rm(x.file, { force: true }, () => {})).catch(() => {});
  }
  return job;
}

const FPS = 25, W = 32, H = 18, LOOK = 3, REACH = 4;      // LOOK seconds are held against each other, REACH seconds to both sides
async function small(bin, file, from, seconds) {
  const { out } = await runFfmpeg(bin, ['-loglevel', 'error', '-ss', from.toFixed(3), '-i', file, '-t', seconds.toFixed(3), '-map', '0:v:0', '-an', '-sn', '-vf', `fps=${FPS},scale=${W}:${H},format=gray`, '-f', 'rawvideo', 'pipe:1'], 30000);
  const all = [];
  for (let i = 0; i + W * H <= out.length; i += W * H) {      // brightness and contrast differ between copies, so those are taken out
    const p = Float32Array.from(out.subarray(i, i + W * H)), mean = p.reduce((a, b) => a + b, 0) / p.length, spread = Math.sqrt(p.reduce((a, b) => a + (b - mean) ** 2, 0) / p.length) || 1;
    all.push(p.map(v => (v - mean) / spread));
  }
  return all;
}

/** Seconds into a at which b starts, or null when the pictures don't tell. */
async function lineUp(a, b, guess, lengthA, lengthB) {
  const bin = findFfmpeg(), from = Math.max(0, guess), till = Math.min(lengthA, guess + lengthB), look = Math.min(LOOK, (till - from) / 2);
  if (!bin || !(look > .5)) return null;
  const reach = Math.round(REACH * FPS), sum = new Float64Array(2 * reach + 1), count = new Float64Array(2 * reach + 1);
  for (const part of [.2, .5, .8]) {
    const x = from + (till - from - look) * part, startA = Math.max(0, x - REACH);
    const [A, B] = await Promise.all([small(bin, a, startA, look + x - startA + REACH), small(bin, b, x - guess, look)]), ahead = Math.round((x - startA) * FPS);
    for (let d = -reach; d <= reach; d++) for (let i = 0; i < B.length; i += 2) {
      const p = A[i + ahead + d]; if (!p) continue; let off = 0; for (let k = 0; k < p.length; k++) off += Math.abs(p[k] - B[i][k]);
      sum[d + reach] += off / p.length; count[d + reach]++;
    }
  }
  const most = Math.max(...count), cost = [...sum].map((v, i) => (most && count[i] > most * .6 ? v / count[i] : Infinity)), known = cost.filter(Number.isFinite).sort((p, q) => p - q);
  const best = cost[reach] < known[0] * 1.1 ? reach : cost.indexOf(known[0]);      // it has to stand out: in a still scene every moment looks the same
  return known.length > 20 && known[0] < .6 * known[known.length >> 1] ? Math.round((guess + (best - reach) / FPS) * 100) / 100 : null;
}

process.on('exit', () => { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch {} });

module.exports = { facts, piece, lineUp, PIECE };
