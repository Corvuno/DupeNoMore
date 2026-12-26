'use strict';
/**
 * How often Auto-select best keeps the best version, against keeping the most pixels.
 * node quality.js <folder made by versions.py>
 *
 * "as good" is within 1.5 dB of the closest to the original there is, "much worse" is over
 * 5 dB off; above 45 dB nobody can see a difference any more.
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { measurePicture } = require('../../src/core/quality');
const AutoSelect = require('../../ui/js/autoselect');

let seed = 11;
const rnd = n => (seed = (seed * 16807) % 2147483647) % n;
const some = (list, n) => { const a = [...list], out = []; while (out.length < n) out.push(a.splice(rnd(a.length), 1)[0]); return out; };

// How much of the original each cut version shows (versions.py); in the app the saved pairs tell this
const SHOWS = { crop10: 81, crop30: 49 };

(async () => {
  const dir = process.argv[2], sets = new Map();
  let spent = 0, pixels = 0, count = 0;
  for (const line of fs.readFileSync(path.join(dir, 'truth.csv'), 'utf8').trim().split('\n')) {
    const [name, db] = line.split(','), buf = fs.readFileSync(path.join(dir, name)), start = performance.now();
    let raw;
    const quality = await measurePicture(sharp(buf), buf.length, undefined, found => { raw = found; });
    spent += performance.now() - start;
    const { width, height } = await sharp(buf).metadata(), [picture, kind] = name.split('~');
    pixels += width * height; count++;
    console.log('Q ' + [name, db, width, height, buf.length, 0, raw.box.join(' '), raw.bands.join(' '), raw.blocks, raw.rough.join(' '), raw.dropped, quality.colour].join(','));
    if (!sets.has(picture)) sets.set(picture, []);
    const what = kind.split('.')[0], own = Math.round(100 * quality.filled);
    sets.get(picture).push({ path: name, kind: what, overlap: [own, SHOWS[what] || 100], db: db === '' ? null : Math.min(45, Number(db)), width, height, size: buf.length, quality });
  }
  console.log(`${sets.size} pictures, ${count} versions, ${(spent / count).toFixed(0)} ms each to read and measure, ${(pixels / count / 1e6).toFixed(1)} MP on average`);
  const ways = { 'most pixels': files => AutoSelect.best(files.map(f => ({ ...f, quality: null }))), 'measured': files => AutoSelect.best(files) };
  for (const [way, choose] of Object.entries(ways)) {
    for (const [what, make] of [['two copies', l => some(l, 2)], ['four copies', l => some(l, 4)], ['all versions', l => l]]) {
      let good = 0, bad = 0, n = 0;
      for (const all of sets.values()) for (let k = 0; k < 30; k++) {
        const files = make(all.filter(f => f.db !== null)), less = Math.max(...files.map(f => f.db)) - files.find(f => f.path === choose(files).path).db;
        n++; good += less < 1.5; bad += less > 5;
      }
      console.log(`T ${way}, ${what}: as good as the best ${(100 * good / n).toFixed(1)}%, much worse ${(100 * bad / n).toFixed(1)}%`);
    }
    const kinds = new Map();
    for (const all of sets.values()) { const own = all.find(f => f.kind === 'orig'); for (const f of all) if (f !== own) {
      const k = kinds.get(f.kind) || [0, 0]; k[1]++; k[0] += choose([f, own]).path === own.path; kinds.set(f.kind, k); } }
    console.log(`T ${way}, the original kept over: ` + [...kinds].map(([k, [a, b]]) => `${k} ${Math.round(100 * a / b)}%`).join(', '));
  }
})();
