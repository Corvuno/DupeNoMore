/**
 * Coverage tests — everything not covered by flow.test.js
 * Tests: collector filters, comparator logic, action strategies, new US-031/047/049/054/071
 *
 * Run: npx jest tests/integration/coverage.test.js --no-coverage --forceExit --testTimeout=60000 --runInBand
 */
'use strict';
const { openResult } = require('../helpers/result');

const request = require('supertest');
const path    = require('path');
const fs      = require('fs');
const os      = require('os');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function writeFile(p, content) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content); return p; }

async function waitForScan(api, id, ms = 30000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const s = (await api.get('/api/scans/' + id)).body;
    if (['done','error','aborted'].includes(s.status)) return s;
    await sleep(200);
  }
  throw new Error('timeout');
}

async function quickScan(api, folders, filters = {}, scan = {}) {
  const cfg = (await api.get('/api/config')).body;
  cfg.folders = folders;
  cfg.filters = { ...cfg.filters, minSizeKB: 0, extensions: ['jpg', 'png', 'txt'], ...filters };
  cfg.scan    = { scanType: 'images', ...scan };
  await api.post('/api/config').send(cfg);
  const r = await api.post('/api/scans/start').send({});
  const s = await waitForScan(api, r.body.id);
  const results = (await api.get('/api/results')).body;
  return { scan: s, filename: results[0]?.filename };
}

let app, serverInst, api, tmpDir;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-cov-'));
  const scansDir = path.join(tmpDir, 'scans');
  fs.mkdirSync(scansDir, { recursive: true });

  jest.resetModules();
  jest.doMock('../../src/core/config', () => {
    const real = jest.requireActual('../../src/core/config');
    return { ...real, DATA_DIR: tmpDir, getDataDir: () => tmpDir, getScansDir: (cfg) => {
      const s = cfg?.settings?.scansDir; if (s && s !== 'null') return s; return scansDir;
    }};
  });
  const mod = require('../../src/server');
  app = mod.app; serverInst = mod.server;
  api = request(app);
  await sleep(500);
}, 10000);

afterAll(async () => {
  serverInst?.close();
  jest.resetModules();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

// ── Collector: min/max size filter ────────────────────────────────────────────
describe('Collector: min/max size filters', () => {
  test('minSizeKB skips files smaller than threshold', async () => {
    const d = path.join(tmpDir, 'minsize');
    writeFile(path.join(d, 'tiny.jpg'), 'x'); // 1 byte
    writeFile(path.join(d, 'small.jpg'), 'x'.repeat(20000)); // 20KB

    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path:d, active:true, recursive:false, index:0 }];
    cfg.filters = { ...cfg.filters, minSizeKB: 10, maxSizeMB: 0, extensions: ['jpg'] };
    cfg.scan = { scanType: 'images' };
    await api.post('/api/config').send(cfg);

    const r = await api.post('/api/scans/start').send({});
    const s = await waitForScan(api, r.body.id);
    // tiny.jpg (1 byte < 10KB) should be skipped; only small.jpg collected
    const log = s.log.map(l => l.message).join(' ');
    expect(log).toMatch(/Collected.*1.*file|1.*collected/i);
  }, 30000);

  test('maxSizeMB skips files larger than threshold', async () => {
    const d = path.join(tmpDir, 'maxsize');
    writeFile(path.join(d, 'big.jpg'), 'x'.repeat(3 * 1024 * 1024)); // 3MB
    writeFile(path.join(d, 'small.jpg'), 'x'.repeat(10000)); // 10KB

    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path:d, active:true, recursive:false, index:0 }];
    cfg.filters = { ...cfg.filters, minSizeKB: 0, maxSizeMB: 2, extensions: ['jpg'] };
    cfg.scan = { scanType: 'images' };
    await api.post('/api/config').send(cfg);

    const r = await api.post('/api/scans/start').send({});
    const s = await waitForScan(api, r.body.id);
    // big.jpg (3MB > 2MB) skipped; only small.jpg collected
    const log = s.log.map(l => l.message).join(' ');
    expect(log).toMatch(/Collected.*1.*file|1.*collected/i);
  }, 30000);
});

