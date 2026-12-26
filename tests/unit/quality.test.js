'use strict';
/** Choosing the best version: what is measured of real pictures, and the choice made on it. */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { measurePicture } = require('../../src/core/quality');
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
