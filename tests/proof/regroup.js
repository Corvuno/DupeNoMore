'use strict';
/**
 * Tries check settings on the pairs of an earlier run (pairs.json), which takes seconds.
 * node regroup.js <folder with pairs.json>
 */
const fs = require('fs');
const path = require('path');
const { SAVED, EDITED } = require('./copies');
const { score } = require('./score');
const Grouping = require('../../ui/js/grouping');

const saved = JSON.parse(fs.readFileSync(path.join(process.argv[2], 'pairs.json'), 'utf8'));
const files = saved.files.map(f => ({ name: f.path, truth: path.parse(f.path).name.split('~')[0] }));
const share = (r, list) => { let f = 0, n = 0; for (const k of list) if (r.kinds[k]) { f += r.kinds[k].found; n += r.kinds[k].of; } return (100 * f / n).toFixed(1) + '%'; };
const only = (...which) => ({ on: Grouping.CHECKS.map((c, i) => which.includes(i)) });
const RULES = {
  standard: {}, 'any 2': { agree: 2 }, 'any 1': { agree: 1 }, 'all 4': { agree: 4 },
  ...Object.fromEntries(Grouping.CHECKS.map((c, i) => [c.name, { ...only(i), agree: 1 }])),
  'look + colors': { ...only(0, 3), agree: 2 },
  // must: the check that is never outvoted
  '3, look + spots must': { must: [true, false, true, false] }, 'any 2, look must': { agree: 2, must: [true, false, false, false] },
  'any 2, spots must': { agree: 2, must: [false, false, true, false] }, 'any 2, look + spots must': { agree: 2, must: [true, false, true, false] },
};
const kept = saved.pairs.filter(p => Grouping.scoreOf(p) >= Grouping.FLOOR - Grouping.SLACK).length;
console.log(`pictures ${files.length}, pairs ${saved.pairs.length} (${Math.round(JSON.stringify(saved.pairs).length / 1e6)} MB), useful for the standard settings ${kept}`);
for (const [name, given] of Object.entries(RULES)) for (const level of [0.95, 0.9, 0.75, 0.6]) {
  const rule = Grouping.tidy(given), start = Date.now(), { groups, notes } = Grouping.gather({ ...saved, checks: rule }, level), ms = Date.now() - start;
  const r = score(groups, files);
  console.log(`${name} at ${level}: saved ${share(r, SAVED)} edited ${share(r, EDITED)} groups ${r.groups} mixed ${r.mixed} most unlike ${r.biggest} notes ${notes.length} ${ms}ms`);
}
