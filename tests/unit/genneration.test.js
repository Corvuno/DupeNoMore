'use strict';
/**
 * Accuracy of the matching on real pictures: the "Genneration" set (AI-generated
 * drawings supplied by the project owner) and copies made of them here.
 *
 * truth.exact — the same picture saved again (other file size or compression).
 * truth.near  — the same drawing with small visible differences.
 * Everything else is a different picture, even when it is another drawing of the
 * same pose. images/ holds a 31-file subset, enough to run the real thing on.
 */
const path  = require('path');
const fs    = require('fs');
const os    = require('os');
const sharp = require('sharp');
const { Matcher } = require('../../src/core/matcher');
const { packResult } = require('../../src/core/results');
const Grouping = require('../../ui/js/grouping');

const FIX  = path.join(__dirname, '../fixtures/genneration');
const DATA = JSON.parse(fs.readFileSync(path.join(FIX, 'hashes.json'), 'utf8'));
const file = n => path.join(FIX, 'images', n);

async function match(paths) {
  const files = paths.map(p => ({ path: p, mtime: 1, size: fs.statSync(p).size }));
  const m = new Matcher();
  try {
    await m.read(files, null, (f, facts) => Object.assign(f, facts));
    return packResult(files, await m.compare());
  } finally { m.close(); }
}
const groupsAt = (result, level) => Grouping.groupsAt(result, level).map(g => [g.source, ...g.matches.map(m => m.path)]);

describe('the drawings as they are', () => {
  const names = DATA.imagesInRepo, inSet = new Set(names);
  const exact = DATA.truth.exact.filter(c => c.every(n => inSet.has(n)));
  let result;
  beforeAll(async () => { result = await match(names.map(file)); }, 60000);

  test.each([0.95, Grouping.DEFAULT, 0.75, 0.6])('at %s every re-saved copy is with its original', level => {
    const groups = groupsAt(result, level);
    expect(exact.length).toBeGreaterThan(5);
    for (const c of exact) expect(groups.some(g => c.every(n => g.includes(file(n))))).toBe(true);
  });

  test('at 97% nothing but the same picture is grouped', () => {
    const unit = new Map();
    [...DATA.truth.exact, ...DATA.truth.near].forEach((c, k) => c.forEach(n => unit.set(n, k)));
    const mixed = groupsAt(result, 0.97).filter(g => new Set(g.map(p => unit.get(path.basename(p)) ?? p)).size > 1);
    expect(mixed).toEqual([]);
  });

  test('everyone in a group is like everyone else in it, at any level', () => {
    const score = new Map(result.pairs.map(p => [p[0] + ' ' + p[1], Grouping.scoreOf(p)]));
    for (const level of [0.95, 0.9, 0.75, 0.6]) {
      const { groups } = Grouping.gather(result, level);
      for (const g of groups) for (const i of g) for (const j of g) {
        if (i >= j || result.files[i].md5 === result.files[j].md5) continue;
        expect(score.get(i + ' ' + j) ?? score.get(j + ' ' + i) ?? 0).toBeGreaterThanOrEqual(level - Grouping.SLACK - 1e-9);
      }
    }
  });
});

describe('every kind of copy, with no setting for any of them', () => {
  const EDITS = {
    'half size':        s => s.resize({ width: 512 }),
    'heavily compressed': s => s.jpeg({ quality: 15 }),
    'mirrored':         s => s.flop(),
    'turned a quarter': s => s.rotate(90),
    'upside down':      s => s.rotate(180),
    'turned a little':  s => s.rotate(7, { background: '#fff' }),
    'grey':             s => s.greyscale(),
    'other colours':    s => s.modulate({ hue: 120, saturation: 1.5 }),
    'darker':           s => s.linear(0.6, 0),
    'with a border':    s => s.extend({ top: 80, bottom: 80, left: 80, right: 80, background: '#222' }),
    'cropped':          (s, m) => s.extract({ left: Math.round(m.width * .15), top: Math.round(m.height * .1), width: Math.round(m.width * .75), height: Math.round(m.height * .75) }),
    'cropped and mirrored': (s, m) => s.extract({ left: 0, top: Math.round(m.height * .2), width: m.width, height: Math.round(m.height * .75) }).flop(),
    'windows bitmap':   null,
  };
  let dir, result, originals;

  // A 24-bit bitmap, which sharp can neither write nor read
  async function bitmap(from, to) {
    const { data, info } = await sharp(from).resize({ width: 600 }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    const { width: w, height: h } = info, row = Math.ceil(w * 3 / 4) * 4, out = Buffer.alloc(54 + row * h);
    out.write('BM'); out.writeUInt32LE(out.length, 2); out.writeUInt32LE(54, 10); out.writeUInt32LE(40, 14);
    out.writeInt32LE(w, 18); out.writeInt32LE(h, 22); out.writeUInt16LE(1, 26); out.writeUInt16LE(24, 28);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++)
      out[54 + (h - 1 - y) * row + x * 3 + 2 - c] = data[(y * w + x) * 3 + c];
    fs.writeFileSync(to, out);
  }

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-edits-'));
    // One picture of each kind, so any mix-up between them is a mistake
    const seen = new Set(DATA.truth.exact.concat(DATA.truth.near).flatMap(c => c.slice(1)));
    originals = DATA.imagesInRepo.filter(n => !seen.has(n)).filter((n, i) => i % 4 === 0).slice(0, 4);
    const all = [];
    for (const [k, n] of originals.entries()) {
      const own = path.join(dir, `${k}-original.jpg`);
      fs.copyFileSync(file(n), own); all.push(own);
      const meta = await sharp(own).metadata();
      await Promise.all(Object.entries(EDITS).map(async ([name, edit]) => {
        const to = path.join(dir, `${k}-${name}.${edit ? 'jpg' : 'bmp'}`);
        if (edit) await edit(sharp(own), meta).toFile(to); else await bitmap(own, to);
        all.push(to);
      }));
    }
    result = await match(all.sort());
  }, 120000);
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Thirteen edits of one picture don't all resemble each other, so an edit may stand outside
  // the group. Then it has to be pointed out there: never missed without a word.
  test.each(Object.keys(EDITS))('%s', name => {
    const groups = Grouping.groupsAt(result, 0.85);
    originals.forEach((_, k) => {
      const g = groups.find(x => [x.source, ...x.matches.map(m => m.path)].includes(path.join(dir, `${k}-original.jpg`)));
      const shown = [g.source, ...g.matches.map(m => m.path), ...g.alsoLike.map(x => x.path)].map(p => path.parse(p).name);
      expect(shown).toContain(`${k}-${name}`);
    });
  });
});
