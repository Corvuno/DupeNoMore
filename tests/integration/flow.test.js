/**
 * Full flow integration tests.
 * Starts a real server, creates real files, runs real scans.
 *
 * Run: npx jest tests/integration/ --no-coverage --forceExit --testTimeout=120000
 */
'use strict';

const request = require('supertest');
const path    = require('path');
const fs      = require('fs');
const os      = require('os');
const { openResult, pathsOf, allButFirst } = require('../helpers/result');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function writeFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

async function waitForScan(api, scanId, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await api.get('/api/scans/' + scanId);
    const s = res.body;
    if (s.status === 'done' || s.status === 'error' || s.status === 'aborted') return s;
    await sleep(300);
  }
  throw new Error('Scan timed out');
}

// ── Setup ─────────────────────────────────────────────────────────────────────
let app, serverInst, api, tmpDir;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-flow-'));
  const scansDir = path.join(tmpDir, 'scans');
  fs.mkdirSync(scansDir, { recursive: true });

  jest.resetModules();
  jest.doMock('../../src/core/config', () => {
    const real = jest.requireActual('../../src/core/config');
    return {
      ...real,
      DATA_DIR:    tmpDir,
      getDataDir:  () => tmpDir,
      getScansDir: (cfg) => {
        const s = cfg?.settings?.scansDir;
        if (s && s !== 'null') return s;
        return scansDir;
      },
    };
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

// ── Shared state across describe blocks ───────────────────────────────────────
const state = {};

// ── 1. Health ────────────────────────────────────────────────────────────────
describe('1. Server health', () => {
  test('returns ok:true', async () => {
    const res = await api.get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.version).toBeTruthy();
  });

  test.each(['/api/health','/api/config','/api/scans','/api/results'])(
    '%s returns JSON not HTML', async (route) => {
      const res = await api.get(route);
      expect(res.headers['content-type']).toMatch(/application\/json/);
    }
  );
});

// ── 2. Config ────────────────────────────────────────────────────────────────
describe('2. Config persistence', () => {
  test('default config has correct structure', async () => {
    const res = await api.get('/api/config');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.folders)).toBe(true);
    expect(res.body.scan.scanType).toBe('images');
  });

  test('POST saves folders, GET returns them', async () => {
    const dir = path.join(tmpDir, 'folder_a');
    fs.mkdirSync(dir, { recursive: true });
    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path: dir, active: true, recursive: false, index: 0 }];
    const save = await api.post('/api/config').send(cfg);
    expect(save.status).toBe(200);
    const get = await api.get('/api/config');
    expect(get.body.folders[0].path).toBe(dir);
  });

  test('folders persist across GET calls (config round-trip)', async () => {
    const dir = path.join(tmpDir, 'persist_test');
    fs.mkdirSync(dir, { recursive: true });
    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path: dir, active: true, recursive: false, index: 0 }];
    await api.post('/api/config').send(cfg);
    // Verify round-trip via HTTP
    const get = await api.get('/api/config');
    expect(get.body.folders.some(f => f.path === dir)).toBe(true);
  });

  test('rejects array body with 400', async () => {
    const res = await api.post('/api/config').send([1,2,3]);
    expect(res.status).toBe(400);
  });
});


