'use strict';
const Grouping = require('../../ui/js/grouping');

/** A result as the page has it: with its groups, which the page makes itself. */
async function openResult(api, filename) {
  const r = (await api.get('/api/results/' + filename)).body;
  return { ...r, groups: r.groups || Grouping.groupsAt(r, r.level) };
}
const pathsOf = g => [g.source, ...g.matches.map(m => m.path)];
/** What the page sends for a run: the first file of every group stays, the others go the given way. */
const allButFirst = (groups, how) => groups.map(g => pathsOf(g).map((path, i) => ({ path, how: i ? how : 'stay' })));

module.exports = { openResult, pathsOf, allButFirst };
