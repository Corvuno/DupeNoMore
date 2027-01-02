'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { leftOut, nameKey } = require('../../src/core/leftOut');

let root;
const at = (...p) => path.join(root, ...p);
const put = (dir, names, size = 20) => { fs.mkdirSync(at(dir), { recursive: true }); names.forEach(f => fs.writeFileSync(at(dir, f), 'x'.repeat(size))); };
const shots = (from, to, name = i => `IMG_20130712_1011${String(i).padStart(2, '0')}.jpg`) => Array.from({ length: to - from }, (_, i) => name(from + i));
const ask = (picked, known = [], ...more) => leftOut(picked.map(p => typeof p === 'string' ? { path: at(p), recursive: true } : { ...p, path: at(p.path) }), known.map(p => at(p)), {}, ...more);
const found = r => r.folders.map(f => [path.relative(root, f.path).replace(/\\/g, '/'), f.copies]);

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-left-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('one moment is one key however it is written, and pictures of a burst stay apart', () => {
  const key = f => nameKey(f).key;
  expect(key('2013-07-12 10.11.12.jpg')).toBe(key('IMG_20130712_101112 (1).png'));
  expect(key('IMG_20130712_101112_1.jpg')).not.toBe(key('IMG_20130712_101112_2.jpg'));
  expect(nameKey('IMG_0001.jpg').telling).toBe(false);
  expect(nameKey('IMG-20160102-WA0003.jpg').telling).toBe(true);
  expect(key('beach - Copy (2).jpg')).toBe('beach');
});

test('a folder next to a chosen one and one from an earlier scan are named, most copies first', async () => {
  put('phone/DCIM', shots(0, 40)); put('phone/Draw', [...shots(0, 30), 'other.jpg']);
  put('far/old', shots(0, 12)); put('unknown/place', shots(0, 40));
  expect(found(await ask(['phone/DCIM'], ['far/old']))).toEqual([['phone/Draw', 30], ['far/old', 12]]);
});

test('names any camera gives count only with the same size', async () => {
  const plain = shots(0, 20, i => `IMG_${1000 + i}.jpg`);
  put('a/mine', plain, 20); put('a/theirs', plain, 21); put('a/copy', plain, 20);
  expect(found(await ask(['a/mine']))).toEqual([['a/copy', 20]]);
});

test('the folder that holds the copies is named, never one that holds a chosen folder, and what is in the scan is not', async () => {
  put('x/pick/deep', shots(0, 30)); put('x/docs/a/photos', shots(0, 30)); put('x/docs/letters', ['scan.jpg']);
  expect(found(await ask(['x/pick'], ['x', 'x/pick/deep']))).toEqual([['x/docs/a/photos', 30]]);
  put('x/docs/b', shots(0, 30));
  expect(found(await ask(['x/pick']))).toEqual([['x/docs', 60]]);
});

test('a folder that takes too long is said to be unfinished, and a newer question ends an older one', async () => {
  put('a/mine', shots(0, 20)); put('a/copy', shots(0, 20));
  expect(await ask(['a/mine'], [], { patience: { one: -1, all: -1 } })).toEqual({ folders: [], unfinished: [at('a/copy')] });
  const first = ask(['a/mine']), second = ask(['a/mine']);
  expect(await first).toBeNull(); expect(found(await second)).toHaveLength(1);
});

test('a folder that is known by itself still counts in the one around it, and is not named twice', async () => {
  put('pick', shots(0, 40)); put('docs/one', shots(0, 8)); put('docs/two', shots(0, 8));
  expect(found(await ask(['pick'], ['docs/one']))).toEqual([['docs', 16]]);
  put('docs/one', shots(0, 20));
  expect(found(await ask(['pick'], ['docs/one']))).toEqual([['docs', 28]]);
});

test('what the scan would not read does not count, and the trash of the app is left alone', async () => {
  put('pick', shots(0, 20), 3000); put('thumbs', shots(0, 20), 500); put('app/trash', shots(0, 20), 3000);
  const picked = [{ path: at('pick') }];
  expect(found(await leftOut(picked, [], { minSizeKB: 1 }))).toEqual([['app/trash', 20]]);
  expect(found(await leftOut(picked, [], { minSizeKB: 1 }, { never: [at('app/trash')] }))).toEqual([]);
});

test('copies in the subfolders of a folder chosen without them are named', async () => {
  put('pick', shots(0, 20)); put('pick/old', shots(0, 20));
  expect(found(await ask([{ path: 'pick', recursive: false }]))).toEqual([['pick/old', 20]]);
});
