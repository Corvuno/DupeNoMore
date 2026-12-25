/* grouping.js — the groups of a finished scan, for any settings.
 *
 * A scan saves its files, which of them are the same byte for byte, and for every two
 * files that may belong together what each check found. Which checks count, how strict
 * each one is and how many must agree is decided here, on the finished result, so
 * changing it never needs a new scan. Used by the Review page and by the server
 * (export, clean-up), so both always mean the same groups. */
'use strict';

const Grouping = (() => {
  // A pair: file, file, one percentage per check, how much of each picture is in the
  // overlap, by how many degrees the second is turned, and whether it is mirrored.
  // On every check 0 is what two unrelated pictures get and 100 means no difference.
  const WIDTH = 10, UNKNOWN = -1;
  const CHECKS = [
    { id: 'look',    at: 2, name: 'Overall look',   hint: 'Light and dark, as if you squint', least: 50 },
    { id: 'detail',  at: 3, name: 'Fine details',   hint: 'Where the lines and edges run', least: 30 },
    { id: 'spots',   at: 4, name: 'Matching spots', hint: 'Distinct points in the same place', least: 30 },
    { id: 'colours', at: 5, name: 'Colors',         hint: 'Which colors, and how much of each', least: 80 },
  ];
  const [PART_A, PART_B, TURN, MIRROR] = [6, 7, 8, 9];
  const WHOLE = 88;            // from here on a picture counts as entirely in the overlap

  const SLACK = 10;            // percent points that files already sharing a group may fall short

  const DEFAULTS = {
    on:    { look: true, detail: true, spots: true, colours: true },
    min:   { look: 85, detail: 80, spots: 45, colours: 90 },
    agree: 3,
    turned: true, mirrored: true, partial: true,
  };

  /** Settings with everything filled in and within bounds. */
  function tidy(s = {}) {
    const on = { ...DEFAULTS.on, ...s.on }, min = { ...DEFAULTS.min, ...s.min };
    for (const c of CHECKS) min[c.id] = Math.min(100, Math.max(c.least, Math.round(Number(min[c.id]) || 0)));
    const count = CHECKS.filter(c => on[c.id]).length;
    const flag = k => s[k] === undefined ? DEFAULTS[k] : !!s[k];
    return { on, min, agree: Math.max(1, Math.min(Math.max(1, count), Math.round(Number(s.agree ?? DEFAULTS.agree)) || 1)),
      turned: flag('turned'), mirrored: flag('mirrored'), partial: flag('partial') };
  }

  // A saved result the settings can be changed on (older results hold fixed groups only)
  const canRegroup = result => Array.isArray(result?.files) && Array.isArray(result?.pairs);

  const isPartial = p => Math.min(p[PART_A], p[PART_B]) < WHOLE && Math.max(p[PART_A], p[PART_B]) > 0;

  /**
   * How far a pair is inside (0 or more) or outside (below 0) the settings, in percent
   * points: as far as the last check that is needed. A check that can't tell doesn't
   * vote, so fewer are needed then, but never fewer than two unless one was asked for.
   */
  function margin(p, s) {
    if ((!s.turned && p[TURN]) || (!s.mirrored && p[MIRROR]) || (!s.partial && isPartial(p))) return -100;
    const room = [];
    let on = 0;
    for (const c of CHECKS) {
      if (!s.on[c.id]) continue;
      on++;
      if (p[c.at] !== UNKNOWN) room.push(p[c.at] - s.min[c.id]);
    }
    const need = Math.max(Math.min(2, s.agree), s.agree - (on - room.length));
    if (!room.length || room.length < need) return -100;
    return room.sort((x, y) => y - x)[need - 1];
  }

  /** One number for a pair: the average of the checks that are on, 0..100. */
  const strength = (p, s) => Math.floor(closeness(p, s));
  function closeness(p, s) {
    let sum = 0, n = 0;
    for (const c of CHECKS) if (s.on[c.id] && p[c.at] !== UNKNOWN) { sum += p[c.at]; n++; }
    return n ? sum / n : 0;
  }

  // The same over all checks, also those that are off: settles equal pairs
  const everything = p => CHECKS.reduce((n, c) => n + p[c.at], 0) + Math.min(p[PART_A], p[PART_B]);

  /**
   * Which files belong together: { groups: [[file, …], …], notes: [[file, group, member], …] }.
   *
   * Every file in a group has to resemble every other one in it. "A is like B and B is
   * like C" is never enough, because in a large set such a row grows into one big wrong
   * group. Two that passed the settings start or join groups; between the rest of the
   * group a little less is enough (SLACK), so one badly saved copy doesn't split a set.
   *
   * A file can resemble files of two groups that don't resemble each other. It stays
   * where it is most alike, and notes says which file is also like which group.
   */
  function gather(result, s) {
    const files = result.files, copyOf = new Map(), copies = new Map();
    for (const [a, b] of result.same || []) { copyOf.set(b, a); copies.set(a, (copies.get(a) || [a]).concat(b)); }
    const present = i => (copies.get(i) || [i]).filter(k => !files[k].out);

    const passing = [], near = new Map();
    const remember = (i, j) => { if (!near.has(i)) near.set(i, new Set()); near.get(i).add(j); };
    for (const p of result.pairs) {
      const m = margin(p, s);
      if (m < -SLACK || !present(p[0]).length || !present(p[1]).length) continue;
      remember(p[0], p[1]); remember(p[1], p[0]);
      if (m >= 0) passing.push([closeness(p, s), everything(p), p]);
    }
    // The surest pairs first, so two copies are never split up by a third that is less alike.
    // Equal ones go by what is in the files, never by where they are in the list.
    const code = i => files[i].md5 || files[i].path;
    const key = p => { const x = code(p[0]), y = code(p[1]); return x < y ? x + y : y + x; };
    passing.sort((x, y) => y[0] - x[0] || y[1] - x[1] || (key(x[2]) < key(y[2]) ? -1 : 1));
    const group = new Map(), of = i => group.get(i) || [i];
    for (const [, , [a, b]] of passing) {
      const A = of(a), B = of(b);
      if (A === B || !A.every(i => B.every(j => near.get(i).has(j)))) continue;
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
    for (const [, , [a, b]] of passing) for (const [i, j] of [[a, b], [b, a]]) {
      const g = at.get(j), id = i + ' ' + g;
      if (g === undefined || g === at.get(i) || noted.has(id)) continue;
      noted.add(id);
      notes.push([present(i)[0], g, present(j)[0]]);
    }
    return { groups, notes, nodeOf: i => copyOf.get(i) ?? i };
  }

  /** What each check found for file `node` next to another one, and in words why. */
  function explain(p, node, own, other) {
    const turnedAround = p[0] !== node;
    const checks = {};
    for (const c of CHECKS) checks[c.id] = p[c.at] === UNKNOWN ? null : p[c.at];
    const partOwn = p[turnedAround ? PART_B : PART_A], partOther = p[turnedAround ? PART_A : PART_B];
    const turn = p[TURN] && turnedAround && !p[MIRROR] ? 360 - p[TURN] : p[TURN];
    const seen = Math.min(checks.look ?? 0, checks.detail ?? 0);
    const words = [seen >= 85 ? 'Same picture' : seen >= 60 ? 'Nearly the same picture' : checks.look >= 60 ? 'Looks alike'
      : (checks.spots ?? 0) >= 30 ? 'Shares some spots' : 'Same colors'];
    if (seen >= 60) {
      if (partOther >= WHOLE && partOwn < WHOLE) words.push('only a part of it');
      else if (partOwn >= WHOLE && partOther < WHOLE) words.push('with more around it');
      else if (partOwn < WHOLE && partOther < WHOLE) words.push('partly overlapping');
      else if (own?.width && other?.width) {
        const ratio = (other.width * other.height) / (own.width * own.height);
        if (ratio < 0.85) words.push('smaller'); else if (ratio > 1.18) words.push('larger');
      }
      if (p[MIRROR]) words.push('mirrored');
      if (turn) words.push(Math.min(turn, 360 - turn) <= 20 ? 'slightly turned' : 'turned ' + turn + '°');
      if (checks.colours !== null && checks.colours < 80 && partOwn >= WHOLE && partOther >= WHOLE) words.push('other colors');
    }
    return { checks, turn, mirrored: !!p[MIRROR], why: words.join(', ') };
  }

  // How sure we are of a group: its least certain member decides
  function label(matches) {
    if (matches.every(m => m.md5_match)) return 'certain';
    return matches.every(m => m.score >= 80) ? 'probable' : 'uncertain';
  }

  /** The groups for these settings, surest first, as the Review page and the exports use them. */
  function groupsAt(result, settings) {
    if (!canRegroup(result)) return result.groups || [];
    const s = tidy(settings || result.settings);
    const { groups: sets, notes, nodeOf } = gather(result, s), pairOf = new Map();
    for (const p of result.pairs) pairOf.set(p[0] + ' ' + p[1], p);
    const facts = i => { const { out, ...file } = result.files[i]; return { ...file, index: i }; };
    const groups = sets.map(([first, ...rest]) => {
      // The file from the folder highest in the list comes first: it is the one to keep
      const { path, index, ...source_info } = facts(first), node = nodeOf(first);
      const matches = rest.map(i => {
        const file = facts(i), other = nodeOf(i);
        if (other === node) return { ...file, md5_match: true, score: 100, why: 'The same file' };
        const p = pairOf.get(node + ' ' + other) || pairOf.get(other + ' ' + node);
        return { ...file, md5_match: false, score: strength(p, s), ...explain(p, node, source_info, file) };
      }).sort((x, y) => y.score - x.score || (x.path < y.path ? -1 : 1));
      return { id: 'g' + first, index, source: path, source_info, matches, alsoLike: [], confidenceLabel: label(matches) };
    });
    const homeOf = new Map(groups.flatMap(g => [g.index, ...g.matches.map(m => m.index)].map(i => [i, g.id])));
    for (const [i, g, like] of notes) groups[g].alsoLike.push({ path: result.files[i].path, like: result.files[like].path, group: homeOf.get(i) || null });
    const sure = g => g.matches.reduce((n, m) => Math.min(n, m.score), 100);
    groups.sort((x, y) => sure(y) - sure(x) || y.matches.length - x.matches.length || (x.source < y.source ? -1 : 1));
    return groups.concat(result.fixed || []);
  }

  /** The pairs nearest to where the settings draw the line: the last ones in and the first ones out. */
  function borderline(result, settings, count = 6) {
    const s = tidy(settings), inside = [], outside = [];
    for (const p of result.pairs) {
      if (result.files[p[0]].out || result.files[p[1]].out) continue;
      const m = margin(p, s);
      if (m >= 0) inside.push([m, p]); else if (m > -100) outside.push([m, p]);
    }
    return { inside: inside.sort((x, y) => x[0] - y[0]).slice(0, count).map(x => x[1]),
      outside: outside.sort((x, y) => y[0] - x[0]).slice(0, count).map(x => x[1]) };
  }

  // Match of one file with the file its group is shown around, 0..100; null when not measured
  function percent(match) {
    if (match.md5_match) return 100;
    if (typeof match.score === 'number') return match.score;
    // Results from before: the closest of their hash distances
    const old = Object.values(match.distances || {}).filter(v => typeof v === 'number');
    return old.length ? Math.max(0, Math.round((1 - Math.min(...old) / 64) * 100)) : null;
  }

  return { WIDTH, UNKNOWN, CHECKS, isPartial, DEFAULTS, tidy, canRegroup, margin, strength, groupsAt, borderline, explain, percent };
})();

if (typeof module !== 'undefined') module.exports = Grouping;
