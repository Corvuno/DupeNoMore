/* grouping.js — the groups of a scan at a chosen strictness.
 *
 * A scan saves its files and a list of joins [a, b, score] (highest score first).
 * The groups at a level are the joins at or above it, so moving the slider only
 * re-reads that list. Used by the Review page and by the server (export, clean up),
 * so both always mean the same groups. */
'use strict';

const Grouping = (() => {
  const FLOOR   = 0.55;    // the loosest level that is worth looking at
  const DEFAULT = 0.9;

  // Named places on the slider, strict to loose
  const STOPS = [
    { level: 1,    name: 'Exact copies',  hint: 'The same file, byte for byte' },
    { level: 0.95, name: 'Same picture',  hint: 'Resized, re-saved, recolored, turned or mirrored' },
    { level: 0.9,  name: 'Edited copies', hint: 'Also cropped, with text on it or lightly edited' },
    { level: 0.75, name: 'Variants',      hint: 'Other versions of the same picture' },
    { level: 0.6,  name: 'Same pose',     hint: 'Looks alike, though drawn or shot differently' },
  ];

  const clamp = level => Math.min(1, Math.max(FLOOR, Number(level) || DEFAULT));
  // Where a level sits on the slider, 0 (strict) to 1 (loose), and back. The strict end is
  // stretched: a few percent there decide between a copy and another version.
  const BEND = 1.5;
  const placeOf = level => Math.pow((1 - clamp(level)) / (1 - FLOOR), 1 / BEND);
  const levelAt = place => clamp(Math.round((1 - (1 - FLOOR) * Math.pow(place, BEND)) * 100) / 100);

  // A saved result that the slider can regroup (older results hold fixed groups only)
  const canRegroup = result => Array.isArray(result?.files) && Array.isArray(result?.tree);

  // How sure we are of a group: its least certain member decides
  function label(matches) {
    if (matches.every(m => m.md5_match)) return 'certain';
    return matches.every(m => m.score >= 0.85) ? 'probable' : 'uncertain';
  }

  /** Lists of files that belong together: [{ source, members: [[fileIndex, score], …] }, …] */
  function cut(result, level) {
    const parent = new Map(), sets = new Map();
    const find = i => { while (parent.has(i)) i = parent.get(i); return i; };
    const of = i => sets.get(i) || { source: result.files[i].out ? -1 : i, members: [], size: 1 };
    for (const [a, b, score] of result.tree) {
      if (score < level) break;
      const ra = find(a), rb = find(b);
      if (ra === rb) continue;
      const A = of(ra), B = of(rb);
      // Hang the smaller set under the larger one, so looking up stays quick
      const [top, sub] = A.size >= B.size ? [ra, rb] : [rb, ra], [T, S] = top === ra ? [A, B] : [B, A];
      const size = A.size + B.size;
      parent.set(sub, top); sets.delete(sub);
      if (S.source < 0) { sets.set(top, { ...T, size }); continue; }
      if (T.source < 0) { sets.set(top, { ...S, size }); continue; }
      // The file from the folder highest in the list is the one to keep: lowest number.
      // Everyone on the other side is only as sure as this join.
      const source = Math.min(T.source, S.source), [keep, lose] = source === T.source ? [T, S] : [S, T];
      const members = keep.members;
      members.push([lose.source, score]);
      for (const m of lose.members) members.push([m[0], score]);
      sets.set(top, { source, members, size });
    }
    return [...sets.values()].filter(s => s.members.length);
  }

  /** The groups at a level, as the Review page and the exports use them. */
  function groupsAt(result, level) {
    if (!canRegroup(result)) return result.groups || [];
    const groups = cut(result, clamp(level)).map(({ source, members }) => {
      const { path, out, ...source_info } = result.files[source];
      const matches = members.sort((p, q) => q[1] - p[1] || p[0] - q[0]).map(([i, score]) => {
        const { out: gone, ...file } = result.files[i];
        return { ...file, md5_match: !!file.md5 && file.md5 === source_info.md5, score };
      });
      return { id: 'g' + source, source: path, source_info, matches, confidenceLabel: label(matches) };
    });
    const rank = { certain: 0, probable: 1, uncertain: 2 };
    groups.sort((p, q) => rank[p.confidenceLabel] - rank[q.confidenceLabel] || q.matches.length - p.matches.length
      || (p.source < q.source ? -1 : 1));
    return groups.concat(result.fixed || []);
  }

  /** Only the numbers, for while the slider is moving. */
  function countAt(result, level) {
    const sets = cut(result, clamp(level)), fixed = result.fixed || [];
    return {
      groups: sets.length + fixed.length,
      files: sets.reduce((n, s) => n + s.members.length + 1, 0) + fixed.reduce((n, g) => n + (g.matches || []).length + 1, 0),
    };
  }

  // Match of one file with the file its group keeps, 0..100; null when the scan didn't measure it
  function percent(match) {
    if (match.md5_match) return 100;
    if (typeof match.score === 'number') return Math.min(99, Math.round(match.score * 100));
    // Results from before the slider: the closest of their hash distances
    const old = Object.values(match.distances || {}).filter(v => typeof v === 'number');
    return old.length ? Math.max(0, Math.round((1 - Math.min(...old) / 64) * 100)) : null;
  }

  return { FLOOR, DEFAULT, STOPS, clamp, placeOf, levelAt, canRegroup, groupsAt, countAt, percent };
})();

if (typeof module !== 'undefined') module.exports = Grouping;
