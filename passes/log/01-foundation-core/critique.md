# Pass 01, foundation-core: critique

Verdict: **FAIL**. Findings 1 to 3 would force later rewrites. Findings 4 and 5 are promised things that are missing.

## What was run, and what held up
- `npm test`: 256 of 256 pass (2 min 10 s).
- Proof run (`node tools/brain/prove.mjs`, in a scratch clone): 319 breaks caught in 33 files. No JS break is only a syntax error.
- 15 breaks of my own, in a scratch copy. 13 were caught, among them: last-tick copy, state walk past one chunk, command and
  event buffer growth, query order, system conflicts, verify mode on resources, inline job pumping, stopping on a fault.
  Two survived (finding 8).
- Asset registry: 3,000 random runs of acquire, release, retry, rebuild and failing loads. No leak and no double dispose.
- The `core` kernels that `kernel-probe.js` leaves out showed no allocation, apart from the scalar forms under "Smaller".
- Screenshots of the start page and the fault screen in Chrome and Firefox are legible. They are diagnostics; no ART-BAR visual
  rule applies yet.

Measurements below were taken here with throwaway scripts. They are Node or headless-browser figures, not hardware claims.

## 1. The shipped game allocates every tick and grows without bound
`app/main.js:110` always attaches a `Recorder`. `tests/golden/alloc-probe.js` never does, so "zero bytes" is measured on a
configuration the page does not run. `sim/replay.js:35` pushes a new array per input record, and every 60 ticks it hashes the
whole state and builds more objects.

| Proving scenario, after warm-up | Allocated per tick | Retained after 10 simulated minutes |
|---|---|---|
| no recorder, one command a tick | 6 B | 680 B |
| recorder, no input | 724 B | 84 KB |
| recorder, one command a tick | 910 B | 4.1 MB (about 25 MB an hour) |

- The pass's own soak goes red when its input is a held stick instead of one command in 97 ticks. I changed only the `tick`
  line of `soak-probe.js` to push one command a tick: heap 1,980,816 -> 4,534,924 against a bound of 1,000,000.
- The hitch grows with the world. `hashState` alone took 0.13 ms at 1,000 entities, 1.3 ms at 10,000, 13 ms at 100,000 and
  36 ms at 250,000, once a second, in the running page.
- The fault report turns the whole recording into text and puts it in a textarea (`app/main.js`, `fault.setContext`). Its size
  has no limit, at the moment the report matters most.
- `ARCHITECTURE.md` section 2 says "Zero per-frame allocation in render and sim hot paths; a test counts it". That is not true of
  the page.
- **Later rewrite:** a recording can only start at tick 0 (`replay.js:10`), and `restore` refuses while one runs
  (`state.js:217`). Once pass 29 loads a save, that session cannot be recorded, so its fault report has no replay.

**Fixed looks like:** input kept in typed-array rings of fixed size; a recording that starts from a snapshot (a keyframe, renewed
now and then, with the input since it), so it is bounded and works after a load; a hash cadence that costs nothing noticeable in a
large world, or is off in play. `alloc.test` and `soak.test` run with the recorder attached and a command every tick. A tool in
`tools/` plays a saved report; today nothing outside the tests can.

## 2. A system cannot reach another entity by its handle
There is an `eid` field type, and events carry handles, but `Context` offers only `read`/`write` on a chunk. It has no way to
ask whether a handle is alive or to find its row. Targets, followers, attachments, look-at and battle moves all need this.

The only route is to capture `world` in a closure and call `world.get(eid, field)` (`sim/ecs/world.js:424`). Unlike `set`, it has
no in-tick guard. I ran it in a system with `verify: true` that declared no access to `pos`: it read another entity's `pos.x`
with no complaint. So the scheduler cannot order that system against the writer of `pos`, which voids "declared reads and
writes". It also returns a double (allocates, plan section 4) and returns `undefined` for a dead handle outside strict mode.

**Later rewrite:** every system written this way has to be redone when a checked lookup appears.

**Fixed looks like:** a context call such as `ctx.locate(eid, outSlot)` that gives chunk and row without allocating and says
"dead" plainly, with `read`/`write` checks unchanged; `world.get`/`has` throwing inside a tick; a test that an undeclared access
by handle fails; the proving scenario using it; the alloc test covering it.

