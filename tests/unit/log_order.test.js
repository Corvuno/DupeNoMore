/** The log on the scan page: every line, in the order it happened. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const source = fs.readFileSync(path.join(__dirname, '../../ui/js/pages.js'), 'utf8');
const logOf = vm.runInNewContext(source + '\n;logOf', { kept: { get: (key, other) => other } });

test('a counting line never stands above something that happened before it', () => {
  const messages = ['Going on where the scan was', 'Hashing: 42900/47607 (90%)', '[warn] a.psd is only matched as an exact copy', 'Hashing: 43000/47607 (90%)', 'Hashing: 45000/47607 (95%)'];
  const lines = logOf({ log: messages.map((message, i) => ({ ts: 1000 * i, message })) });
  expect(lines.map(l => l[1])).toEqual(['Going on where the scan was', 'Reading: 42900/47607 (90%)', 'a.psd is only matched as an exact copy', 'Reading: 43000/47607 (90%)', 'Reading: 45000/47607 (95%)']);
  expect(lines.map(l => l[2])).toEqual([false, false, true, false, false]);
});

test('a scan without a log gives no lines', () => expect(logOf({}).length).toBe(0));
