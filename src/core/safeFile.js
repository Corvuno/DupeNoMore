'use strict';
/**
 * Writing a file so that a crash or a power cut leaves either the old one or the new one,
 * never half of one: it is written next to the old one, put on the disk for real, then swapped.
 */
const fs   = require('fs');
const path = require('path');

const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function writeSafely(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const next = file + '.new', fd = fs.openSync(next, 'w');
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  for (let left = 5; ; left--) {
    try { return fs.renameSync(next, file); }
    catch (e) {
      // On Windows a virus scanner can hold on to the old file for a moment
      if (!left || !/EPERM|EACCES|EBUSY/.test(e.code)) throw e;
      wait(20);
    }
  }
}

const writeJSON = (file, data, space) => writeSafely(file, JSON.stringify(data, null, space));

/** What a file holds. One that can't be read as JSON is put aside, so the next save doesn't end it. */
function readJSON(file, otherwise) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return otherwise; }
  try { return JSON.parse(text); }
  catch (e) {
    console.warn(`${path.basename(file)} is damaged and was put aside: ${e.message}`);
    try { fs.renameSync(file, file + '.damaged'); } catch {}
    return otherwise;
  }
}

module.exports = { writeSafely, writeJSON, readJSON };
