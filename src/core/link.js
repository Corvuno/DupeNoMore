'use strict';
/**
 * Link — turn "how much are these two the same" into groups for EVERY strictness.
 *
 * The result is a tree: a list of joins [a, b, score], highest score first. The
 * groups for a chosen strictness are the joins at or above it. So the slider on
 * the Review page only cuts this tree; it never needs the pictures again, and
 * moving it looser only ever joins groups, never reshuffles them.
 *
 * Two groups join on how well their members fit each other in general, not on
 * one lucky pair. That stops A≈B≈C≈D chains from growing into one big wrong group.
 */

const SAMPLE = 6;     // members of each group that are compared when two groups may join

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(x) {
    const a = this.a; a.push(x);
    for (let i = a.length - 1; i > 0;) { const p = (i - 1) >> 1; if (a[p][0] >= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0;;) {
        let k = i; const l = 2 * i + 1, r = l + 1;
        if (l < a.length && a[l][0] > a[k][0]) k = l;
        if (r < a.length && a[r][0] > a[k][0]) k = r;
        if (k === i) break;
        [a[k], a[i]] = [a[i], a[k]]; i = k;
      }
    }
    return top;
  }
}

/** n items, edges [[score, a, b], …], score(a, b) for pairs without an edge, floor = loosest join. */
function link(n, edges, score, floor) {
  const parent = new Int32Array(n).map((_, i) => i), members = new Map();
  const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const of = r => members.get(r) || [r];
  const known = new Map(), key = (a, b) => a < b ? a * n + b : b * n + a;
  for (const [s, a, b] of edges) known.set(key(a, b), s);
  const look = (a, b) => {
    const k = key(a, b);
    let s = known.get(k);
    if (s === undefined) { s = a < b ? score(a, b) : score(b, a); known.set(k, s); }
    return s;
  };
  const spread = list => list.length <= SAMPLE ? list
    : Array.from({ length: SAMPLE }, (_, i) => list[Math.floor(i * list.length / SAMPLE)]);

  const heap = new Heap(), tree = [], tried = new Set();
  for (const [s, a, b] of edges) if (s >= floor) heap.push([s, a, b, 1, 1]);
  while (heap.size) {
    const [s, a, b, sa, sb] = heap.pop();
    const ra = find(a), rb = find(b);
    if (ra === rb) continue;
    const A = of(ra), B = of(rb);
    if (A.length !== sa || B.length !== sb) {
      // A group has grown since this score was made: score the groups as they are now
      const t = Math.min(ra, rb) + ':' + Math.max(ra, rb) + ':' + (A.length + B.length);
      if (tried.has(t)) continue;
      tried.add(t);
      const p = spread(A), q = spread(B);
      const bestP = new Array(p.length).fill(0), bestQ = new Array(q.length).fill(0);
      p.forEach((x, i) => q.forEach((y, j) => { const v = look(x, y); if (v > bestP[i]) bestP[i] = v; if (v > bestQ[j]) bestQ[j] = v; }));
      const mean = l => l.reduce((x, y) => x + y, 0) / l.length;
      const now = Math.min(s, (mean(bestP) + mean(bestQ)) / 2);
      if (now >= floor) heap.push([now, ra, rb, A.length, B.length]);
      continue;
    }
    const root = Math.min(ra, rb), other = Math.max(ra, rb);
    parent[other] = root;
    members.set(root, ra < rb ? A.concat(B) : B.concat(A));
    members.delete(other);
    tree.push([root, other, s]);
  }
  return tree;
}

module.exports = { link };
