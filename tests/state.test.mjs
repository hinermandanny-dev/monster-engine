import test from 'node:test';
import assert from 'node:assert/strict';
import { hashState, hashSections, snapshot, restore } from '../src/sim/state.js';
import { Schema } from '../src/sim/ecs/schema.js';
import { World } from '../src/sim/ecs/world.js';
import { Sim } from '../src/sim/sim.js';
import { scene, run } from './scene.mjs';

const ran = (ticks, options) => { const s = scene(options); run(s.sim, ticks); return s; };

test('the same seed gives the same state hash at every tick, another seed another', () => {
  const a = scene(), b = scene({ capacity: 4, verify: true, start: 40 }), c = scene({ start: 40 }), d = scene({ start: 40, seed: 6 });
  for (let i = 0; i < 20; i++) {
    for (const s of [b, c, d]) run(s.sim, 1);
    assert.equal(hashState(b.sim), hashState(c.sim), `tick ${c.sim.tick}`);
    assert.notEqual(hashState(c.sim), hashState(d.sim));
  }
  assert.match(hashState(a.sim), /^[0-9a-f]{16}$/);
  assert.notEqual(hashState(a.sim).slice(0, 8), hashState(a.sim).slice(8), 'the two lanes are not the same');
});

test('every part of the state changes the hash, and only its own section', () => {
  const s = ran(30), { sim, world } = s;
  const before = hashState(sim), parts = hashSections(sim);
  // The fork the scene's system draws from is one the walk knows.
  assert.ok('random live/crowd' in parts, Object.keys(parts).join());
  const changes = (what, section, array, index, by = 1) => {
    const keep = array[index];
    array[index] += by;
    assert.notEqual(array[index], keep, what);
    assert.notEqual(hashState(sim), before, `${what} is not hashed`);
    const now = hashSections(sim);
    assert.deepEqual(Object.keys(now).filter((n) => now[n] !== parts[n]), [section], what);
    array[index] = keep;
    assert.equal(hashState(sim), before, `${what} was not put back`);
  };
  const full = s.movers.chunks.filter((c) => c.count > 0), last = full.at(-1);
  for (const component of [s.Pos, s.Kit]) {
    for (const field of component.fieldList) {
      for (const chunk of [full[0], last]) changes(field.name, `${component.name}.${field.name}`, chunk.cols[field.id], chunk.count - 1);
    }
  }
  changes('the tick', 'header', sim.state, 0);
  changes('a handle', 'archetypes', full[0].entities, 0);
  changes('a generation', 'entities', world.generation, 2);
  changes('the order of free slots', 'entities', world.freeRing, world.freeHead);
  changes('a stream', 'random live', sim.random.stream('live').state, 0);
  changes('a fork', 'random live/crowd', sim.random.restored('live/crowd').state, 3);
  changes('a resource', 'resource wind.force', s.wind.data.force, 1);
  changes('an odd-sized resource', 'resource wind.turns', s.wind.data.turns, 2);
  assert.ok(world.freeCount > 1 && full.length > 1, 'the scene is too small to prove this');
});

test('a component declared with hash: false is left out of the hash but kept in the snapshot', () => {
  const s = ran(5), before = hashState(s.sim);
  const chunk = s.movers.chunks.find((c) => c.cols[s.Gloss.fields.shine.id] && c.count);
  chunk.cols[s.Gloss.fields.shine.id][0] = 9;
  assert.equal(hashState(s.sim), before);
  const copy = scene();
  restore(copy.sim, snapshot(s.sim));
  const there = copy.movers.chunks.find((c) => c.entities[0] === chunk.entities[0] && c.count);
  assert.equal(there.cols[copy.Gloss.fields.shine.id][0], 9);
});

