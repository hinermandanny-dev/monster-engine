import test from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '../src/sim/ecs/schema.js';
import { World } from '../src/sim/ecs/world.js';
import { drawnInto, drawnQuatInto } from '../src/sim/ecs/interpolate.js';
import { Sim } from '../src/sim/sim.js';

function make(options = { verify: true }) {
  const schema = new Schema();
  const Pos = schema.component('pos', { x: 'f64', y: 'f32' }, { interpolate: true });
  const Vel = schema.component('vel', { v: 'f64' });
  const world = new World(schema);
  const sim = new Sim(world, options);
  const moving = world.query({ all: [Pos] });
  const prefab = world.prefab([Pos, Vel], [[Vel.fields.v, 2]]);
  return { sim, world, schema, Pos, Vel, x: Pos.fields.x, moving, prefab };
}
// Calls fn(chunk, row) for every moving entity.
const each = (query, fn) => { for (const chunk of query.chunks) for (let i = 0; i < chunk.count; i++) fn(chunk, i); };

test('a tick runs the systems in order, applies commands after each and advances the tick', () => {
  const { sim, world, Pos, Vel, x, moving, prefab } = make();
  const seen = [];
  let made = 0;
  sim.system({
    name: 'spawner', phase: 'act', structural: true,
    run(ctx) {
      if (ctx.tick === 0) {
        made = ctx.commands.spawn(prefab);
        assert.equal(world.alive(made), false, 'not before the system has returned');
      }
    },
  });
  sim.system({
    name: 'move', phase: 'move', reads: [Vel], writes: [Pos],
    run(ctx) {
      seen.push([ctx.tick, moving.count(), ctx.dt]);
      each(moving, (chunk, i) => { ctx.write(chunk, x)[i] += ctx.read(chunk, Vel.fields.v)[i]; });
    },
  });
  sim.build();
  sim.step();
  sim.step();
  sim.step();
  assert.deepEqual(seen, [[0, 1, 1 / 60], [1, 1, 1 / 60], [2, 1, 1 / 60]]);
  assert.equal(sim.tick, 3);
  assert.equal(world.get(made, x), 6);
  assert.equal(world.getPrevious(made, x), 4);
  assert.equal(world.inTick, false);
});

test('drawing is between the last two ticks, and spawn and teleport do not slide', () => {
  const { sim, world, Pos, x, moving, prefab } = make();
  let born = 0;
  sim.system({
    name: 'jump', phase: 'move', structural: true, writes: [Pos],
    run(ctx) {
      each(moving, (chunk, i) => {
        ctx.write(chunk, x)[i] += 10;
        if (ctx.tick === 2) ctx.commands.teleport(chunk.entities[i]);
      });
      if (ctx.tick === 1) { born = ctx.commands.spawn(prefab); ctx.commands.set(born, x, 100); }
    },
  });
  sim.build();
  const first = world.spawn(prefab), alpha = Float64Array.of(0.25), out = new Float64Array(1);
  const drawn = (eid) => {
    let value;
    each(moving, (chunk, i) => { if (chunk.entities[i] === eid) { drawnInto(out, 0, chunk, x, i, alpha, 0); value = out[0]; } });
    return value;
  };
  sim.step();
  assert.equal(drawn(first), 2.5, 'a quarter of the way from 0 to 10');
  sim.step();
  assert.equal(drawn(first), 12.5);
  assert.equal(drawn(born), 100, 'a spawned entity is where it is');
  sim.step();
  assert.equal(drawn(first), 30, 'a teleported entity is where it is');
  assert.equal(drawn(born), 110);
});

