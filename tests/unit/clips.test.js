'use strict';
/** Clips: how they are grouped, what clean-up may do with them, and finding them in a real file. */
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const { execFileSync } = require('child_process');
const G = require('../../ui/js/grouping');
const A = require('../../ui/js/autoselect');
const { pair } = require('../helpers/pairs');
const { findFfmpeg } = require('../../src/core/ffmpeg');

const FILM = 0, FILM2 = 1, CLIP = 2, CLIP2 = 3, OTHER = 4;
const files = [['/film', 3600], ['/film2', 3500], ['/clip', 20], ['/clip2', 20], ['/other', 900]].map(([p, seconds]) => ({ path: p, md5: p, seconds }));
const clip = (a, b, level, start, seconds = 20) => [...pair(a, b, level), start, seconds];
const result = (clips, pairs = [], same = []) => ({ files: files.map(f => ({ ...f })), same, pairs, clips });
const show = groups => groups.map(g => [g.confidenceLabel, g.source, ...g.matches.map(m => m.path)].join(' '));

test('a longer video and its clips are a group of their own, in the order of the video', () => {
  const [g, ...rest] = G.groupsAt(result([clip(CLIP, FILM, 0.95, 750), clip(CLIP2, FILM, 0.92, 30)]), 0.9);
  expect(rest).toEqual([]);
  expect(show([g])).toEqual(['clip /film /clip2 /clip']);
  expect(g.matches[1].clip).toEqual({ start: 750, seconds: 20, of: '/film' });
  expect(g.matches.every(m => !m.md5_match)).toBe(true);
});

test('clips follow the slider', () => {
  const r = result([clip(CLIP, FILM, 0.95, 750), clip(CLIP2, FILM, 0.7, 30)]);
  expect(show(G.groupsAt(r, 0.9))).toEqual(['clip /film /clip']);
  expect(show(G.groupsAt(r, 0.6))).toEqual(['clip /film /clip2 /clip']);
  expect(G.groupsAt(r, 1)).toEqual([]);
});

test('a clip never joins the copies of its longer video; both groups mention the other', () => {
  const r = result([clip(CLIP, FILM, 0.95, 750)], [pair(FILM, FILM2, 0.95), pair(CLIP, CLIP2, 0.95)]);
  const groups = G.groupsAt(r, 0.9), by = s => groups.find(g => g.source === s);
  expect(show(groups).sort()).toEqual(['probable /clip /clip2', 'probable /film /film2']);
  expect(by('/film').clips).toEqual([{ path: '/clip', of: '/film', longer: false, start: 750, seconds: 20, group: '/clip', files: ['/film'] }]);
  expect(by('/clip').clips).toEqual([{ path: '/film', of: '/clip', longer: true, start: 750, seconds: 20, group: '/film', files: ['/clip'] }]);
});

test('two copies of the longer video: every clip once, with a card of its own', () => {
  const r = result([clip(CLIP, FILM, 0.95, 750), clip(CLIP, FILM2, 0.93, 750), clip(CLIP2, FILM, 0.95, 30), clip(CLIP2, FILM2, 0.95, 30)], [pair(FILM, FILM2, 0.95)]);
  const groups = G.groupsAt(r, 0.9);
  expect(show(groups)).toEqual(['probable /film /film2', 'clip /clip2 /clip']);
  expect(groups[0].clips.map(c => [c.path, c.group])).toEqual([['/clip2', '/clip2'], ['/clip', '/clip2']]);
  expect(groups[1].source_info.clip).toEqual({ start: 30, seconds: 20, of: '/film' });
  expect(groups[1].clips.map(c => c.path)).toEqual(['/film']);
  expect(G.countAt(r, 0.9)).toEqual({ groups: 2, files: 4 });
});

