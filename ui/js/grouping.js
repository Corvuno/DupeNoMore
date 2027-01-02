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
  // By another name than the page's own Relations, which is there already in the browser
  const Marks = typeof module !== 'undefined' ? require('./relations') : Relations;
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
  // The check settings of a result: per check whether it counts, the number it has to
  // reach at the default level and whether it must be among those that agree, and how many must agree.
  // only: the one check that is looked at by itself, while the rest stays as it was set. Moving the level moves all numbers.
  const STANDARD = Object.freeze({ on: CHECKS.map(() => true), need: CHECKS.map(c => c.need), must: CHECKS.map(() => false), agree: AGREE, only: null });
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
    const must = on.map((x, i) => x && rule?.must?.[i] === true), count = list => list.filter(Boolean).length;
    const agree = Math.round(Number(rule?.agree)) || AGREE;
    return { on, need, must, agree: Math.max(1, count(must), Math.min(count(on), agree)), only: [0, 1, 2, 3].includes(rule?.only) ? rule.only : null };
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
   * check was asked for. A check that must agree is never outvoted: the pair is no more alike
   * than that check says, and when it can't tell, all the others must agree. Below 1, which is kept for byte-for-byte copies.
   */
  function scoreOf(p, rule = STANDARD) {
    const room = [], alone = rule.only !== null, agree = alone ? 1 : rule.agree;
    let most = 100, blind = false;   // what the checks that must agree leave room for
    for (let i = 0; i < CHECKS.length; i++) {
      const found = p[CHECKS[i].at];
      if (alone ? i !== rule.only : !rule.on[i]) continue;
      if (found === UNKNOWN) { blind = blind || rule.must[i]; continue; }
      // No difference at all is enough however high the number is set, and below least it's never enough
      const left = found >= 100 ? 100 : found < CHECKS[i].least ? -100 : found - rule.need[i];
      room.push(left);
      if (rule.must[i]) most = Math.min(most, left);
    }
    const votes = Math.max(Math.min(2, agree), blind ? room.length : Math.min(agree, room.length));
    if (room.length < votes) return 0;
    room.sort((x, y) => y - x);
    return Math.max(0, Math.min(0.99, Math.round(DEFAULT * 100 + Math.min(most, room[votes - 1])) / 100));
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
      const pair = { p, a: p[0], b: p[1], score: 0, sure: scoreOf(p), all: everything(p), key: x < y ? x + y : y + x };
      put(pair.a, pair.b, pair); put(pair.b, pair.a, pair);
      return pair;
    });
    // A damaged file, and the whole one it is the rest of: [what is missing at its start, that file]
    const restOf = new Map((result.rests || []).map(([i, j, lost]) => [copyOf.get(i) ?? i, [lost, copyOf.get(j) ?? j]]));
    const out = { rule: null, copyOf, copies, near, all, restOf, pairs: [] };
    known.set(result.pairs, out);
    return out;
  }

  // The same, with every pair scored under the check settings of the result (result.checks) and the ones that can join
  // two files listed surest first. Equal ones go by what is in the files, never by their
  // place in the list. Only another level leaves all of this as it is.
  function read(result) {
    const out = open(result), rule = tidy(result.checks), id = JSON.stringify(rule);
    if (out.rule === id) return out;
    for (const pair of out.all) pair.score = scoreOf(pair.p, rule);
    out.pairs = out.all.filter(pair => pair.score >= FLOOR)
      .sort((x, y) => y.score - x.score || y.all - x.all || (x.key < y.key ? -1 : 1));
    out.rule = id;
    return out;
  }

  const linksFor = new WeakMap();
  /**
   * What the user said about the files of a result, or null: { of(i, j), joined }.
   * of tells how two are marked, joined lists the pairs that belong together whatever was found.
   */
  function linksOf(result) {
    if (!result.known) return null;
    const { near, copyOf } = read(result), was = linksFor.get(near);
    if (was?.known === result.known) return was.links;
    const marked = Marks.index(result.known), nodes = new Map(), codes = [];
    result.files.forEach((f, i) => {
      if (copyOf.has(i) || !f.md5) return;
      codes[i] = Marks.follow(result.known.same, f.md5);
      if (!nodes.has(codes[i])) nodes.set(codes[i], []);
      nodes.get(codes[i]).push(i);
    });
    const direct = (i, j) => marked?.get(codes[i])?.get(codes[j])?.kind;
    // The same picture saved differently goes by the marks of the one it is most alike. Under the
    // standard settings, because marks must not wander when the checks are set looser.
    const twins = new Map();
    const twin = i => {
      if (!twins.has(i)) {
        const own = [...(near.get(i)?.values() || [])].filter(p => p.sure >= DEFAULT).sort((x, y) => y.sure - x.sure || y.all - x.all)
          .map(p => p.a === i ? p.b : p.a).find(j => marked?.has(codes[j]) && !direct(i, j));
        twins.set(i, own ?? i);
      }
      return twins.get(i);
    };
    const of = (i, j) => {
      const kind = direct(i, j) ?? direct(twin(i), j) ?? direct(i, twin(j)) ?? direct(twin(i), twin(j));
      return kind === 'none' ? undefined : kind;
    };
    const joined = [], done = new Set();
    for (const [x, others] of marked || []) {
      done.add(x);
      for (const [y, { kind }] of others) if (!done.has(y) && together(kind))
        for (const i of nodes.get(x) || []) for (const j of nodes.get(y) || []) joined.push([i, j]);
    }
    const links = { of, joined };
    linksFor.set(near, { known: result.known, links });
    return links;
  }
  const together = kind => kind === 'duplicate' || kind === 'variant';

  /**
   * Which files belong together at a level: { groups: [[file, …], …], notes: [[file, group, member], …] }.
   *
   * Every file in a group has to resemble every other one in it. "A is like B and B is
   * like C" is never enough, because in a large set such a row grows into one big wrong
   * group. A file can still resemble files of two groups that don't resemble each other.
   * It stays where it is most alike, and notes says which file is also like which group.
   *
   * What the user marked goes over that. Files marked as belonging together are in one group
   * at every level, and files marked as not related never are. What was found stays apart
   * from what was joined by hand (partOf), so one mark doesn't make others stricter or looser.
   */
  function gather(result, level) {
    const { copies, near, pairs, restOf } = read(result), files = result.files;
    const present = i => (copies.get(i) || [i]).filter(k => !files[k].out);
    const gone = new Set();
    files.forEach((f, i) => { if (f.out && !present(i).length) gone.add(i); });
    const group = new Map(), of = i => group.get(i) || [i], passing = [];
    const links = linksOf(result), whole = new Map(), wholeOf = i => whole.get(i) || of(i);
    const unrelated = (A, B) => links !== null && A.some(i => B.some(j => links.of(i, j) === 'unrelated'));
    const join = (A, B) => { const all = A.concat(B); for (const i of all) whole.set(i, all); };
    // A damaged file goes wherever its whole one goes, and has no say in who else is there
    const rest = new Set();
    if (level < 1) for (const [i, [, j]] of restOf) if (!gone.has(i) && !gone.has(j) && links?.of(i, j) !== 'unrelated') {
      const all = of(j).concat(i);
      rest.add(i);
      for (const k of all) group.set(k, all);
    }
    for (const [a, b] of links?.joined || []) {
      if (gone.has(a) || gone.has(b)) continue;
      const A = wholeOf(a), B = wholeOf(b);
      if (A !== B && !A.includes(b) && !unrelated(A, B)) join(A, B);
    }
    for (const pair of pairs) {
      const { a, b, score } = pair;
      if (score < level) break;
      if (gone.has(a) || gone.has(b)) continue;
      if (links?.of(a, b) === 'unrelated') continue;
      passing.push(pair);
      const A = of(a), B = of(b);
      if (A === B || !A.every(i => rest.has(i) || B.every(j => rest.has(j) || near.get(i)?.get(j)?.score >= score - SLACK - 1e-9))) continue;
      if (links) {
        const allA = wholeOf(a), allB = wholeOf(b);
        if (!allA.includes(b)) { if (unrelated(allA, allB)) continue; join(allA, allB); }
      }
      const all = A.concat(B);
      for (const i of all) group.set(i, all);
    }
    for (const i of copies.keys()) if (!group.has(i)) group.set(i, [i]);
    for (const i of group.keys()) if (!whole.has(i)) whole.set(i, group.get(i));

    const groups = [], at = new Map();
    for (const members of new Set(whole.values())) {
      const all = members.flatMap(present).sort((x, y) => !!files[x].unopened - !!files[y].unopened || x - y);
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
    return { groups, notes, partOf: of, clips: gatherClips(result, level, at, i => present(i)[0]) };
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
    const links = linksOf(result);
    const rows = (result.clips || []).map(p => ({ p, clip: p[0], long: p[1], score: clipScore(p) }))
      .filter(r => r.score >= level && links?.of(r.clip, r.long) !== 'unrelated' && first(r.clip) !== undefined && first(r.long) !== undefined);
    const seconds = r => result.files[r.long].seconds || 0;
    rows.sort((x, y) => seconds(y) - seconds(x) || y.score - x.score || x.p[START] - y.p[START]);
    // Clips the user marked as not related don't share a group either
    const fits = (clip, group) => !links || !group?.rows.some(r => links.of(r.clip, clip) === 'unrelated');
    const longs = new Map(), taken = new Map(), notes = [], left = [];
    for (const r of rows) {
      const free = i => !at.has(i) && !taken.has(i);
      if (free(r.long) && free(r.clip) && !longs.has(r.clip) && fits(r.clip, longs.get(r.long))) {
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
      if (!apart.has(home)) apart.set(home, []);
      let group = apart.get(home).find(g => fits(clip, g));
      if (!group) apart.get(home).push(group = { long: null, rows: [] });
      group.rows.push({ clip, long, ...r });
      taken.set(clip, group);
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
    return { groups: [...longs.values(), ...[...apart.values()].flat()], notes, homeOf };
  }

  /** The files that can't be opened and have no whole copy in the result, each with its own byte for byte copies. */
  function lost(result) {
    if (!canRegroup(result) || !result.files.some(f => f.unopened)) return [];
    const { copyOf, copies, restOf } = open(result), present = i => (copies.get(i) || [i]).filter(k => !result.files[k].out);
    return result.files.flatMap((f, i) => {
      if (!f.unopened || copyOf.has(i) || (restOf.has(i) && present(restOf.get(i)[1]).length)) return [];
      const all = present(i).map(k => result.files[k]);
      return all.length ? [all] : [];
    });
  }

  /**
   * Which picture each file of a group is, as file → number, or null when the user marked no
   * variants in it. Files with one number are the same picture, others are variants of it.
   */
  function picturesIn(result, nodes, partOf) {
    const links = linksOf(result);
    if (!links || !nodes.some((i, k) => nodes.slice(k + 1).some(j => links.of(i, j) === 'variant'))) return null;
    const { near, restOf } = read(result), set = new Map(nodes.map(i => [i, [i]]));
    const unite = (i, j) => {
      const A = set.get(i), B = set.get(j);
      if (A === B || A.some(x => B.some(y => links.of(x, y) === 'variant'))) return;
      const all = A.concat(B);
      for (const x of all) set.set(x, all);
    };
    const pairs = nodes.flatMap((i, k) => nodes.slice(k + 1).map(j => [i, j]));
    for (const [i, j] of pairs) if (links.of(i, j) === 'duplicate') unite(i, j);
    for (const i of nodes) if (set.has(restOf.get(i)?.[1])) unite(i, restOf.get(i)[1]);
    // The surest first, so a file goes with the picture it is most alike. Files that are only
    // together because of a mark were never found alike, so they don't count as one picture.
    const found = ([i, j]) => partOf(i).includes(j) && near.get(i)?.get(j);
    for (const p of pairs.map(found).filter(Boolean).sort((x, y) => y.score - x.score || y.all - x.all)) unite(p.a, p.b);
    const numbers = new Map([...new Set(nodes.map(i => set.get(i)))].map((s, k) => [s, k + 1]));
    return numbers.size > 1 ? new Map(nodes.map(i => [i, numbers.get(set.get(i))])) : null;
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

  // A group that no level changes, without the files that were cleaned up. Null when that leaves less than two.
  function withoutGone(group) {
    const all = [{ ...group.source_info, path: group.source }, ...(group.matches || [])];
    if (!all.some(f => f.out)) return group;
    const [first, ...matches] = all.filter(f => !f.out);
    if (!matches.length) return null;
    const { path, distances, md5_match, score, ...source_info } = first;
    return { ...group, source: path, source_info, matches };
  }
  const fixedOf = result => ((canRegroup(result) ? result.fixed : result.groups) || []).map(withoutGone).filter(Boolean);

  // What a file (node `other`) is next to the one its group is shown around, or null when that was never found
  function beside(near, node, other, own, file) {
    if (other === node) return { md5_match: true, score: 1 };
    const pair = near.get(node)?.get(other); if (!pair) return null;
    const first = pair.p[0] === node;
    return { md5_match: false, score: pair.score, found: CHECKS.map(c => pair.p[c.at]),
      overlap: first ? [pair.p[PART_B], pair.p[PART_A]] : [pair.p[PART_A], pair.p[PART_B]], differs: explain(pair.p, first, own, file) };
  }

  /** To show files next to another one than the first of their group: (own, file) => what file is next to own, or null. */
  function viewer(result) {
    const { near, copyOf } = read(result), at = new Map(result.files.map((f, i) => [f.path, i]));
    const node = f => { const i = at.get(f.path); return copyOf.get(i) ?? i; };
    return (own, file) => beside(near, node(own), node(file), own, file);
  }

  /** The groups at a level, as the results page and the exports use them. */
  function groupsAt(result, level) {
    if (!canRegroup(result)) return fixedOf(result);
    const { groups: sets, notes, clips, partOf } = gather(result, clamp(level)), { copyOf, near, copies, restOf } = read(result);
    const nodeOf = i => copyOf.get(i) ?? i, home = new Map();
    const links = linksOf(result);
    const standsFor = i => copies.get(i)?.find(k => !result.files[k].out) ?? i;
    const groups = sets.map(([first, ...rest]) => {
      const nodes = [...new Set([first, ...rest].map(nodeOf))], pictures = picturesIn(result, nodes, partOf);
      const which = i => pictures ? { picture: pictures.get(nodeOf(i)) } : {};
      // The file from the folder highest in the list comes first: it is the one to keep
      const { path, out, ...source_info } = result.files[first], node = nodeOf(first);
      const matches = rest.map(i => {
        const { out: gone, ...file } = result.files[i], other = nodeOf(i);
        home.set(i, path);
        const seen = beside(near, node, other, source_info, file);
        if (seen) return { ...file, ...which(i), ...seen };
        // A damaged file is as much like the others as the whole one it was
        const [lost, whole] = restOf.get(other) || [];
        if (nodes.includes(whole)) return { ...file, ...which(i), md5_match: false, lost, score: whole === node ? 0.99 : near.get(whole)?.get(node)?.score ?? null };
        // Joined by a mark, so perhaps only like another one in the group
        const like = nodes.filter(k => near.get(k)?.get(other)).sort((x, y) => near.get(y).get(other).score - near.get(x).get(other).score)[0];
        return { ...file, ...which(i), md5_match: false, score: like === undefined ? null : near.get(like).get(other).score,
          ...(like === undefined ? { byHand: true } : { like: result.files[standsFor(like)].path }) };
      }).sort((x, y) => y.score - x.score || (x.path < y.path ? -1 : 1));
      home.set(first, path);
      const group = { id: 'g' + first, source: path, source_info: { ...source_info, ...which(first) }, matches, alsoLike: [], clips: [],
        confidenceLabel: label(matches) };
      if (links) {
        // variants: how many pictures; settled: one file of each, so nothing is left to clean up
        if (pictures) group.variants = new Set(pictures.values()).size;
        if (pictures) group.settled = group.variants === rest.length + 1;
        group.duplicates = nodes.some((i, k) => nodes.slice(k + 1).some(j => links.of(i, j) === 'duplicate'));
      }
      return group;
    });
    const facts = i => { const { out, ...file } = result.files[i]; return file; };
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
    return groups.concat(fixedOf(result));
  }

  /** How alike two files of a result are, or null when that was never found. */
  function likeness(result, a, b) {
    const at = p => result.files.findIndex(f => f.path === p), { near, copyOf } = read(result);
    const [i, j] = [a, b].map(p => { const k = at(p); return copyOf.get(k) ?? k; });
    return i === j ? 1 : near.get(i)?.get(j)?.score ?? null;
  }

  /** Only the numbers, for while the slider is moving. */
  function countAt(result, level) {
    const { groups, clips } = canRegroup(result) ? gather(result, clamp(level)) : { groups: [], clips: { groups: [] } }, fixed = fixedOf(result);
    return {
      groups: groups.length + clips.groups.length + fixed.length,
      files: groups.reduce((n, g) => n + g.length, 0) + clips.groups.reduce((n, c) => n + c.rows.length + (c.long === null ? 0 : 1), 0) + fixed.reduce((n, g) => n + (g.matches || []).length + 1, 0),
    };
  }

  /** The groups still to do: not ignored, removed from the scan or done. The page and the list of scans both count by this.
   *  aside, out, done: lists of paths. Ignored holds a group with two of its files in one list, the others with all. */
  function toDo(groups, pathsOf, { aside = [], out = [], done = [] }) {
    const index = lists => { const m = new Map(); lists.forEach((l, i) => l.forEach(p => { if (!m.has(p)) m.set(p, []); m.get(p).push(i); })); return m; };
    const [a, o, d] = [aside, out, done].map(index);
    // in one list with at least `least` of its files
    const held = (m, ps, least) => { if (!m.size) return false; const c = new Map(); for (const p of ps) for (const i of m.get(p) || []) { const k = (c.get(i) || 0) + 1; if (k >= least) return true; c.set(i, k); } return false; };
    return groups.filter(g => { const ps = pathsOf(g); return !held(a, ps, 2) && !held(o, ps, ps.length) && !held(d, ps, ps.length); });
  }

  // Match of one file with the file its group keeps, 0..100; null when the scan didn't measure it
  function percent(match) {
    if (match.md5_match) return 100;
    if (typeof match.score === 'number') return Math.min(99, Math.round(match.score * 100));
    // Results from before the slider: the closest of their hash distances
    const old = Object.values(match.distances || {}).filter(v => typeof v === 'number');
    return old.length ? Math.max(0, Math.round((1 - Math.min(...old) / 64) * 100)) : null;
  }

  return { WIDTH, UNKNOWN, FLOOR, DEFAULT, SLACK, STOPS, CHECKS, STANDARD, tidy, isStandard, numberAt, needFor, worthSaving, clamp, placeOf, levelAt, canRegroup, scoreOf, clipScore, gather, groupsAt, lost, countAt, toDo, viewer, likeness, percent };
})();

if (typeof module !== 'undefined') module.exports = Grouping;
