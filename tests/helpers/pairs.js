'use strict';
const { CHECKS } = require('../../ui/js/grouping');
/** A saved pair that is alike exactly at the given level (0.55 to 0.99) under the standard settings. */
const pair = (a, b, level) => {
  const d = Math.round(level * 100) - 90;
  return [a, b, ...CHECKS.map(c => Math.max(c.least, Math.min(100, c.need + d))), 100, 100, 0, 0];
};
module.exports = { pair };
