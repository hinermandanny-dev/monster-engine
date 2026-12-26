import test from 'node:test';
import assert from 'node:assert/strict';
import { Recorder, playReplay, firstDifference } from '../src/sim/replay.js';
import { hashState, restore, snapshot } from '../src/sim/state.js';
import { Schema } from '../src/sim/ecs/schema.js';
import { World } from '../src/sim/ecs/world.js';
import { Sim } from '../src/sim/sim.js';
import { scene, run } from './scene.mjs';

const make = (seed) => scene({ seed, start: 60 }).sim;
function recorded(ticks, options) {
  const sim = make(9), recorder = new Recorder(sim, { build: 'b1', ...options });
  run(sim, ticks);
  return { sim, recorder };
}
const json = (replay) => JSON.parse(JSON.stringify(replay));
const play = (replay, build = 'b1') => playReplay(replay, make, { build });

test('a recording, sent through text, plays to the same hashes', () => {
  const replay = json(recorded(150).recorder.replay());
  assert.equal(replay.seed, 9);
  assert.equal(replay.inputs.length, 21);
  assert.equal(replay.start, 0);
  assert.deepEqual(replay.hashes.map((h) => h[0]), [0, 60, 120, 150]);
  assert.deepEqual(play(replay), { ok: true, ticks: 150 });
});

test('a recording that does not play the same says at which tick', () => {
  const replay = recorded(150).recorder.replay();
  const changed = json(replay);
  changed.inputs[10][4] += 0.5;   // told at tick 73
  assert.equal(changed.inputs[10][0], 73);
  const result = play(changed);
  assert.equal(result.ok, false);
  assert.equal(result.tick, 120);
  assert.match(result.reason, /state hash/);
  const early = json(replay);
  early.hashes[0][1] = '0000000000000000';
  assert.equal(play(early).tick, 0);
  const extra = json(replay);
  extra.inputs.push([500, 1, 0, 0, 0, 0, 0]);
  assert.match(play(extra).reason, /never reached/);
  assert.throws(() => play(replay, 'b2'), /recorded by build b1, this is b2/);
  assert.throws(() => play({ ...replay, version: 9 }), /version 9/);
});

test('a run that failed fails again when played', () => {
  const failing = (seed) => scene({ seed, start: 5 }).sim;
  const sim = failing(9), recorder = new Recorder(sim, { build: 'b1' });
  run(sim, 30);
  sim.input.push(3, 41);
  // The same fault for whoever is told the same thing.
  const system = sim.systems[0], inner = system.run;
  const bomb = (ctx) => { if (ctx.input.count && ctx.input.a[0] === 41) throw new Error('forty-one'); };
  system.run = (ctx) => { bomb(ctx); inner(ctx); };
  assert.throws(() => sim.step(), /forty-one/);
  const replay = json(recorder.replay());
  assert.equal(replay.failed, true);
  assert.equal(replay.ticks, 31);
  const again = (seed) => {
    const s = failing(seed), first = s.systems[0].run;
    s.systems[0].run = (ctx) => { bomb(ctx); first(ctx); };
    return s;
  };
  assert.deepEqual(playReplay(replay, again, { build: 'b1' }), { ok: true, ticks: 31, failure: 'forty-one' });
  assert.match(playReplay(replay, failing, { build: 'b1' }).reason, /failed here, this one did not/);
  const sound = json(replay);
  sound.failed = false;
  assert.match(playReplay(sound, again, { build: 'b1' }).reason, /the tick failed: forty-one/);
});

test('the desync finder names the first tick and the parts that differ', () => {
  const a = recorded(100, { every: 10, sections: true }), b = recorded(40, { every: 10, sections: true });
  assert.equal(firstDifference(a.recorder.log, a.recorder.log), null);
  b.sim.resources[0].data.force[1] += 1e-9;
  run(b.sim, 60);
  const found = firstDifference(a.recorder.log, b.recorder.log);
  assert.equal(found.tick, 50);
  assert.deepEqual(found.sections, ['resource wind.force']);
  assert.deepEqual(firstDifference(a.recorder.log, a.recorder.log.slice(0, 4)), { tick: 40, sections: [] });
});

test('a recording is alone, stops, and a stopped one records nothing', () => {
  const { sim, recorder } = recorded(3);
  assert.throws(() => new Recorder(sim, { build: 'b1' }), /already being recorded/);
  recorder.stop();
  run(sim, 100);
  assert.equal(recorder.log.length, 1);
  new Recorder(sim, { build: 'b1' });
});

