import test from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '../src/sim/ecs/schema.js';
import { World } from '../src/sim/ecs/world.js';
import { Sim } from '../src/sim/sim.js';
import { Input } from '../src/sim/input.js';

const make = () => new Sim(new World(new Schema()), { verify: true });

// Two emitters and a reader. emit(tick) says how many events each emits.
function relay(emit, options) {
  const sim = make();
  const hits = sim.channel('hits', { from: 'u8', damage: 'f64' }, options);
  const heard = [];
  for (const [n, name] of ['first', 'second'].entries()) {
    sim.system({
      name, phase: 'act', writes: [hits], after: n ? ['first'] : [],
      run(ctx) {
        const out = ctx.emitter(hits);
        for (let k = 0; k < emit(ctx.tick); k++) {
          const i = out.push();
          out.data.from[i] = n + 1;
          out.data.damage[i] += ctx.tick * 100 + k;   // += shows that a reused record starts at zero
        }
      },
    });
  }
  sim.system({
    name: 'reader', phase: 'late', reads: [hits],
    run(ctx) {
      const c = ctx.events(hits);
      heard.push(Array.from({ length: c.count }, (_, i) => `${c.data.from[i]}:${c.data.damage[i]}`).join(' '));
    },
  });
  sim.build();
  return { sim, hits, heard };
}
const drain = (channel) => {
  const got = [];
  channel.outbox.drain((box, i) => got.push([box.tick[i], box.seq[i], box.data.from[i], box.data.damage[i]]));
  return got;
};

test('events are read in the order they were emitted and live for one tick', () => {
  const { sim, heard } = relay((tick) => (tick === 1 ? 0 : 2), { capacity: 1 });
  sim.step();
  sim.step();
  sim.step();
  assert.deepEqual(heard, ['1:0 1:1 2:0 2:1', '', '1:200 1:201 2:200 2:201']);
});

test('the outbox keeps every tick until it is drained, with tick and emission number', () => {
  const { sim, hits } = relay(() => 1);
  sim.step();
  sim.step();
  assert.deepEqual(drain(hits), [[0, 0, 1, 0], [0, 1, 2, 0], [1, 0, 1, 100], [1, 1, 2, 100]]);
  assert.deepEqual(drain(hits), []);
  sim.step();
  assert.deepEqual(drain(hits), [[2, 0, 1, 200], [2, 1, 2, 200]]);
});

test('a full outbox counts what it loses and the simulation is not affected', () => {
  const { sim, hits, heard } = relay(() => 2, { outboxCapacity: 5 });
  sim.step();
  sim.step();
  assert.equal(heard[1], '1:100 1:101 2:100 2:101');
  assert.equal(drain(hits).length, 5);
  assert.equal(hits.outbox.dropped, 3);
});

test('a channel for the simulation alone has no outbox', () => {
  const { sim, hits, heard } = relay(() => 1, { present: false });
  sim.step();
  assert.equal(hits.outbox, null);
  assert.equal(heard.length, 1);
  assert.throws(() => make().channel('x', { a: 'str' }), /unknown type str/);
});

test('input is seen by exactly the next tick, in order', () => {
  const sim = new Sim(new World(new Schema()), { inputCapacity: 1 });
  const seen = [];
  sim.system({
    name: 'listen', phase: 'input',
    run(ctx) {
      const r = ctx.input;
      seen.push(Array.from({ length: r.count }, (_, i) => [r.type[i], r.a[i], r.b[i], r.x[i], r.y[i], r.z[i]]));
      if (ctx.tick === 0) sim.input.push(9);   // arrives while a tick runs: it is the next tick's
    },
  });
  sim.build();
  sim.input.push(1, -5, 6, 0.5, 1.5, -2.5);
  sim.input.push(2);
  sim.input.push(3);
  sim.step();
  sim.step();
  sim.step();
  sim.input.push(4, 1);
  sim.step();
  assert.deepEqual(seen, [[[1, -5, 6, 0.5, 1.5, -2.5], [2, 0, 0, 0, 0, 0], [3, 0, 0, 0, 0, 0]], [[9, 0, 0, 0, 0, 0]], [], [[4, 1, 0, 0, 0, 0]]]);
});

test('input that cannot be recorded exactly is refused', () => {
  const input = new Input();
  for (const bad of [[-1], [65536], [1.5], [1, 0.5], [1, 0, 2 ** 31]]) assert.throws(() => input.push(...bad), /input/);
  assert.equal(input.pending.count, 0);
});

test('a channel that grows keeps the emission numbers of the events before', () => {
  const { sim, hits } = relay(() => 3, { capacity: 1 });
  sim.step();
  assert.equal(hits.grown, 3);
  assert.deepEqual(drain(hits).map((e) => e[1]), [0, 1, 2, 3, 4, 5]);
});

test('a queue that grows still lets the payloads go once they are seen', () => {
  const input = new Input({ capacity: 1 }), at = new Float64Array(3);
  input.pushData(1, 0, 0, Uint32Array.of(5));
  input.pushAt(2, 0, 0, at, 0);   // grows, with a payload waiting
  input.take();
  assert.equal(input.current.data[0][0], 5);
  input.take();
  input.take();
  assert.ok([...input.current.data, ...input.pending.data].every((d) => d === null), 'the payload is kept');
});
