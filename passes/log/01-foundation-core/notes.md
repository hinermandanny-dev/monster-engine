# Pass 01 notes

Session limit (owner): at most 40-50 tool calls; see plan.md section 0.

## Study (25 Dec 2026)
Done: plan.md. No engine code.
Weak: the measurement probes were throwaway scripts, not kept; parts 2, 3 and 9 rebuild them as harness and tests. ARM not measured.
Parts 2 and 3 are the tightest fit for one session.

NEXT: part 1 (guard and build), plan.md section 14.

## Part 1: guard and build (25 Dec 2026)
Done: `tools/layers.mjs`, `tools/build.mjs` (`npm run build`), `tools/proofcheck.mjs` + `tests/proof.test.mjs`, `page.html`,
`app/main.js`, `core/endian.js`, ARCHITECTURE section 1. 23 tests, 24 breaks proven (prove takes 4 s). The built page was opened
once by hand in headless Chrome from `file://`: no console line. `tests/fixture.mjs` makes temporary trees.
For later parts: the build has one script; part 2 adds the fault script before `main` in the `scripts` list, part 10 the worker
bundle and its virtual module (the guard refuses bare imports, so it must be taught that one name). No `npm run` script for the
guard: the test runs it.
Weak: the guard is syntactic. It does not stop `[].constructor.constructor("...")` or other deliberate reflection, only honest
mistakes and simple aliases. It bans the listed globals by name, so a local variable called `window` in a pure layer is refused too.
The CSP is checked as text here; part 2's browser test must show the browser enforcing it. Reproducibility is shown on one machine
and one Node version.

NEXT: part 2 (harness, log, faults), plan.md section 14.

