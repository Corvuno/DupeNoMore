/* grouping.js — the groups of a scan at a chosen strictness.
 *
 * A scan saves its files, which of them are the same byte for byte, and for every two
 * files that may belong together what each check found. The groups at a level follow
 * from that, so moving the slider never needs a new scan. Used by the Review page and
 * by the server (export, clean-up), so both always mean the same groups.
 *
 * A clip is a piece of a longer video and so never a copy of it. Clips are saved apart and
 * get groups of their own kind, in which nothing is ever marked for removal by itself. */
'use strict';

const Grouping = (() => {
  // A saved pair: file, file, one percentage per check, how much of each picture is in the
  // overlap, by how many degrees the second is turned, and whether it is mirrored.
  // On every check 0 is what two unrelated pictures get and 100 means no difference.
  const WIDTH = 10, UNKNOWN = -1;
  const [PART_A, PART_B, TURN, MIRROR] = [6, 7, 8, 9];
  // What each check has to find at the default level. Set on 29,000 public pictures with
  // known copies among them (tests/proof): the line where wrong pairs begin to show up.
  // least is the loosest number a scan still saves pairs for.
  const CHECKS = [
    { name: 'Overall look',   at: 2, need: 90, least: 50, hint: 'Light and dark, as if you squint' },
    { name: 'Fine details',   at: 3, need: 85, least: 30, hint: 'Where the lines and edges run' },
    { name: 'Matching spots', at: 4, need: 50, least: 30, hint: 'Distinct points found back in the same place' },
    { name: 'Colors',         at: 5, need: 95, least: 90, hint: 'Which colors, and how much of each' },
  ];
  const AGREE   = 3;       // so many checks must agree; one alone is right too often by chance
  // The check settings of a result: per check whether it counts and the number it has to
  // reach at the default level, and how many must agree. Moving the level moves all numbers.
  const STANDARD = Object.freeze({ on: CHECKS.map(() => true), need: CHECKS.map(c => c.need), agree: AGREE });
  const FLOOR   = 0.55;    // the loosest level that is worth looking at
  const DEFAULT = 0.9;
  const SLACK   = 0.15;    // how much less alike two may be when others already join them
  const [START, LENGTH, MOVEMENT] = [10, 11, 12];   // a clip has three more: where it starts in the longer video, its length, and how far they move alike
  const WHOLE   = 88;      // from here on a picture counts as entirely in the overlap

  // Named places on the slider, strict to loose
  const STOPS = [
    { level: 1,    name: 'Identical files', hint: 'The same file, byte for byte' },
    { level: 0.9,  name: 'Sure',            hint: 'The same picture, also saved, sized or cropped differently' },
    { level: 0.75, name: 'Less sure',       hint: 'Small differences allowed' },
    { level: 0.6,  name: 'Slightly sure',   hint: 'Clear differences allowed, so look before you clean up' },
  ];

  const clamp = level => Math.min(1, Math.max(FLOOR, Number(level) || DEFAULT));
  // Where a level sits on the slider, 0 (strict) to 1 (loose), and back. The strict end is
  // stretched: a few percent there decide between a copy and another version.
  const BEND = 1.5;
  const placeOf = level => Math.pow((1 - clamp(level)) / (1 - FLOOR), 1 / BEND);
  const levelAt = place => clamp(Math.round((1 - (1 - FLOOR) * Math.pow(place, BEND)) * 100) / 100);

  // A saved result that the slider can regroup (older results hold fixed groups only)
  const canRegroup = result => Array.isArray(result?.files) && Array.isArray(result?.pairs);

  /** Settings as they were saved, with anything odd or missing put right. */
  function tidy(rule) {
    const on = CHECKS.map((c, i) => rule?.on?.[i] !== false);
    if (!on.includes(true)) on.fill(true);
    const need = CHECKS.map((c, i) => Number.isFinite(rule?.need?.[i]) ? rule.need[i] : c.need);
    const agree = Math.round(Number(rule?.agree)) || AGREE;
    return { on, need, agree: Math.max(1, Math.min(on.filter(Boolean).length, agree)) };
  }
  const isStandard = rule => JSON.stringify(tidy(rule)) === JSON.stringify(STANDARD);

  // The number a check has to reach at a level, and the setting that makes it that number there
  const shift = level => Math.round((clamp(level) - DEFAULT) * 100);
  const numberAt = (rule, i, level) => Math.max(CHECKS[i].least, Math.min(100, rule.need[i] + shift(level)));
  const needFor = (number, level) => number - shift(level);
  // Whether a scan saves a pair: some check, at its loosest, would let these two be together
  const worthSaving = p => CHECKS.some(c => p[c.at] >= c.least);

  /**
   * How alike a pair is: the strictest level at which enough checks agree, so never the
   * outcome of the most favourable check alone. When a check can't tell (a plain picture has no
   * distinct points), all the others must agree, and there must be two at least, unless one
   * check was asked for. Below 1, which is kept for byte-for-byte copies.
   */
  function scoreOf(p, rule = STANDARD) {
    const room = [];
    for (let i = 0; i < CHECKS.length; i++) {
      const found = p[CHECKS[i].at];
      if (!rule.on[i] || found === UNKNOWN) continue;
      // No difference at all is enough however high the number is set, and below least it's never enough
      room.push(found >= 100 ? 100 : found < CHECKS[i].least ? -100 : found - rule.need[i]);
    }
    const votes = Math.max(Math.min(2, rule.agree), Math.min(rule.agree, room.length));
    if (room.length < votes) return 0;
    room.sort((x, y) => y - x);
    return Math.max(0, Math.min(0.99, Math.round(DEFAULT * 100 + room[votes - 1]) / 100));
  }

  // Everything the checks found together, to settle pairs with the same score
  const everything = p => CHECKS.reduce((n, c) => n + p[c.at], 0) + Math.min(p[PART_A], p[PART_B]);

  // Which file of the same bytes stands for all of them in the pairs, and every pair by file
  const known = new WeakMap();
  function open(result) {
    if (known.has(result.pairs)) return known.get(result.pairs);
    const copyOf = new Map(), copies = new Map();
    for (const [a, b] of result.same || []) { copyOf.set(b, a); copies.set(a, (copies.get(a) || [a]).concat(b)); }
    const code = i => result.files[i].md5 || result.files[i].path;
    const near = new Map(), put = (i, j, x) => { if (!near.has(i)) near.set(i, new Map()); near.get(i).set(j, x); };
    const all = result.pairs.map(p => {
      const x = code(p[0]), y = code(p[1]);
      const pair = { p, a: p[0], b: p[1], score: 0, all: everything(p), key: x < y ? x + y : y + x };
      put(pair.a, pair.b, pair); put(pair.b, pair.a, pair);
      return pair;
    });
    const out = { rule: null, copyOf, copies, near, all, pairs: [] };
    known.set(result.pairs, out);
    return out;
  }

  // The same, with every pair scored under these check settings and the ones that can join
  // two files listed surest first. Equal ones go by what is in the files, never by their
  // place in the list. Only another level leaves all of this as it is.
  function read(result, rule = STANDARD) {
    const out = open(result), id = JSON.stringify(rule);
    if (out.rule === id) return out;
    for (const pair of out.all) pair.score = scoreOf(pair.p, rule);
    out.pairs = out.all.filter(pair => pair.score >= FLOOR)
      .sort((x, y) => y.score - x.score || y.all - x.all || (x.key < y.key ? -1 : 1));
    out.rule = id;
    return out;
  }

  /**
   * Which files belong together at a level: { groups: [[file, …], …], notes: [[file, group, member], …] }.
   *
   * Every file in a group has to resemble every other one in it. "A is like B and B is
   * like C" is never enough, because in a large set such a row grows into one big wrong
   * group. A file can still resemble files of two groups that don't resemble each other.
   * It stays where it is most alike, and notes says which file is also like which group.
   */
  function gather(result, level, rule = STANDARD) {
    const { copies, near, pairs } = read(result, rule), files = result.files;
    const present = i => (copies.get(i) || [i]).filter(k => !files[k].out);
    const gone = new Set();
    files.forEach((f, i) => { if (f.out && !present(i).length) gone.add(i); });
    const group = new Map(), of = i => group.get(i) || [i], passing = [];
    for (const pair of pairs) {
      const { a, b, score } = pair;
      if (score < level) break;
      if (gone.has(a) || gone.has(b)) continue;
      passing.push(pair);
      const A = of(a), B = of(b);
      if (A === B || !A.every(i => B.every(j => near.get(i)?.get(j)?.score >= score - SLACK - 1e-9))) continue;
      const all = A.concat(B);
      for (const i of all) group.set(i, all);
    }
    for (const i of copies.keys()) if (!group.has(i)) group.set(i, [i]);

    const groups = [], at = new Map();
    for (const members of new Set(group.values())) {
      const all = members.flatMap(present).sort((x, y) => x - y);
      if (all.length < 2) continue;
      for (const m of members) at.set(m, groups.length);
      groups.push(all);
    }
    const notes = [], noted = new Set();
    for (const { a, b } of passing) for (const [i, j] of [[a, b], [b, a]]) {
      const g = at.get(j), id = i + ' ' + g;
      if (g === undefined || g === at.get(i) || noted.has(id)) continue;
      noted.add(id);
      notes.push([present(i)[0], g, present(j)[0]]);
    }
    return { groups, notes, clips: gatherClips(result, level, at, i => present(i)[0]) };
  }

  // Text over a clip or a crop makes the picture less alike, but the same movement at the
  // same moments still tells that it is the same footage
  const clipScore = p => Math.max(scoreOf(p), Math.min(0.95, (p[MOVEMENT] || 0) / 100));

  /**
   * The clips at a level: { groups: [{ long, rows }, …], notes: [{ row, group, own, mine }, …] }.
   *
   * A longer video and its clips are a group. When the longer video is in a group already,
   * its clips are one without it (long is null). A clip that has copies stays with those.
   * Whoever is in another group is noted, own telling whether the noting group is the
   * clip's and mine which of its files it is about. So a file is never in two groups.
   */
  function gatherClips(result, level, at, first) {
    const rows = (result.clips || []).map(p => ({ p, clip: p[0], long: p[1], score: clipScore(p) }))
      .filter(r => r.score >= level && first(r.clip) !== undefined && first(r.long) !== undefined);
    const seconds = r => result.files[r.long].seconds || 0;
    rows.sort((x, y) => seconds(y) - seconds(x) || y.score - x.score || x.p[START] - y.p[START]);
    const longs = new Map(), taken = new Map(), notes = [], left = [];
    for (const r of rows) {
      const free = i => !at.has(i) && !taken.has(i);
      if (free(r.long) && free(r.clip) && !longs.has(r.clip)) {
        if (!longs.has(r.long)) longs.set(r.long, { long: r.long, rows: [] });
        longs.get(r.long).rows.push(r);
        taken.set(r.clip, longs.get(r.long));
      } else left.push(r);
    }
    const homeOf = i => at.has(i) ? at.get(i) : taken.get(i) || longs.get(i);
    // Clips whose longer video is in another group already
    const apart = new Map();
    for (const { clip, long, ...r } of left) {
      const home = homeOf(long);
      if (at.has(clip) || taken.has(clip) || longs.has(clip) || home === undefined) continue;
      if (!apart.has(home)) apart.set(home, { long: null, rows: [] });
      apart.get(home).rows.push({ clip, long, ...r });
      taken.set(clip, apart.get(home));
    }
    const noted = new Map();
    const note = (row, group, own) => {
      // Copies of one video are one mention, the likeliest
      const other = own ? row.long : row.clip, id = [groupId(group), own, at.has(other) ? 'g' + at.get(other) : other].join(' ');
      if (!noted.has(id)) { noted.set(id, { row, group, own, mine: new Set() }); notes.push(noted.get(id)); }
      noted.get(id).mine.add(own ? row.clip : row.long);
    };
    const ids = new Map(), groupId = g => { if (!ids.has(g)) ids.set(g, ids.size); return ids.get(g); };
    for (const row of left) {
      const own = homeOf(row.clip), other = homeOf(row.long);
      if (own === other) continue;                    // a clip of a clip: the group already shows both
      if (own !== undefined) note(row, own, true);
      if (other !== undefined) note(row, other, false);
    }
    return { groups: [...longs.values(), ...apart.values()], notes, homeOf };
  }

  /** In words how file `other` differs from `own`, the file its group is shown around. */
  function explain(p, ownFirst, own, other) {
    const words = [], partOwn = p[ownFirst ? PART_A : PART_B], partOther = p[ownFirst ? PART_B : PART_A];
    if (partOther >= WHOLE && partOwn < WHOLE) words.push('only a part of it');
    else if (partOwn >= WHOLE && partOther < WHOLE) words.push('with more around it');
    else if (partOwn < WHOLE && partOther < WHOLE) words.push('partly overlapping');
    else if (own.width && other.width) {
      const ratio = (other.width * other.height) / (own.width * own.height);
      if (ratio < 0.85) words.push('smaller'); else if (ratio > 1.18) words.push('larger');
    }
    if (p[MIRROR]) words.push('mirrored');
    const turn = p[TURN] && !ownFirst && !p[MIRROR] ? 360 - p[TURN] : p[TURN];
    if (turn) words.push(Math.min(turn, 360 - turn) <= 20 ? 'slightly turned' : 'turned ' + turn + '°');
    return words.join(', ');
  }

  // How sure we are of a group: its least certain member decides
  function label(matches) {
    if (matches.every(m => m.md5_match)) return 'certain';
    return matches.every(m => m.score >= 0.85) ? 'probable' : 'uncertain';
  }

  /** The groups at a level, as the Review page and the exports use them. */
  function groupsAt(result, level, rule = tidy(result.checks)) {
    if (!canRegroup(result)) return result.groups || [];
    const { groups: sets, notes, clips } = gather(result, clamp(level), rule), { copyOf, near, copies } = read(result, rule);
    const nodeOf = i => copyOf.get(i) ?? i, home = new Map();
    const groups = sets.map(([first, ...rest]) => {
      // The file from the folder highest in the list comes first: it is the one to keep
      const { path, out, ...source_info } = result.files[first], node = nodeOf(first);
      const matches = rest.map(i => {
        const { out: gone, ...file } = result.files[i], other = nodeOf(i);
        home.set(i, path);
        if (other === node) return { ...file, md5_match: true, score: 1 };
        const { p, score } = near.get(node).get(other);
        return { ...file, md5_match: false, score, found: CHECKS.map(c => p[c.at]), differs: explain(p, p[0] === node, source_info, file) };
      }).sort((x, y) => y.score - x.score || (x.path < y.path ? -1 : 1));
      home.set(first, path);
      return { id: 'g' + first, source: path, source_info, matches, alsoLike: [], clips: [], confidenceLabel: label(matches) };
    });
    const facts = i => { const { out, ...file } = result.files[i]; return file; };
    const standsFor = i => copies.get(i)?.find(k => !result.files[k].out) ?? i;
    const clipGroups = new Map(clips.groups.map(c => {
      const matches = [...c.rows].sort((x, y) => x.p[START] - y.p[START]).map(({ p, clip, long, score }) =>
        ({ ...facts(standsFor(clip)), md5_match: false, score, clip: { start: p[START], seconds: p[LENGTH], of: result.files[standsFor(long)].path } }));
      const { path, md5_match, score, ...source_info } = c.long === null ? matches.shift() : facts(standsFor(c.long));
      return [c, { id: 'c' + (c.long ?? c.rows[0].clip), source: path, source_info, matches, alsoLike: [], clips: [], confidenceLabel: 'clip' }];
    }));
    const groupOf = home => typeof home === 'number' ? groups[home] : clipGroups.get(home);
    // Where a clip or its longer video is in another group, both groups mention the other
    for (const { row, group, own, mine: about } of clips.notes) {
      const other = own ? row.long : row.clip, mine = own ? row.clip : row.long;
      groupOf(group).clips.push({ path: result.files[standsFor(other)].path, of: result.files[standsFor(mine)].path, longer: own,
        start: row.p[START], seconds: row.p[LENGTH], group: groupOf(clips.homeOf(other))?.source || null,
        files: [...about].flatMap(i => copies.get(i) || [i]).filter(i => !result.files[i].out).map(i => result.files[i].path) });
    }
    // Files outside a group that resemble one in it, and the group they are in themselves
    for (const [i, g, like] of notes) groups[g].alsoLike.push({ path: result.files[i].path, like: result.files[like].path, group: home.get(i) || null });
    groups.push(...clipGroups.values());
    const rank = { certain: 0, probable: 1, uncertain: 2, clip: 3 };
    groups.sort((p, q) => rank[p.confidenceLabel] - rank[q.confidenceLabel] || q.matches.length - p.matches.length
      || (p.source < q.source ? -1 : 1));
    return groups.concat(result.fixed || []);
  }

  /** Only the numbers, for while the slider is moving. */
  function countAt(result, level, rule = tidy(result.checks)) {
    const { groups, clips } = gather(result, clamp(level), rule), fixed = result.fixed || [];
    return {
      groups: groups.length + clips.groups.length + fixed.length,
      files: groups.reduce((n, g) => n + g.length, 0) + clips.groups.reduce((n, c) => n + c.rows.length + (c.long === null ? 0 : 1), 0) + fixed.reduce((n, g) => n + (g.matches || []).length + 1, 0),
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

  return { WIDTH, UNKNOWN, FLOOR, DEFAULT, SLACK, STOPS, CHECKS, STANDARD, tidy, isStandard, numberAt, needFor, worthSaving, clamp, placeOf, levelAt, canRegroup, scoreOf, clipScore, gather, groupsAt, countAt, percent };
})();

if (typeof module !== 'undefined') module.exports = Grouping;