test('no file is ever in two groups, and the quick count is right', () => {
  const r = result([clip(CLIP, FILM, 0.95, 750), clip(CLIP, OTHER, 0.95, 5), clip(OTHER, FILM, 0.95, 700, 900), clip(CLIP2, OTHER, 0.95, 50), clip(CLIP2, FILM2, 0.93, 9)]);
  const groups = G.groupsAt(r, 0.9), all = groups.flatMap(g => [g.source, ...g.matches.map(m => m.path)]);
  expect(new Set(all).size).toBe(all.length);
  expect(G.countAt(r, 0.9)).toEqual({ groups: groups.length, files: all.length });
});

test('byte-for-byte copies of a clip are a group that mentions the longer video', () => {
  const r = result([clip(CLIP, FILM, 0.95, 750)], [], [[CLIP, CLIP2]]);
  const groups = G.groupsAt(r, 0.9);
  expect(show(groups)).toEqual(['certain /clip /clip2']);
  expect(groups[0].clips[0]).toMatchObject({ path: '/film', longer: true, group: null });
});

test('the same movement makes a clip sure, even with text over it', () => {
  const r = result([[...clip(CLIP, FILM, 0.62, 750), 93]]);
  expect(show(G.groupsAt(r, 0.9))).toEqual(['clip /film /clip']);
  expect(G.groupsAt(r, 0.95)).toEqual([]);
});

test('taking the longer video out of the result takes its clips out of sight', () => {
  const r = result([clip(CLIP, FILM, 0.95, 750)]);
  r.files[FILM].out = true;
  expect(G.groupsAt(r, 0.9)).toEqual([]);
});

describe('Auto-select best', () => {
  const filesOf = g => [{ path: g.source, ...g.source_info }, ...g.matches];
  const removed = (r, now = {}, pick = () => true, level = 0.9) => {
    const groups = G.groupsAt(r, level), out = A.marks(groups.filter(pick), groups, now, filesOf);
    return Object.keys(out).filter(p => out[p] === 'remove').sort();
  };
  test('keeps the longer video and marks its clips', () => {
    expect(removed(result([clip(CLIP, FILM, 0.95, 750), clip(CLIP2, FILM, 0.95, 30)]))).toEqual(['/clip', '/clip2']);
  });
  test('marks every copy of a clip, also the byte-for-byte ones', () => {
    expect(removed(result([clip(CLIP, FILM, 0.95, 750)], [], [[CLIP, CLIP2]]))).toEqual(['/clip', '/clip2']);
    expect(removed(result([clip(CLIP, FILM, 0.95, 750), clip(CLIP2, FILM, 0.95, 750)], [pair(CLIP, CLIP2, 0.95)]))).toEqual(['/clip', '/clip2']);
  });
  test('a file alike to a clip but not found in the longer video stays', () => {
    expect(removed(result([clip(CLIP, FILM, 0.95, 750)], [pair(CLIP, CLIP2, 0.95)]))).toEqual(['/clip']);
  });
  test('one copy of the longer video stays, and the clips go', () => {
    const r = result([clip(CLIP, FILM, 0.95, 750), clip(CLIP, FILM2, 0.95, 750)], [pair(FILM, FILM2, 0.95)]);
    r.files[FILM2].width = r.files[FILM2].height = 1000;
    expect(removed(r)).toEqual(['/clip', '/film']);
  });
  test('a clip of a clip goes when the longest one stays', () => {
    expect(removed(result([clip(OTHER, FILM, 0.95, 700, 900), clip(CLIP, OTHER, 0.95, 5)]))).toEqual(['/clip', '/other']);
  });
  test('clips stay when every copy of their longer video is marked for removal', () => {
    const r = result([clip(CLIP, FILM, 0.95, 750)], [pair(FILM, FILM2, 0.95)]);
    const onlyClips = g => g.confidenceLabel === 'clip';
    expect(removed(r, { '/film': 'remove', '/film2': 'remove' }, onlyClips)).toEqual([]);
    expect(removed(r, { '/film': 'remove' }, onlyClips)).toEqual(['/clip']);
  });
});

