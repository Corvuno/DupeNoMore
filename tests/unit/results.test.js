'use strict';
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const { getResultFiles, loadResult, deleteResult, findMissing, dropMissing, saveChoices, loadChoices } = require('../../src/core/results');

let tmpDir;
beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-res-')); });
afterEach(()  => fs.rmSync(tmpDir, { recursive: true, force: true }));

function writeResult(name, groups = [], extra = {}) {
  const data = { version:'1.0.0', scannedAt: new Date().toISOString(), groupCount: groups.length, groups, ...extra };
  fs.writeFileSync(path.join(tmpDir, name), JSON.stringify(data));
  return data;
}

describe('getResultFiles', () => {
  test('returns empty array for missing dir', () => {
    expect(getResultFiles('/nonexistent/path')).toEqual([]);
  });
  test('lists only duplicates_*.json files', () => {
    writeResult('duplicates_2024-01-01T00-00-00.json');
    writeResult('duplicates_2024-02-01T00-00-00.json');
    fs.writeFileSync(path.join(tmpDir, 'other.json'), '{}');
    const files = getResultFiles(tmpDir);
    expect(files.length).toBe(2);
    expect(files.every(f => f.filename.startsWith('duplicates_'))).toBe(true);
  });
  test('sorted newest first', () => {
    writeResult('duplicates_2024-01-01T00-00-00.json');
    writeResult('duplicates_2024-06-01T00-00-00.json');
    const files = getResultFiles(tmpDir);
    expect(files[0].filename).toBe('duplicates_2024-06-01T00-00-00.json');
  });
  test('includes groupCount and scannedAt in listing', () => {
    writeResult('duplicates_2024-01-01T00-00-00.json', [{id:'g1',source:'/a',matches:[]}]);
    const files = getResultFiles(tmpDir);
    expect(files[0].groupCount).toBe(1);
    expect(files[0].scannedAt).toBeTruthy();
  });
});

describe('loadResult', () => {
  test('parses JSON correctly', () => {
    writeResult('duplicates_test.json', [{id:'g1',source:'/a',matches:[]}]);
    const r = loadResult(path.join(tmpDir, 'duplicates_test.json'));
    expect(r.groups.length).toBe(1);
    expect(r.groups[0].source).toBe('/a');
  });
  test('throws on missing file', () => {
    expect(() => loadResult(path.join(tmpDir, 'nonexistent.json'))).toThrow();
  });
});

describe('deleteResult', () => {
  test('removes file from disk', () => {
    writeResult('duplicates_del.json');
    const p = path.join(tmpDir, 'duplicates_del.json');
    deleteResult(p);
    expect(fs.existsSync(p)).toBe(false);
  });
  test('throws on missing file', () => {
    expect(() => deleteResult(path.join(tmpDir, 'missing.json'))).toThrow();
  });
});

describe('choices', () => {
  test('are kept per result', () => {
    const chosen = { marks: { '/a.jpg': 'keep' }, own: ['/a.jpg'], locked: ['/a.jpg'] };
    saveChoices(tmpDir, 'one.json', chosen);
    saveChoices(tmpDir, 'two.json', { marks: { '/b.jpg': 'remove' } });
    expect(loadChoices(tmpDir, 'one.json')).toEqual(chosen);
    expect(loadChoices(tmpDir, 'two.json')).toEqual({ marks: { '/b.jpg': 'remove' } });
  });
  test('of a version before 2.8 are still there', () => {
    const put = (name, v) => fs.writeFileSync(path.join(tmpDir, name), JSON.stringify({ 'one.json': v }));
    put('overrides.json', { '/a.jpg': 'keep' }); put('reviewed.json', { locked: ['/a.jpg'], decided: ['/a.jpg'] }); put('deselected-groups.json', ['/z.jpg']);
    expect(loadChoices(tmpDir, 'one.json')).toEqual({ marks: { '/a.jpg': 'keep' }, own: ['/a.jpg'], locked: ['/a.jpg'], skipped: ['/z.jpg'] });
    expect(loadChoices(tmpDir, 'other.json')).toMatchObject({ marks: {}, locked: [] });
  });
});

// Groups of a file scan or an older version have no pairs to group by again
test('files that are gone leave groups that never change, and those that end up with one file go', async () => {
  const touch = n => { const p = path.join(tmpDir, n); fs.writeFileSync(p, 'x'); return p; };
  const a = touch('a.jpg'), b = touch('b.jpg'), c = touch('c.jpg'), d = touch('d.jpg'), gone = path.join(tmpDir, 'gone.jpg'), gone2 = path.join(tmpDir, 'gone2.jpg');
  writeResult('duplicates_m.json', [
    { source: a, source_info: {}, matches: [{ path: b }, { path: gone }] },
    { source: gone, source_info: { size: 1 }, matches: [{ path: c, size: 9 }, { path: d }] },
    { source: gone, source_info: {}, matches: [{ path: gone2 }] },
  ]);
  const file = path.join(tmpDir, 'duplicates_m.json');
  const seen = await findMissing(file);
  expect({ ...seen, gone: seen.gone.sort() }).toEqual({ gone: [gone, gone2], away: [] });
  expect(loadResult(file).groups).toHaveLength(3);      // only looking changes nothing
  expect((await dropMissing(file)).sort()).toEqual([gone, gone2]);
  const left = loadResult(file).groups.map(g => [{ path: g.source, ...g.source_info }, ...g.matches].filter(f => !f.out).map(f => f.path)).filter(g => g.length > 1);
  expect(left).toEqual([[a, b], [c, d]]);
  expect(await dropMissing(file)).toEqual([]);
});
