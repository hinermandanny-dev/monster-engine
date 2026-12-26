import test from 'node:test';
import assert from 'node:assert/strict';
import { Schema, VIEWS } from '../src/sim/ecs/schema.js';
import { World, CHUNK_ROWS, INDEX_MASK, INDEX_BITS } from '../src/sim/ecs/world.js';
import { Commands } from '../src/sim/ecs/commands.js';
import { List } from '../src/sim/resource.js';
import { Rng } from '../src/core/rng.js';

function setup(options) {
  const schema = new Schema();
  const Pos = schema.component('pos', { x: 'f64', y: 'f32' }, { interpolate: true });
  const Vel = schema.component('vel', { v: 'f64' });
  const Tag = schema.component('tag');
  const Small = schema.component('small', { a: 'i16', b: 'u16', c: 'i8', d: 'u8', e: 'i32', f: 'u32', g: 'eid' });
  const world = new World(schema, options);
  return { schema, world, Pos, Vel, Tag, Small, x: Pos.fields.x };
}

// What the storage must behave like: a Map of plain objects.
function fuzz(operations, seed) {
  const { schema, world, Pos, Vel, Tag, Small } = setup({ capacity: 4 });
  const components = [Pos, Vel, Tag, Small];
  const rng = new Rng(seed, 'ecs-fuzz');
  const pick = (n) => rng.intBelow(n);
  const coerce = (field, v) => { const one = new VIEWS[field.code](1); one[0] = v; return one[0]; };
  const value = () => (pick(2) ? pick(2000000) - 1000000 : (pick(2000000) - 1000000) / 64 + 0.1);
  const queries = [
    { all: [Pos] }, { all: [Pos, Vel] }, { all: [Pos], none: [Tag] }, { any: [Vel, Small] }, { all: [Tag], any: [Pos, Vel], none: [Small] },
  ].map((spec) => ({ spec, q: world.query(spec) }));
  const prefabs = [[Pos], [Pos, Vel], [Vel, Tag], [Small], [], [Pos, Vel, Small, Tag]].map((set, n) => {
    const values = set.flatMap((c) => c.fieldList).map((field, i) => [field, coerce(field, n * 10 + i + 1)]);
    return { set, values, prefab: world.prefab(set, values) };
  });
  const commands = new Commands(world, { capacity: 8 });
  const model = new Map(), ids = [], issued = new Set(), destroyed = [];
  let dead = 0, done = 0, biggest = 0;
  const snapModel = (entity, component) => {
    for (const c of component ? [component] : components) {
      if (!c.interpolate || !entity.has.has(c)) continue;
      for (const f of c.fieldList) entity.previous.set(f, entity.values.get(f));
    }
  };
  const forget = (eid) => {
    model.delete(eid);
    ids.splice(ids.indexOf(eid), 1);
    destroyed.push(eid);
  };

  const check = () => {
    assert.equal(world.live, model.size);
    assert.equal(world.deadOps, dead);
    for (const [eid, entity] of model) {
      assert.ok(world.alive(eid));
      for (const c of components) {
        assert.equal(world.has(eid, c), entity.has.has(c));
        if (!entity.has.has(c)) continue;
        for (const f of c.fieldList) {
          assert.equal(world.get(eid, f), entity.values.get(f), `${c.name}.${f.name} after ${done} operations`);
          if (c.interpolate) assert.equal(world.getPrevious(eid, f), entity.previous.get(f), `previous ${f.name} after ${done} operations`);
        }
      }
    }
    for (const eid of destroyed.slice(-500)) assert.equal(world.alive(eid), false);
    for (const { spec, q } of queries) {
      const expected = [...model].filter(([, e]) => (spec.all ?? []).every((c) => e.has.has(c)) &&
        (!spec.any || spec.any.some((c) => e.has.has(c))) && !(spec.none ?? []).some((c) => e.has.has(c))).map(([eid]) => eid);
      const found = [];
      for (const chunk of q.chunks) for (let i = 0; i < chunk.count; i++) found.push(chunk.entities[i]);
      assert.equal(q.count(), expected.length);
      assert.deepEqual(found.sort((a, b) => a - b), expected.sort((a, b) => a - b));
    }
    for (const a of world.archetypes) {
      a.chunks.forEach((chunk, n) => assert.equal(chunk.count, Math.max(0, Math.min(CHUNK_ROWS, a.count - n * CHUNK_ROWS)), 'rows are dense'));
      biggest = Math.max(biggest, a.count);
    }
  };

  // One random operation, told to the world (directly or as a command) and to the model.
  const operate = (buffered) => {
    const roll = pick(100);
    if (roll < 30 || ids.length === 0) {
      const { set, values, prefab } = prefabs[pick(10) < 6 ? 1 : pick(prefabs.length)];
      const eid = buffered ? commands.spawn(prefab) : world.spawn(prefab);
      assert.ok(!issued.has(eid), 'a handle is never issued twice');
      issued.add(eid);
      const entity = { has: new Set(set), values: new Map(values), previous: new Map(values) };
      model.set(eid, entity);
      ids.push(eid);
      return buffered ? [eid, null] : null;
    }
    const stale = destroyed.length > 0 && pick(25) === 0;
    const eid = stale ? destroyed[pick(destroyed.length)] : ids[pick(ids.length)];
    const entity = stale ? null : model.get(eid);
    const to = buffered ? commands : world;
    const component = components[pick(components.length)];
    if (roll < 45) {
      to.destroy(eid);
      if (entity) forget(eid);
    } else if (roll < 58) {
      to.add(eid, component);
      if (!entity) dead += 1;
      else if (!entity.has.has(component)) {
        entity.has.add(component);
        for (const f of component.fieldList) { entity.values.set(f, 0); entity.previous.set(f, 0); }
        return [eid, component];
      } else return [eid, component];
    } else if (roll < 68) {
      to.remove(eid, component);
      if (!entity) dead += 1;
      else entity.has.delete(component);
    } else if (roll < 95 || !buffered) {
      const fields = entity ? [...entity.has].flatMap((c) => c.fieldList) : [schema.fields[0]];
      if (!fields.length) return null;
      const field = fields[pick(fields.length)];
      const v = field.type === 'eid' ? ids[pick(ids.length)] : value();
      to.set(eid, field, v);
      if (!entity) dead += 1;
      else {
        entity.values.set(field, coerce(field, v));
        if (!buffered) snapModel(entity, field.component);
      }
    } else {
      commands.teleport(eid);
      if (!entity) dead += 1;
      else return [eid, null];
    }
    return null;
  };

  let nextCheck = 0;
  while (done < operations) {
    const buffered = pick(3) !== 0;
    const batch = 1 + pick(200);
    const snaps = [];
    if (buffered) {
      world.beginTick();
      for (const entity of model.values()) snapModel(entity);
    }
    for (let i = 0; i < batch; i++, done++) {
      const snap = operate(buffered);
      if (snap) snaps.push(snap);
    }
    if (buffered) {
      commands.apply();
      world.endTick();
      for (const [eid, component] of snaps) if (model.has(eid)) snapModel(model.get(eid), component);
    }
    if (done >= nextCheck) { check(); nextCheck = done + 2000; }
  }
  check();
  return { biggest, grown: world.grown, commandsGrown: commands.grown, live: model.size };
}

