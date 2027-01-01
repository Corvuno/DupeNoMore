/* What the compare view plays from: lengths, pieces a browser can show, and two copies that start at different moments */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { findFfmpeg, runFfmpeg, videoInfo } = require('../../src/core/ffmpeg');
const { facts, piece, lineUp, PIECE } = require('../../src/core/playing');

const bin = findFfmpeg(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-play-')), at = n => path.join(dir, n);
const needs = bin ? test : test.skip;
const make = (out, ...args) => runFfmpeg(bin, ['-y', '-loglevel', 'error', ...args, at(out)]).then(r => { if (r.code) throw new Error(r.err); });
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

needs('a GIF tells how long each of its pictures stays, one that does not move is no film', async () => {
  await make('moves.gif', '-f', 'lavfi', '-i', 'testsrc=s=40x40:r=5:d=0.6');
  await sharp({ create: { width: 20, height: 20, channels: 3, background: 'red' } }).gif().toFile(at('still.gif'));
  expect(await facts(at('moves.gif'))).toEqual({ seconds: .6, delays: [200, 200, 200] });
  expect(await facts(at('still.gif'))).toEqual({ seconds: 0 });
});

describe('videos', () => {
  const ball = "[0][1]overlay=x='20+t*18':y='80-70*abs(sin(t*1.7))'", ground = ['-f', 'lavfi', '-i', 'color=gray:s=320x180:r=25:d=14', '-f', 'lavfi', '-i', 'color=white:s=60x60:r=25:d=14', '-filter_complex', ball, '-c:v', 'mpeg4', '-q:v', '3'];
  beforeAll(async () => {
    if (!bin) return;
    await make('long.avi', ...ground);
    await make('later.avi', '-ss', '1.6', '-i', at('long.avi'), '-vf', 'scale=160:-2,eq=brightness=0.1', '-c:v', 'mpeg4', '-q:v', '12');
    await make('still.avi', '-f', 'lavfi', '-i', 'color=gray:s=320x180:r=25:d=10', '-c:v', 'mpeg4');
  }, 60000);

  needs('the start is found to the picture, whichever comes first and however it was guessed', async () => {
    expect(Math.abs(await lineUp(at('long.avi'), at('later.avi'), 2, 14, 12.4) - 1.6)).toBeLessThanOrEqual(.041);
    expect(Math.abs(await lineUp(at('later.avi'), at('long.avi'), 0, 12.4, 14) + 1.6)).toBeLessThanOrEqual(.041);
  }, 60000);
  needs('where nothing moves it does not guess', async () => { expect(await lineUp(at('still.avi'), at('still.avi'), 0, 10, 10)).toBeNull(); }, 60000);
  needs('a piece holds what comes after its start, and is made once', async () => {
    const [a, b] = await Promise.all([piece(at('long.avi'), 10), piece(at('long.avi'), 10)]), { seconds } = await videoInfo(bin, a.file);
    expect(a).toBe(b); expect(seconds).toBeGreaterThan(3.8); expect(seconds).toBeLessThan(4.3); expect(PIECE).toBe(30);
  }, 60000);
});