test('a recording can start in the middle of a run, and starts over after a restore', () => {
  const late = make(9);
  run(late, 100);
  const recorder = new Recorder(late, { build: 'b1' });
  run(late, 100);
  let replay = json(recorder.replay());
  assert.equal(replay.start, 100);
  assert.deepEqual(play(replay), { ok: true, ticks: 200 });
  // A load: the simulation goes back, and what was recorded before has nothing to do with what follows.
  const saved = snapshot(late);
  run(late, 50);
  restore(late, saved);
  run(late, 70);
  replay = json(recorder.replay());
  assert.equal(replay.start, 200);
  assert.ok(replay.inputs.every((r) => r[0] >= 200));
  assert.deepEqual(play(replay), { ok: true, ticks: 270 });
  assert.throws(() => restore(late, saved.slice(0, 40)), /ends too soon/);
  assert.equal(recorder.replay(), null);
  assert.throws(() => play({ ...replay, start: 7 }), /not of the tick/);
});

test('a long recording stays bounded and still plays, keyframe to keyframe', () => {
  const sim = make(9), recorder = new Recorder(sim, { build: 'b1', every: 0, keyframeEvery: 100 });
  run(sim, 1050);
  const replay = json(recorder.replay());
  assert.equal(replay.start, 900);
  assert.ok(replay.inputs.length <= 22 && replay.inputs.length > 10, `${replay.inputs.length}`);
  assert.deepEqual(replay.hashes.map((h) => h[0]), [900, 1000, 1050]);
  assert.deepEqual(play(replay), { ok: true, ticks: 1050 });
  // A flood of input brings the next keyframe early and loses none.
  const flooded = make(9), small = new Recorder(flooded, { build: 'b1', every: 0, capacity: 8 });
  for (let i = 0; i < 30; i++) {
    for (let k = 0; k < (i === 20 ? 40 : 1); k++) flooded.input.push(2, 1, 0, 0.001 * k);
    flooded.step();
  }
  const kept = json(small.replay());
  assert.ok(kept.start > 0 && small.grown > 0, `${kept.start} ${small.grown}`);
  assert.deepEqual(play(kept), { ok: true, ticks: 30 });
});

test('input that a recording could not hold is refused or made plain', () => {
  const sim = make(9);
  for (const bad of [NaN, Infinity, -Infinity]) assert.throws(() => sim.input.push(1, 0, 0, 0, bad), /finite/);
  sim.input.push(1, 0, 0, -0, -0, -0);
  const p = sim.input.pending;
  assert.ok(Object.is(p.x[0], 0) && Object.is(p.y[0], 0) && Object.is(p.z[0], 0));
  // Not converted: a number as text is not a number.
  assert.throws(() => sim.input.push(1, 0, 0, '2'), /finite/);
});

test('input read from an array arrives the same and is held to the same rules', () => {
  const sim = make(9), src = Float64Array.of(9, 0.5, -0, -2.25, NaN);
  sim.input.pushAt(3, 4, -5, src, 1);
  const p = sim.input.pending;
  assert.deepEqual([p.count, p.type[0], p.a[0], p.b[0], p.x[0], p.y[0], p.z[0]], [1, 3, 4, -5, 0.5, 0, -2.25]);
  assert.ok(Object.is(p.y[0], 0));
  assert.throws(() => sim.input.pushAt(3, 0, 0, src, 2), /finite/);
  assert.equal(p.count, 1);
});

test('a keyframe is hashed when the log is read, not in the tick that takes it', () => {
  const sim = make(9), recorder = new Recorder(sim, { build: 'b1', every: 0, keyframeEvery: 10 });
  run(sim, 9);
  run(sim, 1);
  const expected = hashState(sim);
  assert.equal(recorder.current.log[0].hash, null);
  // The words kept say what the state was, whatever has happened since.
  run(sim, 3);
  assert.deepEqual(recorder.log.map((e) => e.tick), [0, 10]);
  assert.equal(recorder.log[1].hash, expected);
});

test('a change from outside a tick starts the recording over, so that it still plays', () => {
  const changes = {
    spawn: (s) => s.world.spawn(s.prefab),
    destroy: (s) => s.world.destroy(s.movers.chunks.find((c) => c.count).entities[0]),
    add: (s) => s.world.add(s.movers.chunks.find((c) => c.count && !s.world.has(c.entities[0], s.Mark)).entities[0], s.Mark),
    remove: (s) => s.world.remove(s.movers.chunks.find((c) => c.count).entities[0], s.Pos),
    set: (s) => s.world.set(s.movers.chunks.find((c) => c.count).entities[0], s.Pos.fields.x, 1234),
    commands: (s) => { s.sim.commands.spawn(s.prefab); s.sim.commands.apply(); },
    resource: (s) => { s.wind.data.force[1] += 1; s.sim.changed(); },
    stream: (s) => { s.sim.random.stream('live').u32(); s.sim.changed(); },
  };
  for (const [name, change] of Object.entries(changes)) {
    for (const verify of [false, true]) {
      const s = scene({ seed: 9, start: 60, verify }), recorder = new Recorder(s.sim, { build: 'b1', every: 0, keyframeEvery: 20 });
      run(s.sim, 30);
      change(s);
      // Asked for at once, and again after going on.
      const at = json(recorder.replay());
      assert.equal(at.start, 30, name);
      assert.deepEqual(play(at), { ok: true, ticks: 30 }, name);
      run(s.sim, 10);
      const later = json(recorder.replay());
      assert.equal(later.start, 30, name);
      assert.deepEqual(play(later), { ok: true, ticks: 40 }, name);
      // Not asked for in between.
      change(s);
      run(s.sim, 5);
      assert.deepEqual(play(json(recorder.replay())), { ok: true, ticks: 45 }, name);
    }
  }
});