test('the log goes on by itself when a step takes long, and not when it already speaks', () => {
  const manager = require('../../src/core/scanManager'), lines = s => s.log.map(l => l.message);
  const at = (ts, progress) => ({ id: 'x'.repeat(8), status: 'running', log: [{ ts, message: 'before' }], progress });
  const late = at(Date.now() - 31000, { phase: 'compare', current: 5134, total: 7349, part: 'clips', left: 21 * 60000 });
  manager._logProgress(late); manager._logProgress(late);
  expect(lines(late)).toEqual(['before', 'Clips: 5134/7349 (69%), about 21m 0s left']);
  const soon = at(Date.now() - 5000, { phase: 'compare', current: 1, total: 2 });
  manager._logProgress(soon);
  expect(lines(soon)).toEqual(['before']);
});

test('the likeliest longer video is always looked at, others only when much points to them', () => {
  const { worthChecking } = require('../../src/core/clips');
  const g = (video, weight) => ({ video, start: 0, weight });
  expect(worthChecking([g(4, 169), g(7, 160), g(4, 61)])).toEqual([g(4, 169), g(4, 61)]);
  expect(worthChecking([g(4, 9000), g(7, 812), g(9, 299)])).toEqual([g(4, 9000), g(7, 812)]);
  expect(worthChecking([])).toEqual([]);
});

// Needs ffmpeg, like the feature. The large test on real videos is tests/proof/clips.js.
/** Two films of six drawings with a moving camera, and a smaller, mirrored part of the first from second 7 on. */
function films(dir) {
  const at = n => path.join(dir, n), ff = (...args) => execFileSync(findFfmpeg(), ['-nostdin', '-loglevel', 'error', ...args]);
  const art = path.join(__dirname, '../fixtures/genneration/images'), shots = fs.readdirSync(art).sort();
  const film = (name, from) => {
    const own = shots.slice(from, from + 6);
    ff(...own.flatMap(n => ['-i', path.join(art, n)]), '-filter_complex',
      own.map((_, k) => `[${k}]scale=640:-2,crop=640:360,setsar=1,zoompan=z='1+0.004*on':x='on*${2 + k % 3}':y=on:d=60:s=320x180:fps=15,setsar=1[s${k}]`).join(';') + ';' + own.map((_, k) => `[s${k}]`).join('') + `concat=n=${own.length}`, at(name));
  };
  film('film.mp4', 0); film('other.mp4', shots.length - 6);
  ff('-ss', '7', '-i', at('film.mp4'), '-t', '6', '-vf', 'hflip,scale=240:-2', at('part.mp4'));
}

