import test from 'node:test';
import assert from 'node:assert/strict';
import { Recorder, playReplay, firstDifference } from '../src/sim/replay.js';
import { restore, snapshot } from '../src/sim/state.js';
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
