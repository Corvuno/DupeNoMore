/* scan.js — Epic 3 & 4: Scan settings & filters */

const Page_scan = (() => {
  let config = null;

  async function init(container) {
    config = await API.getConfig();
    render(container);
  }

  function render(container) {
    const fi = config.filters || {};

    container.innerHTML = `
      <div class="page-title">Scan Settings</div>
      <div class="page-subtitle">Choose which files to look at. Changes are saved automatically.</div>

      <div class="card">
        <div class="card-header"><div class="card-title">What counts as a duplicate?</div></div>
        <div class="text-sm" style="color:var(--text-2);line-height:1.6">
          You choose that afterwards. A scan finds every kind of copy at once: resized, re-saved, cropped, turned, mirrored,
          recolored and same pose. On the Review page, one slider goes from exact copies to same pose and the groups change
          while you drag it.
        </div>
      </div>

      <!-- Filters (US-012–018) -->
      <div class="card">
        <div class="card-header"><div class="card-title">File Filters</div></div>
        <div class="settings-row">
          <label>Min size (KB)</label>
          <input type="number" id="min-size" class="input" value="${fi.minSizeKB ?? 10}" style="width:120px"> 
        </div>
        <div class="settings-row">
          <label>Max size (MB) <span class="text-muted">(0 = no limit)</span></label>
          <input type="number" id="max-size" class="input" value="${fi.maxSizeMB ?? 0}" style="width:120px">
        </div>
        <div class="settings-row">
          <label>Date from</label>
          <input type="date" id="date-from" class="input" value="${fi.dateFrom || ''}" style="max-width:200px">
        </div>
        <div class="settings-row">
          <label>Date to</label>
          <input type="date" id="date-to" class="input" value="${fi.dateTo || ''}" style="max-width:200px">
        </div>
        <div class="settings-row">
          <label>Date type</label>
          <select id="date-type" class="select" style="max-width:200px">
            <option value="file" ${(fi.dateType||'file')==='file' ? 'selected' : ''}>File date</option>
            <option value="exif" ${fi.dateType==='exif' ? 'selected' : ''}>EXIF date</option>
            <option value="both" ${fi.dateType==='both' ? 'selected' : ''}>Both</option>
          </select>
        </div>
        <div class="settings-row">
          <label>Extensions <span class="text-muted">(comma-separated, empty = all images)</span></label>
          <input type="text" id="extensions" class="input" value="${(fi.extensions||[]).join(', ')}" placeholder="jpg, png, webp…">
        </div>
        <div class="toggle-row">
          <input type="checkbox" class="toggle" id="include-videos" ${fi.includeVideos ? 'checked' : ''}>
          <label for="include-videos">Include video files</label>
        </div>
        <div class="toggle-row">
          <input type="checkbox" class="toggle" id="skip-system" ${fi.skipSystemFolders !== false ? 'checked' : ''}>
          <label for="skip-system">Skip Windows system folders</label>
        </div>
        <div style="margin-top:10px">
          <label style="display:block;margin-bottom:6px;white-space:normal">Exclude patterns <span class="text-muted">(one per line, * and ? ok; folder or file names, e.g. Thumbs.db, *_thumb*, D:\\Backup)</span></label>
          <textarea id="exclude-patterns" class="textarea" rows="4" style="width:100%">${(fi.excludePatterns||[]).join('\n')}</textarea>
        </div>
      </div>

      <div class="mt-4" style="display:flex;gap:10px">
        <button class="btn btn-primary" id="save-scan-settings">Save settings</button>
        <button class="btn btn-ghost" id="reset-scan-settings">Reset to defaults</button>
      </div>
    `;

    // Wire simple fields
    [
      ['min-size',     v => config.filters.minSizeKB = parseFloat(v)],
      ['max-size',     v => config.filters.maxSizeMB = parseFloat(v)],
      ['date-from',    v => config.filters.dateFrom = v || null],
      ['date-to',      v => config.filters.dateTo = v || null],
      ['date-type',    v => config.filters.dateType = v],
      ['extensions',   v => config.filters.extensions = v.split(',').map(s=>s.trim().replace(/^\./, '')).filter(Boolean)],
    ].forEach(([id, setter]) => {
      el(id)?.addEventListener('change', () => { setter(el(id).value); autosave(); });
    });

    [
      ['include-videos', v => config.filters.includeVideos = v],
      ['skip-system',    v => config.filters.skipSystemFolders = v],
    ].forEach(([id, setter]) => {
      el(id)?.addEventListener('change', () => { setter(el(id).checked); autosave(); });
    });

    el('exclude-patterns')?.addEventListener('change', () => {
      config.filters.excludePatterns = el('exclude-patterns').value.split('\n').map(s=>s.trim()).filter(Boolean);
      autosave();
    });

    el('save-scan-settings').addEventListener('click', () => save(true));
    el('reset-scan-settings').addEventListener('click', async () => {
      if (!await confirm('Reset settings', 'Reset the file filters to their defaults? Your folders are not affected.')) return;
      config.filters = { minSizeKB: 10, maxSizeMB: 0, dateFrom: null, dateTo: null, dateType: 'file', excludePatterns: [],
                         skipSystemFolders: true, extensions: [], includeVideos: false };
      await save(false);
      render(container);
      toast('Settings reset.', 'info');
    });
  }

  const autosave = debounce(() => save(false), 600);

  async function save(notify = false) {
    try {
      await API.patchConfig({ filters: config.filters });
      if (notify) toast('Settings saved.', 'success');
    } catch (e) {
      toast('Save failed: ' + e.message, 'error');
    }
  }

  async function refresh(container) { config = await API.getConfig(); render(container); }
  return { init, refresh };
})();
