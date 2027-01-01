'use strict';
/**
 * Config module — split storage so user data is never lost on updates.
 *
 * Files:
 *   data/folders.json  — folder list + per-folder settings. NEVER deleted by updates.
 *   data/filters.json  — file filters (size, date, extension). User data.
 *   data/app.json      — app settings (theme, scansDir, HF token). User data.
 *   data/scan.json     — what kind of scan to run. Can be reset without losing folders.
 *
 * The public API presents a single unified config object for compatibility.
 * POST /api/config saves the relevant fields to the correct files automatically.
 */

const fs   = require('fs');
const path = require('path');
const { writeJSON: writeSafeJSON } = require('./safeFile');

const APP_DIR  = path.resolve(__dirname, '../../');
const DATA_DIR = path.join(APP_DIR, 'data');

const FILES = {
  folders:  path.join(DATA_DIR, 'folders.json'),
  filters:  path.join(DATA_DIR, 'filters.json'),
  app:      path.join(DATA_DIR, 'app.json'),
  scan:     path.join(DATA_DIR, 'scan.json'),
  // Legacy — read-only migration source
  legacy:   path.join(DATA_DIR, 'config.json'),
};

// ── Defaults ──────────────────────────────────────────────────────────────────
const DEFAULT_FOLDERS = [];

const DEFAULT_FILTERS = {
  minSizeKB:          10,
  maxSizeMB:          0,
  dateFrom:           null,
  dateTo:             null,
  dateType:           'file',
  excludePatterns:    [],
  skipSystemFolders:  true,
  extensions:         [],
  includeImages:      true,
  includeVideos:      false,
  onlyNew:            false,    // only groups with a file no earlier scan read
  readAgain:          false     // read files an earlier scan read once more; for one scan
};

// How pictures are matched has no settings: strictness is chosen on the Review page.
const DEFAULT_SCAN = {
  scanType: 'images'      // 'images' | 'files' | 'both'; fileScanOptions hold the options of a file scan
};

const DEFAULT_APP = {
  scansDir:         null,   // null = derive from APP_DIR at runtime
  cacheDir:         null,   // what was read of files; null = the data folder
  huggingfaceToken: '',
  clipTimeout:      30,
  theme:            'dark',
  background:       false   // scan so that other programs go first
};

const DEFAULT_CONFIG = {
  version: '1.0.0',
  folders: DEFAULT_FOLDERS,
  filters: DEFAULT_FILTERS,
  scan:    DEFAULT_SCAN,
  settings: DEFAULT_APP
};

// ── Helpers ───────────────────────────────────────────────────────────────────
function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJSON(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.warn(`[config] Could not read ${path.basename(file)}: ${e.message}`);
  }
  return fallback;
}

function writeJSON(file, data) {
  ensureDataDir();
  writeSafeJSON(file, data, 2);
}

function mergeDeep(target, source) {
  const result = { ...target };
  for (const key of Object.keys(source || {})) {
    if (source[key] !== null && typeof source[key] === 'object' && !Array.isArray(source[key])) {
      result[key] = mergeDeep(target[key] || {}, source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}

// ── Migration from legacy config.json ────────────────────────────────────────
function migrateIfNeeded() {
  if (!fs.existsSync(FILES.legacy)) return;
  // Only migrate if new split files don't exist yet
  if (fs.existsSync(FILES.folders) || fs.existsSync(FILES.scan)) return;

  console.log('[config] Migrating config.json → split files...');
  try {
    const legacy = JSON.parse(fs.readFileSync(FILES.legacy, 'utf8'));
    if (legacy.folders)  writeJSON(FILES.folders, legacy.folders);
    if (legacy.filters)  writeJSON(FILES.filters, legacy.filters);
    if (legacy.scan)     writeJSON(FILES.scan,    legacy.scan);
    if (legacy.settings) writeJSON(FILES.app,     legacy.settings);
    // Rename legacy file so we don't migrate again
    fs.renameSync(FILES.legacy, FILES.legacy + '.migrated');
    console.log('[config] Migration complete. Legacy config.json renamed to config.json.migrated');
  } catch (e) {
    console.warn('[config] Migration failed:', e.message);
  }
}

// ── Public API ────────────────────────────────────────────────────────────────
function load() {
  ensureDataDir();
  migrateIfNeeded();

  const folders = readJSON(FILES.folders, DEFAULT_FOLDERS);
  const filters = mergeDeep(DEFAULT_FILTERS, readJSON(FILES.filters, {}));
  const app     = mergeDeep(DEFAULT_APP,     readJSON(FILES.app, {}));
  // Older versions kept matching settings in this file; they mean nothing any more
  const { scanType = DEFAULT_SCAN.scanType, fileScanOptions } = readJSON(FILES.scan, {});
  const scan = fileScanOptions ? { scanType, fileScanOptions } : { scanType };

  if (process.platform === 'win32' && app.scansDir && app.scansDir.startsWith('/')) {
    app.scansDir = null; // stale Linux path from dev environment
    writeJSON(FILES.app, app);
  }

  return {
    version:  '1.0.0',
    folders:  Array.isArray(folders) ? folders : DEFAULT_FOLDERS,
    filters,
    scan,
    settings: app
  };
}

function save(cfg) {
  ensureDataDir();
  // Each section goes to its own file — user's folders are always safe
  if (Array.isArray(cfg.folders))  writeJSON(FILES.folders, cfg.folders);
  if (cfg.filters && typeof cfg.filters === 'object') writeJSON(FILES.filters, cfg.filters);
  if (cfg.scan    && typeof cfg.scan    === 'object') writeJSON(FILES.scan, cfg.scan);
  if (cfg.settings && typeof cfg.settings === 'object') {
    // Guard against stale Linux paths
    const appToSave = { ...cfg.settings };
    if (process.platform === 'win32' && appToSave.scansDir && appToSave.scansDir.startsWith('/')) {
      appToSave.scansDir = null;
    }
    writeJSON(FILES.app, appToSave);
  }
}

// Partial save — update only specific sections without touching others
function saveFolders(folders) { ensureDataDir(); writeJSON(FILES.folders, folders); }
function saveScan(scan)       { ensureDataDir(); writeJSON(FILES.scan, scan); }
function saveFilters(filters) { ensureDataDir(); writeJSON(FILES.filters, filters); }
function saveApp(app)         { ensureDataDir(); writeJSON(FILES.app, app); }

function getDataDir()   { return DATA_DIR; }
function getScansDir(cfg) {
  const stored = cfg?.settings?.scansDir;
  if (stored && stored !== 'null' && fs.existsSync(path.dirname(stored))) return stored;
  return path.join(APP_DIR, 'scans');
}

/** The folder the user chose for the scan cache, or null for the data folder. */
function getCacheDir() {
  const stored = readJSON(FILES.app, {}).cacheDir;
  return stored && fs.existsSync(path.dirname(stored)) ? stored : null;
}

module.exports = {
  getCacheDir,
  load, save, saveFolders, saveScan, saveFilters, saveApp,
  getDataDir, getScansDir,
  DEFAULT_CONFIG, DEFAULT_SCAN, DEFAULT_FILTERS, DEFAULT_APP,
  APP_DIR, DATA_DIR,
  mergeDeep  // exported for tests
};
