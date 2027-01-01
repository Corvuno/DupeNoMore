'use strict';
/**
 * What a scan saved must survive an update of the app. A scan of hours once began again because a
 * file here had changed in a way that made no difference to the outcome.
 *
 * Does this test fail? Then a file that comparing or finding clips depends on has changed.
 *   The outcome is the same as before: only put the new code below.
 *   The outcome is different: also give MADE_BY in src/core/matcher.js another value, `comparing`
 *   or `clips`, whichever is about it. Unfinished scans then do that part again.
 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const codeOf = names => {
  const hash = crypto.createHash('md5');
  for (const n of names) hash.update(fs.readFileSync(path.join(__dirname, '../../src/core', n + '.js'), 'utf8').replace(/\r\n/g, '\n'));
  return hash.digest('hex');
};

test.each([
  ['comparing', ['fingerprint', 'candidates', 'similarity', 'pairs', 'matcher', 'matchWorker'], '4304e306816fe89a4c0452b8de87176e'],
  ['clips', ['clips', 'ffmpeg'], '49789055411d6b554887868b6039dde8'],
])('the code behind %s is the code its saved steps were made for', (part, names, code) => {
  expect(codeOf(names)).toBe(code);
});
