'use strict';
/**
 * Unit tests for core modules.
 * Run: npm run test:unit
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

// ─── Config ───────────────────────────────────────────────────────────────────
describe('config', () => {
  let tmpDir;
  let config;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-test-'));
    // Patch DATA_DIR at module load time is tricky, so we test the functions directly
    jest.resetModules();
    jest.doMock('../../src/core/config', () => {
      const real = jest.requireActual('../../src/core/config');
      return real;
    });
    config = require('../../src/core/config');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    jest.resetModules();
  });

  test('DEFAULT_CONFIG has required keys', async () => {
    expect(config.DEFAULT_CONFIG).toHaveProperty('folders');
    expect(config.DEFAULT_CONFIG).toHaveProperty('scan');
    expect(config.DEFAULT_CONFIG).toHaveProperty('filters');
    expect(config.DEFAULT_CONFIG).toHaveProperty('settings');
  });


  test('DEFAULT_CONFIG filter minSizeKB is 10', async () => {
    expect(config.DEFAULT_CONFIG.filters.minSizeKB).toBe(10);
  });
});

// ─── Collector ────────────────────────────────────────────────────────────────
describe('collector — collectFiles', () => {
  const { collectFiles } = require('../../src/core/collector');
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-collect-'));
    // Create test files
    fs.writeFileSync(path.join(tmpDir, 'photo.jpg'), Buffer.alloc(20 * 1024)); // 20KB
    fs.writeFileSync(path.join(tmpDir, 'tiny.jpg'), Buffer.alloc(5 * 1024));   // 5KB (below min)
    fs.writeFileSync(path.join(tmpDir, 'doc.pdf'), Buffer.alloc(50 * 1024));   // not an image
    const sub = path.join(tmpDir, 'sub');
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, 'nested.jpg'), Buffer.alloc(30 * 1024));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const defaultFilters = { minSizeKB: 10, maxSizeMB: 0, skipSystemFolders: false, extensions: [], excludePatterns: [] };

  test('collects jpg files above min size', async () => {
    const folders = [{ path: tmpDir, active: true, recursive: false, index: 0 }];
    const files = await collectFiles(folders, defaultFilters);
    const names = files.map(f => path.basename(f.path));
    expect(names).toContain('photo.jpg');
    expect(names).not.toContain('tiny.jpg'); // too small
    expect(names).not.toContain('doc.pdf');  // not image
  });

  test('recursive includes subfolders', async () => {
    const folders = [{ path: tmpDir, active: true, recursive: true, index: 0 }];
    const files = await collectFiles(folders, defaultFilters);
    const names = files.map(f => path.basename(f.path));
    expect(names).toContain('nested.jpg');
  });

  test('non-recursive excludes subfolders', async () => {
    const folders = [{ path: tmpDir, active: true, recursive: false, index: 0 }];
    const files = await collectFiles(folders, defaultFilters);
    const names = files.map(f => path.basename(f.path));
    expect(names).not.toContain('nested.jpg');
  });

  test('inactive folder is skipped', async () => {
    const folders = [{ path: tmpDir, active: false, recursive: true, index: 0 }];
    const files = await collectFiles(folders, defaultFilters);
    expect(files.length).toBe(0);
  });

  test('nonexistent folder is skipped gracefully', async () => {
    const folders = [{ path: '/nonexistent/path', active: true, recursive: true, index: 0 }];
    const files = await collectFiles(folders, defaultFilters);
    expect(files.length).toBe(0);
  });

  test('max size filter excludes large files', async () => {
    const filters = { ...defaultFilters, maxSizeMB: 0.025 }; // 25KB limit
    const folders = [{ path: tmpDir, active: true, recursive: true, index: 0 }];
    const files = await collectFiles(folders, filters);
    const names = files.map(f => path.basename(f.path));
    expect(names).not.toContain('nested.jpg'); // 30KB > 25KB
    expect(names).toContain('photo.jpg'); // 20KB < 25KB
  });
});

// ─── Results ──────────────────────────────────────────────────────────────────
describe('results', () => {
  const { getResultFiles, loadResult, deleteResult, filterGroups, saveOverrides, loadOverrides } = require('../../src/core/results');
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-results-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function makeResult(filename, groups = []) {
    const data = {
      version: '1.0.0',
      scannedAt: new Date().toISOString(),
      groupCount: groups.length,
      groups
    };
    fs.writeFileSync(path.join(tmpDir, filename), JSON.stringify(data));
    return data;
  }

  test('getResultFiles returns sorted list', async () => {
    makeResult('duplicates_2024-01-01T10-00-00.json');
    makeResult('duplicates_2024-02-01T10-00-00.json');
    const files = getResultFiles(tmpDir);
    expect(files.length).toBe(2);
    // Most recent first
    expect(files[0].filename).toBe('duplicates_2024-02-01T10-00-00.json');
  });

  test('getResultFiles returns [] for empty dir', async () => {
    expect(getResultFiles(path.join(tmpDir, 'nonexistent'))).toEqual([]);
  });

  test('loadResult parses JSON', async () => {
    makeResult('duplicates_test.json', [{ id: 'g1', source: '/a.jpg', matches: [] }]);
    const result = loadResult(path.join(tmpDir, 'duplicates_test.json'));
    expect(result.groups.length).toBe(1);
  });

  test('deleteResult removes file', async () => {
    makeResult('duplicates_del.json');
    const p = path.join(tmpDir, 'duplicates_del.json');
    deleteResult(p);
    expect(fs.existsSync(p)).toBe(false);
  });

  test('filterGroups removes singleton groups', async () => {
    makeResult('duplicates_filter.json', [
      { id: 'g1', source: '/a.jpg', confidenceLabel: 'certain', matches: [] },
      { id: 'g2', source: '/b.jpg', confidenceLabel: 'certain', matches: [{ path: '/c.jpg' }] }
    ]);
    const { removed, remaining } = filterGroups(path.join(tmpDir, 'duplicates_filter.json'), 'singletons');
    expect(removed).toBe(1);
    expect(remaining).toBe(1);
  });

  test('saveOverrides and loadOverrides round-trip', async () => {
    const dataDir = tmpDir;
    const overrides = { '/a.jpg': 'keep', '/b.jpg': 'remove' };
    saveOverrides(dataDir, 'test.json', overrides);
    const loaded = loadOverrides(dataDir, 'test.json');
    expect(loaded).toEqual(overrides);
  });
});
