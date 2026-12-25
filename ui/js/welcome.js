/* welcome.js — the main-area empty state.
 * Shown when no scan is loaded. Guides a first-time user and gives returning
 * users a one-glance summary + quick actions.
 */

const Page_welcome = (() => {
  async function init(container) { render(container); }
  async function refresh(container) { render(container); }

  async function render(container) {
    let resultCount = 0, folderCount = 0, activeCount = 0;
    try { resultCount = (await API.getResults()).length; } catch {}
    try { const cfg = await API.getConfig(); folderCount = (cfg.folders || []).length; activeCount = (cfg.folders || []).filter(f => f.active !== false).length; } catch {}

    const firstTime = folderCount === 0 && resultCount === 0;

    container.innerHTML = `
      <div class="welcome">
        <div class="welcome-logo">◈</div>
        <h1 class="welcome-h1">${firstTime ? 'Welcome to DupeNoMore' : 'Ready when you are'}</h1>
        <p class="welcome-sub">${firstTime
          ? 'Find and clean up duplicate photos and videos across your folders — without deleting anything by accident.'
          : 'Start a new scan, or open a previous one under Recent scans to keep reviewing.'}</p>

        ${firstTime ? `
          <div class="welcome-steps">
            <div class="welcome-step">
              <div class="welcome-step-num">1</div>
              <div><b>Add your folders</b><br><span>Point DupeNoMore at the folders holding your images and videos.</span></div>
            </div>
            <div class="welcome-step">
              <div class="welcome-step-num">2</div>
              <div><b>Scan</b><br><span>One scan finds every kind of copy: resized, cropped, turned, recolored. There is nothing to set up.</span></div>
            </div>
            <div class="welcome-step">
              <div class="welcome-step-num">3</div>
              <div><b>Review &amp; clean up</b><br><span>Slide from "exact copies" to "same pose" and watch the groups change. Compare duplicates side by side and choose what to keep. Nothing is deleted until you say so.</span></div>
            </div>
          </div>
          <button class="btn btn-primary welcome-cta" id="welcome-start">Add folders to begin →</button>
        ` : `
          <div class="welcome-stats">
            <div class="welcome-stat"><div class="welcome-stat-n">${activeCount}</div><div class="welcome-stat-l">${activeCount === folderCount ? `folder${folderCount === 1 ? '' : 's'} to scan` : `of ${folderCount} folders to scan`}</div></div>
            <div class="welcome-stat"><div class="welcome-stat-n">${resultCount}</div><div class="welcome-stat-l">saved scans</div></div>
          </div>
          <div class="welcome-actions">
            <button class="btn btn-primary" id="welcome-scan">▶ Start a new scan</button>
          </div>
        `}

        <div class="welcome-safety">
          🛡 Your files are safe: removed duplicates go to a recoverable trash, and you can preview every change before it happens.
        </div>
      </div>
    `;

    container.querySelector('#welcome-start')?.addEventListener('click', () => {
      Shell.openSetup();
      setTimeout(() => { const inp = el('mount-folders')?.querySelector('input'); if (inp) inp.focus(); }, 100);
    });

    container.querySelector('#welcome-scan')?.addEventListener('click', async () => {
      try { Shell.openRun(); await API.startScan(); }
      catch (e) { toast(e.message, 'error'); if (e.message.toLowerCase().includes('folder')) Shell.openSetup(); }
    });
  }

  return { init, refresh };
})();