test('entity storage agrees with a plain reference model over 100000 random operations', () => {
  const seen = fuzz(100000, 11);
  assert.ok(seen.biggest > 2 * CHUNK_ROWS, `the run must cross chunk boundaries, largest archetype ${seen.biggest}`);
  assert.ok(seen.grown > 3 && seen.commandsGrown > 0, 'the run must grow the entity table and the command buffer');
});

test('a stale handle stays dead after its slot is reused', () => {
  const { world, Pos, x } = setup();
  const prefab = world.prefab([Pos], [[x, 5]]);
  const a = world.spawn(prefab), b = world.spawn(prefab);
  world.destroy(a);
  world.destroy(b);
  const c = world.spawn(prefab), d = world.spawn(prefab);
  assert.deepEqual([c & INDEX_MASK, d & INDEX_MASK], [a & INDEX_MASK, b & INDEX_MASK], 'freed slots come back first freed first');
  assert.notEqual(c, a);
  assert.equal(c >>> INDEX_BITS, (a >>> INDEX_BITS) + 1);
  assert.equal(world.alive(a), false);
  assert.equal(world.get(a, x), undefined);
  world.destroy(a);
  assert.equal(world.alive(c), true);
  assert.equal(world.alive(0), false);
});

test('commands change nothing until they are applied, so iteration is safe', () => {
  const { world, Pos, Tag, x } = setup();
  const prefab = world.prefab([Pos]);
  const made = Array.from({ length: 700 }, (_, i) => { const e = world.spawn(prefab); world.set(e, x, i); return e; });
  const query = world.query({ all: [Pos] });
  const commands = new Commands(world, { capacity: 4 });
  const visited = [], children = [];
  world.beginTick();
  for (let c = 0; c < query.chunks.length; c++) {
    const chunk = query.chunks[c];
    for (let i = 0; i < chunk.count; i++) {
      const eid = chunk.entities[i], n = chunk.cols[x.id][i];
      visited.push(n);
      if (n % 2 === 0) commands.destroy(eid);
      else commands.add(eid, Tag);
      const child = commands.spawn(prefab);
      commands.set(child, x, 1000 + n);
      assert.equal(world.alive(child), false);
      children.push(child);
    }
  }
  assert.deepEqual(visited, made.map((_, i) => i));
  assert.equal(query.count(), 700, 'nothing moved under the loop');
  commands.destroy(made[0]);   // twice is harmless
  commands.apply();
  world.endTick();
  assert.equal(world.deadOps, 0);
  assert.equal(query.count(), 350 + 700);
  made.forEach((e, i) => assert.equal(world.alive(e) && world.has(e, Tag), i % 2 === 1));
  children.forEach((e, i) => assert.equal(world.get(e, x), 1000 + i));
  assert.ok(commands.grown > 0);
  assert.equal(commands.length, 0);
});

