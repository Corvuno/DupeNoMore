'use strict';
/** A scan that broke off goes on where it was, and choices survive a crash. */
const fs = require('fs'), os = require('os'), path = require('path');
const { Steps, saveCheckpoint, saveFiles, loadFiles, listCheckpoints, deleteCheckpoint, getCheckpointDir } = require('../../src/core/checkpoint');
const { writeJSON, readJSON } = require('../../src/core/safeFile');

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-cont-')); jest.resetModules(); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); jest.resetModules(); });

describe('Steps', () => {
  test('a finished step is not done again, and one cut off halfway is', async () => {
    const first = new Steps(dir, 'a');
    await first.do('one', async () => Int32Array.from([1, 2, 3]));
    await first.do('two', async () => null);
    await first.do('three', async () => 'x'.repeat(500));
    first.close();
    const file = path.join(getCheckpointDir(dir), 'a.steps');
    fs.truncateSync(file, fs.statSync(file).size - 100);

    const again = new Steps(dir, 'a'), never = () => { throw new Error('done twice'); };
    expect([...await again.do('one', never)]).toEqual([1, 2, 3]);
    expect(await again.do('two', never)).toBeNull();
    expect(await again.do('three', async () => 'new')).toBe('new');
    again.close();
    const last = new Steps(dir, 'a');
    expect(await last.do('three', never)).toBe('new');
    last.close();
  });
});

test('the list of unfinished scans leaves out the files, and throwing one away leaves nothing', () => {
  saveCheckpoint(dir, 'a', { config: {}, fileCount: 2, savedAt: '2026-01-01' });
  saveFiles(dir, 'a', [{ path: 'x' }, { path: 'y' }]);
  new Steps(dir, 'a').close(); fs.writeFileSync(path.join(getCheckpointDir(dir), 'a.busy'), '');
  saveCheckpoint(dir, 'old', { config: {}, files: [{ path: 'z' }], savedAt: '2025-01-01' });    // as older versions wrote it
  expect(listCheckpoints(dir).map(c => [c.scanId, c.fileCount, c.files])).toEqual([['a', 2, undefined], ['old', 1, undefined]]);
  expect(loadFiles(dir, 'old')).toEqual([{ path: 'z' }]);
  deleteCheckpoint(dir, 'a'); deleteCheckpoint(dir, 'old');
  expect(fs.readdirSync(getCheckpointDir(dir))).toEqual([]);
});

describe('Choices', () => {
  test('a damaged file is put aside, not overwritten', () => {
    const file = path.join(dir, 'overrides.json');
    fs.writeFileSync(file, '{"scan1.json":{"/a.jpg":"ke');
    expect(readJSON(file, {})).toEqual({});
    writeJSON(file, { b: 1 });
    expect(fs.readFileSync(file + '.damaged', 'utf8')).toContain('/a.jpg');
    expect(readJSON(file, {})).toEqual({ b: 1 });
  });
  test('a save without choices never wipes the ones that are there', () => {
    const { saveChoices, loadChoices } = require('../../src/core/results');
    saveChoices(dir, 'r.json', { marks: { '/a': 'remove' } });
    expect(() => saveChoices(dir, 'r.json', undefined)).toThrow();
    expect(loadChoices(dir, 'r.json')).toEqual({ marks: { '/a': 'remove' } });
  });
});