## 3. A snapshot cannot survive any change, so saves cannot be migrated
`plan.md` section 17 promises: "Pass 29: snapshot walk (add versioned migrations there; the walk carries the format version and
schema fingerprint)". The snapshot is bare words in walk order. It holds no component, field or resource names, types or
lengths, only one XXH32 fingerprint. Component ids in signatures follow declaration order.

Reproduced: take a snapshot, add one field (`pos.y`), restore: `the snapshot is of other components or resources`. A migration
cannot be written, because the old layout is recorded nowhere. Every game update would void every save.

Related, in the same walk:
- Resources are fixed-length typed arrays in a frozen object (`resource.js:11`), and their lengths are part of the fingerprint.
  Plan section 8 says "Variable data belongs in resources; strings are interned ids". Nothing can grow, and there is no interner
  anywhere in `src`.
- Every resource is hashed and snapshotted at full length every time. Components have `hash: false`; resources have nothing for
  static data such as terrain heights that collision will need.

**Fixed looks like:** a snapshot that describes itself (component, field, resource names, types, lengths); restore matching by
name, with defaults for new fields and a migration hook; a test that loads a snapshot written by an older schema; a growable
resource walked by its used length; a way to mark static data; an interner, or that sentence struck.

## 4. Every log line in the running game says tick 0
`log.setTick` (`core/log.js:44`) is called only by `tests/log.test.mjs`, never by the program. The fault screenshots show
`#1 tick 0 2570ms` at tick 151. The test passes because it sets the tick itself. The tick is the one thing that ties a log line
to the replay.

**Fixed looks like:** the log gets the tick from the simulation (for example a `tick: () => sim.tick` option), and a page test
reads a non-zero tick from the fault report.

## 5. "Counted, logged, reported" is only counted
Plan section 15: "Entity capacity or command buffer exceeded: buffers double (counted, logged)". Section 8: "Outbox overflow is
counted and reported". Nothing in `src` reads `world.grown`, `commands.grown`, `input.grown`, `channel.grown`,
`outbox.dropped`, `world.deadOps` or `retired` for a report, and nothing logs them. In the release page a system acting on dead
handles, or an outbox losing battle events, leaves no trace. The log's counters are used by nothing.

**Fixed looks like:** a once-a-second look at these counters that logs a change, lines for them in the fault report, and a test
that overflows an outbox and a buffer in the built page and finds both.

## 6. A self-check that cannot run takes the game down
`app/main.js:79` has `.then` and no `.catch`. I made the `determinism` job throw in a built page: fault screen
`JobError: Error: worker trouble`, loop stopped. A worker crash or time limit during the check does the same. Plan section 15 says
a crashing worker leaves the game running.

**Fixed looks like:** the rejection is caught, the panel says the check could not run and why, the log has an error, and a test
with a throwing job shows the loop still running.

## 7. The layer guard lets pure code use the platform and its clocks
`tools/layers.mjs:16` is a list of banned names. A `src/sim` file using `addEventListener`, `location`, `indexedDB`,
`XMLHttpRequest`, `WebSocket`, `AudioContext`, `queueMicrotask`, `postMessage`, `new Worker`, `sessionStorage`, `matchMedia`,
`Image`, `WeakRef`, `process.hrtime`, `setImmediate`, `screen` and `devicePixelRatio` passes with exit 0. Several break
determinism, and most do not exist in Node, where these layers are to run.

**Fixed looks like:** in `core` and the pure layers, an allow list of globals (exact `Math`, typed arrays, the plain language
objects), with fixtures for the names above and a break.

## 8. Wiring that no test watches
Both of these left the tests of the code concerned green:
- `browserHost().onVisibility` made a no-op (`platform/loop.js:8`). The hidden-tab rule is tested only through a fake host.
- `verify: __DEV__` replaced by `false` (`app/main.js:108`). No test opens a `--dev` build, and there is no `npm run` for one.
  (By hand it does build and start.)

**Fixed looks like:** a browser test that fires `visibilitychange` on the built page and sees the clock reset, and one that
builds with `dev` and sees an undeclared write refused.

## Smaller
- `vec2/3/4` `scale`, `madd`, `lerp` and `set` take doubles. `vec3.scale`/`madd` cost 32 B a call with inlining off, against
  rule 1 of plan section 4. `kernel-probe.js` says it covers "every per-entity function of core" and does not.
- `alloc.test` accepts any clean one of three attempts (`alloc-probe.js:10`), so an allocation rarer than about once in 1,000
  ticks can pass. State the limit in plan section 18.
- `soak.test`'s built-page run soaks an empty world. It proves the loop and recorder over nothing.