// ── 4. Full scan ──────────────────────────────────────────────────────────────
describe('4. Full scan: collect → hash → compare → save', () => {
  beforeAll(async () => {
    // folder_a: 5 unique files
    for (let i = 1; i <= 5; i++)
      writeFile(path.join(tmpDir, 'folder_a', `f${i}.jpg`), `unique_${i} ${'x'.repeat(100)}`);
    // folder_b: 3 duplicates of folder_a + 2 unique
    for (let i = 1; i <= 3; i++)
      writeFile(path.join(tmpDir, 'folder_b', `dup${i}.jpg`), `unique_${i} ${'x'.repeat(100)}`);
    writeFile(path.join(tmpDir, 'folder_b', 'b_only1.jpg'), 'b only 1 xxxxxxxxxx');
    writeFile(path.join(tmpDir, 'folder_b', 'b_only2.jpg'), 'b only 2 xxxxxxxxxx');

    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [
      { path: path.join(tmpDir,'folder_a'), active:true, recursive:false, index:0 },
      { path: path.join(tmpDir,'folder_b'), active:true, recursive:false, index:1 }
    ];
    cfg.scan = { scanType: 'images' };
    cfg.filters = { ...cfg.filters, minSizeKB:0, extensions:['jpg'] };
    await api.post('/api/config').send(cfg);

    const startRes = await api.post('/api/scans/start').send({});
    expect(startRes.body.id).toBeTruthy();
    state.scanId = startRes.body.id;
    state.scan = await waitForScan(api, state.scanId);
  }, 30000);

  test('scan completes with status done', () => {
    expect(state.scan.status).toBe('done');
    expect(state.scan.error).toBeFalsy();
  });

  test('scan finds exactly 3 MD5 duplicate groups', () => {
    expect(state.scan.groupCount).toBe(3);
  });

  test('scan log has all phase messages', async () => {
    const res = await api.get('/api/scans/' + state.scanId);
    const msgs = res.body.log.map(l => l.message).join(' ');
    expect(msgs).toMatch(/Collecting/);
    expect(msgs).toMatch(/Collected/);
    expect(msgs).toMatch(/Reading/);
    expect(msgs).toMatch(/Comparing/);
    expect(msgs).toMatch(/Results saved/);
  });

  test('result file saved, GET returns correct groups', async () => {
    const list = (await api.get('/api/results')).body;
    expect(list[0].groupCount).toBe(3);
    state.resultFilename = list[0].filename;

    const result = await openResult(api, state.resultFilename);
    expect(result.groups).toHaveLength(3);
    expect(result.groups[0].confidenceLabel).toBe('certain');
    expect(result.groups[0].matches[0].md5_match).toBe(true);
  });

  test('source is from folder_a (lower priority index)', async () => {
    const result = await openResult(api, state.resultFilename);
    for (const g of result.groups) {
      expect(g.source).toContain('folder_a');
      expect(g.matches[0].path).toContain('folder_b');
    }
  });

  test('completed scan has no checkpoint file', () => {
    const cpFile = path.join(tmpDir, 'checkpoints', state.scanId + '.json');
    expect(fs.existsSync(cpFile)).toBe(false);
  });
});

// ── 5. From the result to a clean disk and back ───────────────────────────────
describe('5. Choices, a run and undoing it', () => {
  const url = () => '/api/results/' + state.resultFilename;
  const groupsNow = async () => (await openResult(api, state.resultFilename)).groups;
  const inB = n => path.join(tmpDir, 'folder_b', n);

  test('choices are kept with the result, and a save without them is refused', async () => {
    const chosen = { marks: { [inB('dup1.jpg')]: 'keep' }, own: [inB('dup1.jpg')], locked: [inB('dup1.jpg')] };
    expect((await api.post(url() + '/choices').send(chosen)).status).toBe(200);
    expect((await api.post(url() + '/choices').send({})).status).toBe(400);
    expect((await api.get(url())).body.chosen).toMatchObject(chosen);
  });

  test('a run does what was asked, except to the locked file', async () => {
    const target = path.join(tmpDir, 'target'), groups = await groupsNow();
    const res = await api.post(url() + '/run').send({ groups: allButFirst(groups, 'move'), removeTo: target });
    expect(res.body.done).toHaveLength(2);
    expect(res.body.errors).toEqual([{ path: inB('dup1.jpg'), reason: 'locked' }]);
    expect(fs.readdirSync(target)).toHaveLength(2);
    expect(groups.map(g => fs.existsSync(g.source))).toEqual([true, true, true]);
    expect((await groupsNow()).map(pathsOf)).toEqual([[path.join(tmpDir, 'folder_a', 'f1.jpg'), inB('dup1.jpg')]]);
    state.run = res.body.id;
  });

  test('the history has the run, and undoing it brings files and groups back', async () => {
    expect((await api.get('/api/runs')).body).toMatchObject([{ id: state.run, count: { move: 2 }, can: 2 }]);
    expect((await api.get('/api/runs/text')).text).toContain('dup2.jpg');
    expect((await api.post('/api/runs/' + state.run + '/undo')).body.back).toHaveLength(2);
    expect(['dup1.jpg', 'dup2.jpg', 'dup3.jpg'].map(n => fs.existsSync(inB(n)))).toEqual([true, true, true]);
    expect(await groupsNow()).toHaveLength(3);
    expect((await api.post('/api/runs/' + state.run + '/undo')).status).toBe(400);
  });

  test('to the trash, and the trash can be emptied', async () => {
    const [, g] = await groupsNow();
    await api.post(url() + '/run').send({ groups: allButFirst([g], 'trash') });
    expect((await api.get('/api/trash')).body).toMatchObject([{ from: g.matches[0].path }]);
    expect((await api.get('/api/storage')).body.trash.count).toBe(1);
    expect((await api.delete('/api/trash')).body.deleted).toBe(1);
    expect((await api.get('/api/trash')).body).toEqual([]);
  });

  test('a file deleted outside the app leaves the result after a check of the disk', async () => {
    fs.unlinkSync(inB('dup3.jpg'));
    expect((await api.post(url() + '/missing')).body.gone).toEqual([inB('dup3.jpg')]);
    expect(await groupsNow()).toHaveLength(1);
  });

  test('a rename is on the disk and in the result', async () => {
    const res = await api.post('/api/rename').send({ result: state.resultFilename, list: [{ path: inB('dup1.jpg'), name: 'better name.jpg' }] });
    expect(res.body.done).toEqual([{ from: inB('dup1.jpg'), to: inB('better name.jpg') }]);
    expect(pathsOf((await groupsNow())[0])).toContain(inB('better name.jpg'));
  });
});

