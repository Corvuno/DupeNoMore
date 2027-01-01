'use strict';
/* How much a file name says, for giving a kept file the better name of a removed one. */
const Names = (() => {
  // 20261201_224519, 2026-12-01 22.45.19: says when it was made, so it is a good name as it is
  const isDate = stem => /^(19|20)\d{2}[-_.]?(0\d|1[0-2])[-_.]?[0-3]\d(?!\d)([-_ T.]*\d{2}[-_.:h]?\d{2}([-_.:m]?\d{2,5})?)?s?([ _-]*\(\d+\))?$/i.test(stem);
  // What cameras, apps and sites call everything
  const GENERIC = /^(img|image|images|dsc|dscn|dscf|pxl|mvimg|vid|video|photo|picture|screenshot|whatsapp|signal|download|untitled|unnamed|watermarked|gemini|generated|facebook|instagram|tumblr|messenger|received|copy|kopie)$/i;
  // Letters that can be read: with a vowel, and not a heap of consonants. Other scripts are taken as they are
  const isWord = w => /^\p{L}[\p{L}'’]{2,}$/u.test(w) && !GENERIC.test(w) && (/[^\u0000-\u024f'’]/.test(w) || (/[aeiouyà-ÿ]/i.test(w) && !/[^aeiouyà-ÿ'’]{6,}/i.test(w)));

  /** 0 (a code) to 4 (several words), a little less for a copy of a good name. Takes a name without its extension. */
  function score(stem) {
    if (/^[0-9a-f]{16,}$/i.test(stem) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(stem)) return 0;
    if (/^[A-Za-z0-9]{20,}$/.test(stem) && !/[aeiou]{2,}/i.test(stem)) return 1;
    const words = stem.split(/[^\p{L}\p{N}'’]+/u).map(w => w.replace(/^\d+|\d+$/g, '')).filter(isWord);
    const says = words.length >= 2 ? 4 : words.length === 1 && words[0].length > 3 ? 3 : 2;
    return says > 2 && /[([]\d+[)\]]|\.\d+$|[_\- ](copy|kopie)$/i.test(stem) ? says - 0.5 : says;
  }

  /** For choosing between identical files: a date says as much as words do. */
  const worth = stem => isDate(stem) ? 4 : score(stem);

  /** The best of `names` for a file called `kept`, or null when none says more. */
  function better(kept, names) {
    if (isDate(kept)) return null;
    const top = names.filter(x => x !== kept).reduce((a, x) => a === null || score(x) > score(a) ? x : a, null);
    return top !== null && score(top) > score(kept) ? top : null;
  }
  return { isDate, score, worth, better };
})();

if (typeof module !== 'undefined') module.exports = Names;
