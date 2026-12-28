'use strict';
/* The folders of earlier scans, to pick again on New scan. */
const Earlier = (() => {
  const last = d => d.split(/[\\/]/).filter(Boolean).pop() || d;
  const plain = d => d.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();

  /**
   * One line per set of folders, the scan started last on top, whether it finished or not.
   * list: the scans, { dirs, at }. Folders that only differ in where they are get their whole path as label.
   */
  function sets(list, max = 12) {
    const seen = new Set(), short = s => s.dirs.map(last).join(', ');
    const out = [...list].sort((a, b) => b.at - a.at).filter(s => {
      const key = s.dirs.map(plain).sort().join('|');
      return s.dirs.length && !seen.has(key) && seen.add(key);
    }).slice(0, max);
    return out.map(s => ({ scan: s, label: out.some(x => x !== s && short(x) === short(s)) ? s.dirs.join(', ') : short(s) }));
  }
  return { sets };
})();

if (typeof module !== 'undefined') module.exports = Earlier;
