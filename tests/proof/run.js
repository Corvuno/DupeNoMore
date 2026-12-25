'use strict';
/**
 * Measures the finding on a folder made by fetch.py and copies.js.
 *
 * node run.js <folder> <out> [folder with the old hasher.js and comparator.js]
 * Writes pairs.json (every compared pair, to try out rules without a new run),
 * doubtful.jpg (the surest pairs of pictures that should differ) and prints a table.
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { SAVED, EDITED } = require('./copies');
const { score, show } = require('./score');
const { Matcher } = require('../../src/core/matcher');
const Grouping = require('../../ui/js/grouping');

const truthOf = name => path.parse(name).name.split('~')[0];

async function main([dir, out, old]) {
  fs.mkdirSync(out, { recursive: true });
  // Mixed, so that a smaller set is a fair sample; copies stay with their picture
  const mix = s => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 1000003; return h; };
  const names = fs.readdirSync(dir).map(n => [mix(truthOf(n)), n]).sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1)).map(x => x[1]);
  const files = names.map((n, i) => { const p = path.join(dir, n), s = fs.statSync(p); return { path: p, name: n, truth: truthOf(n), mtime: 0, size: s.size, folderIndex: 0, i }; });
  const table = [];

  for (const size of [1000, 5000, files.length]) {
    const some = files.slice(0, size), at = new Map(some.map(f => [f.path, f.i]));
    const m = new Matcher(), start = Date.now(), facts = [];
    await m.read(some, null, (f, x) => { facts[f.i] = x; });
    const read = Date.now() - start;
    const r = await m.compare();
    m.close();
    const saved = { files: some.map((f, i) => ({ path: f.name, md5: facts[i].md5, width: facts[i].width, height: facts[i].height })),
      same: r.same.map(p => p.map(x => at.get(x))), pairs: r.pairs.map(([a, b, ...x]) => [at.get(a), at.get(b), ...x]) };
    const groups = Grouping.groupsAt(saved).map(g => [g.index, ...g.matches.map(x => x.index)]);
    table.push({ version: 'new', pictures: size, seconds: Math.round((Date.now() - start) / 1000), reading: Math.round(read / 1000), ...score(groups, some) });
    if (size === files.length) {
      fs.writeFileSync(path.join(out, 'pairs.json'), JSON.stringify(saved));
      await doubtful(saved, some, path.join(out, 'doubtful.jpg'));
    }
  }

  if (old) {
    const { computeHashes } = require(path.join(old, 'hasher.js')), { buildGroups } = require(path.join(old, 'comparator.js'));
    const base = { algorithms: { dhash: true, phash: true, ahash: true }, compareSize: 16 }, hashed = [];
    const todo = [...files];
    await Promise.all(Array.from({ length: 8 }, async () => { for (let f; (f = todo.pop());) hashed[f.i] = { ...f, ...await computeHashes(f.path, base) }; }));
    const presets = {
      default:  { algorithms: { dhash: true, phash: true }, thresholds: { dhash: 8, phash: 12 }, ensureMin: 2 },
      balanced: { algorithms: { dhash: true, phash: true }, thresholds: { dhash: 10, phash: 12 }, ensureMin: 1 },
      loose:    { algorithms: { dhash: true, phash: true, ahash: true }, thresholds: { dhash: 12, phash: 16, ahash: 12 }, ensureMin: 1 },
    };
    const index = new Map(files.map(f => [f.path, f.i]));
    for (const [name, scan] of Object.entries(presets)) for (const size of [1000, 5000, files.length]) {
      const found = await buildGroups(hashed.slice(0, size), scan);
      table.push({ version: 'old ' + name, pictures: size, ...score(found.map(g => [g.source, ...g.matches.map(m => m.path)].map(p => index.get(p))), files.slice(0, size)) });
    }
  }
  const text = show(table, SAVED, EDITED);
  fs.writeFileSync(path.join(out, 'table.md'), text);
  console.log(text);
}

/** The pairs that look most alike though the names say they differ: real copies in the public set, or mistakes. */
async function doubtful(saved, files, to) {
  const s = Grouping.tidy(), seen = new Set(), rows = [];
  const worst = saved.pairs.filter(p => files[p[0]].truth !== files[p[1]].truth).map(p => [Grouping.margin(p, s), p]).sort((a, b) => b[0] - a[0]);
  for (const [, p] of worst) {
    const key = [files[p[0]].truth, files[p[1]].truth].sort().join();
    if (seen.has(key)) continue;
    seen.add(key); rows.push(p);
    if (rows.length === 96) break;
  }
  const S = 110, across = 12, tiles = [];
  for (const [k, p] of rows.entries()) for (const side of [0, 1]) {
    const input = await sharp(files[p[side]].path).resize(S, S, { fit: 'contain', background: '#000' }).flatten().toBuffer();
    tiles.push({ input, left: (k % across) * (S * 2 + 8) + side * S, top: Math.floor(k / across) * (S + 8) });
  }
  if (tiles.length) await sharp({ create: { width: across * (S * 2 + 8), height: Math.ceil(rows.length / across) * (S + 8), channels: 3, background: '#f0f' } }).composite(tiles).jpeg({ quality: 80 }).toFile(to);
}

main(process.argv.slice(2)).catch(e => { console.error(e); process.exit(1); });