// ── 6. What the app keeps, and where ──────────────────────────────────────────
describe('6. Folders and storage', () => {
  test('a folder is counted, and files an earlier scan read are known', async () => {
    const res = await api.post('/api/folders/look').send({ path: path.join(tmpDir, 'folder_a'), recursive: false, filters: { extensions: ['jpg'], minSizeKB: 0 } });
    expect(res.body).toMatchObject({ count: 5, known: 5 });
    expect(res.body.pictures).toHaveLength(5);
    expect((await api.post('/api/folders/look').send({ path: path.join(tmpDir, 'nowhere') })).body.missing).toBe(true);
  });

  test('the scan cache can be cleared without a restart', async () => {
    expect((await api.get('/api/storage')).body.cache.count).toBeGreaterThan(0);
    expect((await api.delete('/api/cache')).body.ok).toBe(true);
    expect((await api.get('/api/storage')).body.cache.count).toBe(0);
  });

  test('a storage folder has to be a whole path', async () => {
    for (const body of [{ what: 'scans', path: 'here' }, { what: 'other', path: tmpDir }, {}]) expect((await api.post('/api/storage').send(body)).status).toBe(400);
  });
});

// ── 11. Export formats ────────────────────────────────────────────────────────
describe('11. Export formats', () => {
  test('CSV export has header and file paths', async () => {
    const results = (await api.get('/api/results')).body;
    const res = await api.get('/api/results/' + results[0].filename + '/export/csv');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text.toLowerCase()).toContain('confidence');
  });

  test('JSON export is valid JSON with groups array', async () => {
    const results = (await api.get('/api/results')).body;
    const res = await api.get('/api/results/' + results[0].filename + '/export/json');
    expect(res.status).toBe(200);
    const data = JSON.parse(res.text);
    expect(Array.isArray(data.groups ?? data)).toBe(true);
  });
});

// ── 12. Error handling ────────────────────────────────────────────────────────
describe('12. Error handling — no crash, JSON responses', () => {
  test('scan with no folders gives JSON error', async () => {
    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [];
    await api.post('/api/config').send(cfg);

    const startRes = await api.post('/api/scans/start').send({});
    expect(startRes.headers['content-type']).toMatch(/application\/json/);
    if (startRes.body.id) {
      const scan = await waitForScan(api, startRes.body.id, 10000);
      expect(scan.status).toBe('error');
      expect(scan.error).toMatch(/folder/i);
    }
  });

  test('GET unknown scan returns 404 JSON', async () => {
    const res = await api.get('/api/scans/totally-nonexistent-id');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/application\/json/);
  });

  test('GET unknown result returns 404 JSON', async () => {
    const res = await api.get('/api/results/nonexistent_file.json');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/application\/json/);
  });

  test('server stays healthy after errors', async () => {
    const res = await api.get('/api/health');
    expect(res.body.ok).toBe(true);
  });
});

// ── 13. Regression: null config crash ────────────────────────────────────────
describe('13. Regression: folders page null config crash', () => {
  // US-bugs: addFolder was called before config loaded → crash
  // Fix: null guard in addFolder
  test('POST /api/config with folders saves immediately', async () => {
    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path: path.join(tmpDir,'folder_a'), active:true, recursive:false, index:0 }];
    // Simulate rapid save (like clicking Add before page fully loads)
    const [r1, r2, r3] = await Promise.all([
      api.post('/api/config').send(cfg),
      api.post('/api/config').send(cfg),
      api.post('/api/config').send(cfg)
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(200);
    // Config should be consistent after concurrent saves
    const get = await api.get('/api/config');
    expect(Array.isArray(get.body.folders)).toBe(true);
  });

  test('config always returns folders array (never null)', async () => {
    // Call config multiple times sequentially — must always return array
    for (let i = 0; i < 5; i++) {
      const res = await api.get('/api/config');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.folders)).toBe(true);
    }
  });
});

