'use strict';
/**
 * Pairs — how two compared files are written down in a result.
 *
 * A pair is a row of WIDTH whole numbers: the two files, one number per check, and how
 * one lies on the other. The numbers are percentages on one scale for every check:
 * 0 is what two unrelated pictures get, 100 means no difference. Read by ui/js/grouping.js.
 */
const { WIDTH, UNKNOWN } = require('../../ui/js/grouping');

// What unrelated pictures get, and what a clean copy gets. Shared spots never reach 100%
// in a copy of another size, because the smallest details are gone.
const SCALE = { look: [0.5, 1], detail: [0, 1], spots: [0, 0.9], colours: [0.5, 1] };

function percent(check, v) {
  if (v === null) return UNKNOWN;
  const [none, same] = SCALE[check];
  // Rounded down: 100 is kept for no difference at all
  return Math.max(0, Math.min(100, Math.floor((v - none) / (same - none) * 100 + 0.2)));
}

function packPair(a, b, c) {
  return [a, b, percent('look', c.look), percent('detail', c.detail), percent('spots', c.spots), percent('colours', c.colours),
    Math.round(c.partI * 100), Math.round(c.partJ * 100), c.turn, c.mirrored ? 1 : 0];
}

/** Whether any check, at its loosest, would let these two be together. */
function worthKeeping(c) {
  return percent('look', c.look) >= 50 || percent('detail', c.detail) >= 30 || percent('spots', c.spots) >= 30 || percent('colours', c.colours) >= 80;
}

/** Whether a packed pair is alike enough that others like either of them are worth a look too. */
const alikeEnough = p => (p[2] >= 70) + (p[3] >= 55) + (p[4] >= 30) >= 2;

module.exports = { alikeEnough, packPair, worthKeeping, percent };
