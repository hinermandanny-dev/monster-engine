# Pass 01, foundation-core: handoff

The critic's third verdict is PASS (`critique.md`). Its findings 1 to 5 are **not fixed**: see "Owed".
At this handoff `npm test` ran 283 of 283 green (under 3 minutes). `npm run prove` was not rerun; the critic ran it on `92f4a07`
(379 breaks in 34 files, about 15 minutes), and nothing under `src` or `tests` has changed since.

## What exists
Nothing is drawn. The page is a diagnostics panel over an empty simulation that ticks, records itself and checks its own
determinism. The one-page map is `docs/ARCHITECTURE.md`; the reasons and measurements are in `plan.md` ("as built" paragraphs).

| Where | What |
|---|---|
| `src/core` | `dmath` (the only transcendental functions), `vec mat4 quat dquat bounds frustum curves springs`, `hash rng`, `time` (clock), `log`, `errors`, `base64`, `endian`, `jobs/` |
| `src/sim` | `ecs/` (schema, world, query, commands, context, verify, walk, interpolate), `sim`, `schedule`, `events`, `input`, `resource`, `state`, `replay`, `migrate`, `proving/` (labelled test scenario, not a game feature) |
| `src/assets` | `registry` (handles, dependencies, reference counts). Not wired into the page |
| `src/platform` | `fault` (first script on the page), `loop`, `workers` |
| `src/app` | `main` (composition root), `simulation` (the game's simulation, built here), `jobs` (every job kind), `worker`, `watch`, `diagnostics`, `page.html` |
| `tools` | `build`, `layers` (import guard), `replay`, `proofcheck`, `browser/` (own Chrome and Firefox drivers), `golden/` |

Commands: `npm run build` (`npm run build:dev` turns verify mode on), `npm test`, `npm run prove [-- name]`,
`npm run replay -- report.txt`. Tests need Node 22, Chrome and Firefox. In the page: P pause, O step, `[` `]` speed,
`` ` `` panel, `?workers=off`, `?log=debug`, and `window.ME`.

## How to use it
A simulation, recorded and replayed (save as `ex.mjs` in the repository root; prints `120`, a hash, `{ ok: true, ticks: 120 }`):

```js
import { Schema } from './src/sim/ecs/schema.js';
import { World } from './src/sim/ecs/world.js';
import { Sim } from './src/sim/sim.js';
import { Recorder, playReplay } from './src/sim/replay.js';
import { hashState } from './src/sim/state.js';

const make = (seed) => {
  const schema = new Schema();
  const Pos = schema.component('pos', { x: 'f64' }, { interpolate: true });
  const world = new World(schema);
  const sim = new Sim(world, { seed, verify: true });
  const movers = world.query({ all: [Pos] });
  sim.system({
    name: 'walk', phase: 'move', writes: [Pos],
    run(ctx) {
      let push = 0;
      for (let i = 0; i < ctx.input.count; i++) push += ctx.input.x[i];
      for (const chunk of movers.chunks) {
        const x = ctx.write(chunk, Pos.fields.x);
        for (let i = 0; i < chunk.count; i++) x[i] += ctx.dt + push;
      }
    },
  });
  sim.build();
  world.spawn(world.prefab([Pos]));
  return sim;
};

const sim = make(7);
const recorder = new Recorder(sim, { build: 'example' });
sim.input.push(1, 0, 0, 0.5);          // type, a, b, x
for (let i = 0; i < 120; i++) sim.step();
console.log(sim.tick, hashState(sim), playReplay(recorder.replay(), make, { build: 'example' }));
```

**A job**: add a kind to `src/app/jobs.js` (make it a generator, so it can be cancelled and sliced inline), then
`ME.jobs.run(kind, payload, { priority, transfer, signal, timeLimit })` gives `{ promise, cancel, setPriority }`.
Always attach a `catch`, also when you cancel (Owed 2). A result that decides the simulation enters as
`sim.input.pushData(type, a, b, uint32words)`.

**An asset**: `registry.loader(type, { deps, load, dispose })`, `acquire(type, key, desc)`, `update()` once a frame, `get(h)`,
`release(h)`. Pass 2 is the first real user: it makes the registry in `app`, passes `log` in as `report`, and calls `rebuild()`
on a lost device.

## Rules the next code must keep
- Pure layers (`core world sim game scene`) may name only plain language globals and exact `Math` functions; no `**`. The guard
  says so with file and line.
- A system touches columns, resources and channels only through `ctx`, and declares them. Creating, destroying, reshaping or
  teleporting needs `structural: true`, and then it must be ordered (`after`/`before`) against every system of its phase.
- Push first, then index: `const i = channel.push(); channel.data.n[i] = v`. The same for `List`. Arrays can be replaced on growth.
- Anything kept between ticks is a component or a resource. A closure variable is invisible to hash, snapshot and verify mode.
- Writing a resource or drawing from a stream outside a tick needs `sim.changed()`.
- Hot paths pass numbers in typed arrays with small integer offsets (`plan.md` section 4). Input queued every frame uses
  `input.pushAt`, not `push`.
- Never work on `ctx.input.data[i]` in place; copy it first (Owed 3).
- Every test file has a `.breaks.json`, and every named test must be turned red by a break. `find` must match exactly once, so
  editing a source line can make a break stale; `tests/proof.test.mjs` reports it in seconds.

## Limits
- Determinism is proven on x86-64 only, in Node, Chrome and Firefox. Allocation is counted in V8 only. No frame rate is claimed.
- Entity budget 50,000: a keyframe copies the whole state once a minute inside a tick. Measured on the build machine only.
  Hard limit 262,143 entities, 128 components.
- A recording holds the payloads of its last two keyframes with no byte limit. A change from outside a tick drops the history
  before it. The page cannot play a replay; `tools/replay.mjs` does, with the source of the same build.
- A worker that dies silently is noticed only at its job's time limit (default 120 s). A longer honest job must say so.
- Inline jobs run on the main thread: a plain (non-generator) job blocks it, and a hard cancel is only a soft one.
- `run` with a transfer list detaches the buffers when the job is dispatched, not when it is called.
- The registry has only been driven by scripted loaders. It has no "dispose all".
- A second `acquire` of a name ignores its description.
- A chunk once made is never freed. A wrong command (set on a missing component) throws half way through `apply`.
- The soak test counts Chrome only and would miss a leak under about 30 bytes a tick.
- The loop was never watched on a real screen. Display snapping was tried on simulated frame times only.
- The golden files are regenerated only with network and gcc.

## Owed
The critic asks for 1 to 3 **at the start of pass 2**, whose loading work can run into 1. All five were reported by the critic
(1 and 2 reproduced in both browsers, 3 and 5 measured); none is fixed here.
1. `core/jobs/scheduler.js` `start()`: the 5 s ready timer counts time the main thread was too busy to receive `ready`. A long
   stall at start-up ends all workers for the session. Count only responsive time, or take late workers back. `plan.md`
   section 10 needs the same correction. Browser test with a busy stretch.
2. `cancel()` rejects the promise; with no `catch` the fault screen stops the game. A rejection that is a `JobError` with code
   `cancelled` must not be a fault. One rule in one place, tested in the built page.
3. `sim/replay.js` `Recorder.input` keeps a reference to the payload the system also sees. Writing it in place makes the replay
   differ, and verify mode says nothing. Copy it, or check it in verify mode.
4. No test watches the zeroing in `List.push` or `seq.set` in `Channel.grow` (also, smaller: the abort-listener removal,
   `wider.held`, `next.data.fill(null)`, `commands.access = null` in `restore`). Tests and breaks for the first two.
5. `registry.update()` allocates about 88 bytes a call with nothing to do. Fix before pass 4's "zero allocation per frame", and
   add it to the kernel probe.

For later passes:
- Pass 2: `ME_FAULT.report()` is empty when nothing has thrown, and nothing offers to save a report: a silent black screen needs both.
- Pass 4: nothing above `sim` may read component columns in bulk; extraction needs a sanctioned read view.
- Pass 10, 16: decode and meshing jobs should be generators.
- Pass 15: static resources are in no snapshot, and `restore` has no hook to rebuild them.
- Pass 16 or 29: measure a keyframe on the 2200G before going past the entity budget.
- Pass 24: held input goes through `pushAt`.
- ARM is unmeasured.

## Learned the hard way
- V8, Node and Firefox disagree on `Math.sin`, `exp`, `pow` and most others, hence `dmath`. In Node, `sin cos exp log` happen to
  be fdlibm already, so a test break that routes one of them to `Math` is invisible there.
- Allocation can be counted to the byte, but only with `--min-semi-space-size` set as well as max. It shows up where inlining
  fails (boxed doubles, uint32 above 2^30) and in rarely run, still interpreted code. Measure with inlining off too, and in a
  mixed loop: one leak appeared only there. Warm up long enough (16,000 ticks in `alloc-probe`).
- `this.value[this.push()] = v` writes into the array `push` has just replaced. A fuzz test found it.
- A refused worker does not throw in the constructor; it fires `error` later. Module workers fail from `file://` in Chrome.
- One-shot Chrome screenshots with virtual time do not wait for workers.
- Green tests missed real faults three times: order hanging on system names, unrecorded changes from outside, lines that could
  be deleted unnoticed. Removing a line and seeing what stays green finds them.
- `npm test` and `prove` grow with every browser test (limits in `plan.md` section 0: 5 and 30 minutes).