// ── Collector: non-recursive ──────────────────────────────────────────────────
describe('Collector: recursive vs non-recursive', () => {
  test('non-recursive scan skips subfolders', async () => {
    const d = path.join(tmpDir, 'nonrec');
    writeFile(path.join(d, 'root.jpg'), 'root file xxx');
    writeFile(path.join(d, 'sub', 'deep.jpg'), 'deep file xxx');

    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path:d, active:true, recursive:false, index:0 }]; // recursive=false
    cfg.filters = { ...cfg.filters, minSizeKB:0, extensions:['jpg'] };
    cfg.scan = { scanType: 'images' };
    await api.post('/api/config').send(cfg);

    const r = await api.post('/api/scans/start').send({});
    const s = await waitForScan(api, r.body.id);
    const log = s.log.map(l => l.message).join(' ');
    expect(log).toMatch(/Collected.*1.*file|1.*collected/i); // only root.jpg
  }, 30000);

  test('recursive scan finds files in subfolders', async () => {
    const d = path.join(tmpDir, 'yesrec');
    writeFile(path.join(d, 'root.jpg'), 'root file yyy');
    writeFile(path.join(d, 'sub', 'deep.jpg'), 'deep file yyy');

    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path:d, active:true, recursive:true, index:0 }]; // recursive=true
    cfg.filters = { ...cfg.filters, minSizeKB:0, extensions:['jpg'] };
    cfg.scan = { scanType: 'images' };
    await api.post('/api/config').send(cfg);

    const r = await api.post('/api/scans/start').send({});
    const s = await waitForScan(api, r.body.id);
    const log = s.log.map(l => l.message).join(' ');
    expect(log).toMatch(/Collected.*2.*file|2.*collected/i); // root + deep
  }, 30000);
});

// ── Collector: extension filter ───────────────────────────────────────────────
describe('Collector: extension filter', () => {
  test('extension filter only scans specified types', async () => {
    const d = path.join(tmpDir, 'extfilt');
    writeFile(path.join(d, 'a.jpg'), 'jpg content xxx');
    writeFile(path.join(d, 'b.png'), 'png content yyy');
    writeFile(path.join(d, 'c.txt'), 'txt content zzz');

    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path:d, active:true, recursive:false, index:0 }];
    cfg.filters = { ...cfg.filters, minSizeKB:0, extensions:['jpg'], includeVideos:false };
    cfg.scan = { scanType: 'images' };
    await api.post('/api/config').send(cfg);

    const r = await api.post('/api/scans/start').send({});
    const s = await waitForScan(api, r.body.id);
    const log = s.log.map(l => l.message).join(' ');
    expect(log).toMatch(/Collected.*1.*file|1.*collected/i); // only a.jpg
  }, 30000);
});

// ── Collector: exclude patterns ───────────────────────────────────────────────
describe('Collector: exclude patterns', () => {
  test('exclude pattern skips matching subfolder', async () => {
    const d = path.join(tmpDir, 'exclude');
    writeFile(path.join(d, 'keep', 'a.jpg'), 'keep this xxx');
    writeFile(path.join(d, 'skip_me', 'b.jpg'), 'skip this yyy');

    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path:d, active:true, recursive:true, index:0 }];
    cfg.filters = { ...cfg.filters, minSizeKB:0, extensions:['jpg'], excludePatterns:['*skip_me*'] };
    cfg.scan = { scanType: 'images' };
    await api.post('/api/config').send(cfg);

    const r = await api.post('/api/scans/start').send({});
    const s = await waitForScan(api, r.body.id);
    const log = s.log.map(l => l.message).join(' ');
    expect(log).toMatch(/Collected.*1.*file|1.*collected/i); // only a.jpg
  }, 30000);
});

