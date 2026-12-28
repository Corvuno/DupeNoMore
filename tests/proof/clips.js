'use strict';
/**
 * Clip proof: cut known pieces out of real videos, in the ways people do, and count which
 * ones are found, and what is called a clip that isn't one.
 * Usage: node tests/proof/clips.js <folder of videos> <out> <number of clips>
 * One in five videos is taken away after its clips are cut, so those must find nothing.
 */
const fs = require('fs'), path = require('path'), os = require('os');
const { execFile } = require('child_process');
const { Matcher } = require('../../src/core/matcher');
const { videoInfo } = require('../../src/core/ffmpeg');
const { moment } = require('../../src/core/clips');
const { packPair } = require('../../src/core/pairs');
const G = require('../../ui/js/grouping');

const [dir, out, count] = [process.argv[2], process.argv[3], Number(process.argv[4])];
fs.mkdirSync(out, { recursive: true });
const LENGTHS = [3, 5, 10, 20, 45];
const X264 = ['-c:v', 'libx264', '-preset', 'veryfast'];
const WAYS = {
  'only cut':              ['-c', 'copy'],
  'saved smaller':         ['-vf', 'scale=320:-2', ...X264, '-crf', '30'],
  'cropped for a phone':   ['-vf', 'crop=2*trunc(ih*9/32):ih', ...X264],
  'bars around it':        ['-vf', 'scale=480:-2,pad=iw:2*trunc(iw*0.6):0:(oh-ih)/2', ...X264],
  'mirrored':              ['-vf', 'hflip', ...X264],
  'other colors':          ['-vf', 'eq=brightness=0.08:contrast=1.25:saturation=0.4', ...X264],
  'text and logo on it':   ['-vf', 'drawbox=x=0:y=ih*0.82:w=iw:h=ih*0.12:color=black@0.85:t=fill,drawbox=x=iw*0.84:y=ih*0.04:w=iw*0.12:h=ih*0.12:color=red:t=fill', ...X264],
};
const cores = os.cpus().length;
const each = (n, fn) => { let k = 0; return Promise.all(Array.from({ length: cores }, async () => { while (k < n) await fn(k++); })); };
const ff = args => new Promise(r => execFile('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args], { timeout: 300000 }, e => r(!e)));

(async () => {
  const films = fs.readdirSync(dir).filter(n => /^(film|modern)_/.test(n)).sort(), length = {};
  await each(films.length, async k => { length[films[k]] = (await videoInfo('ffmpeg', path.join(dir, films[k]))).seconds; });
  const usable = films.filter(n => length[n] >= 60), clips = [], ways = Object.keys(WAYS);
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const plan = Array.from({ length: count }, (_, k) => {
    const from = usable[Math.floor(rnd() * usable.length)], seconds = LENGTHS[k % LENGTHS.length], way = ways[Math.floor(k / LENGTHS.length) % ways.length];
    return { name: `clip_${String(k).padStart(4, '0')}${way === 'only cut' ? path.extname(from) : '.mp4'}`, from, seconds, way, start: 3 + rnd() * (length[from] - seconds - 6) };
  });
  await each(plan.length, async k => {
    const c = plan[k], to = path.join(dir, c.name);
    if (await ff(['-ss', c.start.toFixed(2), '-i', path.join(dir, c.from), '-t', String(c.seconds), '-map', '0:v:0', '-an', ...WAYS[c.way], to])) clips.push(c);
  });
  const gone = new Set(usable.filter((_, k) => k % 5 === 2));
  gone.forEach(n => fs.unlinkSync(path.join(dir, n)));
  const here = films.filter(n => !gone.has(n)), hours = here.reduce((n, f) => n + length[f], 0) / 3600;
  console.log(`${here.length} videos, ${hours.toFixed(1)} hours; ${clips.length} clips, ${clips.filter(c => gone.has(c.from)).length} of them from a video that is gone`);

  const list = [...here, ...clips.map(c => c.name)].map(n => { const p = path.join(dir, n), s = fs.statSync(p); return { path: p, size: s.size, mtime: 1, video: true }; });
  const matcher = new Matcher(), clock = Date.now, t0 = clock();
  await matcher.read(list, null, null, path.join(out, 'timelines'));
  console.log('read', Math.round((clock() - t0) / 1000));
  const t1 = clock();
  await matcher.timelines(path.join(out, 'timelines'));
  console.log('timelines', Math.round((clock() - t1) / 1000));
  const t2 = clock(), pairs = await matcher.compare(), t3 = clock();
  console.log('compared', Math.round((t3 - t2) / 1000));
  const found = await matcher.clips(), t4 = clock();
  matcher.close();

  const known = new Map(clips.map(c => [c.name, c])), base = p => path.basename(p);
  const rows = found.clips.map(r => ({ clip: base(r[0]), long: base(r[1]), score: G.clipScore(r), start: r[10], row: r.slice(2) }));
  // Two clips of the same video that overlap are rightly found in each other
  const judge = r => {
    const c = known.get(r.clip), l = known.get(r.long);
    if (!c) return 'unplanned';
    if (l) return l.from === c.from && c.start < l.start + l.seconds && l.start < c.start + c.seconds ? 'right' : 'wrong';
    return r.long !== c.from ? 'other video' : Math.abs(r.start - c.start) <= (c.way === 'only cut' ? 12 : 1) ? 'right' : 'wrong moment';
  };
  rows.forEach(r => { r.is = judge(r); });
  const lines = ['# Short clips inside longer videos', '',
    `${here.length} real videos, ${hours.toFixed(1)} hours. ${clips.length} clips were cut out of them; for ${clips.filter(c => gone.has(c.from)).length} the longer video was taken away.`, ''];
  const cut = clips.filter(c => !gone.has(c.from));
  const hit = (c, level) => rows.some(r => r.clip === c.name && r.long === c.from && r.is === 'right' && r.score >= level);
  const table = (title, key, values) => {
    lines.push(`| ${title} | clips | found, Sure (90%) | found, Slightly sure (60%) |`, '|---|---|---|---|');
    for (const v of values) { const own = cut.filter(c => c[key] === v); lines.push(`| ${v} | ${own.length} | ${own.filter(c => hit(c, 0.9)).length} | ${own.filter(c => hit(c, 0.6)).length} |`); }
    lines.push('');
  };
  table('How the clip was made', 'way', ways);
  table('Seconds', 'seconds', LENGTHS);
  const isFilm = c => c.from.startsWith('film') ? 'old films' : 'modern videos';
  cut.forEach(c => { c.kind = isFilm(c); });
  table('From', 'kind', ['old films', 'modern videos']);
  lines.push(`Called a clip but not one we cut, at 90% / 60%:`, '');
  for (const is of ['wrong', 'wrong moment', 'other video', 'unplanned']) lines.push(`- ${is}: ${rows.filter(r => r.is === is && r.score >= 0.9).length} / ${rows.filter(r => r.is === is && r.score >= 0.6).length}`);
  const min = (a, b) => ((b - a) / 60000).toFixed(1);
  lines.push('', `Minutes on ${cores} cores: reading ${min(t0, t1)}, looking over the whole length ${min(t1, t2)}, comparing whole videos ${min(t2, t3)}, finding clips ${min(t3, t4)} (${matcher.looked.length} pairs looked at).`);
  lines.push(`Pairs of videos called copies at 90%: ${pairs.pairs.filter(p => G.scoreOf(p) >= 0.9).length}.`);
  fs.writeFileSync(path.join(out, 'table.md'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));

  const top = l => Math.max(...l.places.map(p => p.weight)), spread = l => { const s = l.map(top).sort((a, b) => a - b); return [0, .05, .25, .5, .75, .95, 1].map(q => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))])).join(' '); };
  console.log('\nVOTES found', spread(matcher.looked.filter(l => l.hit !== null)), '| not found', spread(matcher.looked.filter(l => l.hit === null)));
  const place = c => matcher.looked.filter(l => base(l.clip) === c.name && base(l.long) === c.from).flatMap(l => l.places.map(p => [+p.start.toFixed(1), Math.round(p.weight)]));
  console.log('\nMISSED');
  for (const c of cut.filter(c => !hit(c, 0.6))) {
    // What the closest guess gives, moment by moment
    const tries = place(c).sort((a, b) => Math.abs(a[0] - c.start) - Math.abs(b[0] - c.start)), n = Math.min(8, Math.max(3, Math.round(c.seconds / 1.5)));
    if (tries.length) c.moments = await Promise.all(Array.from({ length: n }, async (_, k) => {
      const m = await moment('ffmpeg', path.join(dir, c.name), path.join(dir, c.from), (k + 0.5) * c.seconds / n, tries[0][0], c.seconds);
      return !m ? 'blank' : m.c ? [m.found, +m.start.toFixed(1), +m.move.toFixed(2), +m.size.toFixed(1), G.scoreOf([0, 0, ...packPair(0, 0, m.c).slice(2)])].join(' ') : 'other picture';
    }));
    console.log(JSON.stringify({ ...c, start: +c.start.toFixed(1), length: Math.round(length[c.from]), tried: place(c), got: rows.filter(r => r.clip === c.name && r.long === c.from).map(r => [r.is, r.score, r.start, ...r.row]) }));
  }
  console.log('\nNOT PLANNED');
  for (const r of rows.filter(r => r.is !== 'right' && r.score >= 0.6)) console.log(JSON.stringify({ ...r, cut: known.get(r.clip) && [known.get(r.clip).from, +known.get(r.clip).start.toFixed(1), known.get(r.clip).seconds, known.get(r.clip).way], length: Math.round(length[r.clip] || 0) }));
  // One picture of each doubtful find: the clip above the longer video at the same moment
  const doubt = rows.filter(r => r.is !== 'right' && r.score >= 0.6).slice(0, 24);
  let n = 0;
  for (const r of doubt) {
    const s = r.row[9], half = s / 2;
    if (await ff(['-ss', half.toFixed(2), '-i', path.join(dir, r.clip), '-ss', (r.start + half).toFixed(2), '-i', path.join(dir, r.long), '-filter_complex',
      '[0]scale=240:180,setsar=1[a];[1]scale=240:180,setsar=1[b];[a][b]vstack', '-frames:v', '1', path.join(out, `d${String(n).padStart(2, '0')}.png`)])) n++;
  }
  if (n) await ff(['-framerate', '1', '-i', path.join(out, 'd%02d.png'), '-vf', `tile=8x${Math.ceil(n / 8)}`, '-frames:v', '1', '-q:v', '6', path.join(out, 'doubtful.jpg')]);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
