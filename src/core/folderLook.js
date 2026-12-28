'use strict';
/** What a folder holds, for the New scan page: how many files, how many an earlier scan read, and some pictures. */
const fs = require('fs');
const path = require('path');
const { collectFiles } = require('./collector');
const { isImageFile } = require('./fileTypes');
const hashCache = require('./hashCache');

const SHOWN = 14;

async function look(dir, recursive, filters) {
  if (!fs.existsSync(dir)) return { missing: true, count: 0, known: 0, pictures: [] };
  const files = await collectFiles([{ path: dir, recursive, active: true }], filters);
  let known = 0;
  for (let i = 0; i < files.length; i++) {
    if (hashCache.has(files[i].path, files[i].mtime, files[i].size)) known++;
    if (i % 500 === 499) await new Promise(setImmediate);        // scans and pages go on meanwhile
  }
  const all = files.filter(f => isImageFile(path.extname(f.path)));
  const pictures = all.filter((f, i) => i % Math.ceil(all.length / SHOWN) === 0).map(f => f.path);
  return { count: files.length, known, pictures };
}

module.exports = { look };
