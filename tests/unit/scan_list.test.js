/** What a click on a scan in the list opens. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const source = fs.readFileSync(path.join(__dirname, '../../ui/js/scans.js'), 'utf8');

function click(line, { open } = {}) {
  const went = [];
  const page = { kept: { get: (key, other) => other, set() {} }, WS: { on() {} }, SCAN: {}, addEventListener() {}, go: where => went.push(where), attempt: work => work() };
  const { Scans, Scan } = vm.runInNewContext(source + '\n;({ Scans, Scan })', page);
  Scans.open = file => went.push('open ' + file); Scan.look = () => went.push('so far');
  Scans.now = open ? line : null; Scans.view(line);
  return went;
}
const scan = (status, found) => ({ id: 'r', status, found });

test('a running scan gives its results so far', () => expect(click({ id: 'r', file: null, scan: scan('running', 3) })).toEqual(['so far']));
test('a running scan whose results are open stays on them', () => expect(click({ id: 'r', file: 'interim_r.json', scan: scan('running', 3) }, { open: true })).toEqual(['results']));
test('a running scan that found nothing yet gives the scan page', () => expect(click({ id: 'r', file: null, scan: scan('running', 0) })).toEqual(['run']));
test('a scan that broke off gives its results when there are any, else the scan page', () => {
  expect(click({ id: 'r', file: 'interim_r.json', scan: scan('interrupted', 3) })).toEqual(['open interim_r.json']);
  expect(click({ id: 'r', file: null, scan: scan('interrupted', 0) })).toEqual(['run']);
});
test('a finished scan gives its results', () => expect(click({ id: 'a.json', file: 'a.json' })).toEqual(['open a.json']));