test('every NaN hashes as the same one, and -0 is not 0', () => {
  const s = ran(2), chunk = s.movers.chunks.find((c) => c.count);
  for (const [field, bits] of [[s.Pos.fields.x, [0x7ff80000, 0xfff80000, 0x7ff00001]], [s.Pos.fields.y, [0x7fc00000, 0xffc00000, 0x7f800001]]]) {
    const column = chunk.cols[field.id], words = new Uint32Array(column.buffer, column.byteOffset);
    const at = field.size === 8 ? 1 : 0;
    const hashes = bits.map((pattern) => {
      words[0] = 0;
      words[at] = pattern;
      assert.ok(Number.isNaN(column[0]));
      return hashState(s.sim);
    });
    assert.equal(new Set(hashes).size, 1, `${field.name}: ${hashes}`);
    column[0] = 0;
    const zero = hashState(s.sim);
    column[0] = -0;
    assert.notEqual(hashState(s.sim), zero);
  }
});

test('what no tick can see is not hashed', () => {
  const s = ran(30), { sim, world } = s, before = hashState(sim);
  const chunk = s.movers.chunks.filter((c) => c.count > 0 && c.count < 512)[0];
  for (const field of [...s.Pos.fieldList, ...s.Kit.fieldList]) chunk.cols[field.id][chunk.count] = 77;
  chunk.entities[chunk.count] = 77;
  chunk.prev[s.Pos.fields.x.id][0] += 1;
  world.generation[world.nextIndex] = 5;
  world.archetypeFor(Uint32Array.of(1 << s.Mark.id, 0, 0, 0));   // no rows
  sim.random.stream('unused');
  sim.random.stream('live').fork('never drawn from');
  sim.input.push(1);
  assert.equal(hashState(sim), before);
});

test('restoring a snapshot and going on is the same as never having stopped', () => {
  const straight = ran(40), taken = snapshot(straight.sim);
  const hashes = [];
  for (let i = 0; i < 40; i++) { run(straight.sim, 1); hashes.push(hashState(straight.sim)); }
  // Into a new simulation with a smaller table, and back into the one that has moved on and has more of everything.
  const fresh = scene({ capacity: 8, start: 0 });
  const further = ran(200, { start: 900 });
  further.sim.random.stream('live').fork('extra').u32();
  further.sim.input.push(2, 100);
  for (const [name, s] of [['fresh', fresh], ['used', further], ['same', straight]]) {
    restore(s.sim, taken);
    assert.equal(s.sim.tick, 40, name);
    assert.deepEqual(snapshot(s.sim), taken, name);
    for (let i = 0; i < 40; i++) {
      run(s.sim, 1);
      assert.equal(hashState(s.sim), hashes[i], `${name}, tick ${s.sim.tick}`);
    }
    assert.equal(s.movers.chunks.reduce((n, c) => n + c.count, 0), s.movers.count());
  }
});

test('after a restore nothing slides and nothing old is delivered', () => {
  const s = ran(10), taken = snapshot(s.sim), used = ran(25);
  assert.ok(used.sim.channels[0].outbox.count > 0);
  restore(used.sim, taken);
  assert.equal(used.sim.channels[0].outbox.count, 0);
  let seen = 0;
  for (const chunk of used.movers.chunks) {
    for (let i = 0; i < chunk.count; i++, seen++) assert.equal(chunk.prev[used.Pos.fields.x.id][i], chunk.cols[used.Pos.fields.x.id][i]);
  }
  assert.ok(seen > 500);
});

test('a snapshot that does not fit is refused, and a half restored simulation will not step', () => {
  const taken = snapshot(ran(3).sim);
  const other = () => {
    const schema = new Schema();
    schema.component('pos', { x: 'f64' });
    return new Sim(new World(schema), { seed: 5 }).build();
  };
  assert.throws(() => restore(other(), taken), /other components or resources/);
  assert.throws(() => restore(scene({ seed: 6 }).sim, taken), /another seed/);
  assert.throws(() => restore(scene().sim, Uint32Array.of(1, 2)), /not a state snapshot/);
  const cut = scene();
  assert.throws(() => restore(cut.sim, taken.slice(0, taken.length - 3)), /ends too soon/);
  assert.throws(() => cut.sim.step(), /an earlier tick failed/);
  const long = new Uint32Array(taken.length + 1);
  long.set(taken);
  assert.throws(() => restore(cut.sim, long), /past its end/);
  restore(cut.sim, taken);
  run(cut.sim, 1);
});