(findFfmpeg() ? test : test.skip)('finds a clip that was made smaller and mirrored, and not one from another film', async () => {
  const { Matcher } = require('../../src/core/matcher');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-film-')), at = n => path.join(dir, n);
  let matcher;
  try {
    films(dir);
    const list = ['film.mp4', 'other.mp4', 'part.mp4'].map(n => ({ path: at(n), size: 1, mtime: 1, video: true }));
    matcher = new Matcher();
    await matcher.read(list, null);
    await matcher.timelines(at('timelines'));
    const { pairs } = await matcher.compare(), found = await matcher.clips();
    expect(found.clips.map(c => c.slice(0, 2))).toEqual([[at('part.mp4'), at('film.mp4')]]);
    const [c] = found.clips;
    expect(Math.abs(c[10] - 7)).toBeLessThanOrEqual(0.3);
    expect(c[9]).toBe(1);                       // mirrored
    expect(G.scoreOf(c)).toBeGreaterThanOrEqual(0.9);
    expect(pairs.filter(p => p.includes(at('part.mp4')))).toEqual([]);
  } finally { matcher?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}, 120000);

(findFfmpeg() ? test : test.skip)('a scan stopped between its clips goes on without checking them again, and its bar never goes back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-clipscan-')), at = path.join(dir, 'films');
  fs.mkdirSync(at);
  const fresh = () => {
    jest.resetModules();
    jest.doMock('../../src/core/config', () => ({ ...jest.requireActual('../../src/core/config'), getScansDir: () => path.join(dir, 'scans'), getDataDir: () => dir }));
    return require('../../src/core/scanManager');
  };
  /** Run until done, or until stopAt(progress); every step of the bar on the way. */
  const run = (m, start, stopAt) => new Promise((resolve, reject) => {
    const bar = [], seen = ({ id, state: s }) => {
      if (s.phase === 'compare' && s.status === 'running') bar.push({ ...s.progress });
      const hit = stopAt?.(s.progress);
      if (!hit && !['done', 'error'].includes(s.status)) return;
      m.off('scan:any', seen);
      if (hit) m.abort(id);
      resolve({ id, s, bar });
    };
    m.on('scan:any', seen);
    start().catch(reject);
  });
  try {
    films(at);
    const config = { folders: [{ path: at, active: true, recursive: true }], filters: { minSizeKB: 0, extensions: [], includeVideos: true }, settings: {}, scan: { scanType: 'images' } };
    let m = fresh();
    const first = await run(m, () => m.start(config), p => p.part === 'clips' && p.current === 1);
    const { total } = first.bar.at(-1);
    expect(total).toBe(2);
    require('../../src/core/hashCache').close();

    m = fresh();
    m.restore();
    const { s, bar } = await run(m, () => m.start(config, first.id));
    expect(s.error).toBeNull();
    expect(s.log.map(l => l.message)).toContain('2 places where a clip may come from, 1 of them already checked');
    const parts = bar.filter(p => p.part === 'clips'), percents = bar.map(p => p.percent);
    expect([parts[0].current, parts.at(-1).current]).toEqual([0, total]);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'scans', path.basename(s.resultFile)), 'utf8')).clips).toHaveLength(1);
    require('../../src/core/hashCache').close();
  } finally { jest.dontMock('../../src/core/config'); jest.resetModules(); fs.rmSync(dir, { recursive: true, force: true }); }
}, 120000);

(findFfmpeg() ? test : test.skip)('going through a video once gives the very pictures that jumping to them gives', async () => {
  const real = jest.requireActual('../../src/core/ffmpeg'), { frameAt } = real;
  let lookThrough, jumps = 0;
  jest.isolateModules(() => {
    jest.doMock('../../src/core/ffmpeg', () => ({ ...real, frameAt: (...a) => { jumps++; return frameAt(...a); } }));
    ({ lookThrough } = require('../../src/core/clips'));
  });
  jest.dontMock('../../src/core/ffmpeg');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-once-')), bin = findFfmpeg();
  const make = (name, seconds, gap) => { const f = path.join(dir, name); execFileSync(bin, ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:rate=30', '-t', String(seconds), '-g', String(gap), '-pix_fmt', 'yuv420p', f]); return f; };
  try {
    for (const [name, seconds, gap] of [['few keys.mp4', 11, 250], ['many keys.mkv', 7, 30], ['long, few keys.mp4', 70, 250], ['long, many keys.mp4', 70, 30], ['flash.mp4', 0.5, 30]]) {
      jumps = 0;
      const file = make(name, seconds, gap), { shots, timeline, width } = await lookThrough(bin, file, 12), length = timeline[1] / 1000;
      expect([name, width, length]).toEqual([name, 320, expect.closeTo(seconds, 0)]);
      if (seconds > 1) expect([name, jumps]).toEqual([name, name === 'long, many keys.mp4' ? 12 : 0]);
      for (let k = 0; k < 12; k++) {
        const jumped = await frameAt(bin, file, length * (k + 0.5) / 12, 320);      // none after the last picture
        expect([name, k, shots[k] ? shots[k].equals(jumped) : jumped]).toEqual([name, k, jumped ? true : null]);
      }
      // A picture every 2 seconds, and 2 a second close by
      if (seconds > 1) { expect(timeline[2]).toBeGreaterThanOrEqual(Math.floor(seconds / 3)); expect(timeline[3]).toBe(Math.min(120, seconds * 2)); }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}, 120000);
