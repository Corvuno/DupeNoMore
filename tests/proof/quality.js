'use strict';
/** node quality.js <folder made by versions.py>: prints what is measured of every file, one per line. */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { measure, jpegStep } = require('../../src/core/quality');

(async () => {
  const dir = process.argv[2], list = fs.readFileSync(path.join(dir, 'truth.csv'), 'utf8').trim().split('\n').map(l => l.split(','));
  let spent = 0, pixels = 0;
  for (const [name, db] of list) {
    const buf = fs.readFileSync(path.join(dir, name));
    const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
    const start = performance.now(), m = measure(data, info.width, info.height);
    spent += performance.now() - start; pixels += info.width * info.height;
    console.log('Q ' + [name, db, info.width, info.height, buf.length, jpegStep(buf), m.box.join(' '), m.bands.join(' '), m.blocks, m.rough.join(' ')].join(','));
  }
  console.log(`${list.length} files, ${(spent / list.length).toFixed(1)} ms each, ${(pixels / list.length / 1e6).toFixed(1)} MP on average`);
})();
