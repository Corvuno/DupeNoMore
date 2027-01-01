'use strict';
const fs = require('fs');

/** Whether a file is no longer there. One that may not be looked at is still there. */
async function isGone(file) {
  try { await fs.promises.access(file); return false; }
  catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR'; }
}

module.exports = { isGone };