## Part 2: harness, log, faults (25 Dec 2026)
Done: `tools/browser/{chrome,firefox,launch,common}.mjs`, `core/log.js`, `platform/fault.js` (its own script, first on the page),
`app/diagnostics.js` (rows, ` key), `window.ME`. Tests `file`, `fault` (both in Chrome and Firefox) and `log`; `tests/pages.mjs`
builds pages for them. `npm test` 53 green in about 12 s; `npm run prove` 54 breaks in about 70 s. Fault screen and start page
were looked at in Chrome screenshots. `proofcheck` now accepts a break naming "... in chrome" for a test written "... in ${kind}".
The request check ignores `data:` and `blob:` (bytes already in the page), not only `file:` as section 14 words it.
For later parts: a page driver has `goto eval console errors requests close`; pass 2 adds screenshots. `ME_FAULT.setContext(fn)`
gives the report its lines: parts 7-8 add tick, state hash and replay there. Part 7's loop must stop on a fault (there is no
`onFault` hook yet, because there is nothing to stop). Part 9 adds engine flags through `launch(kind, {flags})`.
Weak:
- Chrome runs with `--no-sandbox` in tests.
- Only tried on this machine. Whether the brain's GitHub runner finds Firefox and it starts there is not verified.
- The fault screen was not looked at in Firefox (its text is tested, its look is not). Its buttons are tested with the download
  and clipboard calls replaced: a real saved file and a real clipboard were never checked.
- `fault.test`'s page variants rely on the program being the second `<script>`; part 10 must keep that in mind.
- The log's repeat collapse looks back 16 entries; 17 different messages taking turns would still fill the ring.
- The harness record of Firefox requests does not list `file:` loads, so there the check only sees network requests.

NEXT: part 3 (dmath), plan.md section 14.

## Part 3: dmath (25 Dec 2026)
Done: `core/dmath.js` (13 functions, scalar and `At` forms), `tools/golden/{dmath.mjs,dmath.c,math_private.h}`,
`tests/golden/{dmath.json,dmath-inputs.js,dmath-page.js}`, `dmath.test` and `dmath-browser.test` (Chrome and Firefox give the
C's bits). About 195,000 to 256,000 inputs per function, hashed in blocks of 8192. `npm test` 70 green in about 13 s; prove 73
breaks in about 85 s. A V8 coverage run over the inputs left unexecuted only guards these callers cannot reach (`scale` of zero,
non-finite or far out of range; `jv < 0`; `1/|x|` in `kernelTan`); they are kept so the port reads like its source.
For later parts: a throwaway probe (--expose-gc, flags of plan.md section 1) saw no allocation in any `At` form, including
huge arguments; part 9 must still make that a test. `atan2At`, `powAt`, `hypotAt` take (out, o, first, fo, second, so).
Node's `Math.sin/cos/exp/log` are fdlibm ports themselves, so a break that routes one of those to Math is invisible in Node:
use `hypot` or `pow` for such breaks (part 9's `Math.sin` break must be shown in Chrome or changed).
Weak: the golden file can only be regenerated with network, gcc and the two hosts still serving those bytes. Accuracy is
fdlibm's claim, not measured here: the tests show sameness with the C. Speed was not measured. The functions share one register
file, so they are not re-entrant (nothing can interrupt them in one thread; each worker has its own module).

NEXT: part 4 (vectors and random), plan.md section 14.

## Part 4: vectors and random (25 Dec 2026)
Done: `core/{vec,mat4,quat,dquat,hash,rng}.js`; `tools/golden/rng.{mjs,c}` -> `tests/golden/rng.json` (xoshiro and XXH32 from the
authors' own files, pinned by sha256; pcg3d/4d transcribed from the JCGT listing, checked against the PDF's text). Tests `vec
mat4 quat dquat hash rng`; linear algebra is checked against textbook plain-array math in `tests/linear.mjs`. `npm test` 102
green in about 13 s; `npm run prove` 107 breaks in about 90 s. A throwaway probe (flags of plan.md section 1) saw no allocation
in any new hot function group, also with inlining off (after fixing `perspective`, `slerp`/`nlerp` and the streaming hash).
For later parts: part 8 makes the state hash from `hashReset/hashWords/hashDigestInto` (`HASH_STATE_WORDS`), two states with two
seeds; random state is `rng.state`, names in `createStreams().names()`, forks are separate `Rng`s the caller holds. Part 9 turns
the probe into `alloc.test`: run it with `--max-inlined-bytecode-size=0` too, and give each function its own loop as well as
a mixed one (the `perspective` allocation appeared only in the mixed loop).
Weak: part 8 must still decide how forks are walked, since `createStreams` does not know them: a system that keeps a fork has
state the walk cannot see unless it asks for it by a registered name. `shuffle`, `u32`, `dot`, `length`, `distance` and `intBelow`
with n above 2^30 may box their results where not inlined. `dm.*At` and `vec` take small indices only by convention. The
linear algebra is verified for correctness, not for precision in badly conditioned cases (near-singular inverses return large
values; only an exact zero determinant is refused). ARM not measured.

NEXT: part 5 (geometry, curves, springs, time), plan.md section 14.

## Part 5: geometry, curves, springs, time (25 Dec 2026)
Done: `core/{bounds,frustum,curves,springs,time}.js` with tests and breaks. `npm test` 131 green in about 14 s; `npm run prove`
154 breaks in 20 files. A throwaway probe (flags of plan.md section 1, with and without inlining) saw no allocation per call in
the new hot functions (`monotoneTangents` was run once at setup only). plan.md: the clock takes a trimmed mean, not the median,
and section 5 has an "as built" paragraph for this part.
For later parts: the loop (part 7) calls `clock.advance(dt, 0)` with `dt[0]` in seconds, then reads `clock.alphaInto`; it must
call `setCoarse(true)` where `performance.now` moves in whole milliseconds (nothing detects that yet), and `reset()` after a
hidden tab. The clock is not simulation state: part 8 decides whether the tick lives in the world (it should). Part 9's
`alloc.test` should cover these functions too.
Weak:
- Frustum tests are conservative near corners: a volume just outside two planes can be reported crossing.
- `quatSpringStep` is exact only when the velocity lies along the offset from the goal; sideways velocity is first order in dt.
- The arc-length lookup is linear between table entries; with 64 entries the test allows 0.2% of the length. Near a cusp the
  quadrature is less accurate than elsewhere, and no test makes a cusp.
- Clock: a change of screen rate takes up to 31 frames to be recognised. Snapping was tried only on simulated frame times
  (uniform jitter, 1 ms rounding), never on a real display, and not on a variable-refresh one. At 360 Hz with a 1 ms clock
  recognition is marginal and untested.
- Geometry was not tried with very large coordinates or nearly degenerate triangles; `rayTriangle` has no edge tolerance, so a
  ray through a shared edge can in principle miss both triangles.

NEXT: part 6 (entity storage), plan.md section 14.

## Part 6: entity storage (25 Dec 2026)
Done: `sim/ecs/{schema,world,query,commands}.js`, `tests/ecs.test.mjs` (12 tests, among them a 100,000-operation fuzz against
a plain model that also checks the previous-tick columns). `npm test` 143 green; `npm run prove -- ecs` proves its breaks. The
full prove was not rerun (no earlier file changed). The fuzz found a real fault: `this.value[this.push()] = v` wrote into the
array that `push` had just replaced. A throwaway probe (flags of plan.md section 1, with and without inlining) saw the heap
grow by 600 to 2,096 bytes over 200 ticks of 3,000 entities with query updates, `beginTick` and 8 changes a tick, against an
empty-loop baseline of 616. See plan.md section 8 "as built".
For later parts: part 7 makes `ctx.read/write` over `chunk.cols[field.id]` and teaches the guard that `cols` is private; the
scheduler calls `world.beginTick()` (which copies prev), sets `commands.owner`, applies after each system, then `endTick()`.
`ctx` for drawing reads `chunk.prev[field.id]`. Part 8 walks `world.ordered`, then `generation`, `freeRing`/`freeHead`/
`freeCount`, `nextIndex`, `retired`; restore must also rebuild `entityArchetype`, `entityRow` and `live`, and leave chunks
beyond the count empty. `deadOps` and `grown` are diagnostics, not state. Table capacity and ring position differ between
worlds with different `capacity` options: the walk must write the ring in order from the head, not raw. Part 9 turns the probe
into `alloc.test`.
Weak:
- A chunk, once made, is never freed: an archetype that was large once keeps its memory, and queries step over its empty chunks.
- `chunk.cols`, `world.apply*` and `world.place` are reachable by anyone until part 7 closes the access; nothing enforces it now.
- A command that is wrong (set on a missing component) throws in the middle of `apply`, leaving the buffer half applied.
- Making a new archetype or chunk allocates (rare by design, but a first-time `add` in the middle of play is one).
- `world.get` and `has` are cold readers; `get` may box its result.
- An entity reserved by `commands.spawn` stays reserved for ever if the buffer is thrown away instead of applied.

NEXT: part 7 (systems, events, input, loop), plan.md section 14.

## Part 7: systems, events, input, loop (25 Dec 2026)
Done: `sim/{sim,schedule,events,input,resource}.js`, `sim/ecs/{context,verify,interpolate}.js`, `platform/loop.js`, the page
runs a simulation from the clock (panel rows tick, time, frames per second; keys P pause, O step, [ ] speed), `ME.sim/clock/loop`,
`ME_FAULT.onFault` stops the loop, guard rule `private` (`cols`, `world.apply*` only in `sim/ecs`). Commands check the running
system's declarations. Tests `schedule sim events loop app`. `npm test` 175 green in about 25 s; `npm run prove` 212 breaks in
26 files. See plan.md section 8 "as built". A throwaway probe (3,000 entities, two systems, events, input, a command; flags of
plan.md section 1, with and without inlining) settled at the empty-loop baseline, one reading of four with inlining off still
6.8 KB over 1,000 ticks: part 9 must settle it with more warm-up or find the cause.
For later parts: the page's world is empty; part 9 adds the proving scenario (and `alloc.test` over `Sim.step`). Part 8 walks:
`sim.state[0]` (tick), the world, `sim.random` (names/streams), `sim.resources` (each `walk(visit)`). Channels are emptied at the
start of every tick, outboxes and pending input are not simulation state; replay records `sim.input.current` per tick. Part 8
adds the state hash to the fault context in `app/main.js`. Verify mode is on only in `--dev` builds and where tests ask.
Weak:
- The page has nothing in it, so drawing at alpha is proven in Node (`interpolate.js`) but nothing is drawn with it yet.
- Declarations are enforced at the context: a system that keeps a column or a chunk view (`chunk.f64`, `chunk.buffer`) from
  elsewhere can still write; only verify mode catches that, and it never catches an undeclared read.
- `ctx.resource` and `ctx.events` hand out the real arrays; reading access is not read-only.
- A system reading the last tick's values (`chunk.prev`) is not refused.
- Verify mode copies every chunk around every system: fine for tests of small worlds, slow for large ones.
- The loop was not watched on a real screen; hidden-tab handling is tested with a stand-in, not by hiding a browser tab.
- Coarse-clock detection needs 30 frames and judges rAF timestamps, not `performance.now`.

NEXT: part 8 (state: hash, snapshot, replay, desync finder), plan.md section 14.

## Part 8: state (25 Dec 2026)
Done: `sim/ecs/walk.js`, `sim/{state,replay}.js` (`hashState hashSections snapshot restore Recorder playReplay
firstDifference`). Forks are registered in `createStreams`; `Sim.recorder`; `input.push` refuses non-finite numbers. The page
records from tick 0, and its fault report carries the state hash and the replay (tested in Chrome and Firefox: the page's
replay plays to the same hashes in Node). `ME.hash()`, `ME.replay()`. Tests `state`, `replay`, `tests/scene.mjs` (a small
world with every kind of state). `npm test` 192 green; the full `npm run prove` took 5 minutes and found two weak breaks,
both fixed and `prove -- state` rerun clean.
For later parts: part 9 builds `sim/proving`; its ten hashes are `hashState` every 3,600 ticks, and `firstDifference` of two
`Recorder`s with `sections: true` finds where engines part. Anything a system keeps must be a component or a resource.
`alloc.test` must measure `Sim.step` without a recorder. Pass 29 adds snapshot migrations (`FORMAT`, `fingerprint`).
Weak:
- Every hash builds a fresh buffer of the whole state and some small objects. The running page does that once a second:
  harmless now (empty world), garbage and a few milliseconds with a large one. Part 9 or 12 should reuse the buffer and
  measure the cost with the proving scenario.
- A recording grows without bound (about 25 bytes a second of hashes, plus input), and the fault report holds all of it
  as one line: after hours of play that is a large text box. Not tried.
- A replay is only known to the build that made it, and nothing in the page can play one yet: `playReplay` is for Node.
- Restore does not check that a snapshot's free ring and generations are consistent; it checks row handles, layout and
  length. Snapshots are trusted data until pass 29 reads them from disk.
- State a system keeps in a closure is still invisible to all of this. Verify mode cannot see it either; only a
  restore-and-compare of that system's scenario would (part 9's scenario should do one).

NEXT: part 9 (determinism and allocation proof), plan.md section 14.

## Part 9, first session: the proofs (25 Dec 2026)
Done: `sim/proving/scenario.js` (`proving drive script`, about 1,000 wanderers), `tests/determinism.test.mjs` (ten hashes
equal in Node, Chrome and Firefox; restore half way; the scenario stays busy), `tests/alloc.test.mjs` (a million updates at
exactly baseline in Node, Node with inlining off, and Chrome; core kernels with and without inlining). `npm test` 200 green;
`prove -- alloc` and `prove -- determinism` clean. No earlier source changed, so the full prove was not rerun. See plan.md
section 9 "as built".
Weak:
- Queuing input allocates in practice: about 100 bytes a command inside a running scenario, though `Input` alone, run hot,
  is nearly clean. Tried and did not help: reading x, y, z from an array, warming `push` with 100,000 calls, writing
  `take()` out field by field. Cause not found. Pass 24 (held sticks: a command every frame) must measure it.
- The retry rule would let through an allocation that happens less than once in about 100,000 entity updates.
- The kernel check allows 2,000 bytes over 20,000 calls, and does not cover every export of core (no decompose, general
  inverse, lookAt, curves' arc length or Catmull-Rom, most of bounds).
- `Sim.step` is measured with verify off, no recorder, and an outbox that is drained every tick.
- ARM is still not measured.
The next session is short on nothing but this: do not start part 10 before it.

NEXT: part 9, rest: the build stamps the proving hash and the page repeats it (plan.md section 3): `sim/proving/check.js`,
the build bundles it as ESM and imports it from a `data:` URL, runs 600 ticks, defines `__PROOF_HASH__`; `app/main.js` runs
the same in slices of about 20 ticks on timers (no stall of the loop), panel row "determinism" match or MISMATCH, `log.error`
on mismatch. Tests: in `app.test`, match in both browsers, and a page with an altered stamp shows the mismatch. Then part 10.

## Part 9, second session: the page checks itself (25 Dec 2026)
Done: `sim/proving/check.js`; the build bundles it, runs 600 ticks in Node and stamps the hash (`__PROOF_HASH__`, also
`build().proof`); the page repeats it after starting, 20 ticks to a timer, panel row "determinism" match or MISMATCH with both
hashes, `log.error` on a mismatch. Tests in `app` (match and mismatch, Chrome and Firefox) and `build` (the stamp is Node's
hash of 600 ticks). `npm test` 205 green in about 60 s; full `npm run prove` 247 breaks in 30 files, about 5 minutes. The built
page was looked at in a Chrome screenshot. Part 9 is done.
Weak:
- The mismatch path is shown with an altered stamp; no engine that really computes differently has been seen by the page.
- 600 ticks see less than ten minutes do: a difference that needs a rare input can pass the page's check.
- The check's time on a slow machine is not measured. A hidden tab throttles the timers, so it may stay "checking" for long.
  `createCheck` spawns the whole scenario in its first slice, the longest one.
- The verdict is not a line of its own in a fault report; only a mismatch shows there, through the log lines.
- The build now runs the simulation, so a fault in `sim/proving` or what it imports fails the build.
- The input allocation noted above is still unexplained.

NEXT: part 10 (jobs), plan.md section 14. The build's `bundle` takes a format now; the worker bundle stays `iife`.

## Part 10: jobs (26 Dec 2026)
Done: `core/errors.js`, `core/jobs/{protocol,executor,inline,scheduler}.js`, `platform/workers.js`, `app/{worker,jobs}.js`, the
build embeds the worker; the page's determinism check is a job; panel row "workers"; `?workers=off`; `ME.jobs`. `tests/jobs.test.mjs`
(one behaviour suite inline in Node, on real workers and inline in Chrome and Firefox; crash and hard cancel on real workers;
scheduler against a hand-driven transport; the real page with workers, refused, and switched off). `npm test` 228 green in about
55 s; full `npm run prove` 271 breaks in 31 files, 7 minutes. See plan.md section 10 "as built".
For later parts: part 11 loaders decode in jobs: add kinds to `app/jobs.js`; inline running is pumped from the loop's frame with
6 ms. Part 12: `soak.test` and a look at the panel in Firefox. `jobs.dispose` exists; nothing calls it in the page.
Weak:
- A worker that dies silently (`self.close()`, or killed for memory) raises no event: its job waits for ever unless hard
  cancelled. There is no per-job timeout.
- A stopped fault loop stops the inline pump too, so inline jobs stall behind the fault screen.
- Inline, a plain job that does not yield blocks the page for its whole length, and a hard cancel is only a soft one. Pass 10's
  and 16's jobs should be generators.
- On the inline fallback the determinism job's first slice (spawning the scenario) is far over the 4 ms slice; not timed.
- Jobs stop with the loop inline but not on workers. A job whose clone error happens at dispatch keeps nothing to retry.
- `run` with a transfer list detaches at dispatch, not at the call: a caller who reuses the buffer meanwhile gets a wrong
  payload without an error.
- One-shot screenshots with virtual time do not wait for workers, so the panel was seen with "match" only for `?workers=off`;
  "match" on workers is asserted by the tests, not looked at.

NEXT: part 11 (asset handles), plan.md section 14.

## Part 11: asset handles (26 Dec 2026)
Done: `assets/registry.js`, `tests/registry.test.mjs` (17 tests, among them a 2,000-step random acquire/release/retry run), guard
rule `load-state` (no import path from `sim` to the registry). `npm test` green; `prove -- registry` and `prove -- layers` clean,
full prove not rerun (no other source changed). See plan.md section 11 "as built", which also adds `rebuild()` for a lost device.
For later parts: nothing in the page uses the registry yet, so it is not in the bundle. The first real loaders (pass 2 GPU,
pass 10 decode jobs) make it, call `update()` once a frame and hand it `log` as `report`. `load` gets `desc`, not the key.
Weak:
- Proven only in Node, with scripted loaders. No real decode job or GPU object has been through it.
- A load that ignores its abort signal and never settles keeps its dependencies for ever (`report().abandoned` shows it).
- The second `acquire` of a name ignores its description, also if it differs.
- `update()` looks at every queued asset each time, and adding an edge to an existing asset searches its subtree for a circle:
  fine for hundreds, not measured for tens of thousands. Expansion and `rebuild` recurse along dependency chains.
- `rebuild` reloads everything, CPU-only assets too, and disposes values an aborted load may still be reading (they are dead
  after a device loss; another use would have to think again). Failed assets need `retry`.
- No "dispose all" for shutting down.

NEXT: part 12 (wiring and closing), plan.md section 14.

## Part 12: wiring and closing (26 Dec 2026)
Done: `tests/soak.test.mjs` (ten simulated minutes, the scenario under the loop and the built page; Chrome heap plus array
buffers grow about 0.1 MB, bound 1 MB); `hashState` keeps one buffer per simulation (it took about 260 KB per call; 0.14 ms for
the proving scenario here, software machine); panel row "keys"; fault reports say determinism and workers; `screenshot()` and
`memory()` in the harness; README and ARCHITECTURE. Panel (both browsers, `?workers=off`) and fault screen looked at.
`npm test` 251 green in 2 min 10 s; full `npm run prove` 307 breaks in 33 files, 10 min 13 s.
All twelve parts are built, and the three "Finished means" are tested: `determinism.test`, `alloc.test`, `file.test`.
`status` is deliberately not `complete`: the self-audit below found things this pass can still do better.
Weak:
- The soak counts Chrome only. Its bound would miss a leak under about 30 bytes a tick.
- The soak adds about 90 s to `npm test`, mostly waiting on the page.
- Items from earlier parts that still stand: ARM unmeasured; a recording grows without bound; replay cannot be played in the page.

NEXT (closing, second session; nothing else is owed), in this order:
1. A worker that dies silently (`self.close()`, killed for memory) leaves its job waiting for ever (part 10). The pass owns
   "errors that reach the caller": give the scheduler a heartbeat or an optional per-job time limit that ends in `crashed`
   and respawns, tested with the fault-injecting transport. A long, non-yielding job must not be killed by mistake.
2. Queued input allocates about 100 bytes a command inside a running scenario (part 9), cause unknown. Find it, or state in
   plan.md section 18 what was tried and what pass 24 must measure.
3. A stopped fault loop also stops the inline job pump (part 10): pump from a timer, or reject the jobs that wait.
Then write `complete` to `status`.

## Closing, second session (26 Dec 2026)
Done, the three items above:
1. A job on a worker has a time limit (`timeLimit`, default 120 s); past it the job fails as `crashed` and the worker is
   replaced. Tried on real workers that call `self.close()`, in Chrome and Firefox (plan.md section 10).
2. Queued input: cause found. Scalar arguments are boxed where `push` is not inlined, and rarely run code is interpreted.
   `input.pushAt` allocates nothing; `alloc.test` now queues a command in every counted tick (plan.md section 9).
3. After a fault the inline jobs are pumped from a timer.
`npm test` 256 green. A full `npm run prove` (11 minutes) flagged one break made stale by item 3, in `fault.breaks.json`;
fixed, and `prove -- fault` and `prove -- proof` are clean. Every other file was proven in that full run.
Weak (what a critic may hold against the pass):
- A silently dead worker is noticed only after its job's limit, two minutes unless the caller asks for less. A job that is
  honestly longer than that must say so, or it is killed.
- Determinism and allocation: x86-64 only; allocation counted in V8 only.
- A recording grows without bound, and the page cannot play a replay.
- The soak counts Chrome only and would miss a leak under about 30 bytes a tick.
- The registry has never held a real decoded or GPU asset; its first users are passes 2 and 10.

## Rework after the critique (26 Dec 2026)
All eight findings and the three smaller points were accepted; none is disputed.
| Finding | Settled by | Check that would have caught it |
|---|---|---|
| 1 recording allocates and grows | keyframe plus input in fixed typed arrays, no hashes between keyframes in the page, replay kept off the fault screen's text box, `npm run replay` | `alloc.test` and `soak.test` with recorder and a command every tick; `replay.test` bounded and mid-run; `app.test` plays a saved report |
| 2 no lookup by handle | `ctx.locate` / `ctx.has`; `world.get/has/getPrevious` refuse in a tick; the proving scenario follows friends | `schedule.test`, two tests; `alloc.test` runs it |
| 3 snapshots cannot be migrated | self-describing format 2, `restore(..., {migrate})`, defaults, list and static resources; the interner sentence is struck | `state.test`: older layout, list, static |
| 4 tick 0 in logs | `createLog({ tick })` | `app.test` reads ticks from the report |
| 5 counters unread | `app/watch.js`, report line `counters` | same test |
| 6 self-check takes the game down | caught, shown, logged | `app.test` with a job that does not exist (a rejection, not a throwing job: same path) |
| 7 guard is a ban list | allow list, scope aware; `structuredClone` excepted for `core/jobs/inline.js` | `layers.test` |
| 8 unwatched wiring | `npm run build:dev` | `app.test`: visibility reset, dev build refuses an undeclared emit (the finding named a write; same verifier call) |
| smaller | vec `scale/madd/lerp` take `(t, to)`; `plan.md` section 18 states the three-attempt limit; the built-page soak runs the proving scenario | `alloc.test` refuses an unmeasured vec function |

`npm test` 272 green; `npm run prove` 346 breaks in 33 files. `alloc-probe` warms up 16,000 ticks now: with 9,000, the
first keyframes' walk still made Chrome recompile the hot loops inside the count.
This session went past the 40-50 tool calls of plan.md section 0.

Weak:
- A keyframe walks and copies the whole state once a minute. Its cost in a large world was not measured (the critic's 36 ms at
  250,000 entities was a hash, which does more). Pass 16 or 29 should measure it, and could spread or lengthen it.
- A keyframe's size goes with the world, so a saved report of a large world will be large.
- The page's own path to `restore` with a recorder has no user until pass 29; it is proven in Node.
- The kernel probe is complete for vec only; other core modules are a chosen set.
- The earlier weak points on ARM, Firefox memory and the registry's lack of real assets still stand.

## Rework after the second critique (26 Dec 2026)
All five findings accepted; none is disputed.
| Finding | Settled by | Check that would have caught it |
|---|---|---|
| 1 order by name | a `structural` system conflicts with every system of its phase | `schedule.test`: the census under both names |
| 2 changes while recording | the world counts changes from outside a tick, `sim.changed()` for the rest; the recording starts over; verify mode faults an uncounted change and commands left between ticks. Job results: `input.pushData`, recorded (replay version 3) | `replay.test`, three tests |
| 3 unwatched lines | tests only | `registry.test` rebuild-then-land; `state.test` retired slot; `watch.test` (new) every row; `app.test` dead handle and pool size |
| 4 no game version | `new Sim(world, { version })`, in the snapshot (format 3), `doc.version` | `state.test` migrates by it |
| 5 hash inside a tick | the keyframe is copied, and hashed when the log is read; entity budget 50,000 in plan.md section 9 | `replay.test` |

`npm test` 283 green; `npm run prove` 379 breaks in 34 files.

For later passes (the critic's additions, not done here):
- Pass 2: `ME_FAULT.report()` is empty when nothing has thrown, and nothing offers to save one; a silent black screen needs both.
- Pass 4: nothing above `sim` can read component columns in bulk; extraction needs a sanctioned read view.

Weak:
- A resource or stream written from outside without `sim.changed()` shows in a release page only as a replay that differs.
- A change from outside drops the recorded history before it; one every tick costs a keyframe every tick.
- A recording holds every payload of its last two keyframes, with no byte limit.
- The 50,000 budget rests on timings from the build machine, not the 2200G.
