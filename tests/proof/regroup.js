'use strict';
/**
 * Tries grouping rules on the pairs of an earlier run (pairs.json), which takes seconds.
 * node regroup.js <folder with pairs.json>
 */
const fs = require('fs');
const path = require('path');
const { SAVED, EDITED } = require('./copies');
const { score } = require('./score');
const Grouping = require('../../ui/js/grouping');

const saved = JSON.parse(fs.readFileSync(path.join(process.argv[2], 'pairs.json'), 'utf8'));
const files = saved.files.map(f => ({ name: f.path, truth: path.parse(f.path).name.split('~')[0] }));
const share = (r, list) => { let f = 0, n = 0; for (const k of list) if (r.kinds[k]) { f += r.kinds[k].found; n += r.kinds[k].of; } return (100 * f / n).toFixed(2) + '%'; };
const D = Grouping.DEFAULTS.min;
console.log('pairs kept', saved.pairs.length);
for (const agree of [3, 2, 4]) for (const shift of [10, 5, 0, -5, -10, -20, -35]) {
  const min = Object.fromEntries(Object.entries(D).map(([k, v]) => [k, v + shift]));
  const start = Date.now(), groups = Grouping.groupsAt(saved, { min, agree }), ms = Date.now() - start;
  const r = score(groups.map(g => [g.index, ...g.matches.map(m => m.index)]), files);
  // Pictures that share a group though the names differ: real copies in the public set, or mistakes
  const strangers = new Set();
  for (const g of groups) { const t = [...new Set([g.index, ...g.matches.map(m => m.index)].map(i => files[i].truth))].sort(); for (const a of t) for (const b of t) if (a < b) strangers.add(a + b); }
  console.log(`agree ${agree} shift ${shift}: saved ${share(r, SAVED)} edited ${share(r, EDITED)} groups ${r.groups} mixed ${r.mixed} biggest ${r.biggest} strangers ${strangers.size} noted ${groups.filter(g => g.alsoLike.length).length} ${ms}ms`);
}
