import test from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '../src/sim/ecs/schema.js';
import { World } from '../src/sim/ecs/world.js';
import { Sim } from '../src/sim/sim.js';
import { PHASES } from '../src/sim/schedule.js';
import { place } from '../src/sim/ecs/context.js';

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

test('a structural system conflicts with every system of its phase', () => {
  const entities = /both use the set of entities/;
  assert.throws(() => built((m) => ({ a: { structural: true }, b: { reads: [m.Pos] } })), entities);
  assert.throws(() => built((m) => ({ a: { writes: [m.Vel] }, b: { structural: true } })), entities);
  assert.throws(() => built(() => ({ a: { structural: true }, b: { structural: true } })), entities);
  assert.throws(() => built((m) => ({ a: { structural: true }, b: { writes: [m.wind] } })), entities);
  assert.throws(() => built(() => ({ a: {}, b: { structural: true } })), entities);
  assert.doesNotThrow(() => built(() => ({ a: { structural: true }, b: { phase: 'late' } })));
});

// What a system can see of the entities without declaring a component: a query's counts and whether a handle is alive.
test('a system that only counts entities cannot depend on a destroying one by its name', () => {
  for (const name of ['a-census', 'z-census']) {
    const make = (order) => {
      const schema = new Schema(), Tag = schema.component('tag');
      const world = new World(schema), sim = new Sim(world, { verify: true }), at = place();
      const tagged = world.query({ all: [Tag] }), seen = sim.resource('seen', { count: new Uint32Array(2) });
      const target = world.spawn(world.prefab([Tag]));
      world.spawn(world.prefab([Tag]));
      sim.system({ name: 'kill', phase: 'late', structural: true, run: (ctx) => ctx.commands.destroy(target) });
      sim.system({
        name, phase: 'late', writes: [seen], ...order,
        run(ctx) {
          const data = ctx.resourceMut(seen).count;
          data[0] = 0;
          for (const chunk of tagged.chunks) data[0] += chunk.count;
          data[1] = ctx.locate(at, target) ? 1 : 0;
        },
      });
      return { sim, count: seen.data.count };
    };
    assert.throws(() => make({}).sim.build(), /both use the set of entities/);
    for (const [order, expected] of [[{ before: ['kill'] }, [2, 1]], [{ after: ['kill'] }, [1, 0]]]) {
      const s = make(order);
      s.sim.build().step();
      assert.deepEqual([...s.count], expected, name);
    }
  }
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

test('a system reaches another entity by its handle, within its declarations', () => {
  const schema = new Schema();
  const Pos = schema.component('pos', { x: 'f64' });
  const Aim = schema.component('aim', { who: 'eid', saw: 'f64' });
  const Tag = schema.component('tag');
  const build = (reads) => {
    const world = new World(schema), sim = new Sim(world, { verify: true }), at = place();
    const hunters = world.query({ all: [Aim] }), said = [];
    const prey = world.spawn(world.prefab([Pos, Tag], [[Pos.fields.x, 7]]));
    const hunter = world.spawn(world.prefab([Aim], [[Aim.fields.who, prey]]));
    sim.system({
      name: 'look', phase: 'think', reads, writes: [Aim],
      run(ctx) {
        const chunk = hunters.chunks[0], found = ctx.locate(at, ctx.read(chunk, Aim.fields.who)[0]);
        said.push(found && ctx.has(at.chunk, Pos) && ctx.has(at.chunk, Tag) && !ctx.has(at.chunk, Aim));
        if (found) ctx.write(chunk, Aim.fields.saw)[0] = ctx.read(at.chunk, Pos.fields.x)[at.row];
      },
    });
    return { sim: sim.build(), world, prey, hunter, said };
  };
  const s = build([Pos]);
  s.sim.step();
  assert.equal(s.world.get(s.hunter, Aim.fields.saw), 7);
  s.world.destroy(s.prey);
  s.sim.step();
  assert.deepEqual(s.said, [true, false]);
  assert.throws(() => build([]).sim.step(), /system look: reads pos without declaring it/);
});

test('the world cannot be asked by handle from inside a tick', () => {
  const schema = new Schema(), Pos = schema.component('pos', { x: 'f64' }), world = new World(schema);
  const eid = world.spawn(world.prefab([Pos]));
  for (const ask of [() => world.get(eid, Pos.fields.x), () => world.getPrevious(eid, Pos.fields.x), () => world.has(eid, Pos)]) {
    const sim = new Sim(world);
    sim.system({ name: 'peek', phase: 'think', run: ask });
    assert.throws(() => sim.build().step(), /inside a tick/);
    world.endTick();
  }
});
