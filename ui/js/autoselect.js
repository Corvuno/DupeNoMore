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
  const isRaw = f => /\.(raw|cr2|cr3|nef|orf|arw|dng|rw2|raf|srw|x3f|3fr|mef|mrw|pef)$/i.test(f.path);

  const NO_LESS = 0.7;      // worth so close together that the pictures hold the same
  const EQUAL   = 0.25;     // and so close that nobody can see which is which
  const SMALLER = 0.7;      // an enlargement has at least this much more pixels; a cut-off edge makes less difference
  const CUT     = 6;        // what a picture loses each time half of it is cut off
  const TRIM    = 0.93;     // showing this much or more of the other is only a trimmed edge
  const SIZE    = 4.86;     // what twice the size is worth, as in src/core/quality.js
  const GREY = 4, COLOURED = 10;

  // Of files that are equally good: taken by a camera, the oldest, the folder highest in the list
  const first = files => [...files].sort((a, b) => !!b.exif_date - !!a.exif_date
    || time(a.exif_date || a.mtime) - time(b.exif_date || b.mtime) || folder(a) - folder(b))[0];

  /**
   * What each file holds of the picture: its measured worth, less for one that shows only a part.
   * overlap says how much of a file, and of the first one in the group, the two have in common.
   * An even border around a picture is not a part of it. Of pictures that all move, a shorter one shows only a part too.
   */
  function holds(files) { return looked(files).map(x => x.held); }

  function looked(files) {
    const first = f => f.isSource || f.md5_match, own = files.find(first) || files[0];
    const known = files.every(f => first(f) || f.overlap);           // not of files put together by hand
    const shows = f => !known || first(f) ? 1 : (f.overlap[1] / (own.quality.filled || 1)) / (f.overlap[0] / (f.quality.filled || 1)) || 1;
    const all = files.map(shows), most = Math.max(...all);
    const moves = files.every(f => f.quality.lasts > 0), longest = Math.max(...files.map(f => f.quality.lasts || 0));
    const less = (part, whole) => part < whole * TRIM ? CUT * Math.log2(whole / part) : 0;
    return files.map((f, i) => {
      const cut = less(all[i], most), short = moves ? less(f.quality.lasts, longest) : 0;
      return { cut, short, held: f.quality.worth - cut - short };
    });
  }

  /** What the best file has over the next one, in two words. Nothing when they hold the same. */
  function why(files) {
    const seen = looked(files), top = seen.reduce((a, x) => x.held > a.held ? x : a), rest = seen.filter(x => top.held - x.held > NO_LESS);
    if (!rest.length) return '';
    const next = rest.reduce((a, x) => x.held > a.held ? x : a), gap = top.held - next.held, edge = x => { const f = files[seen.indexOf(x)]; return Math.max(f.width || 1, f.height || 1); };
    if (next.short - top.short > gap / 2) return 'longer';
    if (next.cut - top.cut > gap / 2) return 'shows more';
    return SIZE * Math.log2(edge(top) / edge(next)) > gap / 2 ? 'larger' : 'more detail';
  }

  /**
   * The file that holds the most of the picture, as measured in the scan (src/core/quality.js).
   * An enlarged copy holds no more than what it was made from, so when a clearly smaller file
   * holds the same, that is the real one.
   */
  function best(files) { return named(files, bestOf(files)); }

  /** Of byte for byte copies of `file` the one whose name says most; `file` itself when none says more. */
  function named(files, file) {
    const names = typeof Names === 'undefined' ? require('./names') : Names, says = f => names.worth(f.path.split(/[\\/]/).pop().replace(/\.[^.]*$/, ''));
    return files.filter(f => file.md5 && f.md5 === file.md5).reduce((a, f) => says(f) > says(a) ? f : a, file);
  }

  /** The files that can be opened, or all when none can: a damaged file is never the one to keep beside a whole one. */
  function sound(files) { const fine = files.filter(f => !f.unopened); return fine.length ? fine : files; }

  function bestOf(files) {
    files = sound(files);
    const raw = files.filter(isRaw);
    if (raw.length && raw.length < files.length) return bestOf(raw);
    if (!files.every(f => f.quality)) return biggest(files);
    const coloured = files.some(f => f.quality.colour >= COLOURED) ? files.filter(f => f.quality.colour >= GREY) : files;
    const held = holds(files), worth = f => held[files.indexOf(f)], top = list => Math.max(...list.map(worth));
    let real = coloured.filter(f => worth(f) >= top(coloured) - NO_LESS);
    for (;;) {
      const most = pixels(real.find(f => worth(f) === top(real))), smaller = real.filter(f => pixels(f) <= most * SMALLER);
      if (!smaller.length) break;
      real = smaller;
    }
    // Among equals a border only adds pixels
    const equal = real.filter(f => worth(f) >= top(real) - EQUAL), least = Math.min(...equal.map(pixels));
    return first(equal.filter(f => pixels(f) <= least * 1.02));
  }

  /** Videos, and files nothing could be measured of: most pixels, then the biggest. */
  function biggest(files) {
    const most = Math.max(...files.map(pixels)), sharpest = files.filter(f => pixels(f) === most);
    const size = Math.max(...sharpest.map(f => f.size || 0));
    return first(sharpest.filter(f => (f.size || 0) === size));
  }

  /** Files per picture: variants the user marked are pictures of their own, see Grouping. */
  function pictures(files) {
    const out = new Map();
    for (const f of files) out.set(f.picture, [...(out.get(f.picture) || []), f]);
    return [...out.values()];
  }

  /** Marks for one group of alike files: the best of every picture in it stays. */
  function keepBest(files) {
    if (files.length < 2) return {};
    const keep = new Set(pictures(files).map(p => best(p).path));
    return Object.fromEntries(files.map(f => [f.path, keep.has(f.path) ? 'keep' : 'remove']));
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
    const pictureOf = (path, g) => filesOf(g).find(f => f.path === path)?.picture;
    const kept = path => (out[path] || now[path] || 'keep') === 'keep';
    // The longer video stays itself, as a copy, or inside a longer one that stays
    const stays = path => gone.has(path) || kept(path)
      || (home.has(path) && !isClips(home.get(path)) && filesOf(home.get(path)).some(f => f.picture === pictureOf(path, home.get(path)) && kept(f.path)));

    // The longest clips first, so it is known what happens to a clip before its own clips are looked at
    clips.sort((x, y) => (seconds.get(y.path) || 0) - (seconds.get(x.path) || 0));
    for (const { path, of } of clips) if (stays(of)) gone.add(path);
    for (const g of groups) {
      const files = filesOf(g), rest = files.filter(f => !gone.has(f.path));
      if (rest.length === files.length) continue;
      files.forEach(f => { out[f.path] = 'remove'; });
      // Of a variant the user marked one file stays, also when it is a clip
      const left = p => { const r = p.filter(f => !gone.has(f.path)); return r.length || p[0].picture === undefined ? r : p; };
      (isClips(g) ? rest : pictures(files).map(left).filter(p => p.length).map(best)).forEach(f => { out[f.path] = 'keep'; });
    }
    return out;
  }

  return { NO_LESS, sound, holds, why, best, named, keepBest, marks, pictures };
})();

if (typeof module !== 'undefined') module.exports = AutoSelect;
