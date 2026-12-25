'use strict';
/** Holds groups against the truth in the file names. */

/** groups: lists of numbers into files; files: [{ name, truth }]. */
function score(groups, files) {
  const groupOf = new Map();
  let mixed = 0, biggest = 0, wrongPairs = 0;
  groups.forEach((g, k) => {
    const each = new Map();
    for (const i of g) { groupOf.set(i, k); each.set(files[i].truth, (each.get(files[i].truth) || 0) + 1); }
    if (each.size > 1) mixed++;
    biggest = Math.max(biggest, each.size);
    let same = 0;
    for (const n of each.values()) same += n * (n - 1) / 2;
    wrongPairs += g.length * (g.length - 1) / 2 - same;
  });
  const original = new Map(files.map((f, i) => [f.name.includes('~') ? null : f.truth, i])), kinds = {};
  files.forEach((f, i) => {
    if (!f.name.includes('~')) return;
    const kind = f.name.split('~')[1].split('.')[0], k = kinds[kind] = kinds[kind] || { found: 0, of: 0 };
    k.of++;
    const g = groupOf.get(i);
    if (g !== undefined && g === groupOf.get(original.get(f.truth))) k.found++;
  });
  return { groups: groups.length, mixed, biggest, wrongPairs, kinds };
}

function show(table, saved, edited) {
  const share = (row, list) => { let f = 0, n = 0; for (const k of list) if (row.kinds[k]) { f += row.kinds[k].found; n += row.kinds[k].of; } return n ? `${(100 * f / n).toFixed(1)}% of ${n}` : '-'; };
  const lines = ['| version | pictures | saved differently: found | edited: found | groups with unlike pictures | most unlike in one group | wrong pairs | seconds, of which reading |', '|---|---|---|---|---|---|---|---|'];
  for (const r of table) lines.push(`| ${r.version} | ${r.pictures} | ${share(r, saved)} | ${share(r, edited)} | ${r.mixed} of ${r.groups} | ${r.biggest} | ${r.wrongPairs} | ${r.seconds === undefined ? '' : r.seconds + ', ' + r.reading} |`);
  const last = table.filter(r => r.version === 'new').pop();
  if (last) lines.push('', 'New, per kind: ' + [...saved, ...edited].map(k => last.kinds[k] ? `${k} ${last.kinds[k].found}/${last.kinds[k].of}` : k).join(', '));
  return lines.join('\n') + '\n';
}

module.exports = { score, show };
