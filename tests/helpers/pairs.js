'use strict';
/** A saved pair on which every check lands exactly at the given level (0.55 to 0.99). */
const pair = (a, b, level) => {
  const d = Math.round(level * 100) - 90, at = need => Math.max(0, Math.min(100, need + d));
  return [a, b, at(90), at(85), at(50), at(95), 100, 100, 0, 0];
};
module.exports = { pair };
