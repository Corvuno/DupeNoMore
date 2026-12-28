/** Which result Review opens when none is open, such as after opening the app while a scan runs. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const source = fs.readFileSync(path.join(__dirname, '../../ui/js/scans.js'), 'utf8');

function lastOf(list, { file, running } = {}) {
  const page = { kept: { get: (key, other) => key === 'dnm-where' && file ? { file } : other, set() {} }, WS: { on() {} }, SCAN: {}, addEventListener() {} };
  const { Scans, Scan } = vm.runInNewContext(source + '\n;({ Scans, Scan })', page);
  Scans.list = list; if (running) Scan.all.set(running.id, running);
  return Scans.last();
}
const running = found => ({ id: 'r', status: 'running', startedAt: 9, found });
const now = { id: 'r', file: null, scan: running(3) }, newest = { id: 'b', file: 'b.json' }, older = { id: 'a', file: 'a.json' };

test('the result that was open comes first', () => expect(lastOf([now, newest, older], { file: 'a.json', running: running(3) })).toBe(older));
test('else the newest saved one, also while a scan runs', () => expect(lastOf([now, newest, older], { file: 'gone.json', running: running(3) })).toBe(newest));
test('without a saved one, what the running scan has found, once there is something', () => {
  expect(lastOf([now], { running: running(3) })).toEqual({});
  expect(lastOf([now], { running: running(0) })).toBeNull();
});
test('nothing to open without scans', () => expect(lastOf([])).toBeNull());
