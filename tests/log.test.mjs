import test from 'node:test';
import assert from 'node:assert/strict';
import { createLog, formatEntry } from '../src/core/log.js';

const messages = (log, last) => log.entries(last).map((e) => e.message);

test('the ring keeps the newest entries in order and says how many it lost', () => {
  const log = createLog({ capacity: 4 });
  for (let i = 0; i < 10; i++) log.info('a', 'n', `m${i}`);
  assert.deepEqual(messages(log), ['m6', 'm7', 'm8', 'm9']);
  assert.deepEqual(messages(log, 2), ['m8', 'm9']);
  assert.equal(log.lost(), 6);
  assert.equal(createLog().lost(), 0);
});

test('a repeated message raises a count instead of filling the ring, even when two take turns', () => {
  let ms = 0;
  let at = 0;
  const log = createLog({ now: () => ms++, tick: () => at });
  for (let i = 0; i < 100; i++) { at = i; log.warn('sim', 'a', 'slow', { i }); log.warn('sim', 'b', 'late'); }
  const [a, b] = log.entries();
  assert.equal(log.entries().length, 2);
  assert.deepEqual([a.count, a.tick, a.data.i, b.count], [100, 99, 99, 100]);
  assert.match(formatEntry(a), /^#0 tick 99 198ms warn sim\/a: slow \{"i":99\} \(x100\)$/);
});

test('entries that differ in level, channel, code or message stay apart', () => {
  const log = createLog();
  log.info('a', 'c', 'm'); log.warn('a', 'c', 'm'); log.info('b', 'c', 'm'); log.info('a', 'd', 'm'); log.info('a', 'c', 'n');
  assert.equal(log.entries().length, 5);
});

test('only entries at the sink level or above are printed, once each', () => {
  const printed = [];
  const log = createLog({ sink: (e) => printed.push(e.level) });
  log.debug('a', 'c', 'd'); log.info('a', 'c', 'i'); log.warn('a', 'c', 'w'); log.warn('a', 'c', 'w'); log.error('a', 'c', 'e');
  assert.deepEqual(printed, ['warn', 'error']);
  assert.throws(() => log.write('loud', 'a', 'c', 'm'), /unknown log level/);
});

test('counters count by name and are limited', () => {
  const log = createLog({ maxCounters: 2 });
  const a = log.counter('dropped'), b = log.counter('stale');
  log.count(a); log.count(a); log.count(b);
  assert.equal(log.counter('dropped'), a);
  assert.deepEqual(log.counters(), { dropped: 2, stale: 1 });
  assert.throws(() => log.counter('third'), /more than 2/);
});

test('data that cannot be turned into text does not break a log line', () => {
  const data = {};
  data.self = data;
  assert.match(formatEntry(createLog().info('a', 'c', 'm', data)), /cannot be shown/);
});
