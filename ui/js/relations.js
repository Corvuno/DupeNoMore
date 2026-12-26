'use strict';
/**
 * Relations: what the user said pictures are to each other.
 *
 * A mark is { kind, a: [code, …], b?: [code, …] }: with b it is about every one of a with
 * every one of b, without it about every two of a. A code stands for what is in a file, so
 * moving or renaming loses nothing. Later marks go over earlier ones, kind 'none' takes one away.
 * `same` says which code stands in for another: { code: the code whose marks it follows }.
 */
const Relations = (() => {
  const KINDS = ['duplicate', 'variant', 'unrelated', 'none'];

  /** The code whose marks this one follows. */
  function follow(same, code) {
    const seen = new Set();
    while (same?.[code] && !seen.has(code)) { seen.add(code); code = same[code]; }
    return code;
  }

  /** Every two codes a mark is about. */
  function* pairsOf(mark, same) {
    const at = codes => [...new Set(codes.map(c => follow(same, c)))];
    const a = at(mark.a), b = mark.b && at(mark.b);
    if (b) { for (const x of a) for (const y of b) if (x !== y) yield [x, y]; }
    else for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) yield [a[i], a[j]];
  }

  /** What holds now, as code → code → the mark that decides, or null when nothing is marked. */
  function index(known) {
    if (!known?.marks?.length) return null;
    const near = new Map();
    const put = (x, y, mark) => { if (!near.has(x)) near.set(x, new Map()); near.get(x).set(y, mark); };
    for (const mark of known.marks) for (const [x, y] of pairsOf(mark, known.same)) { put(x, y, mark); put(y, x, mark); }
    return near;
  }

  return { KINDS, follow, pairsOf, index };
})();

if (typeof module !== 'undefined') module.exports = Relations;