test('a rotation is drawn the shorter way round', () => {
  const schema = new Schema();
  const Rot = schema.component('rot', { x: 'f64', y: 'f64', z: 'f64', w: 'f64' }, { interpolate: true });
  const world = new World(schema), query = world.query({ all: [Rot] });
  const eid = world.spawn(world.prefab([Rot], [[Rot.fields.w, 1]]));
  // The same rotation as a half-radian turn about y, written with the opposite sign.
  world.beginTick();
  world.applySet(eid, Rot.fields.y, [-Math.sin(0.25)], 0);
  world.applySet(eid, Rot.fields.w, [-Math.cos(0.25)], 0);
  const out = new Float64Array(4);
  drawnQuatInto(out, 0, query.chunks[0], Rot.fieldList, 0, [0.5], 0);
  assert.ok(Math.abs(out[1] - Math.sin(0.125)) < 1e-12 && Math.abs(out[3] - Math.cos(0.125)) < 1e-12, String(out));
});

test('a system can only reach what it declared', () => {
  const attempt = (spec, run) => {
    const m = make({ verify: false });
    const r = m.sim.resource('wind', { value: new Float64Array(1) });
    const c = m.sim.channel('hits', { n: 'i32' });
    const eid = m.world.spawn(m.prefab);
    m.sim.system({ name: 'sly', phase: 'move', ...spec(m), run: (ctx) => run(ctx, { ...m, r, c, eid, chunk: m.moving.chunks[0] }) });
    m.sim.build();
    m.sim.step();
  };
  const reads = (m) => ({ reads: [m.Pos] });
  const none = () => ({});
  assert.throws(() => attempt(none, (ctx, m) => ctx.read(m.chunk, m.x)), /system sly: reads pos without declaring it/);
  assert.throws(() => attempt(reads, (ctx, m) => ctx.write(m.chunk, m.x)), /writes pos without/);
  assert.throws(() => attempt(none, (ctx, m) => ctx.resource(m.r)), /reads wind without/);
  assert.throws(() => attempt(none, (ctx, m) => ctx.resourceMut(m.r)), /writes wind without/);
  assert.throws(() => attempt(none, (ctx, m) => ctx.events(m.c)), /reads hits without/);
  assert.throws(() => attempt(none, (ctx, m) => ctx.emitter(m.c)), /emits hits without/);
  assert.throws(() => attempt(reads, (ctx, m) => ctx.commands.set(m.eid, m.x, 1)), /set pos\.x needs pos in writes/);
  assert.throws(() => attempt(reads, (ctx, m) => ctx.commands.setAt(m.eid, m.x, [1], 0)), /set pos\.x needs pos in writes/);
  for (const [what, ask] of [
    ['spawn', (c, m) => c.spawn(m.prefab)], ['destroy', (c, m) => c.destroy(m.eid)], ['add', (c, m) => c.add(m.eid, m.Vel)],
    ['remove', (c, m) => c.remove(m.eid, m.Vel)], ['teleport', (c, m) => c.teleport(m.eid)],
  ]) assert.throws(() => attempt(reads, (ctx, m) => ask(ctx.commands, m)), new RegExp(`${what} needs structural: true`));
  assert.doesNotThrow(() => attempt((m) => ({ writes: [m.Pos] }), (ctx, m) => { ctx.read(m.chunk, m.x); ctx.write(m.chunk, m.x); ctx.commands.set(m.eid, m.x, 1); }));
});