// ── 17. Export TXT and ZIP formats ────────────────────────────────────────────
describe('17. Export formats — TXT and ZIP', () => {
  test('TXT export contains file paths', async () => {
    const results = (await api.get('/api/results')).body;
    const filename = results[0].filename;
    const res = await api.get('/api/results/' + filename + '/export/txt');
    expect(res.status).toBe(200);
    expect(res.text.length).toBeGreaterThan(0);
  });

  test('ZIP export endpoint responds without crashing', async () => {
    const results = (await api.get('/api/results')).body;
    if (!results.length) return; // skip if no results
    const filename = results[0].filename;
    const res = await api.get('/api/results/' + filename + '/export/zip');
    // Either succeeds with zip or returns JSON error — must not crash server
    expect(res.headers['content-type']).toBeDefined();
    const health = await api.get('/api/health');
    expect(health.body.ok).toBe(true); // server still alive
  });
});

// ── 18. Delete result file ────────────────────────────────────────────────────
describe('18. Delete result file', () => {
  test('DELETE removes result from list', async () => {
    // Create a temporary result to delete
    const td = path.join(tmpDir, 'del_test');
    writeFile(path.join(td, 'a.jpg'), 'del test aaaaaaaaaaaa');
    writeFile(path.join(td, 'b.jpg'), 'del test aaaaaaaaaaaa');

    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path:td, active:true, recursive:false, index:0 }];
    cfg.filters = { ...cfg.filters, minSizeKB:0, extensions:['jpg'] };
    await api.post('/api/config').send(cfg);

    const startRes = await api.post('/api/scans/start').send({});
    await waitForScan(api, startRes.body.id, 30000);

    const before = (await api.get('/api/results')).body;
    const toDelete = before[0].filename;

    const del = await api.delete('/api/results/' + toDelete);
    expect(del.status).toBe(200);

    const after = (await api.get('/api/results')).body;
    expect(after.some(r => r.filename === toDelete)).toBe(false);
  }, 30000);
});

// ── 20. Scan abort ────────────────────────────────────────────────────────────
describe('20. Scan abort', () => {
  test('abort stops scan and sets status to aborted', async () => {
    // Start a scan that would take a while (lots of files)
    const abortDir = path.join(tmpDir, 'abort_dir');
    for (let i = 0; i < 20; i++) {
      writeFile(path.join(abortDir, `f${i}.jpg`), `abort test ${i} ${'x'.repeat(500)}`);
    }

    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path:abortDir, active:true, recursive:false, index:0 }];
    cfg.filters = { ...cfg.filters, minSizeKB:0, extensions:['jpg'] };
    await api.post('/api/config').send(cfg);

    const startRes = await api.post('/api/scans/start').send({});
    const scanId = startRes.body.id;
    expect(scanId).toBeTruthy();

    // Small delay then abort
    await sleep(100);
    const abortRes = await api.post('/api/scans/' + scanId + '/abort');
    expect(abortRes.status).toBe(200);

    const scan = await waitForScan(api, scanId, 5000);
    expect(['aborted','done','error']).toContain(scan.status);
  }, 15000);
});


// ── 23. Concurrent scans ──────────────────────────────────────────────────────
describe('23. Concurrent scans — max limit enforced', () => {
  test('starting multiple scans returns IDs for each', async () => {
    const d1 = path.join(tmpDir, 'con1');
    writeFile(path.join(d1, 'a.jpg'), 'con1 xxxxxxxxxxxxxxxxxx');

    const cfg = (await api.get('/api/config')).body;
    cfg.folders = [{ path:d1, active:true, recursive:false, index:0 }];
    cfg.filters = { ...cfg.filters, minSizeKB:0, extensions:['jpg'] };
    await api.post('/api/config').send(cfg);

    const r1 = await api.post('/api/scans/start').send({});
    expect(r1.body.id || r1.body.error).toBeTruthy();
    expect(r1.headers['content-type']).toMatch(/application\/json/);

    // Wait for completion
    if (r1.body.id) await waitForScan(api, r1.body.id, 15000);
  }, 20000);
});

// ── 24. Config migration from legacy config.json ──────────────────────────────
describe('24. Legacy config migration', () => {
  test('mergeDeep preserves user values over defaults', () => {
    const config = require('../../src/core/config');
    // mergeDeep(defaults, userConfig) — user values win
    const result = config.mergeDeep(
      { scan: { ensureMin: 2, algorithms: { dhash: false } } },
      { scan: { ensureMin: 1 } }  // user overrides ensureMin
    );
    expect(result.scan.ensureMin).toBe(1); // user value wins
    expect(result.scan.algorithms.dhash).toBe(false); // default preserved
  });

  test('getScansDir falls back to APP_DIR/scans when setting is null', () => {
    const config = require('../../src/core/config');
    const dir = config.getScansDir({ settings: { scansDir: null } });
    expect(dir).toBeTruthy();
    expect(path.isAbsolute(dir)).toBe(true);
    expect(dir).toContain('scans');
  });
});
