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

/** Run ffmpeg; resolves to { out, err, code }. Never goes through a shell. */
function runFfmpeg(bin, args, timeout = 60000) {
  return new Promise(resolve => {
    const child = spawn(bin, ['-hide_banner', '-nostdin', ...args], { windowsHide: true });
    const out = [], err = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => { if (err.length < 200) err.push(d); });
    const end = code => { clearTimeout(timer); resolve({ out: Buffer.concat(out), err: Buffer.concat(err).toString(), code }); };
    child.on('error', () => end(-1));
    child.on('close', end);
  });
}

/** One picture from a video at the given second, as an encoded PNG (null when there is none). */
async function frameAt(bin, file, second, width) {
  const r = await runFfmpeg(bin, ['-loglevel', 'error', '-ss', second.toFixed(3), '-i', file, '-map', '0:v:0', '-frames:v', '1',
    '-an', '-sn', '-vf', `scale=${width}:-2`, '-threads', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1']);
  return r.out.length ? r.out : null;
}

async function videoInfo(bin, file) {
  const { err } = await runFfmpeg(bin, ['-i', file]);        // exits with "no output file"; the facts are in the text
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(err), s = /Video:.*?\b(\d{2,5})x(\d{2,5})\b/.exec(err);
  return { seconds: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, width: s ? +s[1] : 0, height: s ? +s[2] : 0 };
}

module.exports = { findFfmpeg, runFfmpeg, frameAt, videoInfo };