test('verify mode names a change that was not declared', () => {
  const attempt = (run, verify = true) => {
    const m = make({ verify });
    const r = m.sim.resource('wind', { value: new Float64Array(2) });
    const c = m.sim.channel('hits', { n: 'i32' });
    m.world.spawn(m.prefab);
    // What a system must not do: keep a column from somewhere and write it later.
    const chunk = m.moving.chunks[0];
    m.sim.system({ name: 'emit', phase: 'think', writes: [c], run: (ctx) => { ctx.emitter(c).push(); } });
    m.sim.system({ name: 'sly', phase: 'move', reads: [m.Pos, r, c], run: (ctx) => run({ ctx, chunk, r: ctx.resource(r), c: ctx.events(c), m }) });
    m.sim.build();
    m.sim.step();
  };
  assert.throws(() => attempt(({ ctx, chunk, m }) => { ctx.read(chunk, m.x)[0] = 1; }), /system sly: changed pos\.x, which it did not declare/);
  assert.throws(() => attempt(({ ctx, chunk, m }) => { ctx.read(chunk, m.Pos.fields.y)[511] = 1; }), /changed pos\.y/);
  assert.throws(() => attempt(({ chunk, m }) => { chunk.prev[m.x.id][0] = 1; }), /last tick's value of pos\.x/);
  assert.throws(() => attempt(({ chunk }) => { chunk.entities[0] += 1; }), /entity handles/);
  assert.throws(() => attempt(({ r }) => { r.value[1] = 1; }), /changed resource wind\.value/);
  assert.throws(() => attempt(({ c }) => { c.data.n[0] = 7; }), /changed channel hits\.n/);
  assert.throws(() => attempt(({ c }) => { c.push(); }), /emitted on hits without declaring it/);
  assert.doesNotThrow(() => attempt(({ r }) => { r.value[1] = 1; }, false), 'without verify mode the declaration is trusted');
});

test('verify mode faults on NaN in anything written', () => {
  const attempt = (spec, run) => {
    const m = make();
    const r = m.sim.resource('wind', { value: new Float32Array(1), whole: new Int32Array(1) });
    const c = m.sim.channel('hits', { n: 'f64' });
    const eid = m.world.spawn(m.prefab);
    m.sim.system({ name: 'bad', phase: 'move', ...spec(m, r, c), run: (ctx) => run(ctx, { ...m, r, c, eid }) });
    m.sim.build();
    m.sim.step();
  };
  assert.throws(() => attempt((m) => ({ writes: [m.Pos] }), (ctx, m) => { ctx.write(m.moving.chunks[0], m.x)[0] = NaN; }), /system bad: left NaN in pos\.x of entity 1/);
  assert.throws(() => attempt((m) => ({ writes: [m.Pos] }), (ctx, m) => { ctx.commands.set(m.eid, m.x, NaN); }), /NaN in pos\.x/);
  assert.throws(() => attempt((m) => ({ structural: true }), (ctx, m) => { m.prefab.values[0] = NaN; ctx.commands.spawn(m.prefab); }), /NaN in vel\.v/);
  assert.throws(() => attempt((m, r) => ({ writes: [r] }), (ctx, m) => { ctx.resourceMut(m.r).value[0] = NaN; }), /NaN in wind\.value\[0\]/);
  assert.throws(() => attempt((m, r, c) => ({ writes: [c] }), (ctx, m) => { const h = ctx.emitter(m.c); const i = h.push(); h.data.n[i] = NaN; }), /NaN in hits\.n\[0\]/);
});

test('a dead handle is a fault in verify mode and counted without it', () => {
  const attempt = (verify) => {
    const m = make({ verify });
    const eid = m.world.spawn(m.prefab);
    m.world.destroy(eid);
    m.sim.system({ name: 'late', phase: 'move', writes: [m.Pos], run: (ctx) => ctx.commands.set(eid, m.x, 1) });
    m.sim.build();
    m.sim.step();
    return m.world.deadOps;
  };
  assert.throws(() => attempt(true), /on a dead entity/);
  assert.equal(attempt(false), 1);
});

test('a tick that failed cannot be run over', () => {
  const m = make();
  let calls = 0;
  m.sim.system({ name: 'boom', phase: 'move', run: () => { calls += 1; throw new Error('boom'); } });
  assert.throws(() => m.sim.step(), /build the simulation first/);
  m.sim.build();
  assert.throws(() => m.sim.step(), /boom/);
  assert.throws(() => m.sim.step(), /an earlier tick failed/);
  assert.equal(calls, 1);
});

test('each system has its own random stream, the same for the same seed', () => {
  const draws = (names, seed) => {
    const m = make({ seed });
    const got = {};
    for (const name of names) m.sim.system({ name, phase: 'move', run: (ctx) => { (got[name] ??= []).push(ctx.random.u32()); } });
    m.sim.build();
    m.sim.step();
    m.sim.step();
    return got;
  };
  const a = draws(['one', 'two'], 7);
  assert.notDeepEqual(a.one, a.two);
  assert.deepEqual(draws(['two'], 7).two, a.two);
  assert.notDeepEqual(draws(['two'], 8).two, a.two);
});