describe('Scans', () => {
  const fresh = () => {
    jest.resetModules();
    jest.doMock('../../src/core/config', () => ({ ...jest.requireActual('../../src/core/config'), getScansDir: () => path.join(dir, 'scans'), getDataDir: () => dir }));
    return require('../../src/core/scanManager');
  };
  const until = async (m, id, ok) => {
    for (let t = Date.now(); Date.now() - t < 20000;) {
      const s = m.get(id);
      if (ok(s) || ['done', 'error'].includes(s.status)) return s;
      await new Promise(r => setTimeout(r, 1));
    }
    throw new Error('took too long: ' + JSON.stringify(m.get(id)));
  };
  const saved = file => { const r = JSON.parse(fs.readFileSync(path.join(dir, 'scans', path.basename(file)), 'utf8')); return { pairs: r.pairs, same: r.same, files: r.files?.map(f => [f.path, f.md5]), fixed: (r.fixed || r.groups)?.map(g => [g.source, g.matches.map(x => x.path)]) }; };

  async function pictures(n) {
    const sharp = require('sharp'), at = path.join(dir, 'pics');
    fs.mkdirSync(at);
    for (let i = 0; i < n; i++) {
      const base = Buffer.from(Array.from({ length: 48 }, (_, k) => (k * 37 * (Math.floor(i / 2) + 1) + k * k * 11) & 255));
      await sharp(await sharp(base, { raw: { width: 4, height: 4, channels: 3 } }).resize(300, 300).png().toBuffer()).jpeg({ quality: 60 + (i % 2) * 30 }).toFile(path.join(at, `p${i}.jpg`));
    }
    return at;
  }

  test.each([['images', 'hash'], ['images', 'compare'], ['both', 'compare'], ['files', 'collect']])('%s stopped at %s, app closed, continued: the same result', async (scanType, phase) => {
    const at = await pictures(24);
    fs.copyFileSync(path.join(at, 'p0.jpg'), path.join(at, 'z-copy.jpg'));
    const config = { folders: [{ path: at, active: true, recursive: true }], filters: { minSizeKB: 0, extensions: [] }, settings: {},
      scan: { scanType, fileScanOptions: { useMd5: true, useNameSimilarity: true, nameSimilarityThreshold: 90 } } };
    let m = fresh();
    const whole = saved((await until(m, await m.start(config), s => s.status === 'done')).resultFile);
    require('../../src/core/hashCache').close();
    for (const f of ['hash_cache.db', 'fingerprints.bin']) fs.rmSync(path.join(dir, f), { force: true });
    fs.rmSync(path.join(dir, 'scans'), { recursive: true });

    m = fresh();
    const id = await m.start(config);
    await until(m, id, s => s.phase === phase);
    m.abort(id);
    expect(m.get(id).canContinue).toBe(true);
    require('../../src/core/hashCache').close();

    m = fresh();
    m.restore();
    expect(m.get(id)).toMatchObject({ status: 'interrupted', canContinue: true, stopped: true });
    await m.start(config, id);
    const s = await until(m, id, x => x.status === 'done');
    expect(s.error).toBeNull();
    expect(s.canContinue).toBe(false);
    expect(saved(s.resultFile)).toEqual(whole);
    expect(fs.readdirSync(getCheckpointDir(dir))).toEqual([]);
    expect(fs.readdirSync(path.join(dir, 'scans')).filter(f => f.startsWith('duplicates_'))).toHaveLength(1);
    require('../../src/core/hashCache').close();
  }, 60000);

  test('stopping saves what is found, and going on and stopping again never leaves less', async () => {
    const at = await pictures(24), config = { folders: [{ path: at, active: true, recursive: true }], filters: { minSizeKB: 0, extensions: [] }, settings: {}, scan: { scanType: 'images' } };
    for (let i = 0; i < 6; i++) fs.copyFileSync(path.join(at, 'p0.jpg'), path.join(at, `copy${i}.jpg`));
    const m = fresh(), id = await m.start(config);
    await until(m, id, s => s.phase === 'compare');
    m.abort(id);
    const { interimFile } = m.get(id), before = saved(interimFile);
    expect(m.get(id)).toMatchObject({ status: 'aborted', canContinue: true });
    expect(before.same.length).toBe(6);
    const { found } = m.get(id);
    expect(found).toBeGreaterThan(0);
    // Stopped again the moment it reads its second file
    const look = ({ state }) => { if (state.phase === 'hash' && state.progress.current) { m.off('scan:progress', look); m.abort(id); } };
    m.on('scan:progress', look);
    await m.start(config, id);
    expect(m.get(id).found).toBe(found);
    await until(m, id, s => s.status === 'aborted');
    expect(m.get(id).found).toBeGreaterThanOrEqual(found);
    expect(m.get(id).progress.phase).toBe('compare');
    expect(saved(m.get(id).interimFile).same.length).toBe(6);
    await m.start(config, id);
    await until(m, id, s => s.status === 'done');
    expect(fs.existsSync(path.join(dir, 'scans', interimFile))).toBe(false);
    require('../../src/core/hashCache').close();
  }, 60000);

  test('files that are known are only read again when that is asked for', async () => {
    const at = await pictures(6), config = { folders: [{ path: at, active: true, recursive: true }], filters: { minSizeKB: 0, extensions: [] }, settings: {}, scan: { scanType: 'images' } };
    const m = fresh(), known = async readAgain => {
      const s = await until(m, await m.start({ ...config, filters: { ...config.filters, readAgain } }), x => x.status === 'done');
      return Number(s.log.map(l => /\((\d+) already known/.exec(l.message || l.msg || l)).find(Boolean)[1]);
    };
    expect([await known(false), await known(false), await known(true), await known(false)]).toEqual([0, 6, 0, 6]);
    require('../../src/core/hashCache').close();
  }, 60000);

  test('a folder that is away does not look like deleted pictures, and the scan can still be continued', async () => {
    const at = await pictures(6), config = { folders: [{ path: at, active: true, recursive: true }, { path: 'Downloads', active: true }], filters: { minSizeKB: 0, extensions: [] }, settings: {}, scan: { scanType: 'images' } };
    let m = fresh();
    const id = await m.start(config);
    await until(m, id, s => s.phase === 'compare');
    m.abort(id);
    require('../../src/core/hashCache').close();
    // A scan saved before the folders were noted down goes by its files
    const note = path.join(getCheckpointDir(dir), id + '.json'), { reached, ...older } = JSON.parse(fs.readFileSync(note, 'utf8'));
    expect(reached).toEqual([at]);
    fs.writeFileSync(note, JSON.stringify(older));

    fs.renameSync(at, at + '-away');
    m = fresh(); m.restore();
    await m.start(config, id);
    const s = await until(m, id, x => x.status === 'error');
    expect(s.error).toMatch(/can't be found/);
    expect(s).toMatchObject({ canContinue: true, progress: { phase: 'compare' } });

    // 'Downloads' was never there, so it is no reason to refuse
    fs.renameSync(at + '-away', at);
    await m.start(config, id);
    expect((await until(m, id, x => x.status === 'done')).error).toBeNull();
    require('../../src/core/hashCache').close();
  }, 60000);
});
