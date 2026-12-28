'use strict';
const Earlier = require('../../ui/js/earlier');
const labels = list => Earlier.sets(list).map(x => x.label);

test('the scan started last is on top, also when it did not finish', () => {
  const list = [{ dirs: ['D:\\Art'], at: 3 }, { dirs: ['D:\\Downloads', 'D:\\Pictures'], at: 9, scan: { status: 'interrupted' } }, { dirs: ['D:\\Old'], at: 5 }];
  expect(labels(list)).toEqual(['Downloads, Pictures', 'Old', 'Art']);
});
test('the same folders scanned again are one line, dated by the latest scan', () => {
  const list = [{ dirs: ['D:\\Art'], at: 1 }, { dirs: ['d:/art/'], at: 7 }, { dirs: ['D:\\B', 'D:\\Art'], at: 2 }, { dirs: ['D:\\Art', 'D:\\B'], at: 4 }];
  expect(Earlier.sets(list).map(x => x.scan.at)).toEqual([7, 4]);
});
test('folders with the same name in different places can be told apart', () => {
  expect(labels([{ dirs: ['D:\\Art'], at: 2 }, { dirs: ['E:\\Art'], at: 1 }, { dirs: ['E:\\Other'], at: 0 }])).toEqual(['D:\\Art', 'E:\\Art', 'Other']);
});
test('scans without folders are left out and the list stays short', () => {
  expect(Earlier.sets([{ dirs: [], at: 99 }, ...Array.from({ length: 20 }, (_, i) => ({ dirs: ['D:\\' + i], at: i }))])).toHaveLength(12);
});
