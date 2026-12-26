'use strict';
const path = require('path');
const fs   = require('fs');
const os   = require('os');

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-act-'));
  // Reset undo log by re-requiring module fresh each test
  jest.resetModules();
});
afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

function write(rel, content = 'data') {
  const p = path.join(tmpDir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

function makeResult(groups) {
  const p = path.join(tmpDir, 'result.json');
  fs.writeFileSync(p, JSON.stringify({
    version: '1.0.0', scannedAt: new Date().toISOString(),
    groupCount: groups.length, groups
  }));
  return p;
}

describe('moveFile', () => {
  test('moves file to target dir', () => {
    const { moveFile } = require('../../src/core/actions');
    const src  = write('src/a.jpg');
    const dest = path.join(tmpDir, 'dest');
    moveFile(src, dest, false);
    expect(fs.existsSync(src)).toBe(false);
    expect(fs.existsSync(path.join(dest, 'a.jpg'))).toBe(true);
  });

  test('renames on collision', () => {
    const { moveFile } = require('../../src/core/actions');
    const src  = write('src/a.jpg');
    const dest = path.join(tmpDir, 'dest');
    fs.mkdirSync(dest);
    fs.writeFileSync(path.join(dest, 'a.jpg'), 'existing');
    moveFile(src, dest, false);
    // src file moved, collision resolved
    expect(fs.existsSync(src)).toBe(false);
    const files = fs.readdirSync(dest).filter(f => f.startsWith('a'));
    expect(files.length).toBe(2); // original + renamed
  });

  test('adds to undo log', () => {
    const { moveFile, getUndoLog } = require('../../src/core/actions');
    const src = write('src/a.jpg');
    moveFile(src, path.join(tmpDir, 'dest'), false);
    const log = getUndoLog();
    expect(log.some(e => e.action === 'move' && e.from === src)).toBe(true);
  });
});

describe('deleteFile', () => {
  test('deletes file from disk', () => {
    const { deleteFile } = require('../../src/core/actions');
    const src = write('del.jpg');
    deleteFile(src);
    expect(fs.existsSync(src)).toBe(false);
  });

  test('adds to undo log as irreversible', () => {
    const { deleteFile, getUndoLog } = require('../../src/core/actions');
    const src = write('del.jpg');
    deleteFile(src);
    const log = getUndoLog();
    expect(log.some(e => e.action === 'delete')).toBe(true);
  });
});

describe('undo', () => {
  test('undoes a move', () => {
    const { moveFile, undo, getUndoLog } = require('../../src/core/actions');
    const src  = write('src/a.jpg');
    const dest = path.join(tmpDir, 'dest');
    moveFile(src, dest, false);
    expect(fs.existsSync(src)).toBe(false);
    const log = getUndoLog();
    undo(log.length - 1);
    expect(fs.existsSync(src)).toBe(true);
  });

  test('undo delete throws (irreversible)', () => {
    const { deleteFile, undo, getUndoLog } = require('../../src/core/actions');
    const src = write('del.jpg');
    deleteFile(src);
    const log = getUndoLog();
    expect(() => undo(log.length - 1)).toThrow('irreversible');
  });

  test('undo with invalid index throws', () => {
    const { undo } = require('../../src/core/actions');
    expect(() => undo(9999)).toThrow();
  });
});

describe('executeActions — dry run', () => {
  test('dry run does not modify files', async () => {
    const { executeActions } = require('../../src/core/actions');
    const a = write('a.jpg');
    const b = write('b.jpg');
    const resultFile = makeResult([{
      confidenceLabel: 'certain', source: a,
      source_info: { size: 4, mtime_fmt: '2024-01-01' },
      matches: [{ path: b, md5_match: true, size: 4, mtime_fmt: '2024-01-01' }]
    }]);
    const result = await executeActions(resultFile,
      { actions: { certain: 'recycle_removed' }, selections: { [a]:'keep', [b]:'remove' },
        locked: [], reproduceStructure: false },
      true // dryRun
    );
    expect(result.dryRun).toBe(true);
    expect(fs.existsSync(a)).toBe(true); // untouched
    expect(fs.existsSync(b)).toBe(true); // untouched
  });

  test('dry run returns correct stats', async () => {
    const { executeActions } = require('../../src/core/actions');
    const a = write('a.jpg');
    const b = write('b.jpg');
    const resultFile = makeResult([{
      confidenceLabel: 'certain', source: a,
      source_info: { size: 4, mtime_fmt: '2024-01-01' },
      matches: [{ path: b, md5_match: false, size: 4, mtime_fmt: '2024-01-01' }]
    }]);
    const result = await executeActions(resultFile,
      { actions: { certain: 'execute_selected' }, selections: { [a]:'keep', [b]:'remove' },
        locked: [], removeTarget: null, reproduceStructure: false },
      true
    );
    expect(result.stats.kept + result.stats.recycled + result.stats.moved).toBeGreaterThan(0);
  });
});

describe('executeActions — keep_in_place', () => {
  test('keep_in_place never touches files', async () => {
    const { executeActions } = require('../../src/core/actions');
    const a = write('a.jpg');
    const b = write('b.jpg');
    const resultFile = makeResult([{
      confidenceLabel: 'certain', source: a,
      source_info: { size: 4, mtime_fmt: '2024-01-01' },
      matches: [{ path: b, md5_match: false, size: 4, mtime_fmt: '2024-01-01' }]
    }]);
    const result = await executeActions(resultFile,
      { actions: { certain: 'keep_in_place' }, selections: {}, locked: [], reproduceStructure: false },
      false
    );
    expect(fs.existsSync(a)).toBe(true);
    expect(fs.existsSync(b)).toBe(true);
    expect(result.stats.kept).toBe(2);
  });
});

describe('executeActions — move_removed', () => {
  test('moves removed files to target folder', async () => {
    const { executeActions } = require('../../src/core/actions');
    const a = write('a.jpg');
    const b = write('b.jpg');
    const quarantine = path.join(tmpDir, 'quarantine');
    const resultFile = makeResult([{
      confidenceLabel: 'certain', source: a,
      source_info: { size: 4, mtime_fmt: '2024-01-01' },
      matches: [{ path: b, md5_match: false, size: 4, mtime_fmt: '2024-01-01' }]
    }]);
    await executeActions(resultFile,
      { actions: { certain: 'execute_selected' }, selections: { [a]:'keep', [b]:'remove' },
        locked: [], removeTarget: quarantine, reproduceStructure: false },
      false
    );
    expect(fs.existsSync(a)).toBe(true);
    expect(fs.existsSync(b)).toBe(false); // moved
    expect(fs.readdirSync(quarantine).length).toBeGreaterThan(0);
  });
});

describe('executeActions — locked files', () => {
  test('locked files are never touched', async () => {
    const { executeActions } = require('../../src/core/actions');
    const a = write('a.jpg');
    const b = write('b.jpg');
    const resultFile = makeResult([{
      confidenceLabel: 'certain', source: a,
      source_info: { size: 4, mtime_fmt: '2024-01-01' },
      matches: [{ path: b, md5_match: false, size: 4, mtime_fmt: '2024-01-01' }]
    }]);
    await executeActions(resultFile,
      { actions: { certain: 'recycle_removed' }, selections: { [a]:'keep', [b]:'remove' },
        locked: [b], reproduceStructure: false },
      false
    );
    expect(fs.existsSync(b)).toBe(true); // locked, not recycled
  });
});

describe('executeActions — pickWinner strategies', () => {
  async function testStrategy(strategy, files, expectedWinner) {
    const { executeActions } = require('../../src/core/actions');
    const dest = path.join(tmpDir, 'quarantine');
    const resultFile = makeResult([{
      confidenceLabel: 'certain',
      source: files[0].path,
      source_info: files[0].info,
      matches: files.slice(1).map(f => ({ path: f.path, md5_match: false, size: f.info.size, mtime_fmt: f.info.mtime_fmt, width: f.info.width, height: f.info.height }))
    }]);
    await executeActions(resultFile,
      { actions: { certain: strategy }, selections: {}, locked: [], removeTarget: dest, reproduceStructure: false },
      false
    );
    expect(fs.existsSync(files.find(f => f.name === expectedWinner).path)).toBe(true);
    files.filter(f => f.name !== expectedWinner).forEach(f => {
      expect(fs.existsSync(f.path)).toBe(false);
    });
  }

  test('keep_largest keeps biggest file', async () => {
    const a = write('a.jpg', Buffer.alloc(1000));
    const b = write('b.jpg', Buffer.alloc(5000));
    const { executeActions } = require('../../src/core/actions');
    const dest = path.join(tmpDir, 'q');
    const resultFile = makeResult([{
      confidenceLabel:'certain', source:a,
      source_info:{size:1000, mtime_fmt:'2024-01-01', width:100, height:100},
      matches:[{path:b, md5_match:false, size:5000, mtime_fmt:'2024-01-01', width:100, height:100}]
    }]);
    await executeActions(resultFile,
      {actions:{certain:'keep_largest'},selections:{},locked:[],removeTarget:dest,reproduceStructure:false}, false);
    expect(fs.existsSync(b)).toBe(true);  // larger file kept
    expect(fs.existsSync(a)).toBe(false); // smaller moved
  });

  test('keep_highest_res keeps most pixels', async () => {
    const a = write('lo.jpg');
    const b = write('hi.jpg');
    const { executeActions } = require('../../src/core/actions');
    const dest = path.join(tmpDir, 'q');
    const resultFile = makeResult([{
      confidenceLabel:'certain', source:a,
      source_info:{size:100, mtime_fmt:'2024-01-01', width:100, height:100},
      matches:[{path:b, md5_match:false, size:100, mtime_fmt:'2024-01-01', width:1920, height:1080}]
    }]);
    await executeActions(resultFile,
      {actions:{certain:'keep_highest_res'},selections:{},locked:[],removeTarget:dest,reproduceStructure:false}, false);
    expect(fs.existsSync(b)).toBe(true);  // higher res kept
    expect(fs.existsSync(a)).toBe(false);
  });
});

describe('safeMoveSync — cross-device fallback', () => {
  const path = require('path');
  const fs   = require('fs');
  const os   = require('os');

  test('moves file correctly within same filesystem', () => {
    const { moveFile } = require('../../src/core/actions');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-xdev-'));
    const src  = path.join(tmp, 'src.jpg');
    const dest = path.join(tmp, 'subdir');
    fs.writeFileSync(src, 'test');

    moveFile(src, dest, false);

    expect(fs.existsSync(src)).toBe(false);
    expect(fs.existsSync(path.join(dest, 'src.jpg'))).toBe(true);

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('EXDEV error falls back to copy+delete', () => {
    // Simulate EXDEV by mocking renameSync to throw EXDEV once
    const fsMod = require('fs');
    const origRename = fsMod.renameSync.bind(fsMod);
    let called = false;
    fsMod.renameSync = (src, dest) => {
      if (!called) {
        called = true;
        const err = new Error('EXDEV');
        err.code = 'EXDEV';
        throw err;
      }
      origRename(src, dest);
    };

    try {
      jest.resetModules();
      const { moveFile } = require('../../src/core/actions');
      const tmp  = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'dnm-xdev2-'));
      const src  = require('path').join(tmp, 'src.jpg');
      const dest = require('path').join(tmp, 'out');
      require('fs').writeFileSync(src, 'xdev test');

      moveFile(src, dest, false);

      expect(require('fs').existsSync(src)).toBe(false);
      expect(require('fs').existsSync(require('path').join(dest, 'src.jpg'))).toBe(true);
      require('fs').rmSync(tmp, { recursive: true, force: true });
    } finally {
      fsMod.renameSync = origRename;
      jest.resetModules();
    }
  });
});

describe('executeActions — deselected groups', () => {
  test('every file in a deselected group is skipped, other groups still run', async () => {
    const { executeActions } = require('../../src/core/actions');
    const a = write('a.jpg'), b = write('b.jpg'), c = write('c.jpg'), d = write('d.jpg');
    const resultFile = makeResult([
      { confidenceLabel: 'certain', source: a, source_info: {}, matches: [{ path: b }] },
      { confidenceLabel: 'certain', source: c, source_info: {}, matches: [{ path: d }] },
    ]);
    const r = await executeActions(resultFile, {
      actions: { certain: 'recycle_removed' },
      selections: { [a]: 'keep', [b]: 'remove', [c]: 'keep', [d]: 'remove' },
      locked: [], deselectedGroups: [a], reproduceStructure: false,
    }, true);
    const byFile = Object.fromEntries(r.log.map(l => [l.file, l]));
    expect(byFile[a].reason).toBe('group deselected');
    expect(byFile[b].reason).toBe('group deselected');
    expect(byFile[d].action).toBe('recycle');
    expect(r.stats.recycled).toBe(1);
  });
});

describe('executeActions — every choice in the menu does what it says', () => {
  const load = () => require('../../src/core/actions');
  const facts = { size: 4, mtime_fmt: '2024-05-01' };
  // The first file is the reference; marks: its own keep, the rest remove
  function group(files) {
    const [{ path: source, ...info }, ...matches] = files.map(f => ({ ...facts, ...f }));
    const selections = Object.fromEntries(files.map((f, i) => [f.path, i ? 'remove' : 'keep']));
    return { file: makeResult([{ confidenceLabel: 'certain', source, source_info: info, matches }]), selections };
  }
  const there = p => fs.existsSync(p);

  test('move_removed moves to the folder, can be undone, and the dry run shows the same place', async () => {
    const { executeActions, getUndoLog, undo } = load();
    const a = write('one/a.jpg'), b = write('two/a.jpg', 'b'), c = write('three/a.jpg', 'c');
    const { file, selections } = group([{ path: a }, { path: b }, { path: c }]);
    const before = getUndoLog().length;
    for (const reproduceStructure of [false, true]) {
      const spec = { actions: { certain: 'move_removed' }, selections, removeTarget: path.join(tmpDir, 'q' + reproduceStructure), reproduceStructure };
      const saved = fs.readFileSync(file);
      const dry = await executeActions(file, spec, true);
      expect([a, b, c].every(there)).toBe(true);
      const real = await executeActions(file, spec, false);
      const dests = r => r.log.filter(l => l.action === 'move_remove').map(l => l.dest);
      expect(dests(dry)).toEqual(dests(real));
      expect(real.stats).toMatchObject({ moved: 2, kept: 1 });
      expect(dests(real).map(p => fs.readFileSync(p, 'utf8'))).toEqual(['b', 'c']);
      expect([a, b, c].map(there)).toEqual([true, false, false]);
      while (getUndoLog().length > before) undo(getUndoLog().length - 1);
      expect([b, c].map(p => fs.readFileSync(p, 'utf8'))).toEqual(['b', 'c']);
      fs.writeFileSync(file, saved);
    }
  });

  test('move_removed without a folder touches nothing and says so', async () => {
    const a = write('a.jpg'), b = write('b.jpg');
    const { file, selections } = group([{ path: a }, { path: b }]);
    await expect(load().executeActions(file, { actions: { certain: 'move_removed' }, selections })).rejects.toThrow('Choose the folder');
    expect([a, b].every(there)).toBe(true);
  });

  test('recycle_removed recycles, also when a folder is filled in', async () => {
    const a = write('a.jpg'), b = write('b.jpg');
    const { file, selections } = group([{ path: a }, { path: b }]);
    const r = await load().executeActions(file, { actions: { certain: 'recycle_removed' }, selections, removeTarget: path.join(tmpDir, 'q') });
    expect(r.stats).toMatchObject({ recycled: 1, moved: 0 });
  });

  test('files with one name don\'t overwrite each other, in a folder or in the trash', async () => {
    const { moveFile, recycleFile } = load();
    const now = jest.spyOn(Date, 'now').mockReturnValue(1);
    try {
      for (const put of [p => moveFile(p, path.join(tmpDir, 'q'), false), recycleFile]) {
        const dests = [1, 2, 3, 4].map(n => put(write(n + '/dnm-same-name.jpg', String(n))));
        expect(dests.map(p => fs.readFileSync(p, 'utf8'))).toEqual(['1', '2', '3', '4']);
        dests.forEach(p => fs.unlinkSync(p));
      }
    } finally { now.mockRestore(); }
  });

  async function kept(strategy, files) {
    await load().executeActions(group(files).file, { actions: { certain: strategy }, removeTarget: path.join(tmpDir, 'q') });
    return files.map(f => f.path).filter(there).map(p => path.basename(p, '.jpg'));
  }
  const at = (name, hour) => { const p = write(name + '.jpg'), t = new Date(Date.UTC(2024, 4, 1, hour)); fs.utimesSync(p, t, t); return { path: p }; };

  test('newest and oldest tell files of one day apart', async () => {
    expect(await kept('keep_newest_file', [at('mid', 9), at('late', 20), at('early', 1)])).toEqual(['late']);
    expect(await kept('keep_oldest_file', [at('mid', 9), at('late', 20), at('early', 1)])).toEqual(['early']);
  });

  test('a file without an EXIF date is not the oldest', async () => {
    const f = (n, exif_date) => ({ path: write(n + '.jpg'), exif_date });
    expect(await kept('keep_oldest_exif', [f('none', null), f('young', '2022-01-01'), f('old', '2010-01-01')])).toEqual(['old']);
  });

  test('when the file to keep is gone from disk, the best one left is kept', async () => {
    const f = (n, size) => ({ path: write(n + '.jpg'), size });
    const files = [f('small', 1), f('large', 9), f('middle', 5)];
    fs.unlinkSync(files[1].path);
    expect(await kept('keep_largest', files)).toEqual(['middle']);
  });
});
