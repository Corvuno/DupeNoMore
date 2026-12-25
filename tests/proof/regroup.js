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
const useful = saved.pairs.filter(p => Grouping.scoreOf(p) >= Grouping.FLOOR - Grouping.SLACK);
console.log('pairs', saved.pairs.length, 'with a check that could not tell', saved.pairs.filter(p => p.includes(Grouping.UNKNOWN)).length, 'worth saving', useful.length);
for (const slack of [Grouping.SLACK]) for (const level of [0.95, 0.9, 0.85, 0.75, 0.6, 0.55]) {
  const start = Date.now(), { groups, notes } = Grouping.gather({ ...saved, pairs: useful }, level, slack), ms = Date.now() - start;
  const r = score(groups, files);
  // Pictures that share a group though the names differ: real copies in the public set, or mistakes
  const strangers = new Set();
  for (const g of groups) { const t = [...new Set(g.map(i => files[i].truth))].sort(); for (const a of t) for (const b of t) if (a < b) strangers.add(a + b); }
  console.log(`slack ${slack} level ${level}: saved ${share(r, SAVED)} edited ${share(r, EDITED)} groups ${r.groups} mixed ${r.mixed} biggest ${r.biggest} strangers ${strangers.size} notes ${notes.length} ${ms}ms`);
}
