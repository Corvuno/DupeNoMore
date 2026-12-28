'use strict';
const { TimeLeft } = require('../../src/core/timeLeft');

const MIN = 60000;
let now, time;
beforeEach(() => { now = 0; time = new TimeLeft(() => now); });
const video = size => ({ size, video: true });

test('what was already known does not count as speed', () => {
  // 100 of 200 videos were read at one a minute; thousands of known files went by in between
  for (let i = 0; i < 200; i++) time.add(i, video(30e6));
  for (let i = 0; i < 100; i++) { now += MIN; time.done(i); for (let k = 0; k < 400; k++) time.done('known ' + i + k); }
  const { left, rate } = time.look();
  expect(left / MIN).toBeCloseTo(100, 0);
  expect(rate * 60).toBeCloseTo(1, 1);
});

test('big files ahead count for their size', () => {
  for (let i = 0; i < 100; i++) time.add('small' + i, video(3e6));
  for (let i = 0; i < 10; i++) time.add('big' + i, video(993e6));
  for (let i = 0; i < 100; i++) { now += 1000; time.done('small' + i); }
  expect(time.look().left / 1000).toBeCloseTo(1000, -1);      // 10 GB at 10 MB a second
});

test('the speed is that of the last while', () => {
  for (let i = 0; i < 1000; i++) time.add(i, video(3e6));
  for (let i = 0; i < 500; i++) { now += 100; time.done(i); }
  for (let i = 500; i < 600; i++) { now += MIN; time.done(i); }
  expect(time.look().left / MIN).toBeCloseTo(400, -1);
});

test('says nothing before there is something to go by, and nothing is left at the end', () => {
  time.add('a', video(1e6)); time.add('b', video(1e6));
  expect(time.look().left).toBeNull();
  now = 5000; time.done('a');
  expect(time.look().left).toBeNull();
  time.drop('b');
  expect(time.look().left).toBe(0);
});