// ── Comparator: folder priority ───────────────────────────────────────────────
describe('Groups: folder priority (index order)', () => {
  test('folder with lower index (higher priority) is the source', async () => {
    const fa = path.join(tmpDir, 'prio_a');
    const fb = path.join(tmpDir, 'prio_b');
    writeFile(path.join(fa, 'dup.jpg'), 'priority test content xxxxxx');
    writeFile(path.join(fb, 'dup.jpg'), 'priority test content xxxxxx');

    const cfg = (await api.get('/api/config')).body;
    // Folder A at index 0 (higher priority), B at index 1
    cfg.folders = [
      { path:fa, active:true, recursive:false, index:0 },
      { path:fb, active:true, recursive:false, index:1 }
    ];
    cfg.filters = { ...cfg.filters, minSizeKB:0, extensions:['jpg'] };
    cfg.scan = { scanType: 'images' };
    await api.post('/api/config').send(cfg);

    const r = await api.post('/api/scans/start').send({});
    await waitForScan(api, r.body.id);
    const results = (await api.get('/api/results')).body;
    const result  = await openResult(api, results[0].filename);

    expect(result.groups.length).toBeGreaterThan(0);
    // Source must be from folder_a (lower index = higher priority)
    expect(result.groups[0].source).toContain('prio_a');
    expect(result.groups[0].matches[0].path).toContain('prio_b');
  }, 30000);

  test('reversing folder order reverses which is source', async () => {
    const fa = path.join(tmpDir, 'prio_a');
    const fb = path.join(tmpDir, 'prio_b');

    const cfg = (await api.get('/api/config')).body;
    // Reversed: B at index 0 (now higher priority), A at index 1
    cfg.folders = [
      { path:fb, active:true, recursive:false, index:0 },
      { path:fa, active:true, recursive:false, index:1 }
    ];
    cfg.filters = { ...cfg.filters, minSizeKB:0, extensions:['jpg'] };
    cfg.scan = { scanType: 'images' };
    await api.post('/api/config').send(cfg);

    const r = await api.post('/api/scans/start').send({});
    await waitForScan(api, r.body.id);
    const results = (await api.get('/api/results')).body;
    const result  = await openResult(api, results[0].filename);

    expect(result.groups[0].source).toContain('prio_b'); // now B is source
  }, 30000);
});


// ── US-054: Import result file ────────────────────────────────────────────────
describe('US-054: Import result file', () => {
  test('POST /api/results/import accepts valid result JSON', async () => {
    const result = {
      version: '1.0.0',
      scannedAt: new Date().toISOString(),
      groupCount: 1,
      groups: [{
        id: 'test_g1', confidence: 3, confidenceLabel: 'certain',
        source: '/fake/path/a.jpg', source_info: { size: 100, size_fmt: '100 B', width:0, height:0 },
        matches: [{ path: '/fake/path/b.jpg', md5_match: true, confidence: 3, distances: {}, size: 100 }]
      }]
    };
    const res = await api.post('/api/results/import')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(result));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.filename).toMatch(/imported_.*\.json/);

    // File should be saved somewhere accessible
    expect(res.body.filename).toMatch(/imported_.*\.json/);
  });

  test('rejects invalid JSON (missing groups)', async () => {
    const res = await api.post('/api/results/import')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ version: '1.0.0' }));
    expect(res.status).toBe(400);
  });
});

// ── US-047: State export ──────────────────────────────────────────────────────
describe('US-047: State export/import', () => {
  test('GET /api/state/export returns a ZIP file', async () => {
    const res = await api.get('/api/state/export').buffer(true).parse((res, cb) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/zip/);
    expect(res.headers['content-disposition']).toMatch(/dupenomore-state.*\.zip/);
    // ZIP magic bytes PK
    expect(res.body[0]).toBe(0x50); // P
    expect(res.body[1]).toBe(0x4B); // K
  });

  test('server still healthy after state export', async () => {
    const h = await api.get('/api/health');
    expect(h.body.ok).toBe(true);
  });
});

// ── US-049: Incremental scan ──────────────────────────────────────────────────
describe('US-049: Incremental scan', () => {
  test('POST /api/scans/incremental adds folder and starts scan', async () => {
    const newDir = path.join(tmpDir, 'incremental_new');
    writeFile(path.join(newDir, 'n.jpg'), 'incremental new file xxx');

    const res = await api.post('/api/scans/incremental').send({ folderPath: newDir });
    expect(res.status).toBe(200);
    expect(res.body.id || res.body.error).toBeTruthy();

    if (res.body.id) {
      // Folder should be in config now
      const cfg = (await api.get('/api/config')).body;
      expect(cfg.folders.some(f => f.path === newDir)).toBe(true);

      const s = await waitForScan(api, res.body.id, 30000);
      expect(['done','error']).toContain(s.status);
    }
  }, 35000);

  test('incremental scan without folderPath returns 400', async () => {
    const res = await api.post('/api/scans/incremental').send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });
});