test('a tick refuses direct structural changes', () => {
  const { world, Pos, Tag, x } = setup();
  const prefab = world.prefab([Pos]);
  const e = world.spawn(prefab);
  world.beginTick();
  for (const [what, change] of Object.entries({
    spawn: () => world.spawn(prefab), destroy: () => world.destroy(e), add: () => world.add(e, Tag), remove: () => world.remove(e, Pos),
    set: () => world.set(e, x, 1), query: () => world.query({ all: [Pos] }), prefab: () => world.prefab([Tag]),
  })) assert.throws(change, /inside a tick: use commands/, what);
  world.endTick();
  world.add(e, Tag);
  assert.ok(world.has(e, Tag));
});

test('chunk boundaries at 511, 512 and 513 keep rows dense', () => {
  const { world, Pos, x } = setup();
  const prefab = world.prefab([Pos]);
  const query = world.query({ all: [Pos] });
  const made = [];
  const spawnUpTo = (n) => { while (made.length < n) { const e = world.spawn(prefab); world.set(e, x, e); made.push(e); } };
  const counts = () => query.chunks.map((c) => c.count);
  const intact = () => made.forEach((e) => assert.equal(world.get(e, x), e));
  spawnUpTo(511);
  assert.deepEqual(counts(), [511]);
  spawnUpTo(512);
  assert.deepEqual(counts(), [512]);
  const held = query.chunks[0].cols[x.id];
  spawnUpTo(513);
  assert.deepEqual(counts(), [512, 1]);
  world.destroy(made.shift());
  assert.deepEqual(counts(), [512, 0]);
  assert.equal(held[0], made.at(-1), 'the last row filled the hole, in the column that was held');
  intact();
  world.destroy(made.pop());   // the row just moved
  assert.deepEqual(counts(), [511, 0]);
  intact();
  const chunks = [...query.chunks];
  spawnUpTo(1024);
  assert.deepEqual(counts(), [512, 512]);
  assert.ok(query.chunks[1] === chunks[1], 'the emptied chunk is used again');
  intact();
});

test('a worn slot is retired and never reused', () => {
  const { world, Pos } = setup({ capacity: 1, maxEntities: 1 });
  const prefab = world.prefab([Pos]);
  const old = [];
  for (let i = 0; i < 4095; i++) {
    const e = world.spawn(prefab);
    assert.equal(e & INDEX_MASK, 1);
    old.push(e);
    world.destroy(e);
  }
  assert.equal(world.retired, 1);
  const next = world.spawn(prefab);
  assert.equal(next & INDEX_MASK, 2);
  assert.equal(old.some((e) => world.alive(e)), false);
  assert.equal(new Set(old).size, 4095);
});

test('the entity limit is a fault that names the spawner', () => {
  const { world, Pos } = setup({ capacity: 2, maxEntities: 3 });
  const prefab = world.prefab([Pos]);
  const commands = new Commands(world);
  commands.owner = 'breeder';
  world.spawn(prefab);
  commands.spawn(prefab);
  commands.spawn(prefab);   // reserved entities count
  assert.throws(() => commands.spawn(prefab), /more than 3 entities: spawned by breeder/);
  commands.apply();
  assert.equal(world.live, 3);
});

test('acting on a dead handle is counted, and a fault when strict', () => {
  for (const strict of [false, true]) {
    const { world, Pos, Tag, x } = setup({ strict });
    const e = world.spawn(world.prefab([Pos]));
    world.destroy(e);
    const commands = new Commands(world);
    const uses = [
      (to) => to.set(e, x, 1), (to) => to.add(e, Tag), (to) => to.remove(e, Pos),
      () => { commands.teleport(e); commands.apply(); }, () => world.get(e, x),
    ];
    for (const use of uses) {
      const act = () => { use(commands); commands.apply(); };
      if (strict) assert.throws(act, /on a dead entity \(index 1, generation 0\)/);
      else act();
      commands.length = 0;
    }
    assert.equal(world.deadOps, uses.length);
    world.destroy(e);
    assert.equal(world.deadOps, uses.length, 'destroying again is not counted');
  }
});