test('the state cannot be read from inside a tick or past waiting commands', () => {
  const s = scene();
  s.sim.commands.spawn(s.prefab);
  assert.throws(() => hashState(s.sim), /commands wait/);
  s.sim.commands.apply();
  s.world.beginTick();
  assert.throws(() => snapshot(s.sim), /while a tick runs/);
  s.world.endTick();
  hashState(s.sim);
});

test('hashing again reuses the buffer, and what an earlier, longer state left in it is not seen', () => {
  const { sim } = scene();
  const words = snapshot(sim), before = hashState(sim);
  // A hash allocates far less than the state is long.
  hashState(sim);
  const held = process.memoryUsage().arrayBuffers;
  for (let i = 0; i < 20; i++) hashState(sim);
  assert.ok(process.memoryUsage().arrayBuffers - held < 10 * 4 * words.length, 'every hash takes a new buffer');
  // A state that grows and shrinks again hashes as it did, whatever is left behind it.
  const extra = [];
  const prefab = sim.world.prefab([sim.world.schema.components[0]]);
  for (let i = 0; i < 2000; i++) extra.push(sim.world.spawn(prefab));
  assert.notEqual(hashState(sim), before);
  for (const eid of extra) sim.world.destroy(eid);
  const after = hashState(sim);
  const fresh = scene().sim;
  restore(fresh, snapshot(sim));
  assert.equal(hashState(fresh), after);
});

test('a restore keeps the count of retired slots', () => {
  const make = () => {
    const world = new World(new Schema());
    return { sim: new Sim(world).build(), world, prefab: world.prefab([]) };
  };
  const a = make();
  // One slot, used for every generation it has.
  for (let i = 0; i < 4095; i++) a.world.destroy(a.world.spawn(a.prefab));
  assert.equal(a.world.retired, 1);
  const b = make();
  restore(b.sim, snapshot(a.sim));
  assert.equal(b.world.retired, 1);
  assert.equal(hashState(b.sim), hashState(a.sim));
});

test('a snapshot says which version of the game wrote it, and an older one is migrated by that', () => {
  const make = (version) => {
    const world = new World(new Schema()), sim = new Sim(world, { version });
    const purse = sim.resource('purse', { coins: Float64Array.of(3) });
    return { sim: sim.build(), purse };
  };
  // The layout is the same; version 2 counts the coins in hundredths.
  const saved = snapshot(make(1).sim), next = make(2);
  assert.throws(() => restore(next.sim, saved), /another version of the game/);
  const seen = [];
  const migrate = (doc) => {
    seen.push(doc.version);
    if (doc.version < 2) doc.resources.purse.coins[0] *= 100;
  };
  restore(next.sim, saved, { migrate });
  assert.equal(next.purse.data.coins[0], 300);
  restore(next.sim, snapshot(next.sim), { migrate });
  assert.equal(next.purse.data.coins[0], 300);
  assert.deepEqual(seen, [1, 2]);
  restore(make(2).sim, snapshot(next.sim));
  assert.throws(() => make(-1), /whole number/);
});

// An older game and a newer one: a field added, one widened, a component renamed and one gone, a resource added.
function era(newer) {
  const schema = new Schema();
  const Pos = schema.component('pos', newer ? { x: 'f64', y: 'f64' } : { x: 'f64' }, { defaults: { y: 7 } });
  const Health = schema.component(newer ? 'health' : 'hp', { left: newer ? 'i32' : 'i16' });
  const Old = newer ? null : schema.component('old', { junk: 'u8' });
  const world = new World(schema), sim = new Sim(world, { seed: 5 });
  const bag = sim.list('bag', { item: 'u16' });
  const purse = newer ? sim.resource('purse', { coins: Uint32Array.of(30) }) : null;
  sim.build();
  return { sim, world, Pos, Health, Old, bag, purse };
}