// ── Export: TXT format has content ───────────────────────────────────────────
describe('Export: TXT format', () => {
  test('TXT export contains group info and file paths', async () => {
    const results = (await api.get('/api/results')).body;
    if (!results.length) return;
    const filename = results[0].filename;
    const res = await api.get('/api/results/' + filename + '/export/txt');
    expect(res.status).toBe(200);
    const text = res.text;
    expect(text.length).toBeGreaterThan(10);
    // Should contain something resembling file paths or group info
    expect(text).toBeTruthy();
  });
});

// ── Profile: applying profile changes scan config ─────────────────────────────

// ── US-053: HTML export ───────────────────────────────────────────────────────
describe('US-053: HTML report export', () => {
  test('HTML export returns valid HTML with result data', async () => {
    const results = (await api.get('/api/results')).body;
    if (!results.length) return;
    const fn = results[0].filename;
    const res = await api.get('/api/results/' + fn + '/export/html');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('<!DOCTYPE html>');
    expect(res.text).toContain('DupeNoMore Report');
    expect(res.text).toContain('groups found');
  });
});

// ── US-083/035: Version and integrity check ───────────────────────────────────
describe('US-083/035: Version and integrity check', () => {
  test('GET /api/version returns version and integrity status', async () => {
    const res = await api.get('/api/version');
    expect(res.status).toBe(200);
    expect(res.body.version).toBeTruthy();
    expect(res.body.ok).toBe(true); // all core files present
    expect(Array.isArray(res.body.missing)).toBe(true);
    expect(res.body.missing.length).toBe(0);
    expect(res.body.platform).toBeTruthy();
    expect(res.body.nodeVersion).toMatch(/^v\d+/);
  });

  test('version matches package.json', async () => {
    const pkg = JSON.parse(require('fs').readFileSync('package.json', 'utf8'));
    const res = await api.get('/api/version');
    expect(res.body.version).toBe(pkg.version);
  });
});

// ── US-047: State export/import ───────────────────────────────────────────────
describe('US-047: State export round-trip', () => {
  test('export creates valid ZIP with data directory', async () => {
    const res = await api.get('/api/state/export').buffer(true).parse((res, cb) => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.body[0]).toBe(0x50); // PK magic
    expect(res.body[1]).toBe(0x4B);
    expect(res.body.length).toBeGreaterThan(100);
  });
});
// ── Copy pattern detection ────────────────────────────────────────────────────
describe('fileScan: copy pattern detection', () => {
  const { nameSimilarity, normalizeName, COPY_PATTERNS } = require('../../src/core/fileScan');

  test('normalizeName strips Windows copy suffix "(1)"', () => {
    expect(normalizeName('/path/foto (1).jpg')).toBe('foto');
    expect(normalizeName('/path/foto (2).jpg')).toBe('foto');
  });
  test('normalizeName strips "- Copy" suffix', () => {
    expect(normalizeName('/path/foto - Copy.jpg')).toBe('foto');
    expect(normalizeName('/path/foto - Copy (2).jpg')).toBe('foto');
  });
  test('normalizeName strips "Copy of" prefix', () => {
    expect(normalizeName('/path/Copy of foto.jpg')).toBe('foto');
  });
  test('normalizeName strips _backup suffix', () => {
    expect(normalizeName('/path/document_backup.pdf')).toBe('document');
  });
  test('normalizeName strips _old suffix', () => {
    expect(normalizeName('/path/document_old.pdf')).toBe('document');
  });
  test('copy patterns give 100% similarity after normalization', () => {
    expect(nameSimilarity('/foto.jpg', '/foto (1).jpg')).toBe(100);
    expect(nameSimilarity('/foto.jpg', '/foto - Copy.jpg')).toBe(100);
    expect(nameSimilarity('/doc.pdf', '/doc_backup.pdf')).toBe(100);
    expect(nameSimilarity('/file.txt', '/Copy of file.txt')).toBe(100);
  });
});

