'use strict';
/**
 * Makes the file that updates an installed copy: node tools/make-update.js <where to>
 * Put it in that copy as update/DupeNoMore.update; launch.js there takes it in at the next start.
 */
const fs   = require('fs');
const path = require('path');
const zlib = require('zlib');
const { PARTS, readPackage } = require('../launch');

function makeUpdate(app, file) {
  const files = {};
  const add = name => {
    const full = path.join(app, name);
    if (fs.statSync(full).isDirectory()) return fs.readdirSync(full).forEach(f => add(name + '/' + f));
    let data = fs.readFileSync(full);
    if (name.endsWith('.bat')) data = Buffer.from(data.toString('utf8').replace(/\r?\n/g, '\r\n'));   // cmd loses its labels otherwise
    files[name] = data.toString('base64');
  };
  PARTS.filter(p => fs.existsSync(path.join(app, p))).forEach(add);
  const { version } = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ version, files })));
  return readPackage(file);
}

if (require.main === module) {
  const file = process.argv[2] || 'DupeNoMore.update';
  const { version, files } = makeUpdate(path.join(__dirname, '..'), file);
  console.log(`${file}: version ${version}, ${Object.keys(files).length} files`);
}

module.exports = { makeUpdate };
