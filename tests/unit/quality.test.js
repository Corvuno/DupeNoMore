'use strict';
/** Choosing the best version: what is measured of real pictures, and the choice made on it. */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { measurePicture, measureFile } = require('../../src/core/quality');
const AutoSelect = require('../../ui/js/autoselect');

const dir = path.join(__dirname, '../fixtures/genneration/images');
const picture = path.join(dir, fs.readdirSync(dir).filter(f => /jpe?g$/i.test(f)).sort()[0]);

async function version(name, make, extra = {}) {
  const buf = await (await make(sharp(picture))).toBuffer(), { width, height } = await sharp(buf).metadata();
  return { path: name, width, height, size: buf.length, quality: await measurePicture(sharp(buf), buf.length), ...extra };
}
const saved = q => s => s.jpeg({ quality: q });
const chosen = (...files) => AutoSelect.best(files).path;

describe('the best version of a real picture', () => {
  let good, w;
  beforeAll(async () => { good = await version('good', saved(92)); w = good.width; });

  test.each([
    ['saved coarsely', saved(30)],
    ['saved coarsely and then again as PNG', async s => sharp(await s.jpeg({ quality: 25 }).toBuffer()).png()],
    ['half the size', s => s.resize(400).jpeg({ quality: 95 })],
    ['blurred', s => s.blur(1.5).jpeg({ quality: 95 })],
    ['shrunk and then enlarged', async s => sharp(await s.resize(500).png().toBuffer()).resize(2000).jpeg({ quality: 92 })],
    ['cut off', s => s.extract({ left: 0, top: 0, width: 600, height: 600 }).jpeg({ quality: 95 })],
    ['in a white border', s => s.extend({ top: 60, bottom: 60, left: 60, right: 60, background: '#fff' }).jpeg({ quality: 85 })],
  ])('beats one that is %s', async (name, make) => {
    const other = await version('other', make);
    expect(chosen(good, other)).toBe('good');
    expect(chosen(other, good)).toBe('good');
  });

  test('a small one saved well loses from a large one saved well', async () => {
    expect(w).toBeGreaterThan(800);
    expect(chosen(await version('small', s => s.resize(500).png()), good)).toBe('good');
  });
});

describe('the choice', () => {
  const f = (name, worth, more = {}) => ({ path: name, width: 1000, height: 1000, size: 100, quality: { worth, colour: 30 }, ...more });

  test('of files that hold the same, the one with the fewest pixels is the real one', () => {
    expect(chosen(f('large', 80.4, { width: 2000 }), f('real', 80))).toBe('real');
    expect(chosen(f('largest', 80.5, { width: 4000 }), f('large', 80.4, { width: 2000 }), f('real', 80))).toBe('real');
    expect(chosen(f('whole', 80.6, { width: 1100 }), f('cut', 80))).toBe('whole');
    expect(chosen(f('bordered', 80.1, { width: 1100 }), f('plain', 80))).toBe('plain');
    expect(chosen(f('large', 81, { width: 2000 }), f('real', 80))).toBe('large');
  });

  test('equally good ones go by camera date, then age, then folder order', () => {
    expect(chosen(f('a', 80.1, { mtime: '2020-01-01' }), f('b', 80, { exif_date: '2023-01-01' }))).toBe('b');
    expect(chosen(f('a', 80, { mtime: '2022-01-01' }), f('b', 80, { mtime: '2021-01-01' }))).toBe('b');
    expect(chosen(f('a', 80, { folderIndex: 1 }), f('b', 80, { folderIndex: 0 }))).toBe('b');
  });

  test('a copy that lost its color never wins from one that has it', () => {
    expect(chosen(f('grey', 90, { quality: { worth: 90, colour: 0 } }), f('colored', 80))).toBe('colored');
    expect(chosen(f('grey', 90, { quality: { worth: 90, colour: 0 } }), f('drawing', 80, { quality: { worth: 80, colour: 1 } }))).toBe('grey');
  });

  test('a camera RAW file is the original', () => {
    expect(chosen(f('/x/a.jpg', 90), f('/x/a.CR2', 70))).toBe('/x/a.CR2');
  });

  test('without a measurement it goes by pixels, then size', () => {
    expect(chosen(f('a', 90), f('b', 0, { quality: null, width: 1200 }))).toBe('b');
    expect(chosen(f('a', 90, { quality: undefined }), f('b', 0, { quality: undefined, size: 200 }))).toBe('b');
  });
});

