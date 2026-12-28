'use strict';
/** A file that can't be opened never takes the app or the scan down with it. */
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const sharp = require('sharp');
const { Readers } = require('../../src/core/readers');
const { Matcher } = require('../../src/core/matcher');
const { withPicture } = require('../../src/core/picture');

const CRASHING = path.join(__dirname, '../helpers/crashingReader.js');
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
let dir, jpeg;
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-read-'));
  jpeg = await sharp({ create: { width: 160, height: 120, channels: 3, background: '#a04020' } }).jpeg().toBuffer();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name, bytes = jpeg) => { const f = path.join(dir, name); fs.writeFileSync(f, bytes); return f; };

/** Like a Photoshop file: no picture that sharp knows, with thousands of places that look like the start of a JPEG. */
function photoshop(preview) {
  const parts = [Buffer.from('8BPS\0\x01')];
  for (let i = 0; i < 3000; i++) parts.push(Buffer.from([0xff, 0xd8, 0xff, [0xe0, 0xdb, 0xc0, 0xc3, 0xff][i % 5]]), crypto.randomBytes(300));
  if (preview) parts.splice(1500, 0, preview);
  return Buffer.concat(parts);
}

test('a reader that dies on a file is replaced, tries it once more, and the others go on', async () => {
  const r = new Readers(2, CRASHING), ask = f => r.run('read', { file: f, frames: 1 });
  const [bomb, once, ...good] = await Promise.allSettled([ask(put('bomb.jpg')), ask(put('once.jpg')), ...[1, 2, 3, 4].map(i => ask(put(`good${i}.jpg`)))]);
  expect(bomb.reason.code).toBe('CRASHED');
  expect(once.value).toMatchObject({ width: 160, height: 120, views: 1 });
  expect(good.map(g => g.value?.width)).toEqual([160, 160, 160, 160]);
  await expect(r.run('read', { file: put('hang.jpg'), frames: 1 }, 1500)).rejects.toMatchObject({ code: 'TOO_LONG' });
  await expect(ask(path.join(dir, 'gone.jpg'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await ask(put('after.jpg'))).width).toBe(160);
  const waiting = ask(put('hang2.jpg'));
  r.close();
  await expect(waiting).rejects.toThrow('Stopped');
  expect(r.all.size).toBe(0);
}, 30000);

test('a scan goes on after files that crash the reader, and still finds exact copies of them', async () => {
  const m = new Matcher({ cores: 2 }), files = ['bomb-a.jpg', 'bomb-b.jpg', 'fine.jpg'].map(n => put(n)), seen = {}, kept = [];
  m.readers.worker = CRASHING;
  const cache = { get: () => null, set: f => kept.push(path.basename(f)) };
  try { await m.read(files.map(p => ({ path: p, mtime: 1, size: 1 })), cache, (f, facts) => { seen[path.basename(f.path)] = facts; }); }
  finally { m.close(); }
  expect(seen['bomb-a.jpg']).toMatchObject({ md5: md5(jpeg), views: 0, problem: expect.stringMatching(/crash/) });
  expect(seen['bomb-b.jpg'].md5).toBe(md5(jpeg));
  expect(seen['fine.jpg'].views).toBe(1);
  expect(kept).toEqual(['fine.jpg']);
}, 30000);

test('a file that failed among others is tried again after them', async () => {
  const m = new Matcher({ cores: 2 }), files = ['busy.jpg', 'fine1.jpg', 'fine2.jpg'].map(n => put(n)), order = [];
  m.readers.worker = CRASHING;
  try { await m.read(files.map(p => ({ path: p, mtime: 1, size: 1 })), null, (f, facts) => order.push([path.basename(f.path), facts.views])); }
  finally { m.close(); }
  expect(order.at(-1)).toEqual(['busy.jpg', 1]);
  expect(order).toHaveLength(3);
}, 30000);

test('no room for another reader: the ones there are go on', async () => {
  const r = new Readers(3), open = r._open.bind(r);
  r._open = () => { if (r.all.size) throw new Error('spawn UNKNOWN'); return open(); };
  try { expect((await Promise.all([1, 2, 3].map(i => r.run('read', { file: put(`room${i}.jpg`), frames: 1 })))).map(f => f.views)).toEqual([1, 1, 1]); }
  finally { r.close(); }
}, 30000);

test('Photoshop files side by side: only what really is a JPEG inside is opened', async () => {
  const big = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#2040a0' } }).withExif({ IFD0: { Copyright: 'x' } }).jpeg({ progressive: true }).toBuffer();
  const r = new Readers(4);
  try {
    const found = await Promise.all(Array.from({ length: 8 }, (_, i) => r.run('read', { file: put(`p${i}.psd`, photoshop(i % 2 ? Buffer.concat([jpeg, big]) : null)), frames: 1 })));
    expect(found.map(f => f.views)).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
    expect(found[1]).toMatchObject({ width: 300, height: 200 });
  } finally { r.close(); }
}, 30000);

test('a camera file gives its biggest preview', async () => {
  const f = put('x.cr2', Buffer.concat([Buffer.from('II*\0'), Buffer.alloc(500), await sharp(jpeg).resize(40).jpeg().toBuffer(), jpeg]));
  expect(await withPicture(f, null, i => i.raw().toBuffer(), null)).toMatchObject({ width: 160, height: 120 });
});