test('a change nothing counted is a fault in verify mode, and so are commands left between ticks', () => {
  const s = scene({ seed: 9, start: 60, verify: true });
  new Recorder(s.sim, { build: 'b1' });
  run(s.sim, 5);
  s.wind.data.force[1] += 1;
  assert.throws(() => s.sim.step(), /sim\.changed\(\) was not called/);
  s.sim.changed();
  run(s.sim, 5);
  s.sim.commands.spawn(s.prefab);
  assert.throws(() => s.sim.step(), /commands issued between ticks/);
  s.sim.commands.apply();
  run(s.sim, 1);
});

test('a payload of any length reaches the tick, is recorded and is let go', () => {
  const make = (seed) => {
    const sim = new Sim(new World(new Schema()), { seed, verify: true });
    const got = sim.list('got', { word: 'u32' });
    sim.system({
      name: 'take', phase: 'input', writes: [got],
      run(ctx) {
        const { input } = ctx;
        for (let i = 0; i < input.count; i++) {
          const words = input.data[i] ?? [];
          for (let w = -1; w < words.length; w++) {
            const n = got.push();
            ctx.resourceMut(got).word[n] = w < 0 ? input.type[i] : words[w];
          }
        }
      },
    });
    return sim.build();
  };
  const sim = make(1), recorder = new Recorder(sim, { build: 'b1', every: 0, capacity: 2 });
  const words = Uint32Array.of(7, 0xffffffff, 9);
  sim.input.pushData(3, 0, 0, words);
  words[0] = 100;                 // the caller's array is its own
  sim.input.push(4);
  sim.input.pushData(5, 0, 0, new Uint32Array(0));
  for (let i = 0; i < 70; i++) sim.input.pushData(6, 0, 0, Uint32Array.of(i));   // past the queue's room
  sim.step();
  const list = sim.resources[0].data;
  assert.deepEqual([...list.word.subarray(0, 8)], [3, 7, 0xffffffff, 9, 4, 5, 6, 0]);
  assert.equal(list.count[0], 6 + 2 * 70);
  const replay = JSON.parse(JSON.stringify(recorder.replay()));
  assert.deepEqual(playReplay(replay, make, { build: 'b1' }), { ok: true, ticks: 1 });
  sim.step();
  sim.step();
  assert.equal(list.count[0], 146, 'a payload was delivered twice');
  assert.ok([...sim.input.pending.data, ...sim.input.current.data].every((d) => d === null), 'payloads are kept');
  assert.throws(() => sim.input.pushData(1, 0, 0, [1, 2]), /Uint32Array/);
});

test('a system that works on its payload in place does not change what was recorded', () => {
  const make = (seed) => {
    const sim = new Sim(new World(new Schema()), { seed, verify: true });
    const sum = sim.resource('sum', { n: new Uint32Array(1) });
    sim.system({
      name: 'decode', phase: 'input', writes: [sum],
      run(ctx) {
        for (let i = 0; i < ctx.input.count; i++) {
          const words = ctx.input.data[i];
          words.sort();
          words[0] += 1;
          for (let w = 0; w < words.length; w++) ctx.resourceMut(sum).n[0] = ctx.resourceMut(sum).n[0] * 31 + words[w];
        }
      },
    });
    return sim.build();
  };
  const sim = make(1), recorder = new Recorder(sim, { build: 'b1' });
  sim.input.pushData(3, 0, 0, Uint32Array.of(9, 4, 6));
  for (let i = 0; i < 3; i++) sim.step();
  assert.deepEqual(playReplay(json(recorder.replay()), make, { build: 'b1' }), { ok: true, ticks: 3 });
});

test('a renewed segment holds no payload of the one it replaces', () => {
  const sim = new Sim(new World(new Schema()), { seed: 1 }).build();
  const recorder = new Recorder(sim, { build: 'b1', keyframeEvery: 2 });
  sim.input.pushData(3, 0, 0, Uint32Array.of(1));
  for (let i = 0; i < 6; i++) sim.step();
  assert.ok(recorder.segments().every((s) => s.data.every((d) => d === null)), 'payloads are kept');
});
