'use strict';
/**
 * Auto-select best: which files to keep and which to mark for removal.
 *
 * Of files that are alike the best one is kept. A clip holds nothing its longer video doesn't,
 * so clips are marked for removal as long as that video, or a copy of it, stays.
 */
const AutoSelect = (() => {
  const isClips = group => group.confidenceLabel === 'clip';
  const time = d => d ? new Date(d).getTime() : Infinity;
  const pixels = f => (f.width || 0) * (f.height || 0);
  const folder = f => typeof f.folderIndex === 'number' ? f.folderIndex : 999;

  /** Most pixels, then the biggest, then the oldest, then the folder highest in the list. */
  function best(files) {
    return [...files].sort((a, b) => pixels(b) - pixels(a) || (b.size || 0) - (a.size || 0)
      || time(a.exif_date || a.mtime) - time(b.exif_date || b.mtime) || folder(a) - folder(b))[0];
  }

  /** Marks for one group of alike files: the best stays. */
  function keepBest(files) {
    if (files.length < 2) return {};
    const keep = best(files).path;
    return Object.fromEntries(files.map(f => [f.path, f.path === keep ? 'keep' : 'remove']));
  }

  /**
   * Marks for `groups`, as { path: 'keep' | 'remove' }. `all` are the groups of the whole result,
   * `now` the marks as they are, for longer videos outside `groups`. filesOf(group) lists its files.
   */
  function marks(groups, all, now, filesOf) {
    const out = {}, gone = new Set(), home = new Map(), seconds = new Map(), clips = [];
    for (const g of all) for (const f of filesOf(g)) { home.set(f.path, g); seconds.set(f.path, f.seconds || 0); }
    for (const g of groups) {
      const files = filesOf(g);
      Object.assign(out, isClips(g) ? Object.fromEntries(files.map(f => [f.path, 'keep'])) : keepBest(files));
      files.filter(f => f.clip).forEach(f => clips.push({ path: f.path, of: f.clip.of }));
      (g.clips || []).filter(c => c.longer).forEach(c => c.files.forEach(path => clips.push({ path, of: c.path })));
    }
    const kept = path => (out[path] || now[path] || 'keep') === 'keep';
    // The longer video stays itself, as a copy, or inside a longer one that stays
    const stays = path => gone.has(path) || kept(path)
      || (home.has(path) && !isClips(home.get(path)) && filesOf(home.get(path)).some(f => kept(f.path)));

    // The longest clips first, so it is known what happens to a clip before its own clips are looked at
    clips.sort((x, y) => (seconds.get(y.path) || 0) - (seconds.get(x.path) || 0));
    for (const { path, of } of clips) if (stays(of)) gone.add(path);
    for (const g of groups) {
      const files = filesOf(g), rest = files.filter(f => !gone.has(f.path));
      if (rest.length === files.length) continue;
      files.forEach(f => { out[f.path] = 'remove'; });
      (isClips(g) ? rest : rest.length ? [best(rest)] : []).forEach(f => { out[f.path] = 'keep'; });
    }
    return out;
  }

  return { keepBest, marks };
})();

if (typeof module !== 'undefined') module.exports = AutoSelect;
