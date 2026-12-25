import test from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '../src/sim/ecs/schema.js';
import { World } from '../src/sim/ecs/world.js';
import { Sim } from '../src/sim/sim.js';
import { PHASES } from '../src/sim/schedule.js';

function make() {
  const schema = new Schema();
  const Pos = schema.component('pos', { x: 'f64' });
  const Vel = schema.component('vel', { v: 'f64' });
  const sim = new Sim(new World(schema));
  const wind = sim.resource('wind', { value: new Float64Array(1) });
  const hits = sim.channel('hits', { damage: 'i32' });
  return { sim, Pos, Vel, wind, hits };
}
const run = () => {};
const built = (define) => {
  const m = make();
  for (const [name, spec] of Object.entries(define(m))) m.sim.system({ name, phase: 'move', run, ...spec });
  return m.sim.build().systemNames;
};

test('the order follows phases and dependencies, never registration', () => {
  const specs = (m) => ({
    zeta: { phase: 'input' }, alpha: { phase: 'late' }, two: { after: ['one'] }, one: {}, zero: { before: ['one'] },
    free: {}, after_all: { after: ['two', 'free', 'zeta'] },
  });
  const expected = ['zeta', 'free', 'zero', 'one', 'two', 'after_all', 'alpha'];
  assert.deepEqual(built(specs), expected);
  assert.deepEqual(built((m) => Object.fromEntries(Object.entries(specs(m)).reverse())), expected);
  assert.deepEqual(PHASES, ['input', 'think', 'act', 'move', 'resolve', 'late']);
});

test('a duplicate name, an unknown dependency or phase and a foreign thing are refused', () => {
  const { sim } = make();
  sim.system({ name: 'a', phase: 'move', run });
  sim.system({ name: 'a', phase: 'late', run });
  assert.throws(() => sim.build(), /system a: declared twice/);
  assert.throws(() => built(() => ({ a: { after: ['ghost'] } })), /depends on "ghost", which does not exist/);
  assert.throws(() => built(() => ({ a: { phase: 'draw' } })), /unknown phase "draw"/);
  const other = new Schema().component('alien', { q: 'f64' });
  assert.throws(() => built(() => ({ a: { writes: [other] } })), /writes alien, which is not part of this simulation/);
  assert.throws(() => make().sim.system({ name: 'a', phase: 'move' }), /has no run function/);
  const m = make();
  assert.throws(() => m.sim.resource('wind', {}), /resource wind: declared twice/);
  assert.throws(() => m.sim.channel('hits', {}), /channel hits: declared twice/);
  assert.throws(() => m.sim.build().system({ name: 'late', phase: 'late', run }), /already built/);
});

test('a cycle is printed', () => {
  assert.throws(() => built(() => ({ a: { after: ['c'] }, b: { after: ['a'] }, c: { after: ['b'] } })), /wait for each other: a -> b -> c -> a/);
});

test('a dependency against the order of the phases is refused', () => {
  assert.throws(() => built(() => ({ a: { phase: 'think', after: ['b'] }, b: { phase: 'late' } })), /b is in the later phase late and a in think/);
  assert.throws(() => built(() => ({ a: { phase: 'late', before: ['b'] }, b: { phase: 'think' } })), /a is in the later phase late/);
  assert.deepEqual(built(() => ({ a: { phase: 'late', after: ['b'] }, b: { phase: 'think' } })), ['b', 'a']);
});

test('conflicting systems of one phase must be ordered', () => {
  const conflict = /a and b both use (pos|wind|hits) in phase move/;
  assert.throws(() => built((m) => ({ a: { writes: [m.Pos] }, b: { writes: [m.Pos] } })), conflict);
  assert.throws(() => built((m) => ({ a: { writes: [m.Pos] }, b: { reads: [m.Pos] } })), conflict);
  assert.throws(() => built((m) => ({ a: { reads: [m.wind] }, b: { writes: [m.wind] } })), conflict);
  assert.throws(() => built((m) => ({ a: { writes: [m.hits] }, b: { writes: [m.hits] } })), conflict);
  assert.doesNotThrow(() => built((m) => ({ a: { reads: [m.Pos] }, b: { reads: [m.Pos] } })));
  assert.doesNotThrow(() => built((m) => ({ a: { writes: [m.Pos] }, b: { writes: [m.Vel] } })));
  assert.doesNotThrow(() => built((m) => ({ a: { writes: [m.Pos] }, b: { writes: [m.Pos], phase: 'late' } })));
  // Order through a third system counts.
  assert.doesNotThrow(() => built((m) => ({ a: { writes: [m.Pos], before: ['mid'] }, mid: {}, b: { writes: [m.Pos], after: ['mid'] } })));
});

test('a structural system conflicts with everything that touches entities', () => {
  const entities = /both use the set of entities/;
  assert.throws(() => built((m) => ({ a: { structural: true }, b: { reads: [m.Pos] } })), entities);
  assert.throws(() => built((m) => ({ a: { writes: [m.Vel] }, b: { structural: true } })), entities);
  assert.throws(() => built(() => ({ a: { structural: true }, b: { structural: true } })), entities);
  assert.doesNotThrow(() => built((m) => ({ a: { structural: true }, b: { writes: [m.wind] } })));
});

test('an event must be emitted before it is read', () => {
  const order = /reads hits before a has emitted it/;
  assert.throws(() => built((m) => ({ a: { writes: [m.hits], phase: 'late' }, b: { reads: [m.hits] } })), order);
  assert.throws(() => built((m) => ({ a: { writes: [m.hits], after: ['b'] }, b: { reads: [m.hits] } })), order);
  assert.throws(() => built((m) => ({ b: { reads: [m.hits] } })), /which nothing emits/);
  assert.throws(() => built((m) => ({ a: { reads: [m.hits], writes: [m.hits] } })), /cannot both emit and read hits/);
  assert.deepEqual(built((m) => ({ b: { reads: [m.hits] }, a: { writes: [m.hits], phase: 'think' } })), ['a', 'b']);
  assert.deepEqual(built((m) => ({ a: { reads: [m.hits], after: ['b'] }, b: { writes: [m.hits] } })), ['b', 'a']);
});
