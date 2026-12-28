/* review.js — Review page: large thumbnail cards, side-by-side per group */

const Page_review = (() => {
  let currentFile = null;
  let result      = null;    // the loaded scan; groups are cut from it at `level`, as `checks` say
  let level       = Grouping.DEFAULT;
  let checks      = Grouping.tidy();
  let groups      = [];
  let overrides   = {};
  let locked      = {};
  let visConf     = { certain: true, probable: true, uncertain: true, clip: true };
  let showMultiKeep = false;
  let showNoSel     = false;
  let showDeselOnly = false;
  // Groups the user unticked, by source path: skipped entirely when actions run. Follows from skippedFiles.
  let deselectedGroups = new Set();
  // Every file of those groups, so a skipped group stays skipped when the slider regroups it
  let skippedFiles = new Set();
  let actionsOpen   = false;

  // Filter state (must be before wireBar)
  let _simMin = 0;
  let _simMax = 100;
  let _hifiOnly = false;
  let _hifiThr  = 1.5;
  window._bloatThreshold = 1.5;
  let deselectFilters = [];
  let ignoredFiles = new Set();  // every file on the ignore list
  let hiddenFiles  = new Set();  // those ignored one by one: their card is not shown either
  let picked       = new Set();  // files ticked to say what they are to others
  // Groups of variants you marked, with one file of each: show, hide or only those. Hidden ones are not on the page for Run either.
  let knownVariants = localStorage.getItem('review.knownVariants') || 'show';
  let hiddenKnown   = 0;
  let _page = 0;
  const PAGE_SIZE = 500;
  let decided   = new Set();     // files the user marked, so not those that only have the standard mark
  let collapsed = new Set();     // groups folded shut and the one the keyboard is on, by source: kept when the page is redrawn
  let focused   = null;
  let saveTimer = null;
  let unsaved   = false;         // the last try to save the choices failed
  let container     = null;
  // Find row: name search, size and type filters. They only hide groups; marks and ticks stay.
  let find = ReviewFilters.emptyFilters();
  // Shift-click anchors: the last card (path) and group tick (source) clicked without Shift
  let cardAnchor  = null;
  let groupAnchor = null;

  // Current action config — used for badge labels
  let actionCfg = { certain:'keep_in_place', probable:'keep_in_place', uncertain:'keep_in_place', clip:'keep_in_place', removeTarget:null };

  async function init(c) {
    container = c;
    container.className = 'page full-width';
    if (!container.querySelector('#review-filter-bar')) {
      renderShell();
    }
    if (!currentFile) {
      const results = await API.getResults().catch(() => []);
      // A specific scan may have been asked for while the list was loading
      // (opening a scan from Recent or from the top bar); don't overwrite it.
      if (!currentFile && results.length > 0) await loadFile(results[0].filename);
    } else {
      await populateDropdown();
    }
  }

  async function refresh(c) {
    container = c || container;
    if (currentFile) Where.set('review', currentFile);
    const place = places()[currentFile];
    await populateDropdown();
    if (groups.length > 0) { applyFilters(); goTo(place); }
  }

  // ── Your place in a result ────────────────────────────────────────────────
  // Per result: the sorting, the filters, the folded groups and the group at the top of the
  // screen, so it opens again exactly there, also after a refresh or a crash.
  let loading = false, placeTimer = null;
  const PLACES = 'dnm-places', SCROLLER = () => el('content');
  const places = () => { try { return JSON.parse(localStorage.getItem(PLACES)) || {}; } catch { return {}; } };
  const FIELDS = ['sort-groups', 'sim-min', 'sim-max', 'hifi-thr', 'find-name', 'find-size-min', 'find-size-max', 'find-size-unit'];
  const below = () => el('review-toolbar').getBoundingClientRect().bottom;       // where the groups come into sight

  function savePlace() {
    clearTimeout(placeTimer);
    if (loading || !currentFile || Shell.current() !== 'review') return;
    const line = below(), top = [...container.querySelectorAll('.review-group')].find(g => g.getBoundingClientRect().bottom > line + 20);
    const all = places();
    delete all[currentFile];                                                     // the latest one goes last
    all[currentFile] = {
      fields: Object.fromEntries(FIELDS.map(id => [id, el(id)?.value])),
      conf: visConf, multiKeep: showMultiKeep, noSel: showNoSel, desel: showDeselOnly, hifi: _hifiOnly,
      types: [...find.types], sizeMode: find.sizeMode, typeMode: find.typeMode,
      collapsed: [...collapsed], group: top?.dataset.source || null, offset: top ? Math.round(top.getBoundingClientRect().top - line) : 0
    };
    for (const old of Object.keys(all).slice(0, -30)) delete all[old];
    try { localStorage.setItem(PLACES, JSON.stringify(all)); } catch {}
    Where.set('review', currentFile);
  }
  function savePlaceSoon() { clearTimeout(placeTimer); placeTimer = setTimeout(savePlace, 250); }

  // Sorting and filters as they were; the page is drawn after this
  function usePlace(place) {
    if (!place) return;
    for (const id of FIELDS) if (el(id) && place.fields?.[id] != null) el(id).value = place.fields[id];
    visConf = { ...visConf, ...place.conf };
    container.querySelectorAll('[data-conf].chip').forEach(c => c.classList.toggle('active', visConf[c.dataset.conf]));
    showMultiKeep = !!place.multiKeep; showNoSel = !!place.noSel; showDeselOnly = !!place.desel; _hifiOnly = !!place.hifi;
    el('chip-multi-keep').classList.toggle('active', showMultiKeep);
    el('chip-no-sel').classList.toggle('active', showNoSel);
    el('chip-desel-only').classList.toggle('active', showDeselOnly);
    el('hifi-filter').checked = _hifiOnly;
    _simMin = parseInt(el('sim-min').value) || 0;
    _simMax = parseInt(el('sim-max').value); if (isNaN(_simMax)) _simMax = 100;
    _hifiThr = window._bloatThreshold = parseFloat(el('hifi-thr').value) || 1.5;
    const unit = el('find-size-unit').value;
    find = { name: el('find-name').value, sizeMin: ReviewFilters.parseSize(el('find-size-min').value, unit), sizeMax: ReviewFilters.parseSize(el('find-size-max').value, unit),
      sizeMode: place.sizeMode || 'any', typeMode: place.typeMode || 'any', types: new Set(place.types) };
    container.querySelectorAll('.seg[data-mode-for]').forEach(seg => seg.querySelectorAll('.seg-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.mode === (seg.dataset.modeFor === 'size' ? find.sizeMode : find.typeMode))));
    el('find-clear')?.classList.toggle('hidden', !ReviewFilters.isActive(find));
    collapsed = new Set(place.collapsed);
  }

  // The group that was at the top, back at the top. Another level may keep that file in another group.
  function goTo(place) {
    if (!place?.group) return;
    const visible = getVisible();
    let k = visible.findIndex(g => g.source === place.group);
    if (k < 0) k = visible.findIndex(g => allFiles(g).some(f => f.path === place.group));
    if (k < 0) return;
    const page = Math.floor(k / PAGE_SIZE);
    if (page !== _page) { _page = page; renderPage(); }
    const at = container.querySelectorAll('.review-group')[k - page * PAGE_SIZE];
    // Twice, because the toolbar moves until it sticks to the top
    if (at) for (let i = 0; i < 2; i++) SCROLLER().scrollTop += at.getBoundingClientRect().top - below() - (place.offset || 0);
  }

  // ── Shell ─────────────────────────────────────────────────────────────────
  function renderShell() {
    container.innerHTML = `
      <div id="review-toolbar" style="position:sticky;top:0;z-index:50;background:var(--bg)">
      <!-- Row 1: Result picker + confidence filters + match% + hi-fi + actions -->
      <div class="filter-bar" id="review-filter-bar" style="position:static;flex-wrap:wrap;gap:6px 10px">
        <select id="review-result-select" class="select" style="max-width:260px">
          <option value="">— Select result —</option>
        </select>
        <div class="sep"></div>
        <button class="chip active" data-conf="certain">Certain</button>
        <button class="chip active" data-conf="probable">Probable</button>
        <button class="chip active" data-conf="uncertain">Uncertain</button>
        <button class="chip active" data-conf="clip" title="Short clips and the longer video they come from">Clips</button>
        <div class="sep"></div>
        <button class="chip" id="chip-multi-keep">Multi-keep</button>
        <button class="chip" id="chip-no-sel">No selection</button>
        <button class="chip" id="chip-desel-only" title="Show only groups you deselected">Deselected</button>
        <div class="sep"></div>
        <label style="display:flex;align-items:center;gap:4px;font-size:12px;color:var(--text-2);cursor:default">
          Match
          <input type="number" id="sim-min" min="0" max="100" step="5" value="0"
            style="width:42px;text-align:center;padding:1px 2px" class="input" title="Min match %">
          <span style="color:var(--text-3)">–</span>
          <input type="number" id="sim-max" min="0" max="100" step="5" value="100"
            style="width:42px;text-align:center;padding:1px 2px" class="input" title="Max match %">
          <span style="font-size:11px;color:var(--text-3)">%</span>
        </label>
        <div class="sep"></div>
        <label style="display:flex;align-items:center;gap:5px;font-size:12px;color:var(--text-2);cursor:pointer">
          <input type="checkbox" id="hifi-filter"> Hi-fi&thinsp;≥
          <input type="number" id="hifi-thr" value="1.5" min="1.0" max="20" step="0.1"
                 style="width:44px;text-align:center;padding:0 4px;cursor:pointer" class="input">&thinsp;×
        </label>
        <div style="flex:1"></div>
        <select id="sort-groups" class="select" style="max-width:160px;font-size:12px" title="Sort groups">
          <option value="default">Sort: default</option>
          <option value="pct-asc">Match % ↑ (borderline first)</option>
          <option value="pct-desc">Match % ↓ (best first)</option>
          <option value="size-desc">Space saved ↓ (biggest first)</option>
          <option value="files-desc">File count ↓</option>
          <option value="unreviewed">Unreviewed first</option>
        </select>
        <span id="review-stats" class="text-muted text-sm" style="display:flex;gap:12px;align-items:center">
          <span id="review-count"></span>
          <span id="review-savings" style="color:var(--green)"></span>
          <span id="review-progress" style="color:var(--accent)"></span>
        </span>
        <button class="btn btn-ghost btn-sm" id="save-overrides-btn">💾 Save</button>
        <button class="btn btn-primary btn-sm" id="actions-toggle-btn">⚡ Actions</button>
      </div>

      <!-- How alike: regroups this result live, without a new scan -->
      <div class="alike-row" id="alike-row">
        <div class="alike-now">
          <span class="alike-name" id="alike-name"></span>
          <span class="alike-hint" id="alike-hint"></span>
        </div>
        <div class="alike-scale">
          <input type="range" id="alike-slider" min="0" max="1" step="0.005" aria-label="How alike files must be to form a group">
          <div class="alike-stops">
            ${Grouping.STOPS.map(st => `<button class="alike-stop" data-level="${st.level}" title="${st.hint}" style="left:${Grouping.placeOf(st.level) * 100}%">${st.name}</button>`).join('')}
          </div>
        </div>
        <div class="alike-side">
          <div class="alike-count" id="alike-count"></div>
          <button class="alike-toggle" id="checks-toggle" aria-controls="checks-row"></button>
        </div>
      </div>

      <!-- The checks behind it: which ones count, the number each has to reach, how many must agree -->
      <div class="checks-row" id="checks-row">
        ${Grouping.CHECKS.map((c, i) => `<div class="check" data-check="${i}">
          <div class="check-head">
            <label title="${c.hint}"><input type="checkbox" class="check-on"> ${c.name}</label>
            <button class="check-only" title="Show what this check finds by itself">only this</button>
            <span class="check-number"><input type="number" class="input check-value" min="${c.least}" max="100" step="1" aria-label="${c.name}: at least this many percent alike">%</span>
          </div>
          <input type="range" class="check-slider" min="${c.least}" max="100" step="1" aria-label="${c.name}: at least this many percent alike">
          <div class="check-hint">${c.hint}</div>
        </div>`).join('')}
        <div class="check-agree">
          <div class="check-head" id="agree-label">Must agree</div>
          <div class="seg" id="agree-seg" role="group" aria-labelledby="agree-label">${Grouping.CHECKS.map((c, i) => `<button class="seg-btn" data-agree="${i + 1}">${i + 1}</button>`).join('')}</div>
          <button class="check-reset" id="checks-reset">Back to standard</button>
        </div>
      </div>

      <!-- Find row: name search (+ mark matching), size and type filters -->
      <div class="find-row" id="review-find-row">
        <input id="find-name" class="input" type="search" placeholder="🔎 Search file names… (* ? work)" style="max-width:240px" title="Show only groups with a file whose name contains this text. * and ? work as wildcards.">
        <button class="btn btn-ghost btn-xs" id="find-keep" title="Mark every matching picture in the shown groups as keep">＋ Keep matching</button>
        <button class="btn btn-ghost btn-xs" id="find-remove" title="Mark every matching picture in the shown groups as remove">－ Remove matching</button>
        <div class="sep" style="height:16px;margin:0 2px"></div>
        <label class="find-label">Size
          <input type="number" id="find-size-min" class="input find-num" min="0" step="any" placeholder="min" title="Smallest file size">
          <span style="color:var(--text-3)">–</span>
          <input type="number" id="find-size-max" class="input find-num" min="0" step="any" placeholder="max" title="Largest file size">
          <select id="find-size-unit" class="select select-sm" style="width:auto"><option>KB</option><option selected>MB</option></select>
        </label>
        <span class="seg" data-mode-for="size" title="Any: a group shows when at least one of its files is in the size range. All: only when every file is.">
          <button class="seg-btn active" data-mode="any">Any file</button><button class="seg-btn" data-mode="all">All files</button>
        </span>
        <div class="sep" style="height:16px;margin:0 2px"></div>
        <span class="find-label">Type</span>
        <span id="find-types" class="find-types"></span>
        <span class="seg" data-mode-for="type" title="Any: a group shows when at least one of its files is a picked type. All: only when every file is.">
          <button class="seg-btn active" data-mode="any">Any file</button><button class="seg-btn" data-mode="all">All files</button>
        </span>
        <button class="btn btn-ghost btn-xs hidden" id="find-clear" title="Clear search, size and type">✕ Clear</button>
      </div>

      <!-- Row 2: Auto-select + bulk selection shortcuts -->
      <div style="padding:5px 24px;border-bottom:1px solid var(--border);display:flex;gap:5px;align-items:center;flex-wrap:wrap;background:var(--bg-2)">
        <button class="btn btn-ghost btn-xs" data-sel="dismiss_md5" title="Auto-select best for all 100% MD5 groups (byte-identical — nothing to review)">✓ Accept all MD5</button>
        <button class="btn btn-primary btn-xs" data-sel="auto_optimal"
                title="Keeps the file that holds the most of the picture: real detail and few traces of compression, not the most pixels. Equally good ones go by camera date, age and folder order.">⭐ Auto-select best</button>
        <button class="btn btn-ghost btn-xs" data-sel="auto_rename"
                title="Find groups where a removed file has a better name than the kept file">✏ Auto-rename</button>
        <div class="sep" style="height:16px;margin:0 2px"></div>
        <span class="text-muted text-sm" style="white-space:nowrap">Select:</span>
        <button class="btn btn-ghost btn-xs" data-sel="keep_largest">Largest</button>
        <button class="btn btn-ghost btn-xs" data-sel="keep_highest_res">Most pixels</button>
        <button class="btn btn-ghost btn-xs" data-sel="keep_newest">Newest</button>
        <button class="btn btn-ghost btn-xs" data-sel="keep_oldest">Oldest</button>
        <button class="btn btn-ghost btn-xs" data-sel="keep_reference">Priority folder</button>
        <button class="btn btn-ghost btn-xs" data-sel="keep_shortest_name">Shortest name</button>
        <div class="sep" style="height:16px;margin:0 2px"></div>
        <button class="btn btn-ghost btn-xs" data-sel="keep_all">Keep all</button>
        <button class="btn btn-ghost btn-xs" data-sel="remove_all">Remove all</button>
        <button class="btn btn-ghost btn-xs" data-sel="invert">Invert</button>
        <div class="sep" style="height:16px;margin:0 2px"></div>
        <span class="text-muted text-sm" style="white-space:nowrap">Groups:</span>
        <button class="btn btn-ghost btn-xs" data-sel="select_groups" title="Tick all visible groups so actions apply to them">☑ Select visible</button>
        <button class="btn btn-ghost btn-xs" data-sel="deselect_groups" title="Untick all visible groups — actions will skip them entirely">☐ Deselect visible</button>
        <div class="sep" style="height:16px;margin:0 2px"></div>
        <button class="btn btn-ghost btn-xs" data-sel="ignore_visible" title="Set all visible groups aside to look at later. Find them under Remembered.">🕓 Set visible aside</button>
        <div class="sep" style="height:16px;margin:0 2px"></div>
        <span class="text-muted text-sm" style="white-space:nowrap">Match%:</span>
        <button class="btn btn-ghost btn-xs" id="filter-pct-below" title="Permanently remove groups below a match %">－ Below %</button>
        <button class="btn btn-ghost btn-xs" id="filter-pct-above" title="Permanently remove groups above a match %">－ Above %</button>
        <button class="btn btn-ghost btn-xs" id="filter-pct-range" title="Permanently remove groups within a match % range">－ Range %</button>
      </div>

      <!-- Row 3: Folder-based selection + group filters -->
      <div style="padding:5px 24px;border-bottom:1px solid var(--border);display:flex;gap:5px;align-items:center;flex-wrap:wrap;background:var(--bg)">
        <span class="text-muted text-sm" style="white-space:nowrap">Folder:</span>
        <input id="folder-sel-input" class="input" placeholder="Path or wildcard…" style="max-width:220px">
        <button class="btn btn-ghost btn-xs" data-folder-action="keep">＋ Keep</button>
        <button class="btn btn-ghost btn-xs" data-folder-action="remove">－ Remove</button>
        <button class="btn btn-ghost btn-xs" data-folder-action="lock">🔒 Lock</button>
        <button class="btn btn-ghost btn-xs" data-folder-action="unlock">🔓 Unlock</button>
        <div class="sep" style="height:16px;margin:0 2px"></div>
        <button class="btn btn-ghost btn-xs" id="filter-folder-btn">－ Filter folder out</button>
        <button class="btn btn-ghost btn-xs" id="filter-singletons-btn">－ Singletons</button>
        <button class="btn btn-ghost btn-xs" id="filter-empty-btn">－ Empty groups</button>
        <button class="btn btn-ghost btn-xs" id="filter-missing-btn" title="Check every file in this result still exists on disk; drop missing files and groups that are no longer duplicates">🔍 Re-check files on disk</button>
        <div style="flex:1"></div>
        <!-- What the user marked: known variants in or out of this result, and the way back -->
        <span class="find-label" id="known-label">Known variants</span>
        <span class="seg" id="known-seg" role="group" aria-labelledby="known-label">
          ${[['show', 'Show', 'Groups of variants you marked are in the results'],
             ['hide', 'Hide', 'Groups with one file of each variant you marked stay out of the results, and Run leaves them alone'],
             ['only', 'Only', 'Only groups with variants you marked']].map(([v, l, t]) => `<button class="seg-btn" data-known="${v}" title="${t}">${l}</button>`).join('')}
        </span>
        <span class="text-muted text-sm" id="known-note"></span>
        <button class="btn btn-ghost btn-xs" id="remembered-btn" title="Groups you set aside, and everything you marked. Put back or change it here.">🗂 Remembered</button>
      </div>

      <div id="actions-panel" class="hidden" style="padding:16px 24px;border-bottom:1px solid var(--border);background:var(--bg-2);max-height:55vh;overflow-y:auto;overscroll-behavior:contain">
        ${buildActionsPanel()}
      </div>

      <div id="interim-banner" class="hidden" style="background:var(--orange-bg);color:var(--orange);padding:10px 24px;border-bottom:1px solid var(--border);font-size:13px;font-weight:600;display:flex;align-items:center;gap:8px">
        ⚠ Scan still running — these are partial results. Groups may change when scan completes.
        <button class="btn btn-ghost btn-xs" onclick="el('interim-banner').classList.add('hidden')" style="margin-left:auto">✕</button>
      </div>
      </div>
      <div id="review-groups" style="padding:16px 24px"></div>
      <div id="pick-bar" class="pick-bar hidden" role="toolbar" aria-label="What the picked pictures are"></div>
      <div class="kbd-hint" id="kbd-hint">
        <kbd>j</kbd>/<kbd>↓</kbd> next group &nbsp;
        <kbd>k</kbd>/<kbd>↑</kbd> prev group<br>
        <kbd>a</kbd> auto-select &nbsp;
        <kbd>Space</kbd> toggle &nbsp;
        <kbd>n</kbd> next unreviewed<br>
        <kbd>Esc</kbd> close zoom
      </div>
      <div id="rename-overlay" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:1100;
        display:none;align-items:center;justify-content:center;padding:20px">
        <div style="background:var(--bg);border-radius:12px;max-width:800px;width:100%;max-height:85vh;display:flex;flex-direction:column;border:1px solid var(--border)">
          <div style="padding:16px 20px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">
            <div>
              <div style="font-weight:600;font-size:15px">Auto-rename — preview</div>
              <div id="rename-subtitle" style="font-size:12px;color:var(--text-3)"></div>
            </div>
            <div style="display:flex;gap:8px">
              <button class="btn btn-ghost btn-sm" id="rename-select-all">Select all</button>
              <button class="btn btn-ghost btn-sm" id="rename-deselect-all">Deselect all</button>
            </div>
          </div>
          <div id="rename-list" style="overflow-y:auto;flex:1;padding:8px 20px"></div>
          <div style="padding:12px 20px;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">
            <div id="rename-summary" style="font-size:12px;color:var(--text-3)"></div>
            <div style="display:flex;gap:8px">
              <button class="btn btn-ghost btn-sm" id="rename-cancel">Cancel</button>
              <button class="btn btn-primary btn-sm" id="rename-apply">Apply selected</button>
            </div>
          </div>
        </div>
      </div>

      <div id="zoom-overlay" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.92);z-index:1000;
        flex-direction:column;align-items:center;justify-content:center;padding:20px">
        <div id="zoom-container" style="display:flex;gap:12px;align-items:center;justify-content:center;max-width:95vw;max-height:85vh;flex:1">
          <img id="zoom-img" style="max-width:95vw;max-height:85vh;object-fit:contain;border-radius:4px;cursor:zoom-out" onclick="document.getElementById('zoom-overlay').style.display='none'">
          <img id="zoom-img2" style="display:none;max-width:45vw;max-height:85vh;object-fit:contain;border-radius:4px;cursor:zoom-out" onclick="this.style.display='none';document.getElementById('zoom-img').style.maxWidth='95vw'">
        </div>
        <div id="zoom-info" style="color:#fff;font-size:13px;background:rgba(0,0,0,0.7);padding:6px 16px;border-radius:20px;white-space:nowrap;margin-top:10px"></div>
        <div style="color:rgba(255,255,255,0.4);font-size:11px;margin-top:6px">Click image to close · Click another thumbnail to compare side-by-side · Esc to close</div>
      </div>
    `;
    wireBar();
    populateDropdown();
  }

  function buildActionsPanel() {
    const OPTS = [
      ['keep_in_place',    'Keep in place (no change)'],
      ['execute_selected', 'Execute as selected ✓'],
      ['recycle_removed',  '♻ Recycle removed files'],
      ['keep_largest',     'Keep largest file'],
      ['keep_highest_res', 'Keep highest resolution'],
      ['keep_newest_file', 'Keep newest (file date)'],
      ['keep_oldest_file', 'Keep oldest (file date)'],
      ['keep_newest_exif', 'Keep newest (EXIF date)'],
      ['keep_oldest_exif', 'Keep oldest (EXIF date)'],
      ['keep_reference',   'Keep reference (priority folder)'],
      ['move_removed',     '📁 Move removed to folder…'],
      ['delete_permanent', '🗑 Delete permanently (no undo!)'],
    ];
    // A clip is no copy of its longer video, so choosing one file to keep makes no sense there
    const CLIP_OPTS = ['keep_in_place', 'execute_selected', 'recycle_removed', 'move_removed', 'delete_permanent'];
    const opts = conf => OPTS.filter(([v]) => conf !== 'clip' || CLIP_OPTS.includes(v))
      .map(([v,l]) => '<option value="' + v + '">' + l + '</option>').join('');
    return `
      <div style="font-weight:600;margin-bottom:12px">⚡ Execute actions</div>
      <div style="display:grid;grid-template-columns:auto 1fr;gap:8px 16px;align-items:center;margin-bottom:14px">
        ${['certain','probable','uncertain','clip'].map(conf => `
          <span class="confidence-badge ${conf}">${conf}</span>
          <select class="select action-select" data-conf="${conf}" style="max-width:300px">${opts(conf)}</select>`).join('')}
      </div>
      <div style="display:grid;grid-template-columns:auto 1fr auto;gap:8px 10px;align-items:center;margin-bottom:12px">
        <label style="color:var(--red);font-size:12px;white-space:nowrap">Removed → move to</label>
        <input id="remove-target" class="input" placeholder="Quarantine folder path…">
        <button class="btn btn-ghost btn-sm" id="pick-remove-target">Browse</button>
        <label style="color:var(--green);font-size:12px;white-space:nowrap">Kept → move to</label>
        <input id="keep-target" class="input" placeholder="Target folder (optional)…">
        <button class="btn btn-ghost btn-sm" id="pick-keep-target">Browse</button>
      </div>
      <label class="toggle-row" style="margin-bottom:12px">
        <input type="checkbox" class="toggle" id="reproduce-structure">
        <span>Reproduce folder structure in destination</span>
      </label>
      <details style="margin-bottom:12px;border:1px solid var(--border);border-radius:6px;padding:8px 12px">
        <summary style="cursor:pointer;font-size:13px;font-weight:600;color:var(--text-2)">⚙ Protect files from removal</summary>
        <div style="margin-top:10px;font-size:12px;color:var(--text-2);margin-bottom:8px">
          Files matching these filters will be skipped (not removed) even if marked as remove.
        </div>
        <div id="deselect-filters-list" style="display:flex;flex-direction:column;gap:6px"></div>
        <button class="btn btn-ghost btn-sm" id="add-deselect-filter" style="margin-top:8px">＋ Add filter</button>
      </details>

      <div style="display:flex;gap:10px">
        <button class="btn btn-ghost" id="dry-run-btn">▶ Dry run</button>
        <button class="btn btn-danger" id="run-actions-btn">▶ Run actions</button>
        <button class="btn btn-ghost btn-sm" id="undo-btn" style="margin-left:auto">↩ Undo last</button>
      </div>
      <div id="action-result" class="hidden" style="margin-top:10px"></div>
    `;
  }

  function wireBar() {
    container.querySelectorAll('[data-conf].chip').forEach(chip => {
      chip.addEventListener('click', () => {
        chip.classList.toggle('active');
        visConf[chip.dataset.conf] = chip.classList.contains('active');
        applyFilters();
      });
    });
    el('chip-multi-keep')?.addEventListener('click', () => { showMultiKeep=!showMultiKeep; el('chip-multi-keep').classList.toggle('active',showMultiKeep); applyFilters(); });
    el('chip-no-sel')?.addEventListener('click',      () => { showNoSel=!showNoSel; el('chip-no-sel').classList.toggle('active',showNoSel); applyFilters(); });
    el('chip-desel-only')?.addEventListener('click',  () => { showDeselOnly=!showDeselOnly; el('chip-desel-only').classList.toggle('active',showDeselOnly); applyFilters(); });
    container.querySelectorAll('[data-sel]').forEach(b => b.addEventListener('click', () => applySelAction(b.dataset.sel)));
    container.querySelectorAll('[data-folder-action]').forEach(b => b.addEventListener('click', () => applyFolderAction(b.dataset.folderAction)));
    el('filter-folder-btn')?.addEventListener('click', filterFolderOut);
    el('filter-singletons-btn')?.addEventListener('click', () => filterFromFile('singletons'));
    el('filter-empty-btn')?.addEventListener('click', () => filterFromFile('empty'));
    el('filter-missing-btn')?.addEventListener('click', recheckMissing);
    el('filter-pct-below')?.addEventListener('click', async () => {
      const val = prompt('Remove groups where best match is BELOW this %.\n\nEnter 0-100:');
      if (val === null) return;
      const thr = parseInt(val);
      if (isNaN(thr) || thr < 0 || thr > 100) { toast('Invalid percentage', 'error'); return; }
      await filterFromFile('match_pct_below', thr);
    });
    el('filter-pct-above')?.addEventListener('click', async () => {
      const val = prompt('Remove groups where best match is ABOVE this %.\n\nUseful to remove exact copies and keep only fuzzy matches for review.\nEnter 0-100:');
      if (val === null) return;
      const thr = parseInt(val);
      if (isNaN(thr) || thr < 0 || thr > 100) { toast('Invalid percentage', 'error'); return; }
      await filterFromFile('match_pct_above', thr);
    });
    el('filter-pct-range')?.addEventListener('click', async () => {
      const val = prompt('Remove groups where best match is BETWEEN these values.\nFormat: min-max (e.g. 80-90)\n\nEnter range:');
      if (val === null) return;
      const parts = val.split(/[\-–]/);
      const lo = parseInt(parts[0]), hi = parseInt(parts[1]);
      if (isNaN(lo) || isNaN(hi) || lo < 0 || hi > 100 || lo >= hi) { toast('Invalid range — use format: 80-90', 'error'); return; }
      if (!await confirm('Filter groups','Permanently remove all groups with a best match between ' + lo + '% and ' + hi + '% from this result file?','Remove')) return;
      toast('Removing groups between ' + lo + '% and ' + hi + '%...', 'info');
      try {
        const r = await API.filterResult(currentFile, 'match_pct_range', lo + '-' + hi);
        toast('Removed ' + r.removed + ' groups, ' + r.remaining + ' remain.', 'success');
        await loadFile(currentFile);
      } catch(e) { toast(e.message, 'error'); }
    });
    wireFind();
    wireAlike();
    wireMarks();
    el('save-overrides-btn')?.addEventListener('click', saveOverrides);
    el('actions-toggle-btn')?.addEventListener('click', () => { actionsOpen=!actionsOpen; el('actions-panel').classList.toggle('hidden',!actionsOpen); });
    el('review-result-select')?.addEventListener('change', e => { if (e.target.value) loadFile(e.target.value); });

    // ── Filter + sort wiring (direct getElementById) ─────────────────────
    const _simMinEl  = document.getElementById('sim-min');
    const _simMaxEl  = document.getElementById('sim-max');
    const _hifiEl    = document.getElementById('hifi-filter');
    const _hifiThrEl = document.getElementById('hifi-thr');
    const _sortEl    = document.getElementById('sort-groups');

    if (_simMinEl) {
      _simMinEl.oninput = _simMinEl.onchange = function() {
        _simMin = parseInt(this.value) || 0;
        console.log('[filter] sim-min =', _simMin);
        applyFilters();
      };
    } else { console.warn('[wireBar] sim-min NOT FOUND'); }

    if (_simMaxEl) {
      _simMaxEl.oninput = _simMaxEl.onchange = function() {
        _simMax = parseInt(this.value);
        if (isNaN(_simMax)) _simMax = 100;
        console.log('[filter] sim-max =', _simMax);
        applyFilters();
      };
    } else { console.warn('[wireBar] sim-max NOT FOUND'); }

    if (_hifiEl) {
      _hifiEl.onchange = function() {
        _hifiOnly = this.checked;
        console.log('[filter] hifi-only =', _hifiOnly);
        applyFilters();
      };
    } else { console.warn('[wireBar] hifi-filter NOT FOUND'); }

    if (_hifiThrEl) {
      _hifiThrEl.oninput = _hifiThrEl.onchange = function() {
        _hifiThr = parseFloat(this.value) || 1.5;
        window._bloatThreshold = _hifiThr;
        if (_hifiOnly) applyFilters();
      };
    }

    if (_sortEl) {
      _sortEl.onchange = function() { regroup(); };
    }

    SCROLLER().addEventListener('scroll', savePlaceSoon, { passive: true });
    ['click', 'change', 'input'].forEach(e => container.addEventListener(e, savePlaceSoon));
    // Choices the app could not take because it was down are saved when it is back
    WS.on('init', () => { if (unsaved) saveNow(); });

    // Auto-save on page leave / browser close
    window.addEventListener('beforeunload', () => {
      savePlace();
      if ((saveTimer || unsaved) && currentFile) {
        fetch('/api/results/' + encodeURIComponent(currentFile) + '/overrides', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(choices()),
          keepalive: true
        }).catch(() => {});
      }
    });

    console.log('[wireBar] Wired:', {simMin:!!_simMinEl, simMax:!!_simMaxEl, hifi:!!_hifiEl, sort:!!_sortEl});

    // ── Keyboard navigation ──────────────────────────────────────────────────
    let focusedGroupIdx = -1;
    function focusGroup(idx) {
      const visible = [...container.querySelectorAll('.review-group')].filter(el => el.style.display !== 'none');
      if (!visible.length) return;
      idx = Math.max(0, Math.min(visible.length - 1, idx));
      focusedGroupIdx = idx;
      // Remove old focus
      container.querySelectorAll('.review-group.focused').forEach(el => el.classList.remove('focused'));
      visible[idx].classList.add('focused');
      focused = groups.find(x => x.id === visible[idx].dataset.groupId)?.source ?? null;
      visible[idx].scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    function getFocusedCards() {
      const grp = container.querySelector('.review-group.focused');
      if (!grp) return [];
      return [...grp.querySelectorAll('.rev-card')];
    }
    document.addEventListener('keydown', e => {
      // Don't intercept when typing in inputs
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
      // Only when review page is visible
      if (container.offsetParent === null) return;
      const visible = [...container.querySelectorAll('.review-group')].filter(el => el.style.display !== 'none');
      switch (e.key) {
        case 'ArrowDown': case 'j':
          e.preventDefault(); focusGroup(focusedGroupIdx + 1); break;
        case 'ArrowUp': case 'k':
          e.preventDefault(); focusGroup(focusedGroupIdx - 1); break;
        case 'a': // Auto-select best for focused group
          { const grp = container.querySelector('.review-group.focused');
            if (grp) { const g = groups.find(x => x.id === grp.dataset.groupId);
              if (g) autoSelect(() => groups.filter(x => x.source === g.source)).then(done => { if (done) { updateAll(); saveOverrides(); toast('Auto-selected', 'success', 1500); } }); }
          } break;
        case ' ': // Toggle keep/remove on first non-source card in focused group
          e.preventDefault();
          { const cards = getFocusedCards();
            if (cards.length > 1 && !locked[cards[1].dataset.path]) {
              const path = cards[1].dataset.path;
              overrides[path] = overrides[path] === 'remove' ? 'keep' : 'remove';
              decided.add(path);
              updateCard(cards[1], path); applyFilters(); saveSoon();
            }
          } break;
        case 'Escape':
          { const overlay = document.getElementById('zoom-overlay');
            if (overlay) overlay.style.display = 'none';
          } break;
        case 'n': // Next unreviewed group
          { const idx = visible.findIndex((el, i) => {
              if (i <= focusedGroupIdx) return false;
              const g = groups.find(x => x.id === el.dataset.groupId);
              return g && !isReviewed(g);
            });
            if (idx >= 0) focusGroup(idx);
            else toast('No more unreviewed groups', 'info', 1500);
          } break;
      }
    });

    // Update badge labels when action settings change
    container.querySelectorAll('.action-select').forEach(sel => {
      sel.addEventListener('change', updateActionCfg);
    });
    const removeTargetInput = el('remove-target');
    if (removeTargetInput) removeTargetInput.addEventListener('input', updateActionCfg);

    // Deselect filter management (deselectFilters is module-level)
    function renderDeselectFilters() {
      const list = el('deselect-filters-list');
      if (!list) return;
      list.innerHTML = deselectFilters.map((f,i) => `
        <div style="display:flex;align-items:center;gap:6px;padding:4px 8px;background:var(--bg-3);border-radius:4px">
          <select class="select select-sm desel-type" data-i="${i}" style="width:90px">
            <option value="folder" ${f.type==='folder'?'selected':''}>Folder</option>
            <option value="name"   ${f.type==='name'?'selected':''}>Name</option>
            <option value="size"   ${f.type==='size'?'selected':''}>Size</option>
          </select>
          ${f.type==='folder' ? `
            <select class="select select-sm desel-mode" data-i="${i}" style="width:60px">
              <option value="in"     ${f.mode==='in'?'selected':''}>in</option>
              <option value="not_in" ${f.mode==='not_in'?'selected':''}>not in</option>
            </select>` : ''}
          ${f.type==='size' ? `
            <select class="select select-sm desel-size-mode" data-i="${i}" style="width:70px">
              <option value="above" ${f.sizeMode==='above'?'selected':''}>above</option>
              <option value="below" ${f.sizeMode==='below'?'selected':''}>below</option>
            </select>
            <input type="number" class="input desel-size-kb" data-i="${i}" placeholder="KB" value="${f.sizeKB||0}" style="width:70px">` : ''}
          ${f.type!=='size' ? `<input class="input desel-value" data-i="${i}" placeholder="${f.type==='folder'?'I:\\folder\\path':'*.pattern.jpg'}" value="${escH(f.value||'')}" style="flex:1">` : ''}
          <button class="btn btn-ghost btn-xs desel-remove" data-i="${i}">✕</button>
        </div>`).join('');
      // Wire events
      list.querySelectorAll('.desel-type').forEach(s => {
        s.addEventListener('change', e => { deselectFilters[+s.dataset.i].type = s.value; renderDeselectFilters(); });
      });
      list.querySelectorAll('.desel-mode').forEach(s => {
        s.addEventListener('change', e => { deselectFilters[+s.dataset.i].mode = s.value; });
      });
      list.querySelectorAll('.desel-size-mode').forEach(s => {
        s.addEventListener('change', e => { deselectFilters[+s.dataset.i].sizeMode = s.value; });
      });
      list.querySelectorAll('.desel-value').forEach(inp => {
        inp.addEventListener('input', e => { deselectFilters[+inp.dataset.i].value = inp.value; });
      });
      list.querySelectorAll('.desel-size-kb').forEach(inp => {
        inp.addEventListener('input', e => { deselectFilters[+inp.dataset.i].sizeKB = parseFloat(inp.value)||0; });
      });
      list.querySelectorAll('.desel-remove').forEach(btn => {
        btn.addEventListener('click', e => { deselectFilters.splice(+btn.dataset.i,1); renderDeselectFilters(); });
      });
    }
    el('add-deselect-filter')?.addEventListener('click', () => {
      deselectFilters.push({ type:'folder', mode:'in', value:'' });
      renderDeselectFilters();
    });

    container.addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'pick-remove-target') { const r = await API.pickFolder().catch(()=>({path:null})); if (r.path) { el('remove-target').value=r.path; updateActionCfg(); } }
      if (b.id === 'pick-keep-target')   { const r = await API.pickFolder().catch(()=>({path:null})); if (r.path) { el('keep-target').value=r.path; } }
      if (b.id === 'dry-run-btn')    runActions(true);
      if (b.id === 'run-actions-btn') runActions(false);
      if (b.id === 'undo-btn')       undoLast();
    });
  }

  // ── Find row ────────────────────────────────────────────────────────────
  function wireFind() {
    let t = null;
    const nameEl = el('find-name');
    nameEl?.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(() => { find.name = nameEl.value; findChanged(); }, 150);
    });
    nameEl?.addEventListener('keydown', e => { if (e.key === 'Escape') { nameEl.value = ''; find.name = ''; findChanged(); } });
    const readSize = () => {
      const unit = el('find-size-unit').value;
      find.sizeMin = ReviewFilters.parseSize(el('find-size-min').value, unit);
      find.sizeMax = ReviewFilters.parseSize(el('find-size-max').value, unit);
      findChanged();
    };
    ['find-size-min', 'find-size-max'].forEach(id => el(id)?.addEventListener('input', readSize));
    el('find-size-unit')?.addEventListener('change', readSize);
    container.querySelectorAll('.seg[data-mode-for]').forEach(seg => {
      seg.addEventListener('click', e => {
        const b = e.target.closest('.seg-btn'); if (!b) return;
        seg.querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('active', x === b));
        if (seg.dataset.modeFor === 'size') find.sizeMode = b.dataset.mode;
        else find.typeMode = b.dataset.mode;
        findChanged();
      });
    });
    el('find-types')?.addEventListener('click', e => {
      const c = e.target.closest('[data-type]'); if (!c) return;
      const ty = c.dataset.type;
      if (find.types.has(ty)) find.types.delete(ty); else find.types.add(ty);
      c.classList.toggle('active', find.types.has(ty));
      findChanged();
    });
    el('find-keep')?.addEventListener('click', () => markMatching('keep'));
    el('find-remove')?.addEventListener('click', () => markMatching('remove'));
    el('find-clear')?.addEventListener('click', () => {
      find = ReviewFilters.emptyFilters();
      ['find-name', 'find-size-min', 'find-size-max'].forEach(id => { if (el(id)) el(id).value = ''; });
      container.querySelectorAll('.seg[data-mode-for] .seg-btn').forEach(x => x.classList.toggle('active', x.dataset.mode === 'any'));
      renderTypeChips();
      findChanged();
    });
  }

  function findChanged() {
    el('find-clear')?.classList.toggle('hidden', !ReviewFilters.isActive(find));
    _page = 0;
    applyFilters();
  }

  // One chip per file type in this result, with how many files have it
  function renderTypeChips() {
    const box = el('find-types');
    if (!box) return;
    const counts = ReviewFilters.typeCounts(groups.map(allFiles));
    // A picked type that is not in this result any more would hide everything
    for (const ty of [...find.types]) if (!counts.some(([e]) => e === ty)) find.types.delete(ty);
    box.innerHTML = counts.map(([ty, n]) =>
      '<button class="chip chip-sm' + (find.types.has(ty) ? ' active' : '') + '" data-type="' + escH(ty) + '">' +
      escH(ty.toUpperCase()) + ' <span class="chip-count">' + n + '</span></button>').join('');
  }

  // Keep or remove every picture whose name matches the search, in the groups shown. Locked stay.
  function markMatching(action) {
    const q = String(find.name || '').trim();
    if (!q) { toast('Type part of a file name in the search box first', 'info'); return; }
    let n = 0;
    getVisible().forEach(g => allFiles(g).forEach(f => {
      if (locked[f.path] || !ReviewFilters.nameMatches(f.path, q)) return;
      overrides[f.path] = action; decided.add(f.path); n++;
    }));
    applyFilters();
    persistDeselected();
    toast((action === 'keep' ? 'Keep: ' : 'Remove: ') + n + ' matching picture' + (n === 1 ? '' : 's'), 'success', 2500);
  }

  // Cards and groups currently on screen, in page order (filtered-away and ignored ones excluded)
  function shownCardPaths() {
    return [...container.querySelectorAll('.review-group .rev-card')]
      .filter(c => c.style.display !== 'none' && c.closest('.review-cards-row')?.style.display !== 'none')
      .map(c => c.dataset.path);
  }
  function shownGroupSources() {
    const bySrc = new Map(groups.map(g => [g.id, g.source]));
    return [...container.querySelectorAll('.review-group')].map(d => bySrc.get(d.dataset.groupId));
  }

  function updateAll() {
    container.querySelectorAll('.rev-card').forEach(c => updateCard(c, c.dataset.path, c.dataset.conf));
    applyFilters();
  }

  // Read current action settings and update the actionCfg object + all badges
  function updateActionCfg() {
    container.querySelectorAll('.action-select').forEach(s => {
      actionCfg[s.dataset.conf] = s.value;
    });
    actionCfg.removeTarget = el('remove-target')?.value.trim() || null;

    // Refresh all visible badge labels
    container.querySelectorAll('.rev-card[data-path]').forEach(card => {
      const path = card.dataset.path;
      const confAttr = card.dataset.conf || 'certain';
      updateCard(card, path, confAttr);
    });
  }

  // Label for the "remove" action badge based on current settings
  function removeLabel(conf) {
    const strategy = actionCfg[conf] || 'keep_in_place';
    if (strategy === 'keep_in_place') return '✗ Remove (no action)';
    if (strategy === 'recycle_removed') return '♻ Recycle';
    if (strategy === 'delete_permanent') return '🗑 Delete';
    if (strategy === 'move_removed' && !actionCfg.removeTarget) return '📁 Move (choose a folder)';
    if (actionCfg.removeTarget) {
      const folder = actionCfg.removeTarget.split(/[\\/]/).pop() || actionCfg.removeTarget;
      return '📁 → ' + folder;
    }
    return '✗ Remove';
  }

  // ── Load ──────────────────────────────────────────────────────────────────
  async function loadFile(filename) {
    if (saveTimer || unsaved) await saveNow();     // marks made just now belong to the result that is still open
    savePlace();
    const place = places()[filename];
    loading = true;
    if (filename !== currentFile) { collapsed = new Set(); focused = null; }
    currentFile = filename;
    // Show/hide interim banner
    const banner = el('interim-banner');
    if (banner) banner.classList.toggle('hidden', !filename.includes('interim_'));
    const wrap = el('review-groups');
    if (wrap) wrap.innerHTML = '<div class="text-muted" style="padding:20px">Loading…</div>';
    try {
      const data = await API.getResult(filename);
      if (filename !== currentFile) return;        // another result was opened meanwhile
      result = data;
      level  = Grouping.clamp(data.level);
      checks = result.checks = Grouping.tidy(data.checks);
      overrides = data.overrides || {};
      locked = Object.fromEntries((data.locked || []).map(p => [p, true]));
      decided = new Set(data.decided || []);
      skippedFiles = new Set(data.deselectedGroups || []);
      picked = new Set();
      ignoredFiles = new Set(); hiddenFiles = new Set();
      (await API.get('/ignore')).forEach(e => leaveAlone(e.paths));
      usePlace(place);
      showAlike();
      regroup();
      goTo(place);
      loading = false;
      savePlace();
      await populateDropdown();
    } catch(e) {
      if (filename === currentFile) loading = false;
      if (wrap) wrap.innerHTML = '<div class="text-muted" style="padding:20px">Error: ' + escH(e.message) + '</div>';
    }
  }

  // Make the groups for the current level. Marks belong to files, not to groups, so
  // they stay as they are whichever way the files are grouped.
  function regroup() {
    const all = Grouping.groupsAt(result, level).filter(g => !allFiles(g).every(f => ignoredFiles.has(f.path)));
    groups = all.filter(g => knownVariants === 'only' ? g.variants : knownVariants === 'show' || !g.settled);
    hiddenKnown = all.filter(g => g.settled).length;
    showKnown();
    deselectedGroups = new Set(groups.filter(g => allFiles(g).some(f => skippedFiles.has(f.path))).map(g => g.source));
    applyDefaults();
    keepNewVariants();
    countShown();
    renderTypeChips();
    sortGroups(el('sort-groups')?.value || 'default');
  }

  // Marks for files that have none yet. Only a byte-for-byte copy is marked for removal
  // by itself; anything that merely looks alike is kept until the user decides.
  function applyDefaults() {
    groups.forEach(g => {
      const keptCopy = new Set();       // exact-copy codes of which one file is being kept
      const files = allFiles(g), code = f => f.md5 || (f.isSource || f.md5_match ? 'source' : f.path);
      files.forEach(f => { if (overrides[f.path] === 'keep') keptCopy.add(code(f)); });
      files.forEach(f => {
        if (overrides[f.path]) return;
        overrides[f.path] = keptCopy.has(code(f)) ? 'remove' : 'keep';
        keptCopy.add(code(f));
      });
    });
    // Marks made at another level can leave a group with nothing to keep. Never let regrouping do that.
    const emptied = groups.filter(g => allFiles(g).every(f => overrides[f.path] === 'remove'));
    emptied.forEach(g => { overrides[AutoSelect.best(allFiles(g)).path] = 'keep'; });
    if (emptied.length) toast(emptied.length + (emptied.length === 1 ? ' group had' : ' groups had') + ' every file marked for removal. One file is kept in each.', 'info', 5000);
  }

  // Ignored groups are left out, which the quick count while dragging can't see
  const countShown = () => showCount({ groups: groups.length, files: groups.reduce((n, g) => n + allFiles(g).length, 0) });

  let sliding = false;

  // ── How alike ─────────────────────────────────────────────────────────────
  function wireAlike() {
    const slider = el('alike-slider');
    if (!slider) return;
    let wait = null, frame = null;
    const changed = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = null; showAlike(); });
      clearTimeout(wait);
      wait = setTimeout(settle, 150);
    };
    const go = to => { level = Grouping.clamp(to); changed(); };
    slider.addEventListener('input', () => { sliding = true; go(Grouping.levelAt(Number(slider.value))); });
    slider.addEventListener('change', () => { sliding = false; });
    container.querySelectorAll('.alike-stop').forEach(b => b.addEventListener('click', () => go(Number(b.dataset.level))));

    // The checks. set() takes what changes and keeps the rest.
    const set = to => { checks = result.checks = Grouping.tidy({ ...checks, ...to }); changed(); };
    const swap = (list, i, v) => list.map((x, k) => k === i ? v : x);
    container.querySelectorAll('.check').forEach(box => {
      const i = Number(box.dataset.check), { least } = Grouping.CHECKS[i];
      const reach = v => set({ need: swap(checks.need, i, Grouping.needFor(Math.max(least, Math.min(100, v)), level)) });
      box.querySelector('.check-slider').addEventListener('input', e => reach(Number(e.target.value)));
      box.querySelector('.check-value').addEventListener('change', e => { if (e.target.value === '') showAlike(); else reach(Math.round(Number(e.target.value))); });
      box.querySelector('.check-on').addEventListener('change', e => {
        const on = swap(checks.on, i, e.target.checked), many = on.filter(Boolean).length;
        if (!many) { e.target.checked = true; return toast('At least one check has to stay on.', 'info', 3000); }
        // All that counted had to agree, or one more joins: keep it that way round
        const all = checks.agree === checks.on.filter(Boolean).length;
        set({ on, agree: all && many > 1 ? many : Math.min(checks.agree, many) });
      });
      box.querySelector('.check-only').addEventListener('click', () => set({ on: Grouping.CHECKS.map((c, k) => k === i), agree: 1 }));
    });
    container.querySelectorAll('[data-agree]').forEach(b => b.addEventListener('click', () => set({ agree: Number(b.dataset.agree) })));
    el('checks-reset').addEventListener('click', () => set(Grouping.STANDARD));
    el('checks-toggle').addEventListener('click', () => { localStorage.setItem('dnm-checks', checksOpen() ? 'closed' : 'open'); showAlike(); });
  }
  // On a low screen the toolbar would push the pictures out of sight, so there they start closed
  const checksOpen = () => (localStorage.getItem('dnm-checks') || (window.innerHeight >= 1050 ? 'open' : 'closed')) === 'open';

  const rememberView = file => file === currentFile && API.saveView(file, { level, checks, groupCount: groups.length });

  // A slider came to rest: show the new groups and remember the place for this result
  function settle() {
    _page = 0;
    regroup();
    slowCount = false;
    const file = currentFile;
    saveNow().then(() => rememberView(file)).then(populateDropdown).catch(e => toast(e.message, 'error'));
  }

  // Name, place and counts of the current level; cheap enough to run while dragging
  function showAlike() {
    const row = el('alike-row');
    if (!row || !result) return;
    const live = Grouping.canRegroup(result);
    row.classList.toggle('alike-off', !live);
    el('alike-slider').disabled = !live;
    el('checks-row').hidden = !live || !checksOpen();
    el('checks-toggle').hidden = !live;
    if (!live) {
      el('alike-name').textContent = 'Fixed groups';
      el('alike-hint').textContent = result.scanType === 'files' ? 'A file scan matches on names and exact copies' : 'This scan is from an older version. Scan again to use the slider.';
      el('alike-count').textContent = '';
      return;
    }
    const pct = Math.round(level * 100), stop = [...Grouping.STOPS].reverse().find(st => Math.round(st.level * 100) >= pct);
    if (!sliding) el('alike-slider').value = Grouping.placeOf(level);      // don't pull the knob from under the finger
    el('alike-slider').style.setProperty('--at', Grouping.placeOf(level) * 100 + '%');
    el('alike-name').textContent = stop.name + ' · ' + pct + '%' + (pct < 100 ? ' or more alike' : '');
    el('alike-hint').textContent = stop.hint;
    container.querySelectorAll('.alike-stop').forEach(b => b.classList.toggle('active', Number(b.dataset.level) === stop.level));
    showChecks();
    // In a very large result counting takes too long to do at every step; settle() does it then
    if (slowCount) return;
    const start = performance.now();
    showCount(Grouping.countAt(result, level));
    slowCount = performance.now() - start > 80;
  }
  let slowCount = false;

  // The numbers move along with the big slider, so it shows what that slider adjusts
  function showChecks() {
    const many = checks.on.filter(Boolean).length, own = !Grouping.isStandard(checks);
    const names = Grouping.CHECKS.filter((c, i) => checks.on[i]).map(c => c.name);
    el('checks-toggle').textContent = (many === 1 ? 'Only ' + names[0].toLowerCase() : checks.agree + ' of ' + many + ' checks must agree') + (checksOpen() ? ' ▴' : ' ▾');
    el('checks-toggle').classList.toggle('own', own);
    el('checks-toggle').setAttribute('aria-expanded', checksOpen());
    el('checks-reset').style.visibility = own ? '' : 'hidden';
    const same = level >= 1;             // byte for byte: the checks don't come into it
    el('checks-row').classList.toggle('unused', same);
    container.querySelectorAll('.check').forEach(box => {
      const i = Number(box.dataset.check), c = Grouping.CHECKS[i], number = Grouping.numberAt(checks, i, level);
      box.classList.toggle('off', !checks.on[i]);
      box.querySelector('.check-on').checked = checks.on[i];
      const slider = box.querySelector('.check-slider'), field = box.querySelector('.check-value');
      if (Number(slider.value) !== number) slider.value = number;
      slider.style.setProperty('--at', (number - c.least) / (100 - c.least) * 100 + '%');
      if (document.activeElement !== field || Number(field.value) !== number) field.value = number;
      slider.disabled = field.disabled = !checks.on[i] || same;
      box.querySelector('.check-only').disabled = many === 1 && checks.on[i];
    });
    container.querySelectorAll('[data-agree]').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.agree) === checks.agree);
      b.disabled = Number(b.dataset.agree) > many;
    });
  }

  function showCount(n) {
    const out = el('alike-count');
    if (out && Grouping.canRegroup(result)) out.textContent = n.groups.toLocaleString('en-GB') + (n.groups === 1 ? ' group · ' : ' groups · ') + n.files.toLocaleString('en-GB') + ' files';
  }

  function allFiles(g) {
    const si = g.source_info || {};
    return [
      { path:g.source, isSource:true, clip:si.clip, picture:si.picture, seconds:si.seconds, size:si.size, size_fmt:si.size_fmt, width:si.width, height:si.height, quality:si.quality, folderIndex:si.folderIndex, mtime:si.mtime_fmt, exif_date:si.exif_date, md5:si.md5 },
      ...(g.matches||[]).map(m=>({ path:m.path, isSource:false, size:m.size, size_fmt:m.size_fmt, width:m.width, height:m.height, quality:m.quality, folderIndex:m.folderIndex, mtime:m.mtime_fmt, exif_date:m.exif_date, md5:m.md5, md5_match:m.md5_match, score:m.score, seconds:m.seconds, clip:m.clip, picture:m.picture, like:m.like, differs:m.differs, found:m.found, overlap:m.overlap, distances:m.distances }))
    ];
  }

  async function populateDropdown() {
    const sel = el('review-result-select');
    if (!sel) return;
    try {
      const results = await API.getResults();
      sel.innerHTML = '<option value="">— Select result —</option>' +
        results.map((r,i) => '<option value="' + escH(r.filename) + '"' + (r.filename===currentFile?' selected':'') + '>' +
          (i===0?'★ ':'') + (r.scannedAt ? new Date(r.scannedAt).toLocaleString('en-GB') : r.filename) + ' (' + r.groupCount + ' groups)</option>'
        ).join('');
    } catch {}
  }

  function getVisible() {
    return groups.filter(g => {
      if (!visConf[g.confidenceLabel||'certain']) return false;
      if (showDeselOnly && !deselectedGroups.has(g.source)) return false;
      if (showMultiKeep||showNoSel) {
        const keeps = allFiles(g).filter(f=>overrides[f.path]!=='remove').length;
        if (showMultiKeep && keeps<=1) return false;
        if (showNoSel && keeps>0) return false;
      }
      // Match % filter
      if (_simMin > 0 || _simMax < 100) {
        const best = allFiles(g).reduce((b,f)=>{ const p=matchPct(f); return (p!==null&&p>b)?p:b; }, 0);
        if (_simMin > 0 && best < _simMin) return false;
        if (_simMax < 100 && best > _simMax) return false;
      }
      // Hi-fi filter
      if (_hifiOnly && !allFiles(g).some(f => bloatCheck(f, g, _hifiThr))) return false;
      if (!ReviewFilters.groupPasses(allFiles(g), find)) return false;
      return true;
    });
  }

  function sortGroups(mode) {
    groups.sort((a, b) => {
      const pctA = allFiles(a).reduce((best, f) => { const p = matchPct(f); return (p !== null && p > best) ? p : best; }, 0);
      const pctB = allFiles(b).reduce((best, f) => { const p = matchPct(f); return (p !== null && p > best) ? p : best; }, 0);
      const sizeA = allFiles(a).filter(f => overrides[f.path] === 'remove').reduce((s, f) => s + (f.size||0), 0);
      const sizeB = allFiles(b).filter(f => overrides[f.path] === 'remove').reduce((s, f) => s + (f.size||0), 0);
      const revA  = isReviewed(a) ? 1 : 0;
      const revB  = isReviewed(b) ? 1 : 0;
      switch (mode) {
        case 'pct-asc':    return pctA - pctB;
        case 'pct-desc':   return pctB - pctA;
        case 'size-desc':  return sizeB - sizeA;
        case 'files-desc': return allFiles(b).length - allFiles(a).length;
        case 'unreviewed': return revA - revB;
        default: return 0;
      }
    });
    _page = 0;
    renderPage();
  }

  function applyFilters() {
    renderPage();
  }

  function updateStats(visible) {
    const c2 = el('review-count');
    const deselCount = groups.filter(g => deselectedGroups.has(g.source)).length;
    if (c2) {
      c2.textContent = visible.length + ' of ' + groups.length + ' groups' + (deselCount ? ' · ' + deselCount + ' deselected' : '');
      // Bulk buttons act on shown groups only, so make a narrowed view obvious
      c2.classList.toggle('count-filtered', visible.length < groups.length);
    }

    let removeBytes = 0, removeCount = 0, reviewedCount = 0;
    for (const g of groups) {
      if (deselectedGroups.has(g.source)) continue;  // skipped by actions, so no savings
      for (const f of allFiles(g)) {
        if (overrides[f.path] === 'remove' && !locked[f.path]) { removeBytes += (f.size||0); removeCount++; }
      }
      if (isReviewed(g)) reviewedCount++;
    }
    const savingsEl = el('review-savings');
    if (savingsEl) {
      if (removeCount > 0) {
        const mb = (removeBytes / 1048576).toFixed(1);
        const gb = (removeBytes / 1073741824).toFixed(2);
        savingsEl.textContent = '🗑 ' + removeCount + ' files · ' + (removeBytes > 1073741824 ? gb + ' GB' : mb + ' MB');
      } else savingsEl.textContent = '';
    }
    const progEl = el('review-progress');
    if (progEl) progEl.textContent = reviewedCount > 0 ? '✓ ' + reviewedCount + '/' + groups.length + ' reviewed' : '';
  }

  // ── Render ────────────────────────────────────────────────────────────────
  function renderGroups() {
    _page = 0;
    renderPage();
  }

  function renderPage() {
    const wrap = el('review-groups');
    if (!wrap) return;
    wrap.innerHTML = '';

    const visible = getVisible();
    if (!visible.length) {
      wrap.innerHTML = '<div class="empty-state"><div style="font-size:32px">✓</div><p>No groups match current filters.</p></div>';
      updateStats(visible);
      drawPickBar();
      return;
    }

    const totalPages = Math.ceil(visible.length / PAGE_SIZE);
    _page = Math.max(0, Math.min(_page, totalPages - 1));
    const start = _page * PAGE_SIZE;
    const pageGroups = visible.slice(start, start + PAGE_SIZE);

    // Pagination controls
    const pag = document.createElement('div');
    pag.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:10px;padding:10px;font-size:13px;color:var(--text-2)';
    if (totalPages > 1) {
      pag.innerHTML =
        '<button class="btn btn-ghost btn-sm" id="page-prev"' + (_page===0?' disabled':'') + '>← Prev</button>' +
        '<span>Page ' + (_page+1) + ' of ' + totalPages + ' · showing ' + (start+1) + '–' + Math.min(start+PAGE_SIZE, visible.length) + ' of ' + visible.length + ' groups</span>' +
        '<button class="btn btn-ghost btn-sm" id="page-next"' + (_page>=totalPages-1?' disabled':'') + '>Next →</button>';
    }
    wrap.appendChild(pag);

    // Render only this page's groups
    const frag = document.createDocumentFragment();
    pageGroups.forEach(g => frag.appendChild(buildGroupEl(g)));
    wrap.appendChild(frag);

    // Bottom pagination too
    if (totalPages > 1) {
      const pag2 = pag.cloneNode(true);
      pag2.id = 'page-bottom';
      wrap.appendChild(pag2);
    }

    // Wire pagination buttons
    wrap.querySelectorAll('#page-prev, [id=page-prev]').forEach(b => b.onclick = () => { _page--; renderPage(); wrap.scrollIntoView(); });
    wrap.querySelectorAll('#page-next, [id=page-next]').forEach(b => b.onclick = () => { _page++; renderPage(); wrap.scrollIntoView(); });

    updateStats(visible);
    applyCardVisibility();
    drawPickBar();
  }

  /** Bring the group kept around this file on screen, on whatever page it is. */
  function showGroup(source) {
    const visible = getVisible(), k = visible.findIndex(g => g.source === source);
    if (k < 0) { toast('That group is hidden by the filters.', 'info', 4000); return; }
    const page = Math.floor(k / PAGE_SIZE);
    if (page !== _page) { _page = page; renderPage(); }
    const at = document.querySelectorAll('#review-groups .review-group')[k - page * PAGE_SIZE];
    at?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // Per-card match% visibility: hide individual cards below threshold
  function applyCardVisibility() {
    if (_simMin <= 0 && _simMax >= 100) return; // no per-card filter
    document.querySelectorAll('.rev-card').forEach(card => {
      const path = card.dataset.path;
      // Find the file and its match %
      for (const g of groups) {
        const f = allFiles(g).find(x => x.path === path);
        if (!f) continue;
        if (f.isSource) { card.style.display = ''; break; } // source always visible
        const pct = matchPct(f);
        if (pct === null) { card.style.display = ''; break; } // no data = show
        const inRange = (pct >= _simMin) && (pct <= _simMax);
        card.style.display = inRange ? '' : 'none';
        break;
      }
    });
  }

  function buildGroupEl(group) {
    const div = document.createElement('div');
    const isDesel = deselectedGroups.has(group.source);
    div.dataset.source = group.source;
    div.className = 'review-group' + (isDesel ? ' group-deselected' : '') + (focused === group.source ? ' focused' : '');
    div.dataset.groupId = group.id;
    const files = allFiles(group);
    const hasMd5 = files.some(f=>f.md5_match);
    const bigGroup = files.length > 20;

    // Common folder prefix for header
    const allPaths   = files.map(f => f.path);
    const common     = commonFolder(allPaths);
    const keptFile   = files.find(f => (overrides[f.path]||'keep') === 'keep');
    const keptName   = keptFile ? baseName(keptFile.path) : '';

    // Compute match % range for header
    const pcts = files.map(f => matchPct(f)).filter(p => p !== null);
    const minPct = pcts.length ? Math.min(...pcts) : null;
    const maxPct = pcts.length ? Math.max(...pcts) : null;
    const pctStr = isClipGroup(group) ? '' : minPct !== null
      ? (minPct === maxPct ? minPct + '%' : minPct + '–' + maxPct + '%')
      : '';
    const pctBadgeStyle = maxPct !== null
      ? (maxPct >= 95 ? 'color:#fff;background:rgba(34,197,94,0.7)' : maxPct >= 80 ? 'color:#fff;background:rgba(245,158,11,0.6)' : 'color:var(--text-3);background:var(--bg-4)')
      : '';

    const headerHtml = '<div class="review-group-header" style="justify-content:space-between;flex-wrap:wrap;gap:6px">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
      '<label class="group-select" title="Untick to skip this whole group when actions run">' +
        '<input type="checkbox" class="group-select-cb"' + (isDesel ? '' : ' checked') + '>' +
        '<span class="group-desel-label">' + (isDesel ? 'Skipped' : '') + '</span>' +
      '</label>' +
      ((group.matches||[]).length && group.matches.every(m => m.byHand) ? '' : '<span class="confidence-badge ' + (group.confidenceLabel||'certain') + '">' + (group.confidenceLabel||'certain') + '</span>') +
      '<span class="text-muted text-sm">' + files.length + ' files</span>' +
      (hasMd5 ? '<span class="badge-md5">MD5✓</span>' : '') +
      (group.variants ? '<span class="known-badge" title="You marked these as variants">' + group.variants + ' variants</span>' : '') +
      (group.duplicates ? '<span class="known-badge" title="You marked files in this group as duplicates">Marked duplicate</span>' : '') +
      (pctStr ? '<span style="font-size:11px;font-weight:700;padding:2px 7px;border-radius:10px;' + pctBadgeStyle + '">' + pctStr + '</span>' : '') +
      (bigGroup ? '<span style="background:var(--orange-bg);color:var(--orange);font-size:11px;font-weight:600;padding:2px 8px;border-radius:4px">⚠ Large group</span>' : '') +
      (files.length > 1 && new Set(files.map(f => f.path.replace(/[\\/][^\\/]+$/, ''))).size === 1
        ? '<span style="font-size:10px;color:var(--orange);padding:1px 5px;border-radius:3px;background:var(--orange-bg)" title="All files in the same folder — likely accidental copies">📁 Same folder</span>' : '') +
      (common ? '<span class="mono" style="font-size:10px;color:var(--text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:340px;direction:rtl;unicode-bidi:plaintext" title="' + escH(common) + '">' + escH(common) + '</span>' : '') +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:6px;flex-shrink:0">' +
      (keptName ? '<span style="color:var(--green);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:200px" title="' + escH(keptFile?.path||'') + '">✓ ' + escH(keptName) + '</span>' : '') +
      (canMark(group) ? '<select class="select select-sm mark-group" aria-label="What the files of this group are to each other" title="What the files of this group are to each other. It is remembered in every scan.">' +
        '<option value="">Mark group…</option>' + (isClipGroup(group) ? '' : '<option value="duplicate">All duplicates</option><option value="variant">All variants</option>') +
        '<option value="unrelated">Not related</option>' + (group.variants || group.duplicates ? '<option value="none">Remove marks</option>' : '') + '</select>' : '') +
      '<button class="btn btn-ghost btn-xs ignore-group-btn" title="Set this group aside to look at later. Find it under Remembered.">🕓 Later</button>' +
      '<button class="btn btn-ghost btn-xs collapse-group-btn" title="Collapse/expand">' + (collapsed.has(group.source) ? '▸' : '▾') + '</button>' +
      '</div>' +
    '</div>';

    // A picture outside this group that is like one in it: said here, never settled silently
    const also = group.alsoLike || [], nameOf = p => p.split(/[\\/]/).pop();
    const alsoHtml = also.length ? '<div class="also-like"><span>' +
        (also.length === 1 ? '1 picture outside this group is like one in it, but not like all of them:' : also.length + ' pictures outside this group are like one in it, but not like all of them:') + '</span>' +
      also.slice(0, 12).map((a, k) => '<button class="also-like-file" data-also="' + k + '" title="' + escH(a.path + '\nis like ' + nameOf(a.like) + (a.group ? '\nClick to see the group it is in' : '\nIt is in no other group')) + '">' +
        '<img loading="lazy" src="/api/thumbnail?path=' + encodeURIComponent(a.path) + '" alt="">' + escH(nameOf(a.path)) + '</button>').join('') +
      (also.length > 12 ? '<span>and ' + (also.length - 12) + ' more</span>' : '') + '</div>' : '';

    const cardsHtml = '<div class="review-cards-row"' + (collapsed.has(group.source) ? ' style="display:none"' : '') + '>' +
      files.map(f => buildCardHTML(f, group)).join('') +
      '</div>';

    // A file of this group is a clip of a longer video elsewhere, or has clips elsewhere
    const cuts = group.clips || [];
    const cutsHtml = cuts.length ? '<div class="also-like"><span>Longer videos and clips outside this group:</span>' +
      cuts.slice(0, 12).map((c, k) => '<button class="also-like-file" data-cut="' + k + '" title="' + escH(c.path + '\n' +
        (c.longer ? nameOf(c.of) + ' is ' + spanOf(c) + ' of this longer video' : 'This is ' + spanOf(c) + ' of ' + nameOf(c.of)) +
        (c.group ? '\nClick to see the group it is in' : '\nIt is in no other group')) + '">' +
        '<img loading="lazy" src="/api/thumbnail?path=' + encodeURIComponent(c.path) + '" alt=""><span>' +
        (c.longer ? 'Longer video' : 'Clip') + ' ' + spanOf(c) + '</span> ' + escH(nameOf(c.path)) + '</button>').join('') +
      (cuts.length > 12 ? '<span>and ' + (cuts.length - 12) + ' more</span>' : '') + '</div>' : '';

    div.innerHTML = headerHtml + cardsHtml + alsoHtml + cutsHtml;
    div.querySelectorAll('[data-cut]').forEach(b => b.addEventListener('click', () => {
      const to = cuts[Number(b.dataset.cut)].group;
      if (to) showGroup(to); else toast('It is in no other group.', 'info', 4000);
    }));
    div.querySelectorAll('[data-also]').forEach(b => b.addEventListener('click', () => {
      const to = also[Number(b.dataset.also)].group;
      if (to) showGroup(to); else toast('It is in no other group. A looser level may bring it in.', 'info', 4000);
    }));

    div.querySelectorAll('.rev-card').forEach(card => {
      const path = card.dataset.path;
      // Stop Shift-click from selecting text on the page
      card.addEventListener('mousedown', e => { if (e.shiftKey) e.preventDefault(); });
      card.addEventListener('click', e => {
        if (e.target.closest('button, .card-pick')) return;
        if (locked[path]) return;
        const next = overrides[path]==='keep' ? 'remove' : 'keep';
        if (e.shiftKey && cardAnchor) {
          // Like a file explorer: every shown picture from the last click to this one gets this mark
          ReviewFilters.rangeBetween(shownCardPaths(), cardAnchor, path)
            .forEach(p => { if (!locked[p]) { overrides[p] = next; decided.add(p); } });
        } else {
          overrides[path] = next;
          decided.add(path);
          cardAnchor = path;
        }
        saveSoon();
        updateCard(card, path, card.dataset.conf);
        applyFilters();
      });
      card.querySelector('.btn-lock')?.addEventListener('click', e => {
        e.stopPropagation();
        locked[path] = !locked[path];
        if (locked[path]) overrides[path] = 'keep';
        decided.add(path);
        saveSoon();
        updateCard(card, path, card.dataset.conf);
        applyFilters();
      });
      card.querySelector('.card-pick input')?.addEventListener('change', e => {
        if (e.target.checked) picked.add(path); else picked.delete(path);
        card.classList.toggle('picked', e.target.checked);
        drawPickBar();
      });
    });
    div.querySelector('.mark-group')?.addEventListener('change', e => markFiles(e.target.value, files));

    // Group select checkbox: unticked groups are skipped entirely by actions
    // Shift-click ticks or unticks every shown group from the last ticked one to this one.
    div.querySelector('.group-select-cb')?.addEventListener('click', e => {
      const checked = e.target.checked;
      const range = e.shiftKey && groupAnchor
        ? ReviewFilters.rangeBetween(shownGroupSources(), groupAnchor, group.source)
        : [group.source];
      if (!e.shiftKey || !groupAnchor) groupAnchor = group.source;
      const bySrc = new Map(groups.map(g => [g.source, g]));
      range.forEach(src => { const g = bySrc.get(src); if (g) setGroupSelected(g, checked); });
      persistDeselected();
      if (showDeselOnly) { applyFilters(); return; }
      container.querySelectorAll('.review-group').forEach(d => {
        const g = groups.find(x => x.id === d.dataset.groupId);
        if (g && range.includes(g.source)) syncGroupEl(d, g);
      });
      updateStats(getVisible());
    });

    // Ignore group button
    div.querySelector('.ignore-group-btn')?.addEventListener('click', async () => {
      await setAside([files]);
      toast('Set aside. Find it under Remembered.', 'success', 3000);
    });

    // Collapse toggle
    div.querySelector('.collapse-group-btn')?.addEventListener('click', () => {
      const cards = div.querySelector('.review-cards-row');
      if (cards) {
        const open = cards.style.display === 'none';
        if (open) collapsed.delete(group.source); else collapsed.add(group.source);
        cards.style.display = open ? '' : 'none';
        div.querySelector('.collapse-group-btn').textContent = open ? '▾' : '▸';
      }
    });

    div.querySelectorAll('.rev-card').forEach((card, i) => {
      const path = card.dataset.path;
      // Click thumbnail to zoom
      card.querySelector('.rev-thumb')?.addEventListener('click', e => {
        e.stopPropagation();
        const overlay = document.getElementById('zoom-overlay');
        const img = document.getElementById('zoom-img');
        const img2 = document.getElementById('zoom-img2');
        const info = document.getElementById('zoom-info');
        if (!overlay || !img) return;
        const thumbUrl = '/api/thumbnail?path=' + encodeURIComponent(path) + '&full=1';
        const f = allFiles(group).find(x => x.path === path);
        const label = baseName(path) + (f?.size_fmt ? ' · ' + f.size_fmt : '') + (f?.width ? ' · ' + f.width + '×' + f.height : '');

        if (overlay.style.display === 'flex' && img.src && !img.src.endsWith('#')) {
          // Already zoomed — add as second image for side-by-side
          if (img2) {
            img2.src = thumbUrl;
            img2.style.display = '';
            img.style.maxWidth = '45vw';
            if (info) info.textContent = 'Side-by-side comparison';
          }
        } else {
          // First image — show zoom overlay
          img.src = thumbUrl;
          if (img2) { img2.style.display = 'none'; img2.src = ''; }
          img.style.maxWidth = '95vw';
          if (info) info.textContent = label;
          overlay.style.display = 'flex';
        }
      });
      card.querySelector('.btn-use-name')?.addEventListener('click', async e => {
        e.stopPropagation();
        // Find the kept file in this group
        const samePicture = new Set(files.filter(f => f.picture === files[i].picture).map(f => f.path));
        const keptCard = [...card.closest('.review-group').querySelectorAll('.rev-card')].find(c =>
          samePicture.has(c.dataset.path) && (overrides[c.dataset.path] || 'keep') === 'keep'
        );
        if (!keptCard) { toast('No kept file in this group', 'info'); return; }
        const keptPath = keptCard.dataset.path;
        const newName  = baseName(path);
        if (baseName(keptPath) === newName) { toast('Same name already', 'info'); return; }
        if (!await confirm('Rename kept file', baseName(keptPath) + ' → ' + newName, 'Rename')) return;
        try {
          const r = await fetch('/api/rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filePath: keptPath, newName })
          }).then(r => r.json());
          if (r.ok) {
            toast('Renamed to ' + newName, 'success', 2000);
            // Update the card display
            const nameEl = keptCard.querySelector('.rev-meta-name');
            if (nameEl) nameEl.textContent = newName;
          } else { toast(r.error || 'Rename failed', 'error'); }
        } catch(err) { toast(err.message, 'error'); }
      });
      card.querySelector('.btn-ignore-image')?.addEventListener('click', async e => {
        e.stopPropagation();
        await setAside([[files.find(f => f.path === path)]]);
        toast('Image ignored. It is locked, so clean-up leaves it alone', 'success', 1500);
      });
      card.querySelector('.btn-view')?.addEventListener('click', e => {
        e.stopPropagation();
        fetch('/api/open-image?path=' + encodeURIComponent(path));
      });
      card.querySelector('.btn-open')?.addEventListener('click', e => {
        e.stopPropagation();
        fetch('/api/open-file?path=' + encodeURIComponent(path)).catch(()=>{});
      });
      card.querySelector('.btn-filter-folder')?.addEventListener('click', async e => {
        e.stopPropagation();
        const dir = ReviewFilters.folderOf(path);
        if (!dir) return;
        const inp = el('folder-sel-input');
        if (inp) inp.value = dir;
        if (!await confirm('Filter folder', 'Remove all groups containing files from:\n' + dir + '?', 'Remove')) return;
        try {
          const r = await API.filterResult(currentFile, 'folder', path.slice(0, dir.length + 1));
          toast('Removed ' + r.removed + ' groups from ' + (baseName(dir) || dir), 'success');
          await loadFile(currentFile);
        } catch(ex) { toast(ex.message, 'error'); }
      });
    });

    return div;
  }

  function setGroupSelected(group, selected) {
    allFiles(group).forEach(f => { if (selected) skippedFiles.delete(f.path); else skippedFiles.add(f.path); });
    if (selected) deselectedGroups.delete(group.source);
    else deselectedGroups.add(group.source);
  }

  // Quiet save after a single checkbox toggle (the 💾 button toasts; this should not)
  function persistDeselected() {
    if (!currentFile) return;
    saveNow();
  }

  function syncGroupEl(div, group) {
    const isDesel = deselectedGroups.has(group.source);
    div.classList.toggle('group-deselected', isDesel);
    const cb = div.querySelector('.group-select-cb');
    if (cb) cb.checked = !isDesel;
    const lbl = div.querySelector('.group-desel-label');
    if (lbl) lbl.textContent = isDesel ? 'Skipped' : '';
  }

  // Ignoring belongs to the file, not to the group it was in when the slider stood there:
  // an ignored file that turns up in another group is kept and locked, so nothing happens
  // to it unless the user unlocks it. A group of only ignored files isn't shown at all.
  function leaveAlone(paths) {
    if (paths.length === 1) hiddenFiles.add(paths[0]);
    paths.forEach(p => { ignoredFiles.add(p); locked[p] = true; overrides[p] = 'keep'; });
  }

  // Groups as lists of files. One file is a picture ignored by itself.
  async function setAside(sets) {
    try { await API.post('/ignore', { groups: sets.map(files => ({ paths: files.map(f => f.path), codes: files.map(f => f.md5 || null) })) }); }
    catch (e) { toast(e.message, 'error'); return false; }
    sets.forEach(files => leaveAlone(files.map(f => f.path)));
    regroupHere();
    persistDeselected();
    return true;
  }

  // Regroup without losing the page the user is on
  function regroupHere() {
    const page = _page;
    regroup();
    if (page) { _page = page; renderPage(); }
  }

  // ── What pictures are to each other ───────────────────────────────────────
  // Only files whose contents were read can be recognised again in a later scan
  const canMark = group => Grouping.canRegroup(result) && !(result.fixed || []).includes(group) && allFiles(group).every(f => f.md5);

  function wireMarks() {
    container.querySelectorAll('[data-known]').forEach(b => b.addEventListener('click', () => {
      knownVariants = b.dataset.known;
      localStorage.setItem('review.knownVariants', knownVariants);
      if (result) { _page = 0; regroup(); } else showKnown();
    }));
    showKnown();
    el('remembered-btn')?.addEventListener('click', () => Remembered.open(takeBack));
    el('pick-bar')?.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (!b.dataset.kind) { picked = new Set(); renderPage(); return; }
      const { files, rest } = pickedFiles();
      markFiles(b.dataset.kind, files, b.dataset.rest ? rest : undefined);
    });
  }

  function showKnown() {
    container.querySelectorAll('[data-known]').forEach(b => {
      b.classList.toggle('active', b.dataset.known === knownVariants);
      b.setAttribute('aria-pressed', b.dataset.known === knownVariants);
    });
    const note = el('known-note');
    if (note) note.textContent = knownVariants === 'hide' && hiddenKnown ? hiddenKnown + (hiddenKnown === 1 ? ' group' : ' groups') + ' hidden' : '';
  }

  // The picked files on the page, and the others of their group when they are all from one
  function pickedFiles() {
    const from = groups.filter(g => allFiles(g).some(f => picked.has(f.path)));
    const all = from.flatMap(allFiles);
    return { files: all.filter(f => picked.has(f.path)), rest: from.length === 1 ? all.filter(f => !picked.has(f.path)) : [], groups: from };
  }

  function drawPickBar() {
    const bar = el('pick-bar');
    if (!bar) return;
    const { files, rest, groups: from } = pickedFiles(), clips = from.some(isClipGroup);
    // Picks that left the page with a regroup are no picks any more
    picked = new Set(files.map(f => f.path));
    bar.classList.toggle('hidden', !files.length);
    const button = (kind, label, withRest) => '<button class="btn btn-ghost btn-sm" data-kind="' + kind + '"' + (withRest ? ' data-rest="1"' : '') + '>' + label + '</button>';
    const other = new Set(files.map(f => f.md5)).size > 1;
    bar.innerHTML = '<strong>' + files.length + ' picked</strong>' +
      (other ? '<span class="pick-set"><span>With each other</span>' + (clips ? '' : button('duplicate', 'Duplicates') + button('variant', 'Variants')) + button('unrelated', 'Not related') + '</span>' : '') +
      (rest.length ? '<span class="pick-set"><span>With the rest of the group</span>' + (clips ? '' : button('duplicate', 'Duplicates', true) + button('variant', 'Variants', true)) + button('unrelated', 'Not related', true) + '</span>' : '') +
      '<button class="btn btn-ghost btn-sm">Clear</button>';
  }

  // Choices made before pictures were marked as variants may leave a variant with nothing to
  // keep. So the first time a result is seen with new marks, one file of each is kept.
  function keepNewVariants() {
    const newest = result.known?.marks.map(m => m.id).join(' ') || '', key = 'review.marksSeen';
    let seen = {};
    try { seen = JSON.parse(localStorage.getItem(key)) || {}; } catch {}
    if ((seen[currentFile] || '') === newest) return;
    if (newest) seen[currentFile] = newest; else delete seen[currentFile];
    localStorage.setItem(key, JSON.stringify(seen));
    for (const g of Grouping.groupsAt(result, level)) if (g.variants) for (const files of AutoSelect.pictures(allFiles(g)))
      if (files.every(f => overrides[f.path] === 'remove')) Object.assign(overrides, AutoSelect.keepBest(files), files.length === 1 ? { [files[0].path]: 'keep' } : {});
  }

  const SAID = { duplicate: 'Marked as duplicates', variant: 'Marked as variants', unrelated: 'Marked as not related', none: 'Marks removed' };
  async function markFiles(kind, files, rest) {
    if (!kind) return;
    const send = list => list.map(f => ({ code: f.md5, path: f.path })), file = currentFile;
    try {
      const { known } = await API.post('/relations', { kind, a: send(files), b: rest && send(rest), result: file });
      if (file !== currentFile) return;
      result.known = known;
      picked = new Set();
      regroupHere();
      toast(SAID[kind] + '. ' + (kind === 'none' ? 'The groups follow the finding again.' : 'Remembered in every scan.'), 'success', 3000);
      await saveNow();
      await rememberView(file);
    } catch (e) { toast(e.message, 'error'); renderPage(); }
  }

  // Something was put back or a mark was removed under Remembered
  async function takeBack() {
    if (!currentFile || !result) return;
    const file = currentFile, was = ignoredFiles;
    try {
      const [entries, { known }] = await Promise.all([API.get('/ignore'), API.get('/relations/in/' + encodeURIComponent(file))]);
      if (file !== currentFile) return;
      if (Grouping.canRegroup(result)) result.known = known;
      ignoredFiles = new Set(); hiddenFiles = new Set();
      entries.forEach(e => leaveAlone(e.paths));
      was.forEach(p => { if (!ignoredFiles.has(p)) delete locked[p]; });
      regroupHere();
      persistDeselected();
    } catch (e) { toast(e.message, 'error'); }
  }

  // Name quality scoring — higher = better, more descriptive name
  function nameScore(filename) {
    const name = filename.replace(/\.[^.]+$/, ''); // strip extension
    // Hash-like: 16+ hex chars
    if (/^[0-9a-f]{16,}$/i.test(name)) return 0;
    // UUID-like
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(name)) return 0;
    // Pure random alphanumeric (no separators, no words)
    if (/^[A-Za-z0-9]{20,}$/.test(name) && !/[aeiou]{2,}/i.test(name)) return 1;
    // Timestamp-only names
    if (/^\d{4}[-_]?\d{2}[-_]?\d{2}[-_T]?\d{0,6}/.test(name) && name.replace(/[\d_\-T]/g, '').length < 5) return 2;
    // Copy pattern: "file (1)", "file - Copy", "file_copy"
    if (/[\(\[]\d+[\)\]]|\.\d+$|[_\- ](copy|kopie|\d+)$/i.test(name)) return 2;
    // Short generic name
    if (name.length < 6) return 2;
    // Contains recognizable words (has vowels, separators, reasonable length)
    const words = name.split(/[-_ .]+/).filter(w => w.length > 2);
    if (words.length >= 2) return 4; // multiple words = descriptive
    if (words.length === 1 && words[0].length > 5) return 3;
    return 2; // default
  }

  function nameLabel(score) {
    if (score <= 0) return 'hash';
    if (score <= 1) return 'random';
    if (score <= 2) return '';
    return '';
  }

  const matchPct = file => Grouping.percent(file);

  // A group of a longer video and clips out of it. Choices that keep one file and remove the
  // rest skip it, since that one could be a clip. Auto-select best keeps the longer video.
  const isClipGroup = group => group.confidenceLabel === 'clip';

  const clock = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, two = n => String(n).padStart(2, '0');
    return (h ? h + ':' + two(m) : m) + ':' + two(s % 60); };
  const spanOf = c => clock(c.start) + ' to ' + clock(c.start + c.seconds);

  function matchDetail(file) {
    if (file.md5_match) return 'The same file, byte for byte';
    if (file.clip) return 'This video is ' + spanOf(file.clip) + ' of ' + baseName(file.clip.of);
    const pct = matchPct(file);
    return pct === null ? '' : pct + '% like ' + (file.like ? baseName(file.like) : 'the first file of the group') + (file.differs ? ' (' + file.differs + ')' : '');
  }

  // What each check found between this file and the first of its group; faint where it fell short
  function checkRow(file) {
    if (!file.found) return '';
    const cells = Grouping.CHECKS.map((c, i) => {
      const v = file.found[i], unknown = v === Grouping.UNKNOWN, reached = !unknown && v >= Grouping.numberAt(checks, i, level);
      return '<span class="' + (reached && checks.on[i] ? 'yes' : 'no') + '" title="' + c.name + ': ' + (unknown ? 'nothing to go by in these pictures' : v + '% alike') + '">' +
        c.name.split(' ').pop().toLowerCase() + ' <b>' + (unknown ? '–' : v) + '</b></span>';
    });
    return '<tr><td class="rml">Checks</td><td class="found">' + cells.join(' ') + '</td></tr>';
  }

  function bloatCheck(file, group, threshold) {
    const thr = threshold ?? 1.5;
    if (isClipGroup(group)) return false;       // a longer video is always the bigger file
    const fileMp = (file.width && file.height) ? file.width * file.height : 0;
    if (!fileMp || !file.size) return false;
    return allFiles(group).some(other => {
      if (other.path === file.path) return false;
      const otherMp = (other.width && other.height) ? other.width * other.height : 0;
      return otherMp > fileMp && file.size >= thr * (other.size || 1);
    });
  }

  // choose() gives the groups it is about. Measuring can take a while, and when a slider moved
  // meanwhile it is asked again, so marks are only ever made for the groups on screen.
  // Resolves to false when another result was opened. Locked files keep their mark.
  async function autoSelect(choose) {
    const file = currentFile;
    let chosen, now;
    do {
      now = groups; chosen = choose();
      if (!await measureMissing(chosen) || file !== currentFile) return false;
    } while (now !== groups);
    const marks = AutoSelect.marks(chosen, groups, overrides, allFiles);
    for (const path of Object.keys(marks)) if (locked[path]) delete marks[path];
    Object.assign(overrides, marks);
    chosen.flatMap(allFiles).forEach(f => decided.add(f.path));
    return true;
  }

  // A scan measures the pictures that are alike under the standard settings. Looser ones can
  // bring in others, which are measured here, once.
  async function measureMissing(chosen) {
    const facts = new Map((result.files || []).map(f => [f.path, f]));
    const missing = chosen.flatMap(allFiles).map(f => f.path).filter(p => facts.has(p) && facts.get(p).quality === undefined && !isVideoPath(p));
    if (!missing.length) return true;
    if (missing.length > 50) toast('Measuring the quality of ' + missing.length.toLocaleString('en-GB') + ' pictures first…', 'info', 5000);
    try {
      const found = await API.measure(currentFile, missing);
      const put = f => { if (f.path in found) f.quality = found[f.path]; };
      result.files.forEach(put);
      groups.forEach(g => { if (g.source in found) g.source_info.quality = found[g.source]; (g.matches || []).forEach(put); });
      return true;
    } catch (e) { toast(e.message, 'error'); return false; }
  }

  // How much of the picture a file holds next to the best one of its group
  function qualityRow(file, group) {
    const files = allFiles(group).filter(f => f.picture === file.picture);
    if (!file.quality || !files.every(f => f.quality) || files.every(f => f.md5 === file.md5)) return '';
    const holds = AutoSelect.holds(files), less = Math.max(...holds) - holds[files.findIndex(f => f.path === file.path)];
    const best = AutoSelect.best(files).path === file.path;
    const text = best ? 'best' : less <= AutoSelect.NO_LESS ? 'as good as the best' : less <= 2 ? 'a little less' : 'clearly less';
    return '<tr><td class="rml">Quality</td><td' + (best ? ' style="color:#4ade80"' : '') + '>' + text + '</td></tr>';
  }

  // Compute "best" values across all files in a group for green highlighting
  function groupBests(group) {
    const files = allFiles(group);
    let bestSize = -1, bestMp = -1, bestDate = -1;
    for (const f of files) {
      if ((f.size || 0) > bestSize) bestSize = f.size || 0;
      const mp = (f.width && f.height) ? f.width * f.height : 0;
      if (mp > bestMp) bestMp = mp;
      const exifD  = f.exif_date ? new Date(f.exif_date).getTime() : NaN;
      const mtimeD = f.mtime     ? new Date(f.mtime).getTime()     : NaN;
      const d = !isNaN(exifD) ? exifD : (!isNaN(mtimeD) ? mtimeD : 0);
      if (d > bestDate) bestDate = d;
    }
    // Count ties — if >1 file shares the best, it's a tie (same stat = different highlight)
    const sizeCount = bestSize > 0 ? files.filter(f => (f.size||0) >= bestSize).length : 0;
    const mpCount   = bestMp   > 0 ? files.filter(f => (f.width&&f.height?f.width*f.height:0) >= bestMp).length : 0;
    const dateCount = bestDate > 0 ? files.filter(f => {
      const d = f.exif_date ? new Date(f.exif_date).getTime() : (f.mtime ? new Date(f.mtime).getTime() : 0);
      return d >= bestDate;
    }).length : 0;
    return { bestSize, bestMp, bestDate, sizeCount, mpCount, dateCount };
  }

  function buildCardHTML(file, group) {
    const path     = file.path;
    const sel      = overrides[path] || 'keep';
    const isLock   = locked[path];
    const conf     = group.confidenceLabel || 'certain';
    const cls      = isLock ? 'locked' : sel;
    const name     = baseName(path);
    const fullDir  = path.slice(0, path.length - name.length - 1);
    const isFileScan = !file.width && !file.height && !file.exif_date;
    const thumb    = '/api/thumbnail?path=' + encodeURIComponent(path);

    const pct       = matchPct(file);
    const pctCls    = file.clip || pct === null ? '' : pct >= 95 ? 'high' : pct >= 80 ? 'mid' : '';
    const pctLabel  = file.clip ? spanOf(file.clip) : (pct !== null && !file.md5_match) ? pct + '%' : '';
    const isHifi    = bloatCheck(file, group, window._bloatThreshold ?? 1.5);

    // EXIF vs mtime warning (>30 days apart)
    let exifWarn = false;
    if (file.exif_date && file.mtime) {
      const d1 = new Date(file.exif_date).getTime(), d2 = new Date(file.mtime).getTime();
      if (!isNaN(d1) && !isNaN(d2) && Math.abs(d1 - d2) > 30 * 864e5) exifWarn = true;
    }

    // Badge text (old full-width status bar style)
    const actionLabel = isLock ? '🔒 LOCKED'
      : sel === 'keep' ? '✓ KEEP'
      : removeLabel(conf);
    const md5badge  = file.md5_match ? ' <span class="badge-md5">MD5✓</span>' : '';
    const hifiBadge  = isHifi  ? ' <span class="hifi-badge" title="Lower resolution but larger file — may be higher quality (less compression, lossless format)">Hi-fi ★</span>' : '';
    const pctDetail = matchDetail(file);
    const pctBadge  = pctLabel ? ' <span class="sim-badge ' + pctCls + '" title="' + escH(pctDetail) + '">' + pctLabel + '</span>' : '';
    const filetypeBadge = (!file.md5_match && file.matchType)
      ? ' <span style="font-size:10px;opacity:.7">' + escH(file.matchType) + '</span>' : '';

    // Labeled metadata rows — fixed label column, values aligned
    const bests   = groupBests(group);
    const fileMp  = (file.width && file.height) ? file.width * file.height : 0;

    const isBestSize = (file.size || 0) >= bests.bestSize && bests.bestSize > 0;
    const isBestMp   = fileMp >= bests.bestMp && bests.bestMp > 0;
    const exifD   = file.exif_date ? new Date(file.exif_date).getTime() : NaN;
    const mtimeD  = file.mtime     ? new Date(file.mtime).getTime()     : NaN;
    const fileMs  = !isNaN(exifD) ? exifD : (!isNaN(mtimeD) ? mtimeD : 0);
    const isBestDate = fileMs > 0 && fileMs >= bests.bestDate;

    // Color: unique best = green, tied best = blue, normal = text-2
    const statStyle = (isBest, count) => {
      if (!isBest) return '';
      return count === 1
        ? ' style="color:#4ade80"'           // unique best — soft green
        : ' style="color:#60a5fa"';          // tied best   — soft blue
    };

    const dims  = (file.width && file.height) ? file.width + '×' + file.height : '—';
    const mpStr = fileMp ? (fileMp/1e6).toFixed(1) + ' MP' : null;

    // Date rows
    const fileDateStr = file.mtime     || null;
    const exifDateStr = file.exif_date || null;

    const fileDateStyle = statStyle(isBestDate && new Date(fileDateStr||0).getTime()===bests.bestDate, bests.dateCount);
    const exifDateStyle = statStyle(isBestDate && new Date(exifDateStr||0).getTime()===bests.bestDate, bests.dateCount);

    const dateRows = (fileDateStr && exifDateStr && fileDateStr !== exifDateStr)
      ? '<tr><td class="rml">File date</td><td' + fileDateStyle + '>' + escH(fileDateStr) + '</td></tr>'
        + '<tr><td class="rml">EXIF date</td><td' + exifDateStyle + '>' + escH(exifDateStr)
        + (exifWarn ? ' <span style="color:var(--orange)">⚠</span>' : '') + '</td></tr>'
      : '<tr><td class="rml">' + (exifDateStr ? 'EXIF date' : 'File date') + '</td><td'
        + statStyle(isBestDate, bests.dateCount) + '>'
        + escH(exifDateStr || fileDateStr || '—') + '</td></tr>';

    const rows = '<table class="rev-meta-table"><tbody>'
      + '<tr><td class="rml">Size</td><td' + statStyle(isBestSize, bests.sizeCount) + '>' + (file.size_fmt||'—') + '</td></tr>'
      + (isFileScan ? '' : '<tr><td class="rml">Dimensions</td><td' + statStyle(isBestMp, bests.mpCount) + '>'
          + dims + (mpStr ? ' · ' + mpStr : '') + '</td></tr>')
      + (file.seconds ? '<tr><td class="rml">Length</td><td>' + clock(file.seconds) + '</td></tr>' : '')
      + dateRows
      + qualityRow(file, group)
      + checkRow(file)
      + '</tbody></table>';

    // Build HTML using array join to avoid quote escaping issues
    const isIgnoredFile = hiddenFiles.has(path);
    const parts = [
      '<div class="rev-card ' + cls + (picked.has(path) ? ' picked' : '') + (isIgnoredFile ? ' card-ignored' : '') + '" data-path="' + escH(path) + '" data-conf="' + conf + '"' + (isIgnoredFile ? ' style="display:none"' : '') + '>',

        // Full-width status bar (old layout)
        '<div class="rev-card-status ' + cls + '" style="display:flex;align-items:center;gap:5px;flex-wrap:nowrap"><span class="action-text">' + actionLabel + '</span>' + (md5badge||filetypeBadge) + hifiBadge + pctBadge +
          (file.picture ? ' <span class="known-badge">Variant ' + file.picture + '</span>' : '') +
          (canMark(group) ? '<label class="card-pick" title="Pick, to say what this picture is to others"><input type="checkbox" aria-label="Pick ' + escH(name) + '"' + (picked.has(path) ? ' checked' : '') + '></label>' : '') + '</div>',

        // Thumbnail
        isFileScan
          ? '<div class="rev-thumb-wrap rev-thumb-file">' + fileIcon(name) + '</div>'
          : file.clip
            // The clip and the longer video at the same moment, to see at a glance whether it's right
            ? '<div class="rev-thumb-wrap rev-moments">' +
              [[path, file.clip.seconds / 2, 'This clip'], [file.clip.of, file.clip.start + file.clip.seconds / 2, 'Longer video at ' + clock(file.clip.start + file.clip.seconds / 2)]]
                .map(([p, at, label], k) => '<figure><img' + (k ? '' : ' class="rev-thumb"') + ' src="/api/thumbnail?path=' + encodeURIComponent(p) + '&at=' + at.toFixed(1) + '" loading="lazy" alt=""><figcaption>' + label + '</figcaption></figure>').join('') + '</div>'
          : isVideoPath(name)
            // Video: try ffmpeg thumbnail first, fall back to browser <video> element
            ? '<div class="rev-thumb-wrap">'
              + '<img class="rev-thumb" src="' + thumb + '" loading="lazy" '
              + 'onerror="this.style.display=&quot;none&quot;;this.nextElementSibling.style.display=&quot;&quot;" '
              + 'alt="' + escH(name) + '">'
              + '<video class="rev-thumb" style="display:none;width:100%;height:100%;object-fit:cover" '
              + 'src="/api/stream?path=' + encodeURIComponent(path) + '" preload="metadata" muted '
              + 'onerror="this.style.display=&quot;none&quot;;this.nextElementSibling.style.display=&quot;flex&quot;">'
              + '</video>'
              + '<div class="rev-thumb-placeholder" style="display:none">🎬</div>'
              + '</div>'
            // Image: standard img with fallback
            : '<div class="rev-thumb-wrap"><img class="rev-thumb" src="' + thumb + '" loading="lazy" '
              + 'onerror="this.style.display=&quot;none&quot;;this.nextElementSibling.style.display=&quot;flex&quot;" '
              + 'alt="' + escH(name) + '"><div class="rev-thumb-placeholder" style="display:none">'
              + '🖼</div></div>',

        // Filename + full path + metadata table
        '<div class="rev-meta">',
          '<div class="rev-meta-name' + (String(find.name||'').trim() && ReviewFilters.nameMatches(path, find.name) ? ' name-hit' : '') + '">' + escH(name) +
          (nameScore(name) <= 1 ? ' <span style="font-size:9px;color:var(--orange);opacity:0.7">' + nameLabel(nameScore(name)) + '</span>' : '') +
          '</div>',
          '<div class="rev-meta-dir" title="' + escH(fullDir) + '">' + escH(fullDir) + '</div>',
          rows,
        '</div>',

        // Action buttons
        '<div class="rev-card-btns">',
          '<button class="btn btn-ghost btn-xs btn-lock" title="' + (isLock?'Unlock':'Lock') + '">' + (isLock?'🔒':'🔓') + '</button>',
          '<button class="btn btn-ghost btn-xs btn-view" title="Open image in default viewer">👁</button>',
          '<button class="btn btn-ghost btn-xs btn-open" title="Show in folder">📂</button>',
          '<button class="btn btn-ghost btn-xs btn-filter-folder" title="Filter folder from results">－</button>',
          '<button class="btn btn-ghost btn-xs btn-ignore-image" title="Ignore this picture in every scan. Undo it under Remembered.">🚫</button>',
          '<button class="btn btn-ghost btn-xs btn-use-name" title="Rename the kept file to this filename">✏</button>',
        '</div>',
      '</div>'
    ];
    return parts.join('');
  }

  // Find longest common folder path across a list of file paths
  function commonFolder(paths) {
    if (!paths.length) return '';
    const parts = paths.map(p => p.split('\\').join('/').split('/').slice(0, -1));
    const min = parts.reduce((a, b) => a.length <= b.length ? a : b);
    let i = 0;
    while (i < min.length && parts.every(p => p[i] === min[i])) i++;
    return min.slice(0, i).join('/').replace(/\//g, '\\') || '';
  }

  function isVideoPath(name) {
    return /\.(mp4|mov|avi|mkv|wmv|flv|webm|m4v|mpg|mpeg)$/i.test(name);
  }
  function fileIcon(name) {
    const ext = (name.split('.').pop()||'').toLowerCase();
    if (/^(doc|docx|odt|rtf)$/.test(ext)) return '📝';
    if (/^(xls|xlsx|csv|ods)$/.test(ext)) return '📊';
    if (/^(ppt|pptx|odp)$/.test(ext)) return '📊';
    if (/^(pdf)$/.test(ext)) return '📄';
    if (/^(zip|7z|rar|tar|gz|bz2|iso|cab)$/.test(ext)) return '📦';
    if (/^(exe|msi|dmg|pkg|deb|rpm)$/.test(ext)) return '⚙️';
    if (/^(mp3|flac|wav|aac|ogg|m4a)$/.test(ext)) return '🎵';
    if (/^(txt|log|md|json|xml|yaml|yml|ini|cfg)$/.test(ext)) return '📃';
    if (/^(js|ts|py|java|c|cpp|cs|go|rs|php|html|css)$/.test(ext)) return '💾';
    return '📄';
  }

  const isReviewed = group => allFiles(group).some(f => decided.has(f.path));

  // Everything chosen on this page. An ignored file is locked by the ignore list, not by the user.
  const choices = () => ({ overrides, deselectedGroups: [...skippedFiles], decided: [...decided],
    locked: Object.keys(locked).filter(p => locked[p] && !ignoredFiles.has(p)) });

  // Marks save themselves: a moment after the last one, and before another result is opened
  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 800);
  }
  async function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!currentFile) return true;
    try { await API.saveOverrides(currentFile, choices()); unsaved = false; return true; }
    catch { unsaved = true; toast('Your choices could not be saved yet. They are saved when the app is back.', 'error', 6000); return false; }
  }

  function updateCard(cardEl, path, conf) {
    const sel     = overrides[path] || 'keep';
    const isLock  = locked[path];
    const cls     = isLock ? 'locked' : sel;
    const confStr = conf || cardEl.dataset.conf || 'certain';
    cardEl.className = 'rev-card ' + cls + (picked.has(path) ? ' picked' : '');

    const badge = cardEl.querySelector('.rev-card-status');
    if (badge) {
      badge.className = 'rev-card-status ' + cls;
      const actionSpan = badge.querySelector('.action-text');
      if (actionSpan) {
        actionSpan.textContent = isLock ? '🔒 LOCKED'
          : sel === 'keep' ? '✓ KEEP'
          : removeLabel(confStr);
      }
    }
    const lb = cardEl.querySelector('.btn-lock');
    if (lb) lb.textContent = isLock ? '🔒' : '🔓';
  }

  // ── Selection actions ─────────────────────────────────────────────────────
  async function applySelAction(action) {
    if (action === 'dismiss_md5') {
      let count = 0;
      getVisible().forEach(g => {
        if (!(g.matches||[]).length || !g.matches.every(m => m.md5_match)) return; // only groups that are exact copies through and through
        const marks = AutoSelect.keepBest(allFiles(g));
        for (const p of Object.keys(marks)) { if (locked[p]) delete marks[p]; decided.add(p); }
        Object.assign(overrides, marks);
        count++;
      });
      updateAll();
      saveOverrides().then(() => toast(count + ' MD5 groups auto-selected — nothing to review for byte-identical files', 'success', 4000));
      return;
    }
    if (action === 'auto_rename') {
      const visible = getVisible();
      if (!visible.length) { toast('No visible groups', 'info'); return; }

      // Find groups where a removed file has a better name than the kept file
      const proposals = [];
      for (const g of visible) {
        if (isClipGroup(g)) continue;
        // A variant keeps its own name, so files are only compared within one picture
        for (const files of AutoSelect.pictures(allFiles(g))) {
          // Find the kept file
          const keptFile = files.find(f => (overrides[f.path] || 'keep') === 'keep');
          if (!keptFile) continue;
          const keptName = baseName(keptFile.path);
          const keptScore = nameScore(keptName);

          // Find the best-named non-kept file
          let bestAlt = null, bestAltScore = keptScore;
          for (const f of files) {
            if (f.path === keptFile.path) continue;
            const name = baseName(f.path);
            const score = nameScore(name);
            if (score > bestAltScore) {
              bestAlt = f;
              bestAltScore = score;
            }
          }
          if (bestAlt && bestAltScore > keptScore) {
            proposals.push({
              keptPath: keptFile.path,
              keptName,
              keptScore,
              newName: baseName(bestAlt.path),
              newScore: bestAltScore,
              sourcePath: bestAlt.path,
              checked: true
            });
          }
        }
      }

      if (!proposals.length) {
        toast('No renames needed — all kept files already have the best names', 'info', 3000);
        return;
      }

      // Show the rename preview overlay
      const overlay = document.getElementById('rename-overlay');
      const list = document.getElementById('rename-list');
      const subtitle = document.getElementById('rename-subtitle');
      const summary = document.getElementById('rename-summary');

      subtitle.textContent = proposals.length + ' groups where a removed file has a better name';

      function renderList() {
        const checked = proposals.filter(p => p.checked).length;
        summary.textContent = checked + ' of ' + proposals.length + ' selected';

        list.innerHTML = proposals.map((p, i) =>
          '<label style="display:flex;align-items:flex-start;gap:10px;padding:8px 0;border-bottom:1px solid var(--border);cursor:pointer;font-size:13px">' +
            '<input type="checkbox" ' + (p.checked ? 'checked' : '') + ' data-idx="' + i + '" style="margin-top:3px;flex-shrink:0">' +
            '<div style="flex:1;min-width:0">' +
              '<div style="display:flex;gap:8px;align-items:center">' +
                '<span style="color:var(--red);text-decoration:line-through;opacity:0.6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escH(p.keptName) + '</span>' +
                '<span style="color:var(--text-3)">→</span>' +
                '<span style="color:var(--green);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escH(p.newName) + '</span>' +
              '</div>' +
              '<div style="font-size:11px;color:var(--text-3);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + escH(p.keptPath) + '">' + escH(p.keptPath) + '</div>' +
            '</div>' +
          '</label>'
        ).join('');

        // Wire checkboxes
        list.querySelectorAll('input[type=checkbox]').forEach(cb => {
          cb.onchange = () => {
            proposals[parseInt(cb.dataset.idx)].checked = cb.checked;
            const c2 = proposals.filter(p => p.checked).length;
            summary.textContent = c2 + ' of ' + proposals.length + ' selected';
          };
        });
      }

      renderList();
      overlay.style.display = 'flex';

      // Wire overlay buttons
      document.getElementById('rename-select-all').onclick = () => { proposals.forEach(p => p.checked = true); renderList(); };
      document.getElementById('rename-deselect-all').onclick = () => { proposals.forEach(p => p.checked = false); renderList(); };
      document.getElementById('rename-cancel').onclick = () => { overlay.style.display = 'none'; };

      document.getElementById('rename-apply').onclick = async () => {
        const selected = proposals.filter(p => p.checked);
        if (!selected.length) { toast('Nothing selected', 'info'); return; }

        let renamed = 0, failed = 0, skipped = 0;
        for (const p of selected) {
          try {
            const r = await fetch('/api/rename', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ filePath: p.keptPath, newName: p.newName })
            }).then(r => r.json());
            if (r.ok) {
              renamed++;
              // Update the card display if visible
              const card = document.querySelector('.rev-card[data-path="' + CSS.escape(p.keptPath) + '"]');
              if (card) {
                const nameEl = card.querySelector('.rev-meta-name');
                if (nameEl) nameEl.textContent = p.newName;
              }
            } else { failed++; }
          } catch { failed++; }
        }
        skipped = proposals.length - selected.length;

        overlay.style.display = 'none';
        toast('Renamed: ' + renamed + (skipped ? ', skipped: ' + skipped : '') + (failed ? ', failed: ' + failed : ''), renamed > 0 ? 'success' : 'error', 4000);
      };

      return;
    }
    if (action === 'ignore_visible') {
      const sets = getVisible().map(allFiles);
      if (!sets.length) { toast('No visible groups', 'info'); return; }
      if (await setAside(sets)) toast(sets.length + (sets.length === 1 ? ' group' : ' groups') + ' set aside. Find them under Remembered.', 'success', 3000);
      return;
    }
    if (action === 'select_groups' || action === 'deselect_groups') {
      const sel = action === 'select_groups';
      const vis = getVisible();
      vis.forEach(g => setGroupSelected(g, sel));
      applyFilters();
      persistDeselected();
      toast((sel ? 'Selected ' : 'Deselected ') + vis.length + ' visible groups', 'success', 2000);
      return;
    }
    if (action === 'auto_optimal') {
      if (!await autoSelect(getVisible)) return;
      container.querySelectorAll('.rev-card').forEach(card => updateCard(card, card.dataset.path, card.dataset.conf));
      applyFilters();
      saveOverrides().then(() => toast('Auto-selection applied to all visible groups', 'success', 3000));
      return;
    }
    getVisible().forEach(g => {
      const all = allFiles(g);
      if (['keep_all','remove_all','invert'].includes(action) || !isClipGroup(g)) all.forEach(f => decided.add(f.path));
      if (action==='keep_all')   { all.forEach(f=>{if(!locked[f.path])overrides[f.path]='keep';}); return; }
      if (action==='remove_all') { all.forEach(f=>{if(!locked[f.path])overrides[f.path]='remove';}); return; }
      if (action==='invert')     { all.forEach(f=>{if(!locked[f.path])overrides[f.path]=overrides[f.path]==='keep'?'remove':'keep';}); return; }
      if (isClipGroup(g)) return;
      for (const files of AutoSelect.pictures(all)) {       // one of every variant stays
        let winner = null;
        if (action==='keep_largest')       winner=files.reduce((a,b)=>(b.size||0)>(a.size||0)?b:a);
        else if(action==='keep_highest_res') winner=files.reduce((a,b)=>((b.width||0)*(b.height||0))>((a.width||0)*(a.height||0))?b:a);
        else if(action==='keep_newest')    winner=files.reduce((a,b)=>(b.mtime||'')>(a.mtime||'')?b:a);
        else if(action==='keep_oldest')    winner=files.reduce((a,b)=>(b.mtime||'')>(a.mtime||'')?a:b);
        else if(action==='keep_reference') winner=files.find(f=>f.isSource)||files[0];
        else if(action==='keep_shortest_name') winner=files.reduce((a,b)=>baseName(b.path).length<baseName(a.path).length?b:a);
        if (winner) files.forEach(f=>{if(!locked[f.path])overrides[f.path]=f.path===winner.path?'keep':'remove';});
      }
    });
    container.querySelectorAll('.rev-card').forEach(c=>updateCard(c,c.dataset.path,c.dataset.conf));
    applyFilters();
    saveSoon();
  }

  function applyFolderAction(action) {
    const fp = (el('folder-sel-input')?.value||'').trim();
    getVisible().forEach(g => {
      allFiles(g).forEach(f => {
        // Without a folder, Unlock is for every file shown; the others need one
        if (fp ? !ReviewFilters.pathMatches(f.path, fp) : action!=='unlock') return;
        decided.add(f.path);
        if (action==='keep'   && !locked[f.path]) overrides[f.path]='keep';
        if (action==='remove' && !locked[f.path]) overrides[f.path]='remove';
        if (action==='lock')   { locked[f.path]=true; overrides[f.path]='keep'; }
        if (action==='unlock') locked[f.path]=false;
      });
    });
    container.querySelectorAll('.rev-card').forEach(c=>updateCard(c,c.dataset.path,c.dataset.conf));
    applyFilters();
    saveSoon();
  }

  async function filterFolderOut() {
    const fp = (el('folder-sel-input')?.value||'').trim();
    if (!fp) { toast('Enter a folder path first','error'); return; }
    if (!await confirm('Filter groups','Remove all groups sourced from "'+fp+'"?','Remove')) return;
    try {
      const r = await API.filterResult(currentFile,'folder',fp);
      toast('Removed '+r.removed+', '+r.remaining+' remain.','success');
      await loadFile(currentFile);
    } catch(e) { toast(e.message,'error'); }
  }

  async function filterFromFile(type, value) {
    const label = {
      singletons:      'single-file groups',
      empty:           'empty groups',
      match_pct_below: 'groups with a best match below ' + value + '%',
      match_pct_above: 'groups with a best match above ' + value + '%',
    }[type] || 'matching groups';
    if (!await confirm('Filter groups','Permanently remove all ' + label + ' from this result file?','Remove')) return;
    try {
      const r = await API.filterResult(currentFile, type, value);
      toast('Removed ' + r.removed + ', ' + r.remaining + ' remain.', 'success');
      await loadFile(currentFile);
    } catch(e) { toast(e.message, 'error'); }
  }

  // Files moved or deleted outside the app since the scan: drop them from the result
  async function recheckMissing() {
    if (!currentFile) { toast('No result loaded.', 'error'); return; }
    if (!await confirm('Re-check files on disk', 'Check every file in this result still exists?\nMissing files are removed from their groups, and groups with fewer than two files left are removed. This changes the result file.', 'Check')) return;
    try {
      await saveOverrides();
      const r = await API.filterResult(currentFile, 'missing');
      toast(r.missingFiles
        ? r.missingFiles + ' missing files removed · ' + r.removed + ' groups dropped · ' + r.remaining + ' remain'
        : 'All files still on disk — nothing changed', 'success', 5000);
      await loadFile(currentFile);
    } catch(e) { toast(e.message, 'error'); }
  }

  async function saveOverrides() {
    if (currentFile && await saveNow()) toast('Selections saved.','success');
  }

  async function runActions(dryRun) {
    if (!currentFile) { toast('No result loaded.','error'); return; }
    const actions = {};
    container.querySelectorAll('.action-select').forEach(s => { actions[s.dataset.conf]=s.value; });
    const spec = {
      actions,
      level, checks,
      groups: groups.map(g => g.source),     // ignored groups are not on this page, so nothing may happen to them
      removeTarget: el('remove-target')?.value.trim()||null,
      keepTarget:   el('keep-target')?.value.trim()||null,
      reproduceStructure: el('reproduce-structure')?.checked!==false,
      selections: {...overrides},
      deselectedGroups: [...skippedFiles],
      deselectFilters: [...deselectFilters],
      locked: Object.keys(locked).filter(p=>locked[p])
    };
    if (Object.values(actions).includes('move_removed') && !spec.removeTarget) {
      toast('Choose the folder at "Removed → move to" first.', 'error');
      el('remove-target')?.focus();
      return;
    }
    if (!dryRun && Object.values(actions).includes('delete_permanent')) {
      if (!await confirm('⚠ Permanent delete','Files will be permanently deleted — no recovery possible.','Yes, delete permanently')) return;
    }
    const deselNote = deselectedGroups.size ? ' ('+deselectedGroups.size+' deselected groups will be skipped)' : '';
    const { count, hidden } = ReviewFilters.runScope(groups, getVisible(), deselectedGroups);
    if (!dryRun && !await confirm('Run actions','Apply to '+count+' groups?'+(hidden ? ' That includes '+hidden+' that your filters hide right now.' : '')+deselNote,'Run')) return;
    const res = el('action-result');
    if (res) { res.innerHTML='<div class="text-muted">Running…</div>'; res.classList.remove('hidden'); }
    try {
      await saveOverrides();
      const r = await API.runActions(currentFile, spec, dryRun);
      const s = r.stats;
      const color = dryRun ? 'blue' : (s.errors > 0 ? 'orange' : 'green');
      const label = dryRun ? 'Dry run' : 'Done';
      const skippedNote = (s.skipped||0) > 0 ? ' (locked, deselected, filtered or not on disk)' : '';
      const summary = label + ': ♻' + s.recycled + ' recycled · 📁' + s.moved + ' moved · 🗑' + s.deleted + ' deleted · ✓' + s.kept + ' kept · ⏭' + (s.skipped||0) + ' skipped' + skippedNote + ' · ⚠' + s.errors + ' errors';
      let errDetail = '';
      if (s.errors > 0) {
        errDetail = '<br><small>' + (r.log||[]).filter(l=>l.action==='error').slice(0,5).map(l=>escH(baseName(l.file))+': '+escH(l.reason)).join('<br>') + '</small>';
      }
      const logText = (r.log||[]).map(l => `[${new Date(l.ts).toISOString()}] ${l.action.toUpperCase().padEnd(12)} ${l.file||''}${l.dest?' → '+l.dest:''}${l.reason?' ('+l.reason+')':''}`).join('\n');
      const dlLabel = dryRun ? '↓ Download dry run log' : '↓ Download action log';
      if (res) res.innerHTML = '<div style="padding:8px 12px;border-radius:6px;background:var(--' + color + '-bg);color:var(--' + color + ')">' + summary + errDetail +
        '<div style="margin-top:8px"><button class="btn btn-ghost btn-xs" id="dl-action-log">' + dlLabel + '</button>' +
        (dryRun ? '' : ' &nbsp;<a class="btn btn-ghost btn-xs" href="/api/actions/undo-log/download" download>↓ Full undo log</a>') +
        '</div></div>';
      el('dl-action-log')?.addEventListener('click', () => {
        const blob = new Blob([logText], {type:'text/plain'});
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = dryRun ? 'dryrun-log.txt' : 'action-log.txt'; a.click();
      });
      if (!dryRun) {
        // Build set of all files that are gone (moved, recycled, deleted, not found on disk)
        const gone = new Set((r.log||[]).filter(l =>
          l.action==='move_remove' || l.action==='recycle' ||
          l.action==='delete'      || l.reason==='not found on disk'
        ).map(l => l.file));

        const before = groups.length;
        const undecided = g => {
          const files = allFiles(g);
          const removes = files.filter(f => (overrides[f.path]||'keep') === 'remove');
          const keeps   = files.filter(f => (overrides[f.path]||'keep') === 'keep');

          // Retain group if it has multiple keeps — user may still need to decide
          if (keeps.length > 1) return true;

          // Remove group if every file is gone from disk (stale result)
          const allFilesGone = files.every(f => gone.has(f.path));
          if (allFilesGone) return false;

          // Remove group if no removes, but only one keep, and that keep is gone too
          if (removes.length === 0) return true; // nothing to process, keep visible

          // Remove group once all removes are handled
          return !removes.every(f => gone.has(f.path));
        };
        if (Grouping.canRegroup(result)) {
          // Take the files out of the loaded scan, so the slider doesn't bring them back
          result.files.forEach(f => { if (gone.has(f.path)) f.out = true; });
          result.fixed = (result.fixed || []).filter(undecided);
        } else result.groups = groups.filter(undecided);
        regroup();
        showAlike(); countShown();
        if (groups.length < before) {
          toast((before - groups.length) + ' groups cleared — ' + groups.length + ' remaining', 'success', 4000);
        }
        if (s.errors > 0) toast(s.errors + ' files had errors — see log above', 'error', 6000);
        if ((s.skipped||0) > 0 && (s.moved + s.recycled + s.deleted) === 0) {
          toast((s.skipped||0) + ' files not found on disk — result file may be outdated. Run a new scan.', 'info', 8000);
        }
      }
    } catch(e) {
      if (res) res.innerHTML = '<div style="color:var(--red)">Error: ' + escH(e.message) + '</div>';
    }
  }

  async function undoLast() {
    try {
      const log = await API.getUndoLog();
      if (!log.length) { toast('Nothing to undo.','info'); return; }
      const last = log[log.length-1];
      if (!await confirm('Undo','Undo: '+last.action+' on '+baseName(last.from)+'?','Undo')) return;
      const r = await API.undo(log.length-1);
      toast('Restored: '+r.restored,'success');
    } catch(e) { toast(e.message,'error'); }
  }

  function baseName(p) { return (p||'').split(/[\\/]/).pop(); }
  function escH(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

  return { init, refresh, _loadFile: loadFile };
})();
