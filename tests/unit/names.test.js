'use strict';
const Names = require('../../ui/js/names');

test.each(['20261201_224519', '2026-12-01 22.45.19', '20261201_224519 (1)', '2026-12-01'])('%s is a date and stays as it is', name => {
  expect(Names.isDate(name)).toBe(true);
  expect(Names.better(name, ['Sunset over the harbour', 'IMG-20261226-WA0027'])).toBeNull();
});
test('a name with words wins from a code or a copy', () => {
  expect(Names.better('3f2a9b8c7d6e5f4a3b2c', ['Sunset over the harbour', 'IMG_1234'])).toBe('Sunset over the harbour');
  expect(Names.better('sunset (1)', ['x', 'evening sunset'])).toBe('evening sunset');
});
test('nothing changes when no name says more', () => {
  expect(Names.better('Sunset over the harbour', ['IMG_1234', 'DSC00012'])).toBeNull();
  expect(Names.better('IMG_1234', ['DSC00012'])).toBeNull();
  expect(Names.better('IMG_1234', [])).toBeNull();
});
