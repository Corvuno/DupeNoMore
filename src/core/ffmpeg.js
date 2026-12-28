'use strict';
/** ffmpeg is optional: with it, videos and a few rarer picture formats can be looked at. */
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { APP_DIR } = require('./config');

const PLACES = [
  path.join(APP_DIR, 'ffmpeg.exe'),
  path.join(APP_DIR, 'bin', 'ffmpeg.exe'),
  'ffmpeg',
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\Program Files (x86)\\ffmpeg\\bin\\ffmpeg.exe',
];

let found = null, lookedAt = 0;
function findFfmpeg() {
  // Not finding it is remembered for a minute only, so installing it needs no restart
  if (found || Date.now() - lookedAt < 60000) return found;
  lookedAt = Date.now();
  found = PLACES.find(p => spawnSync(p, ['-version'], { stdio: 'ignore', timeout: 5000, windowsHide: true }).status === 0) || null;
  return found;
}

// The computer had no memory left for it: worth another try when less is going on
const NO_ROOM = /Cannot allocate memory/, noRoom = why => Object.assign(new Error('there was not enough memory to open it' + (why ? ` (${why})` : '')), { code: 'NO_ROOM' });

/** Run ffmpeg; resolves to { out, err, code }. Never goes through a shell. */
function runFfmpeg(bin, args, timeout = 60000) {
  return new Promise(resolve => {
    let child;
    try { child = spawn(bin, ['-hide_banner', '-nostdin', ...args], { windowsHide: true }); }
    catch (e) { return resolve({ out: Buffer.alloc(0), err: e.message, code: -1 }); }      // on Windows when memory is short
    const out = [], err = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => { if (err.length < 200) err.push(d); });
    const end = code => { clearTimeout(timer); resolve({ out: Buffer.concat(out), err: Buffer.concat(err).toString(), code }); };
    child.on('error', () => end(-1));
    child.on('close', end);
  });
}

/** One picture from a video at the given second, as an encoded PNG (null when there is none). threads: 0 for as many as it likes. */
async function frameAt(bin, file, second, width, threads = 0) {
  const r = await runFfmpeg(bin, ['-loglevel', 'error', '-threads', String(threads), '-ss', second.toFixed(3), '-i', file, '-map', '0:v:0', '-frames:v', '1',
    '-an', '-sn', '-vf', `scale=${width}:-2`, '-threads', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1']);
  if (!r.out.length && (r.code === -1 || NO_ROOM.test(r.err))) throw noRoom();
  return r.out.length ? r.out : null;
}

async function videoInfo(bin, file) {
  const { err, code } = await runFfmpeg(bin, ['-i', file]);  // exits with "no output file"; the facts are in the text
  if (code === -1 || NO_ROOM.test(err)) throw noRoom();
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(err), s = /Video:.*?\b(\d{2,5})x(\d{2,5})\b/.exec(err);
  return { seconds: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, width: s ? +s[1] : 0, height: s ? +s[2] : 0 };
}

module.exports = { NO_ROOM, noRoom, findFfmpeg, runFfmpeg, frameAt, videoInfo };
