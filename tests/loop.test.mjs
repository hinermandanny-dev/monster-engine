import test from 'node:test';
import assert from 'node:assert/strict';
import { Clock } from '../src/core/time.js';
import { createLoop } from '../src/platform/loop.js';

// A screen the test turns by hand.
function setup(tick = () => {}) {
  const host = {
    waiting: new Map(), next: 1, visibility: () => {},
    request(fn) { this.waiting.set(this.next, fn); return this.next++; },
    cancel(handle) { this.waiting.delete(handle); },
    onVisibility(fn) { this.visibility = fn; },
  };
  const clock = new Clock(), frames = [];
  let ticks = 0;
  const loop = createLoop({ clock, host, tick: () => { ticks += 1; tick(loop); }, frame: (alpha, steps) => frames.push([alpha[0], steps]) });
  const show = (ms) => {
    const due = [...host.waiting.values()];
    host.waiting.clear();
    for (const fn of due) fn(ms);
  };
  return { host, clock, loop, frames, show, ticks: () => ticks };
}

test('each frame runs the ticks that are due and draws at the alpha of the clock', () => {
  const s = setup();
  s.loop.start();
  s.loop.start();
  assert.equal(s.host.waiting.size, 1, 'starting twice asks once');
  s.show(1000);
  s.show(1025);
  s.show(1050);
  assert.deepEqual(s.frames.map(([, steps]) => steps), [0, 1, 2]);
  assert.ok(Math.abs(s.frames[1][0] - 0.5) < 1e-9 && s.frames[2][0] < 1e-9, JSON.stringify(s.frames));
  assert.equal(s.ticks(), 3);
});

test('a stopped loop asks for no more frames, even when stopped inside a tick', () => {
  const s = setup((loop) => loop.stop());
  s.loop.start();
  s.show(1000);
  s.show(1100);
  assert.equal(s.ticks(), 1, 'the other ticks of that frame are not run');
  assert.equal(s.frames.length, 1, 'and it is not drawn');
  assert.equal(s.host.waiting.size, 0);
  assert.equal(s.loop.running, false);
  const t = setup();
  t.loop.start();
  t.loop.stop();
  assert.equal(t.host.waiting.size, 0, 'the pending frame is cancelled');
});

test('a tick that throws ends the loop', () => {
  const s = setup(() => { throw new Error('boom'); });
  s.loop.start();
  s.show(1000);
  assert.throws(() => s.show(1020), /boom/);
  assert.equal(s.host.waiting.size, 0);
});

test('time spent hidden is not caught up', () => {
  const s = setup();
  s.loop.start();
  s.show(1000);
  s.show(1020);
  s.host.visibility();
  s.show(9000);
  assert.equal(s.ticks(), 1);
  assert.equal(s.clock.dropped, 0);
});

test('a clock that moves in whole milliseconds is recognised as coarse', () => {
  const coarse = (step) => {
    const s = setup(), seen = [];
    s.clock.setCoarse = (value) => seen.push(value);
    s.loop.start();
    for (let i = 0; i <= 60; i++) s.show(step(i));
    return seen;
  };
  assert.deepEqual(coarse((i) => i * 17), [true, true]);
  assert.deepEqual(coarse((i) => i * 16.7), [false, false]);
});