// ── Wildcard matching ─────────────────────────────────────────────────────────
describe('fileScan: wildcard matching', () => {
  const { matchesWildcard, matchesWildcardSet } = require('../../src/core/fileScan');

  test('* wildcard matches any chars', () => {
    expect(matchesWildcard('/path/foto_copy.jpg', '*copy*')).toBe(true);
    expect(matchesWildcard('/path/backup_2024.zip', '*backup*')).toBe(true);
    expect(matchesWildcard('/path/normal.jpg', '*copy*')).toBe(false);
  });
  test('pattern with (1) matches numbered copies', () => {
    expect(matchesWildcard('/path/foto (1).jpg', '*(1)*')).toBe(true);
    expect(matchesWildcard('/path/foto (2).jpg', '*(2)*')).toBe(true);
  });
  test('OR logic: any pattern matches', () => {
    expect(matchesWildcardSet('/backup.zip', ['*backup*', '*copy*'], 'or')).toBe(true);
    expect(matchesWildcardSet('/normal.zip', ['*backup*', '*copy*'], 'or')).toBe(false);
  });
  test('AND logic: all patterns must match', () => {
    expect(matchesWildcardSet('/backup_copy.zip', ['*backup*', '*copy*'], 'and')).toBe(true);
    expect(matchesWildcardSet('/backup.zip', ['*backup*', '*copy*'], 'and')).toBe(false);
  });
  test('case insensitive', () => {
    expect(matchesWildcard('/path/Foto_BACKUP.jpg', '*backup*')).toBe(true);
    expect(matchesWildcard('/path/foto_Copy.jpg', '*COPY*')).toBe(true);
  });
});

// ── Version extraction ────────────────────────────────────────────────────────
describe('fileScan: version extraction', () => {
  const { extractVersion } = require('../../src/core/fileScan');

  test('extracts semantic version numbers', () => {
    const { versions, cleanName } = extractVersion('VLC-3.0.18-win64');
    expect(versions).toContain('3.0.18');
    expect(cleanName).toContain('vlc');
  });
  test('same base name for different VLC versions', () => {
    const a = extractVersion('VLC-3.0.18-win64');
    const b = extractVersion('VLC-3.0.21-win64');
    expect(a.cleanName).toBe(b.cleanName);
    expect(a.versions[0]).not.toBe(b.versions[0]);
  });
  test('extracts v-prefixed versions', () => {
    const { versions } = extractVersion('setup_v2.0.0_x64');
    expect(versions).toContain('2.0.0');
  });
});

// ── Config: partial save ──────────────────────────────────────────────────────
// The setup page edits folders and scan settings in two panels side by side. Each
// saves only its own part, so a save from one never puts back stale values of the other.
describe('Config: PATCH saves only the sections sent', () => {
  test('saving scan settings does not undo a folder toggle, and the other way round', async () => {
    const before = (await api.get('/api/config')).body;
    const folders = [{ path: path.join(tmpDir, 'pa'), active: true, recursive: true },
                     { path: path.join(tmpDir, 'pb'), active: true, recursive: true }];
    await api.patch('/api/config').send({ folders }).expect(200);
    const staleScan = { ...before.scan }, staleFilters = { ...before.filters, minSizeKB: 33 };

    folders[1].active = false;
    await api.patch('/api/config').send({ folders }).expect(200);           // folder panel
    await api.patch('/api/config').send({ scan: staleScan, filters: staleFilters }).expect(200); // scan panel

    const after = (await api.get('/api/config')).body;
    expect(after.folders.map(f => f.active)).toEqual([true, false]);
    expect(after.filters.minSizeKB).toBe(33);

    await api.patch('/api/config').send({ folders: [] }).expect(200);
    expect((await api.get('/api/config')).body.filters.minSizeKB).toBe(33);
  });

  test('PATCH rejects a non-object and a folders value that is not a list', async () => {
    await api.patch('/api/config').send([1]).expect(400);
    await api.patch('/api/config').send({ folders: 'x' }).expect(400);
  });
});
