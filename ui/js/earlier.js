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
  /**
   * The scans whose every folder a later scan looked at again, for the same kind of files: { id: the newest such scan }.
   * list: { id, dirs, deep (per folder: with its subfolders), kind (what was looked for; none while unfinished), partial, at }.
   * A scan that was stopped early (partial) did not look at everything, so it replaces none.
   */
  function again(list) {
    const holds = (by, dir, deep) => by.dirs.some((x, i) => { const a = plain(dir), b = plain(x); return a === b ? by.deep[i] || !deep : by.deep[i] && a.startsWith(b + '/'); });
    const out = new Map(), later = list.filter(s => s.kind && !s.partial).sort((a, b) => b.at - a.at);
    for (const s of list) {
      const by = s.kind && s.dirs.length && later.find(l => l.at > s.at && l.kind === s.kind && s.dirs.every((d, i) => holds(l, d, s.deep[i])));
      if (by) out.set(s.id, by);
    }
    return out;
  }
  return { sets, again };
})();

if (typeof module !== 'undefined') module.exports = Earlier;