test('a spawn, an add and a teleport are drawn in place, a set is interpolated', () => {
  const { schema, world, Pos, x } = setup();
  const prefab = world.prefab([Pos], [[x, 1]]);
  const bare = world.prefab([]);
  const walker = world.spawn(prefab), jumper = world.spawn(prefab), grower = world.spawn(bare);
  assert.equal(world.getPrevious(walker, x), 1);
  const commands = new Commands(world);
  world.beginTick();
  commands.set(walker, x, 2);
  commands.teleport(jumper);
  commands.set(jumper, x, 50);
  commands.add(grower, Pos);
  commands.set(grower, x, 7);
  const born = commands.spawn(prefab);
  commands.set(born, x, 9);
  commands.add(walker, schema.components[2]);   // a tag must not stop the walker being interpolated
  commands.apply();
  world.endTick();
  const pair = (e) => [world.getPrevious(e, x), world.get(e, x)];
  assert.deepEqual(pair(walker), [1, 2]);
  assert.deepEqual(pair(jumper), [50, 50]);
  assert.deepEqual(pair(grower), [7, 7]);
  assert.deepEqual(pair(born), [9, 9]);
  world.beginTick();
  world.endTick();
  assert.deepEqual(pair(walker), [2, 2], 'a tick starts by remembering where things are');
});

test('queries visit chunks in an order that does not depend on history', () => {
  const walk = (order, early) => {
    const { world, Pos, Vel, Tag, Small } = setup();
    const query = early ? world.query({ all: [Pos] }) : null;
    const sets = [[Pos], [Pos, Vel], [Pos, Tag], [Pos, Vel, Small]];
    for (const n of order) {
      const prefab = world.prefab(sets[n]);
      for (let i = 0; i < 513 + n; i++) world.spawn(prefab);
    }
    const signatures = world.ordered.map((a) => a.signature[0]);
    assert.deepEqual(signatures, [...signatures].sort((a, b) => a - b), 'the world lists its archetypes by signature');
    return (query ?? world.query({ all: [Pos] })).chunks.map((c) => `${c.archetype.signature[0]}:${c.count}`);
  };
  const expected = walk([0, 1, 2, 3], false);
  assert.equal(expected.length, 8);
  for (const order of [[3, 2, 1, 0], [2, 0, 3, 1]]) {
    assert.deepEqual(walk(order, true), expected);
    assert.deepEqual(walk(order, false), expected);
  }
});

test('the schema refuses what it cannot store', () => {
  const { schema, world, Pos } = setup();
  assert.throws(() => schema.component('late'), /already has a world/);
  const open = new Schema();
  const other = open.component('pos', { x: 'f64' });
  assert.throws(() => open.component('pos'), /declared twice/);
  assert.throws(() => open.component('bad', { x: 'f16' }), /unknown type f16/);
  assert.throws(() => open.component('slide', { x: 'i32' }, { interpolate: true }), /only f64 and f32/);
  for (let i = open.components.length; i < 128; i++) open.component(`c${i}`);
  assert.throws(() => open.component('one too many'), /more than 128/);
  assert.throws(() => world.prefab([other]), /not from this world/);
  assert.throws(() => world.query({ all: [other] }), /not from this world/);
  assert.throws(() => world.prefab([], [[Pos.fields.x, 1]]), /no pos to hold x/);
  assert.throws(() => world.set(world.spawn(world.prefab([])), Pos.fields.x, 1), /has no pos/);
  const second = setup();
  assert.throws(() => world.spawn(second.world.prefab([second.Pos])), /another world/);
});

test('components in every signature word, and in its top bit, are told apart', () => {
  const schema = new Schema();
  const all = Array.from({ length: 128 }, (_, i) => schema.component(`c${i}`, { n: 'u32' }));
  const world = new World(schema);
  for (const id of [0, 31, 32, 63, 95, 127]) {
    const c = all[id], query = world.query({ all: [c] }), without = world.query({ none: [c] });
    const e = world.spawn(world.prefab([c], [[c.fields.n, id + 1]]));
    assert.ok(world.has(e, c), c.name);
    assert.equal(all.filter((other) => world.has(e, other)).length, 1, c.name);
    assert.equal(query.count(), 1, c.name);
    assert.equal(without.count(), world.live - 1, c.name);
    world.add(e, all[5]);
    assert.equal(world.get(e, c.fields.n), id + 1);
    world.remove(e, c);
    assert.ok(!world.has(e, c) && world.has(e, all[5]), c.name);
    world.destroy(e);
  }
});

test('a list record pushed again after the list was shortened starts at zero', () => {
  const list = new List(0, 'got', { a: 'i32', b: 'f64' }, { capacity: 2 });
  for (let i = 0; i < 3; i++) { const n = list.push(); list.data.a[n] = 7; list.data.b[n] = 0.5; }
  list.resize(1);
  const n = list.push();
  assert.deepEqual([n, list.data.a[n], list.data.b[n]], [1, 0, 0]);
});