test('a snapshot of an older layout is loaded by name, with defaults and a migration', () => {
  const old = era(false);
  const a = old.world.spawn(old.world.prefab([old.Pos, old.Health], [[old.Pos.fields.x, 3], [old.Health.fields.left, 40]]));
  const b = old.world.spawn(old.world.prefab([old.Pos, old.Health, old.Old], [[old.Health.fields.left, 9]]));
  for (const item of [4, 5, 6]) { const n = old.bag.push(); old.bag.data.item[n] = item; }
  const saved = snapshot(old.sim);
  const next = era(true), before = hashState(next.sim);
  assert.throws(() => restore(next.sim, saved), /other components or resources/);
  // Nothing is dropped unless the migration says so.
  assert.throws(() => restore(next.sim, saved, { migrate: () => {} }), /holds component (hp|old), which this simulation lacks/);
  assert.equal(hashState(next.sim), before);
  restore(next.sim, saved, {
    migrate(doc) {
      for (const at of doc.archetypes) {
        at.components = at.components.filter((c) => c !== 'old').map((c) => (c === 'hp' ? 'health' : c));
        at.columns.health = at.columns.hp;
      }
    },
  });
  const { world, Pos, Health } = next;
  assert.deepEqual([a, b].map((e) => [world.get(e, Pos.fields.x), world.get(e, Pos.fields.y), world.get(e, Health.fields.left)]), [[3, 7, 40], [0, 7, 9]]);
  // The two archetypes differed only in what is gone.
  assert.equal(world.ordered.filter((x) => x.count > 0).length, 1);
  assert.equal(next.purse.data.coins[0], 30);
  assert.deepEqual([...next.bag.data.item.subarray(0, next.bag.data.count[0])], [4, 5, 6]);
  const again = era(true);
  restore(again.sim, snapshot(next.sim));
  assert.equal(hashState(again.sim), hashState(next.sim));
});

test('a list grows and is saved as far as it is filled, static content not at all', () => {
  const make = (height) => {
    const sim = new Sim(new World(new Schema()), { verify: true });
    const list = sim.list('trail', { at: 'f64' }, { capacity: 1 });
    const land = sim.resource('land', { height: new Float32Array(1000).fill(height) }, { fixed: true });
    sim.system({ name: 'walk', phase: 'move', reads: [land], writes: [list], run(ctx) {
      const n = list.push();
      ctx.resourceMut(list).at[n] = ctx.tick + ctx.resource(land).height[0];
    } });
    return { sim: sim.build(), list, land };
  };
  const s = make(2), empty = snapshot(s.sim);
  for (let i = 0; i < 40; i++) s.sim.step();
  assert.ok(s.list.grown > 0 && s.list.data.count[0] === 40);
  const taken = snapshot(s.sim);
  assert.ok(taken.length < 200, `the static land is in the snapshot: ${taken.length} words`);
  assert.ok(taken.length - empty.length === 80);
  const back = make(2);
  restore(back.sim, taken);
  assert.equal(hashState(back.sim), hashState(s.sim));
  assert.equal(back.list.data.at[39], 41);
  const other = new Sim(new World(new Schema()));
  const rock = other.resource('rock', { a: new Uint8Array(1) }, { fixed: true });
  assert.throws(() => other.system({ name: 'dig', phase: 'move', writes: [rock], run() {} }), /rock is static/);
});

test('a restore after a system threw does not leave that system\'s declarations on the command buffer', () => {
  const s = ran(3), taken = snapshot(s.sim);
  const bad = { structural: false, name: 'bad', mayWrite: () => false, refuse() { throw new Error('system bad may not'); } };
  s.sim.commands.access = bad;   // as a tick that failed inside a system leaves it
  restore(s.sim, taken);
  assert.equal(s.sim.commands.access, null);
  s.sim.commands.spawn(s.prefab);
  s.sim.commands.apply();
});
