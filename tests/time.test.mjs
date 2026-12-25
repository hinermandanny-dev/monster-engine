import test from 'node:test';
import assert from 'node:assert/strict';
import { Clock, TICK, MAX_SCALE } from '../src/core/time.js';

const F = new Float64Array(1);
const advance = (clock, seconds) => { F[0] = seconds; return clock.advance(F, 0); };
// A small repeatable noise in [-1, 1].
let seed = 7;
const noise = () => { seed = (seed * 48271) % 2147483647; return (seed / 2147483647) * 2 - 1; };
// Frame times as a platform measures them: differences of jittered, perhaps rounded, timestamps of a steady display.
function display(hz, { jitter = 0.0002, grain = 0 } = {}) {
  let frame = 0, last = 0;
  return () => {
    frame++;
    let now = frame / hz + noise() * jitter;
    if (grain) now = Math.floor(now / grain) * grain;
    const dt = now - last;
    last = now;
    return dt;
  };
}
function frames(clock, next, count) {
  const steps = [];
  let seconds = 0;
  for (let i = 0; i < count; i++) { const dt = next(); seconds += dt; steps.push(advance(clock, dt)); }
  return { steps, seconds };
}
const odd = (steps) => steps.filter((n) => n !== 1).length;

test('a jittery 60 Hz screen gets exactly one step a frame', () => {
  const clock = new Clock(), next = display(60, { jitter: 0.0002 });
  frames(clock, next, 40);
  assert.equal(clock.period, 1 / 60);
  assert.equal(odd(frames(clock, next, 5000).steps), 0);
  assert.equal(TICK, 1 / 60);
});

test('other screens are recognised and get their share of steps evenly', () => {
  for (const hz of [30, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 240, 360]) {
    const clock = new Clock(), next = display(hz, { jitter: 0.00005 });
    frames(clock, next, 60);
    assert.equal(clock.period, 1 / hz, `${hz} Hz`);
    const { steps } = frames(clock, next, hz * 10);
    const total = steps.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(total - 600) <= 1, `${hz} Hz gave ${total} steps in 10 s`);
    for (const n of steps) assert.ok(n === Math.floor(60 / hz) || n === Math.ceil(60 / hz), `${hz} Hz: ${n}`);
  }
  const clock = new Clock();
  frames(clock, display(47), 100);
  assert.equal(clock.period, 0, 'an odd rate is left alone');
});

test('a clock that moves in whole milliseconds is still recognised', () => {
  for (const hz of [60, 144, 240]) {
    const clock = new Clock(), next = display(hz, { jitter: 0, grain: 0.001 });
    clock.setCoarse(true);
    frames(clock, next, 90);
    assert.equal(clock.period, 1 / hz, `${hz} Hz`);
    const { steps } = frames(clock, next, hz * 10);
    for (const n of steps) assert.ok(n === Math.floor(60 / hz) || n === Math.ceil(60 / hz), `${hz} Hz: ${n}`);
  }
});

test('game time does not drift from real time in an hour', () => {
  for (const hz of [59.94, 60, 60.06, 143.86, 47]) {
    const clock = new Clock(), { steps, seconds } = frames(clock, display(hz), Math.round(hz * 3600));
    assert.ok(Math.abs(clock.tick - seconds * 60) <= 2, `${hz} Hz: ${clock.tick} ticks in ${seconds} s`);
    assert.equal(clock.tick, steps.reduce((a, b) => a + b, 0));
    assert.equal(clock.dropped, 0);
    // A screen that is not quite 60 Hz needs an odd frame now and then, and no more often than that.
    if (Math.abs(hz - 60) < 1) assert.ok(odd(steps) <= Math.abs(hz - 60) * 3600 + 10, `${hz} Hz: ${odd(steps)} odd frames`);
  }
});

test('a missed frame is caught up, a long stall is cut off and counted', () => {
  const clock = new Clock();
  frames(clock, () => 1 / 60, 60);
  assert.equal(advance(clock, 2 / 60), 2);
  assert.equal(clock.dropped, 0);
  assert.equal(advance(clock, 3), 5);
  assert.equal(clock.dropped, 180 - 5);
  assert.equal(advance(clock, 1 / 60), 1, 'and then it carries on');
  for (const bad of [0, -1, NaN]) assert.equal(advance(clock, bad), 0);
  assert.equal(advance(clock, 1 / 60), 1);
});

test('pause freezes the steps and alpha, and lets single ticks through', () => {
  const clock = new Clock(), out = new Float64Array(1);
  advance(clock, 0.025);
  clock.alphaInto(out, 0);
  assert.ok(Math.abs(out[0] - 0.5) < 1e-9);
  clock.step();   // not paused: ignored
  clock.setPaused(true);
  assert.equal(clock.paused, true);
  for (let i = 0; i < 10; i++) assert.equal(advance(clock, 1 / 60), 0);
  assert.equal(clock.alpha, out[0]);
  clock.step(); clock.step();
  assert.deepEqual([advance(clock, 1 / 60), advance(clock, 0), advance(clock, 1 / 60)], [1, 1, 0]);
  assert.equal(clock.tick, 3);
  assert.equal(advance(clock, 5), 0);
  assert.equal(clock.dropped, 0, 'time paused is not time dropped');
  clock.step();
  clock.setPaused(false);
  clock.setPaused(true);
  assert.equal(advance(clock, 1 / 60), 0, 'an unused step does not survive unpausing');
});

test('time scale changes the number of steps, from nothing to eight times', () => {
  const run = (scale, dt = 1 / 60) => { const c = new Clock(); c.setScale(scale); return frames(c, () => dt, 120).steps.reduce((a, b) => a + b, 0); };
  assert.equal(run(0), 0);
  assert.equal(run(0.5), 60);
  assert.equal(run(2), 240);
  assert.equal(run(MAX_SCALE, 1 / 30), 120 * 16);
  const clock = new Clock();
  clock.setScale(100);
  assert.equal(clock.scale, MAX_SCALE);
  clock.setScale(-1); clock.setScale(NaN);
  assert.equal(clock.scale, MAX_SCALE);
  assert.equal(advance(clock, 0.2), 40, 'the cap grows with the scale, up to 40');
  assert.equal(clock.dropped, 96 - 40);
});

test('reset forgets the screen and the part tick, not the ticks', () => {
  const clock = new Clock();
  frames(clock, () => 1 / 144, 100);
  const ticks = clock.tick;
  clock.reset();
  assert.deepEqual([clock.period, clock.alpha, clock.tick], [0, 0, ticks]);
  frames(clock, () => 1 / 75, 10);
  assert.equal(clock.period, 1 / 75);
});