describe('a file that shows only a part of the picture', () => {
  const os = require('os');
  const { Matcher } = require('../../src/core/matcher');
  const { packResult } = require('../../src/core/results');
  const Grouping = require('../../ui/js/grouping');

  // From files on disk to the choice, the way a scan does it
  async function choose(versions) {
    const at = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-part-')), m = new Matcher({ cores: 2 });
    try {
      const files = [];
      for (const [name, make] of versions) {
        const file = path.join(at, name + '.png'), { width, height, size } = await (await make(sharp(picture))).toFile(file);
        files.push({ path: file, width, height, size, mtime: 1 });
      }
      await m.read(files, null, (f, facts) => Object.assign(f, facts));
      const found = await m.compare(), quality = await m.measure(files);
      files.forEach(f => { f.quality = quality.get(f.md5); });
      const groups = Grouping.groupsAt(packResult(files, found), Grouping.DEFAULT);
      expect(groups.map(g => 1 + g.matches.length)).toEqual([versions.length]);
      const [g] = groups;
      return path.basename(AutoSelect.best([{ path: g.source, isSource: true, ...g.source_info }, ...g.matches]).path, '.png');
    } finally { m.close(); fs.rmSync(at, { recursive: true, force: true }); }
  }
  const whole = s => s.jpeg({ quality: 70 }), part = s => s.extract({ left: 100, top: 80, width: 850, height: 650 }).png();
  const border = async s => sharp(await s.jpeg({ quality: 88 }).toBuffer()).extend({ top: 90, bottom: 90, left: 90, right: 90, background: '#fff' }).png();

  test.each([
    ['the part first', [['a part', part], ['whole', whole]]],
    ['the whole first', [['a whole', whole], ['part', part]]],
    ['a border around the whole one', [['a part', part], ['whole', border]]],
  ])('loses from the whole picture, %s', async (name, versions) => {
    expect(await choose(versions)).toMatch(/whole/);
  }, 30000);

  test('a border does not count as more of the picture', () => {
    const plain = { path: 'plain', isSource: true, quality: { worth: 80, colour: 30, filled: 1 } };
    const bordered = { path: 'bordered', quality: { worth: 79, colour: 30, filled: 0.73 }, overlap: [73, 100] };
    expect(AutoSelect.holds([plain, bordered])).toEqual([80, 79]);
    expect(AutoSelect.holds([{ ...bordered, isSource: true }, { ...plain, isSource: false, overlap: [100, 73] }])).toEqual([79, 80]);
  });

  test('files put together by hand are not held against each other', () => {
    const f = (name, worth, overlap) => ({ path: name, width: 1000, height: 1000, quality: { worth, colour: 30 }, overlap });
    expect(AutoSelect.best([{ ...f('a', 80), isSource: true }, f('b', 82, [100, 40]), f('c', 79)]).path).toBe('b');
    expect(AutoSelect.best([{ ...f('a', 80), isSource: true }, f('b', 82, [100, 40])]).path).toBe('a');
  });
});

describe('pictures that move', () => {
  const { spawnSync } = require('child_process'), os = require('os'), ffmpeg = require('../../src/core/ffmpeg').findFfmpeg();
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-gif-'));
  afterAll(() => fs.rmSync(at, { recursive: true, force: true }));
  // The picture sliding by; black: seconds of black before it
  const gif = async (name, seconds, width, rate = 10, black = 0) => {
    const file = path.join(at, name), slide = `crop=600:400:x='min(iw-600,40*t)':y=100,scale=${width}:-2${black ? `,tpad=start_duration=${black}:color=black` : ''}`;
    const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-loop', '1', '-r', String(rate), '-t', String(seconds), '-i', picture, '-vf', slide, file]);
    if (r.status) throw new Error(String(r.stderr));
    const bytes = fs.readFileSync(file), { width: w, height: h } = await sharp(bytes).metadata();
    return { path: name, width: w, height: h, size: bytes.length, quality: await measureFile(sharp(bytes), bytes) };
  };
  const need = ffmpeg ? test : test.skip;

  need('the longer one wins, then the larger one; how smoothly it moves makes no difference', async () => {
    const [whole, half, small, choppy] = [await gif('whole.gif', 4, 400), await gif('half.gif', 2, 400), await gif('small.gif', 4, 200), await gif('choppy.gif', 4, 400, 5)];
    expect([whole, half, choppy].map(f => Math.round(f.quality.lasts))).toEqual([4, 2, 4]);
    expect(chosen(half, whole)).toBe('whole.gif'); expect(AutoSelect.why([half, whole])).toBe('longer');
    expect(chosen(small, whole)).toBe('whole.gif'); expect(AutoSelect.why([small, whole])).toBe('larger');
    expect(Math.abs(whole.quality.worth - choppy.quality.worth)).toBeLessThan(AutoSelect.NO_LESS);
  }, 30000);
  need('a black start is not taken for the whole', async () => {
    const [plain, black] = [await gif('plain.gif', 3, 400), await gif('black.gif', 3, 400, 10, 0.5)];
    expect(Math.abs(plain.quality.worth - black.quality.worth)).toBeLessThan(2);
  }, 30000);
  test('a still picture lasts nothing, and length only counts when all of them move', async () => {
    expect((await measureFile(sharp(picture), fs.readFileSync(picture))).lasts).toBe(0);
    const f = (path, worth, lasts) => ({ path, width: 100, height: 100, quality: { worth, colour: 30, lasts } });
    expect(AutoSelect.holds([f('still', 80, 0), f('moves', 75, 5)])).toEqual([80, 75]);
  });
});

test('what the best one has over the next', () => {
  const f = (worth, more = {}) => ({ path: 'x', width: 1000, height: 1000, quality: { worth, colour: 30 }, ...more });
  expect(AutoSelect.why([f(80), f(76)])).toBe('more detail');
  expect(AutoSelect.why([f(80, { isSource: true }), f(80, { overlap: [100, 50] })])).toBe('shows more');
  expect(AutoSelect.why([f(80), f(79.8)])).toBe('');
});
