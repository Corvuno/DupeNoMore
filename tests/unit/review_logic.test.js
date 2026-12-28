/** Which file of a group is kept when quality wasn't measured. */
'use strict';
const AutoSelect = require('../../ui/js/autoselect');

const allFiles = group => [{ path: group.source, ...group.source_info }, ...group.matches];
const selectOptimal = group => AutoSelect.keepBest(allFiles(group));

// ── selectOptimal tests ────────────────────────────────────────────────────
describe('selectOptimal', () => {
  const makeGroup = (files) => ({
    source:      files[0].path,
    source_info: files[0],
    matches:     files.slice(1)
  });

  test('picks highest resolution', () => {
    const g = makeGroup([
      { path: '/low.jpg',  width: 1000, height: 750,  size: 1_000_000 },
      { path: '/high.jpg', width: 4000, height: 3000, size: 1_000_000 },
    ]);
    const ov = selectOptimal(g);
    expect(ov['/high.jpg']).toBe('keep');
    expect(ov['/low.jpg']).toBe('remove');
  });

  test('on equal resolution, picks biggest file', () => {
    const g = makeGroup([
      { path: '/small.jpg', width: 3000, height: 2000, size: 1_000_000 },
      { path: '/large.jpg', width: 3000, height: 2000, size: 5_000_000 },
    ]);
    const ov = selectOptimal(g);
    expect(ov['/large.jpg']).toBe('keep');
    expect(ov['/small.jpg']).toBe('remove');
  });

  test('on equal res + size, picks oldest EXIF date', () => {
    const g = makeGroup([
      { path: '/newer.jpg', width: 3000, height: 2000, size: 2_000_000, exif_date: '2023-06-01' },
      { path: '/older.jpg', width: 3000, height: 2000, size: 2_000_000, exif_date: '2019-01-15' },
    ]);
    const ov = selectOptimal(g);
    expect(ov['/older.jpg']).toBe('keep');   // oldest = original
    expect(ov['/newer.jpg']).toBe('remove');
  });

  test('on equal res + size + date, picks lowest folder index', () => {
    const g = makeGroup([
      { path: '/f2.jpg', width: 3000, height: 2000, size: 2_000_000, exif_date: '2021-01-01', folderIndex: 2 },
      { path: '/f0.jpg', width: 3000, height: 2000, size: 2_000_000, exif_date: '2021-01-01', folderIndex: 0 },
    ]);
    const ov = selectOptimal(g);
    expect(ov['/f0.jpg']).toBe('keep');   // folder index 0 = highest priority
    expect(ov['/f2.jpg']).toBe('remove');
  });

  test('3-file group: all criteria used', () => {
    const g = makeGroup([
      { path: '/a.jpg', width: 4000, height: 3000, size: 3_000_000, exif_date: '2020-01-01' },  // most MP
      { path: '/b.jpg', width: 2000, height: 1500, size: 8_000_000, exif_date: '2019-01-01' },  // biggest file
      { path: '/c.jpg', width: 2000, height: 1500, size: 2_000_000, exif_date: '2018-01-01' },  // oldest
    ]);
    const ov = selectOptimal(g);
    expect(ov['/a.jpg']).toBe('keep');   // wins on pixels (first criterion)
    expect(ov['/b.jpg']).toBe('remove');
    expect(ov['/c.jpg']).toBe('remove');
  });

  test('single-file group is unchanged', () => {
    const g = { source: '/a.jpg', source_info: { path: '/a.jpg', width: 3000, height: 2000 }, matches: [] };
    const ov = selectOptimal(g);
    expect(Object.keys(ov).length).toBe(0);
  });

  test('falls back to mtime when no exif_date', () => {
    const g = makeGroup([
      { path: '/new.jpg', width: 3000, height: 2000, size: 2_000_000, mtime: '2023-06-01' },
      { path: '/old.jpg', width: 3000, height: 2000, size: 2_000_000, mtime: '2019-01-15' },
    ]);
    const ov = selectOptimal(g);
    expect(ov['/old.jpg']).toBe('keep');  // oldest file date
  });
});
