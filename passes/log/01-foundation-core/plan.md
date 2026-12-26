# Pass 01, foundation-core: plan

## 0. Session limit (owner's instruction, binds every later session of this pass)
- **At most 40-50 tool calls per session.** At call 35, start nothing new: finish or back out the current piece, commit, write `notes.md`.
- One part of section 14 per session. Parts are sized to fit; if one does not, commit what is green, write where you stopped, end.
- Read only what the part needs: this file's section 0, the sections the part names, `notes.md`, the files it touches.
- Commit each finished piece. Do not push.
- `notes.md` ends every session with: done, weak, `NEXT: part N, step ...`.
- Time limits of the tests (all sessions keep to them): `npm test` under 5 minutes, `npm run prove` under 30 minutes. A break on
  a slow test names it with `"test"`, so prove runs only that one.

## 1. What was measured and read (this machine, 25 Dec 2026)
Node 22.24.0 (V8 12.4), Chrome 159, Firefox 162, x86-64, 4 cores. ARM was not measured.

| Finding | Effect |
|---|---|
| 200,000 inputs per function: `sin cos tan asin acos atan atan2 exp log log2 log10 log1p expm1 cbrt sinh cosh tanh asinh acosh atanh pow **` do **not** all match between Node, Chrome and Firefox. Over 4,000 inputs Node and Chrome differ on 127 (sin) to 379 (exp). `hypot` differs in Firefox. `sqrt`, `fround` match. | Own transcendental functions. `Math` is allow-listed in pure code. |
| Chrome, `file://`: classic Worker from a Blob URL works; a module Worker fails with a console error. Firefox allows both. | Classic workers only. Never try a module worker. |
| No `SharedArrayBuffer`, not cross-origin isolated, in either. | Transfer only. |
| A strict CSP meta tag (`default-src 'none'`, inline script, `worker-src blob:`) works from `file://` in both, and also binds the worker (fetch refused). | The build ships it; "no fetching" is enforced, not promised. |
| A refused worker (`worker-src 'none'`) does **not** throw in the constructor: it fires an `error` event later, in both. | Workers need a ready handshake; queued jobs survive the failure. |
| `performance.now` steps: 0.1 ms Chrome, 1 ms seen in headless Firefox. | Frame timing must tolerate a coarse clock. |
| Allocation can be counted to the byte. With `--expose-gc --min-semi-space-size=256 --max-semi-space-size=256`, the growth of used heap over a loop reads exactly the empty-loop baseline for a clean loop (Node 2816, Chrome 16 with `--enable-precise-memory-info`) and about +32,000,000 / +16,000,000 for a million small objects. Without the *min* flag a scavenge hides the garbage. | The zero-allocation check, in both engines. |
| With inlining off, `x = f(x)` on doubles allocates per call (32 B Node, 24 B Chrome); returning a uint32 above the small-integer range allocates (8-9 B). Passing through a typed array never does. | The hot-path calling rule in section 4. |
| Default NaN here is `0xFFF80000...`; ARM hardware uses `0x7FF80000...`. | The state hash canonicalises NaN. |

Sources: ECMAScript, "Function Properties of the Math Object" (results are implementation-approximated; `+ - * / sqrt` are exact
IEEE 754): https://tc39.es/ecma262/#sec-math-object · V8 pulls in llvm-libc (https://raw.githubusercontent.com/v8/v8/main/DEPS),
a likely but unverified reason for Chrome differing from Node · fdlibm: https://www.netlib.org/fdlibm/ (Sun notice, free use with
the notice kept) · xoshiro128**: https://prng.di.unimi.it/xoshiro128starstar.c · XXH32:
https://github.com/Cyan4973/xxHash/blob/dev/doc/xxhash_spec.md · springs: https://theorangeduck.com/page/spring-roll-call ·
positional hashes: Jarzynski and Olano, "Hash Functions for GPU Rendering", JCGT 9(3) 2020 · dual quaternion blending: Kavan et al.,
"Geometric Skinning with Approximate Dual Quaternion Blending", 2008 · frustum planes: Gribb and Hartmann, 2001 · fixed step:
https://gafferongames.com/post/fix_your_timestep/ · conventions match glTF 2.0: https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html
(The last six were taken from memory of the papers except XXH32, xoshiro and springs, which were fetched. Check a formula against
its source when implementing it.)

## 2. Layers and files
Order, low to high: `core < platform < rhi < render < assets < scene < world < sim < game < app`. An import goes to the same
layer or a lower one. `core` (math, time, random, hashing, logging, job logic) and `app` (composition root, the only place that
wires everything) are new; part 1 adds them to `docs/ARCHITECTURE.md` section 1.

**Pure** layers: `core world sim game scene`. Their whole import closure may not reach `platform rhi render app`. So "downward"
alone does not let `world` import `rhi`. `assets/registry.js` is pure; GPU upload arrives later as loaders in other `assets` files.

```
src/core/     dmath.js vec.js mat4.js quat.js dquat.js bounds.js frustum.js curves.js springs.js
              hash.js rng.js time.js log.js errors.js jobs/{scheduler,protocol,executor,inline}.js
src/platform/ workers.js fault.js loop.js
src/assets/   registry.js
src/sim/      ecs/{schema,world,query,commands}.js schedule.js events.js input.js state.js (walk, hash, snapshot) replay.js
              proving/  (the labelled test scenario)
src/app/      main.js worker.js jobs.js diagnostics.js page.html
tools/        build.mjs layers.mjs browser/{chrome,firefox}.mjs golden/
tests/        x.test.mjs + x.breaks.json
```

**The guard** (`tools/layers.mjs`, parsing with `acorn` and a ten-line traversal of its own, not regular expressions) reports file, line and rule:
unknown folder under `src`; upward import; impure closure; dynamic `import()`; bare package import; in `core` and pure layers any
use of `Math` other than `Math.<allowed>` (`abs floor ceil round trunc sign min max sqrt fround imul clz32 PI E LN2 LN10 SQRT2`),
so aliasing and `Math['sin']` are caught too; `**` and `**=`; `Date performance window document navigator localStorage fetch
setTimeout setInterval requestAnimationFrame Intl crypto
globalThis self eval Function` (the last four would be ways round the list), `toLocale*`, `localeCompare`; outside `rhi`, `getContext` and
identifiers starting `GPU` or `WebGL`.
- Added in part 11: `load-state`, no import path from `sim` to `assets/registry.js` (section 11).
- Changed while building part 1: `acorn-walk` dropped, because it skips some identifier positions that the guard must see.
- Alternative: esbuild's metafile for imports plus regex for the rest. Lost: regexes misread comments and strings, and a check
  that can be fooled by spelling is half vacuous.

## 3. Build
`tools/build.mjs` exports `build({ root, out, dev })`; `npm run build` writes `dist/index.html`.
- esbuild, **exact** version, `package-lock.json` committed (the brain runs `npm ci` when it exists). Two bundles, both classic
  IIFE: worker first, its text embedded in the main bundle as a string through a virtual module; then main.
- Page order: doctype, `<meta charset>`, CSP meta, `<link rel="icon" href="data:,">`, style, DOM, **fault script**, main script.
  CSP: `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src blob:; style-src 'unsafe-inline';
  img-src data: blob:; connect-src data: blob:`.
- Reproducible: no time, path, host or git commit in the output; `absWorkingDir`; LF only (`.gitattributes eol=lf`); inputs in
  declared order; unminified (readable stacks in the owner's reports; code size is nothing beside assets). The build id is a
  hash of the input bytes.
- The build fails if inlined text contains `</script` or `<!--`, or the file exceeds 150 MB.
- The page is an ordered list of sections, so pass 10's asset blobs are one more section.
- `dev` sets `__DEV__` (verify mode on, section 8).
- At build the proving scenario runs 600 ticks in Node and the hash is stamped into the page; the page repeats it at start and
  shows match or mismatch. Every PC that opens the file then tests determinism.
- Alternatives: a hand-written module concatenator (no dependency): a correct one needs a parser and scope renaming, a second
  project. Vite/Rollup: more moving parts for one HTML file. ES modules with import maps of `data:` URLs: browser-fragile.

## 4. The hot-path calling rule (decided once, shapes every API)
In code that runs per entity or per frame:
1. No function takes or returns a double unless it is trivial. Numbers travel in typed arrays: `f(out, o, a, ao, ...)`, where the
   offsets are small integers.
2. Mutable numeric state lives in typed arrays, never in module-level `let`, closures or plain fields.
3. No closures, array/object literals, rest/spread, destructuring of fresh objects, `for..of` over non-arrays.
4. Integers passed as arguments stay below 2^30 (the small-integer range in Chrome).
Scalar forms (`dm.sin(x) -> number`) exist for cold code. The rule is not trusted: the allocation check (part 9) measures it.
- Alternative: vector classes or plain `{x,y,z}`, relying on inlining and escape analysis. Lost: measured allocation as soon as
  inlining fails, which depends on unrelated code size.
- Alternative: WebAssembly for the sim. Exact floats and no GC, but needs a second language and toolchain, and `sin`/`pow` must
  still be supplied by us. Lost; nothing here prevents a later WASM kernel behind the same typed arrays.

## 5. Math
**Conventions** (everything later depends on them): right-handed, +Y up, camera looks along -Z, metres, radians; matrices
column-major `Float64Array(16)` (GPU copies are f32 and camera-relative, pass 4); quaternion `[x,y,z,w]`; dual quaternion
`[real xyzw, dual xyzw]`; `mul(a,b)` applies b first; projection is **reversed Z, depth 0..1, infinite far** (a `-1..1` variant for
pass 2's fallback).

**dmath**: port of fdlibm: `sin cos tan` (with `k_*` and full `rem_pio2` for huge arguments), `asin acos atan atan2 exp log log2
(msun e_log2) pow cbrt hypot`. Bits are read through a shared `Float64Array`/`Int32Array` (little-endian asserted at boot). Special
cases follow ECMAScript where it differs from C (`pow(±1, ±Infinity)` and `pow(1, NaN)` are NaN). Both `sin(x)` and
`sinAt(out, o, src, s)`. Other functions are not offered until someone needs them, and the guard refuses the platform ones.
- Oracle: `tools/golden/dmath.c` compiles the **netlib C** (`gcc -O0 -ffp-contract=off -fno-builtin`) and writes, per function, a
  hash of results over a fixed input set (specials, subnormals, huge, near multiples of pi/2, random bit patterns) to
  `tests/golden/dmath.json`. The port is checked against the reference, not against itself. No gcc is needed to run tests.
  As built: `node tools/golden/dmath.mjs` downloads the sources (pinned by sha256, not kept in the repository), compiles and
  runs them; `tests/golden/dmath-inputs.js` makes the inputs for the generator, Node and the browser page. A break in a
  coefficient's *last printed* digit does not change the double, so the breaks change the fifteenth digit or so.
- Alternatives: own minimax polynomials (own error analysis, less trusted); rounding `Math.*` results to fewer digits (still
  diverges at rounding boundaries); fixed point (poor range, unusable for large worlds).

**vec2/3/4, mat4, quat, dquat** as `(out, o, ...)` functions: add sub scale madd dot cross length normalize lerp; mat4 multiply,
affine inverse, general inverse, compose/decompose, transform point/direction, lookAt, perspective, ortho; quat multiply, from
axis-angle, from Euler with a named order, from matrix (largest-diagonal branch), rotate vector, nlerp, slerp (nlerp below 1e-6),
integrate angular velocity, shortest arc. Dual quaternion: from rotation and translation `dual = 0.5 * (t,0) * real`; normalise by
`|real|` and remove the dual's component along real; blend with sign flip against the first bone; to matrix.

As built (part 4): `vec.js` exports `vec2 vec3 vec4`, written out size by size. Scalars come from arrays in anything longer than a
line or two (`(t, to)`); `perspective` takes `[fovY, aspect, near]`, `ortho` `[left, right, bottom, top, near, far]`. The `-1..1`
projection is reversed too (1 near, -1 far), so one depth compare serves both. `invert*` and `decompose` return false, leaving
the output alone, for a matrix that flattens space.

**Geometry**: AABB (empty = +inf/-inf), sphere; transform AABB by Arvo's method; union, contains, overlap; ray against AABB, sphere,
triangle, plane. Frustum: six planes from view-projection rows (`w±x`, `w±y`, near `w-z`, far `z` for reversed 0..1); a plane with
a zero normal (infinite far) is dropped; `aabb` test by the positive vertex returning outside/crossing/inside, with a plane mask so
a tree can skip planes already passed; `sphere` test.

**Curves**: cubic Bezier and Hermite (value, derivative), centripetal Catmull-Rom (Barry-Goldman, coincident points handled),
arc-length table with monotone lookup, monotone cubic keys (Fritsch-Carlson), standard eases.

As built (part 5): `bounds.js` exports `aabb sphere plane` and `ray*`; a frustum is 25 numbers (six planes and a live mask) and
`testAabb/testSphere` return -1 or the mask of planes crossed. Catmull-Rom is written out as a Hermite segment (the same curve as
the Barry-Goldman pyramid, which the test computes), so it needs no evaluator or derivative of its own; `p1 = p2` stays put and a
doubled end point mirrors its neighbour. Arc length is for Bezier segments (Hermite ones convert). Eases are chosen by number;
`out` and `inOut` are derived from `in`. A spring step is a 2x2 matrix that depends only on the spring and dt: computed once,
applied to many values.

**Springs** (exact, so frame rate cannot matter): damping `d = 4 ln2 / halflife`, `y = d/2`, `j0 = x-g`, `j1 = v + j0*y`,
`e = exp(-y dt)`, `x = e(j0 + j1 dt) + g`, `v = e(v - j1 y dt)`. Also under- and over-damped forms from frequency and damping
ratio, angle and quaternion springs, `damp(a, b, halflife, dt)`. `exp` is `dmath.exp`.

## 6. Time
`core/time.js`, state in a `Float64Array`: accumulator (in ticks), scale, paused, pending single steps, dropped ticks, tick.
- `advance(dtSeconds) -> steps`: `dt = clamp(dt, 0, 0.25)`; `acc += dt*60*scale`; `n = floor(acc + 1e-6)`; `acc = max(0, acc-n)`;
  `cap = min(40, ceil(5*max(1,scale)))`; above the cap, drop and count the excess. `alpha = acc`.
- **Display snapping**: period = mean of those of the last 31 raw deltas that lie near their median (a median of 1 ms clock readings
  is 16 or 17 ms, neither within 1% of 60 Hz; their mean is), snapped to 1/Hz (30 50 60 72 75 90 100 120 144 165 180 240 360)
  within 1%; a delta within 0.5 ms (1.5 ms if the clock is coarse) of `k*period`, k = 1..4, is replaced by it. The sum of
  (raw - snapped) is kept and repaid beyond half a tick, so game time cannot drift. Without this a 60 Hz screen alternates 0 and
  2 steps.
- Pause: no steps, alpha frozen; single step works while paused. Scale 0..8 changes the number of steps, never the step's length.
- A hidden tab resets the last timestamp; it does not catch up.
- Interpolation: components marked `interpolate` carry `prev` columns, bulk-copied at the start of each tick. Drawn value =
  `prev + (cur-prev)*alpha`, quaternions by shortest nlerp. Spawn and `teleport` set `prev = cur`.
- Alternatives: variable step (not deterministic); extrapolation instead of interpolation (overshoots on stops and hits).

## 7. Random and hashing
- `xoshiro128**`, state `Uint32Array(4)`, one **stream per system**, seeded by `XXH32(name, seed ^ k)` for k = 0..3 (all zero
  replaced). Adding draws to one system never shifts another. API: `u32()`, `intBelow(n)` (rejection, unbiased), `unitInto(out,o)`
  (53 bits), `fill(out, from, count)`, `rangeInto`, `gaussianInto` (Box-Muller with dmath), `shuffle`, `fork(name)`.
- Positional: `hash2At/3At/4At(out, o, seed, coordinates...)`, 2, 3 or 4 coordinates (pcg3d/pcg4d), the same integer math shaders
  can do later, for scatter. Written into a `Uint32Array`: a returned uint32 above 2^30 allocates.
- As built: `fill` and `rangeInto` give unit doubles (`rangeInto(out, o, bounds, b)`); `gaussianInto` keeps no spare value, which
  would be hidden state; a fork depends on names and seed only, never on what the parent has drawn.
- `XXH32` streaming over words, verified against vectors produced by the reference C.
- Alternatives: PCG32 (needs 64-bit multiply: slow in JS), `sfc32` (fine, but no jump function and weaker published analysis).

## 8. Entities, systems, events
**Schema** (per world, not global): `component(name, {field: type}, {interpolate, hash})`; types `f64 f32 i32 u32 i16 u16 i8 u8
eid`; no fields = tag. Up to 128 components (signature = 4 words). Variable data belongs in list resources. Components hold no strings: content is referred to by number.

**Entity handle**: `index (18 bits) | generation (12 bits) << 18`, below 2^30, 0 = none, up to 262,143 live. Free slots are a FIFO
ring. A slot whose generation reaches 4095 is retired (about 10^9 creations in total) and counted: a stale handle can never
become valid again. The entity table (generation, archetype, row, free ring) is typed arrays.

**Storage**: archetype tables in **chunks of 512 rows**, one `ArrayBuffer` per chunk, `cols[fieldId]` preallocated, `entities`
`Uint32Array`. Rows are dense: removal moves the archetype's last row into the hole. Emptied chunks are pooled. Growth never moves
a column that someone holds.

**Queries**: `world.query({all, any, none})`, created at setup, keeps its chunk list up to date on structural change. Iteration is
two plain loops; no iterator objects, no callbacks.

As built (part 6): emptied chunks are not moved to a pool. They stay at the end of their archetype's chunk list with count 0 and
are filled again first, so a query's chunk list only ever grows and keeps the order (signature, chunk number); a pool would make
that order, or the list's memory, depend on history. `world.ordered` is the archetypes by signature, for the walk of section 9.
`world.set` (outside a tick) writes the last tick's value too. Commands also snap an added component, not only spawn and teleport.

**Safe change while iterating**: inside a tick, only `ctx.commands` (`spawn(prefab) -> eid` reserved at once, `set`, `add`,
`remove`, `destroy`, `teleport`), stored in preallocated typed arrays and applied after each system, in issue order. Destroying
twice is harmless; acting on a dead handle is counted and, in dev, a fault. Direct structural calls inside a tick throw.
- Alternatives: sparse sets (cheap add/remove, but multi-component iteration jumps through indirection); bitmask over huge
  per-field arrays (simple, wastes memory and cache); immediate removal with backward iteration (order bugs, invalidates rows).

**Systems**: `{name, phase, reads, writes, after, before, run(ctx)}`; phases `input, think, act, move, resolve, late`, in that
order. Resources (singletons: typed arrays plus `walk`) are declared the same way. `build()` sorts topologically and fails in plain
words on: duplicate name, unknown dependency, cycle (printed), and **any two conflicting systems (write/write or read/write) in one
phase with no ordering path**. No hidden dependence on registration order.
- Access: `ctx.read(chunk, field)` / `ctx.write(chunk, field)` check the declaration (one bit test per column per chunk);
  `chunk.cols` is private and the guard enforces that. **Verify mode** (dev and tests) hashes every column and resource a system did
  not declare as written, before and after it, and names system and component on change; it also faults on NaN.
- Alternative: trust the declarations (they rot, and pass 4 parallelism or culling would rest on them).

**Events**: typed record channels, alive for one tick; `build()` requires the emitter before the consumer. A copy goes to an
outbox that presentation drains once per frame (battle staging needs this). Outbox overflow is counted and reported.

As built (part 7): `sim/sim.js` holds the world, systems, resources, channels, input, streams and the tick, so the tick is
state of the simulation, not of the clock. Access goes through `sim/ecs/context.js` (`read write resource resourceMut events
emitter`); channel columns are `channel.data`. A system that creates, destroys, adds, removes or teleports declares
`structural: true` and conflicts with every system of its phase (which entities exist is seen without declaring anything: a query's
counts and handles, `locate`, `has`); `set` through commands needs the
component in `writes`. A consumer of a channel nothing emits, and a system that both emits and reads one, are build errors.
Verify mode compares copies (no hash, so no collisions). Input is two buffers that change places, not a ring. The guard makes
`cols` and `world.apply*` private to `sim/ecs`; `sim/ecs/interpolate.js` computes drawn values.

**Input**: the sim sees only per-tick command records `{type u16, a i32, b i32, x f64, y f64, z f64}` in a typed ring. The
platform queues them; the clock hands them to the next tick.

## 9. State: hash, snapshot, replay
One function, `walk(world, visitor)`, visits everything that is state, in canonical order: format version, tick, schema
(see below: a layout description and the game's version), entity table and free ring, archetypes sorted by signature (row order, each hashed field by field id), random streams
by name, resources by name. **Hash, snapshot and restore are three visitors of the same walk**, so they cannot disagree about what
state is. Restore of a snapshot followed by N ticks must equal the uninterrupted run.
- Hash: two XXH32 lanes (64 bits, hex) over little-endian words; every NaN in a float column is written as `0x7FF8...`; -0 stays -0;
  unused rows and padding are never read.
- `hashSections()` returns one hash per component/stream/resource. **Desync finder**: two hash logs -> first tick and section that
  differ.
- Replay: `{build id, seed, commands by tick, hash every 60 ticks}`; playing it verifies itself. The fault report embeds it.
- Alternative: hashing JSON of the world: allocates, loses -0 and NaN, and says nothing about where it diverged.

As built (part 8): `sim/ecs/walk.js` is the world's part of the walk (only `sim/ecs` may reach columns), `sim/state.js` the
rest, `sim/replay.js` the recorder, player and desync finder. The hash is XXH32 over the very words a snapshot holds, so
it cannot see other state than a restore does. Also in the header: the seed, which a restore must match. Not state, and left
out: rows past the count, archetypes without rows, last tick's values (restore sets them to the current ones), events,
queued input. A stream that has drawn nothing is left out, being the same as one not made yet. A fork of a simulation's
stream is now kept by name (asking again continues it), which is how the walk sees it. Input x, y, z must be finite and
-0 becomes 0, so that a recording as text is exact. A run that failed is recorded up to and including the failing tick.

**Proving scenario** (`sim/proving`, labelled test content, never a game feature): about 1,000 wanderers using springs,
quaternions, dmath, positional hashes, events, scripted input commands, and steady spawn/destroy/add/remove churn across at least
four archetypes. Ten minutes is 36,000 ticks; a hash every 3,600.

As built (part 9, first session): `sim/proving/scenario.js`, `alloc.test`, `determinism.test`. Two changes to the check as
worded in section 14, both forced by measurement. V8 itself now and then puts something on the heap once, in one slice (an
empty loop shows it too), so the ten slices may be taken up to three times and one set must be exactly baseline throughout;
background compilation is off while counting. Input is queued between slices, outside the count: a rarely run `input.push`
stays in a slow compiler tier and costs about 100 bytes a command there (see below: this no longer holds). The build stamp and the page's self-check are not
built yet.

Input, settled at closing: queuing now happens inside the count, a command every tick. Two causes were found. Code run once
in 97 ticks is interpreted, where every double is boxed; that is V8, and nothing a held input does. And a call taking x, y, z
as arguments boxes each one that is not a small integer wherever it is not inlined, which is the hot-path rule of section 4
broken by the API. `input.pushAt(type, a, b, src, at)` reads them from a `Float64Array` and allocates nothing, also with
inlining off; `push` stays as the scalar form for cold code and copies into such an array (a plain array there made the
reads in `pushAt` box again). Pass 24 queues held sticks with `pushAt`.

As reworked after the critique: the recording starts from a snapshot (keyframe), renewed every 3,600 ticks, and keeps the one
before, in fixed typed arrays; the page takes no hashes between keyframes; `npm run replay` plays a saved report. Snapshots
(format 2) describe their own layout and `restore(..., {migrate})` adapts an older one by name (`sim/migrate.js`); a list
resource grows and is saved up to its count; a static one is not state. A system reaches another entity with
`ctx.locate(place, eid)`; `world.get/has` throw inside a tick.

After the second critique: the snapshot (format 3) carries the game's own `version`, given to `Sim` and shown to a migration as
`doc.version`; restoring another version needs a migration even when the layout is unchanged. There is no schema fingerprint.
A keyframe copies the state inside a tick and is hashed only when the log is read. The copy is still in proportion to the
world. Measured with proving wanderers (about 130 bytes each) in Node on the build machine, median, not a hardware claim:
0.08 ms at 1,000, 0.4 ms at 10,000, 1.6 ms at 50,000, 4 ms at 100,000, 12 ms (33 MB) at 250,000. **Entity budget: 50,000.**
Pass 16 measures a keyframe on the 2200G before going past it, and spreads it over ticks (or switches the page's recorder off)
if it does not fit.

## 10. Jobs
```
jobs.run(kind, payload, {priority = 0, transfer = [], signal}) -> {promise, cancel(), setPriority(n)}
job: run(payload, ctx) -> result | {result, transfer}   or a generator that yields between slices
```
- `core/jobs/scheduler.js` (pure): binary heap by (priority, arrival), **one job in flight per worker** so priority stays real;
  transports are plugged in. Pool size `clamp(cores-1, 1, 6)`.
- Messages: to worker `run{id,kind,payload}`, `cancel{id}`; back `ready{protocol,kinds}`, `ok{id,result}`, `err{id,error}`,
  `cancelled{id}`.
- Cancel: queued is removed at once; a generator is told between 4 ms slices (the worker yields through a `MessageChannel`); a
  plain running job has its result discarded; `cancel({hard:true})` terminates and respawns the worker.
- Errors reach the caller as `JobError{code: threw|crashed|cancelled|clone|unknown-kind|no-worker, message, stack}`. A crash rejects
  the running job, respawns (at most 3 times), then degrades. Transferred buffers are gone when a job fails: documented, tested.
- **Fallback**: constructor throws, `error` before `ready`, or no `ready` in 5 s -> inline executor on the main thread, the same
  job registry, pumped by the frame loop with a time budget. It uses `structuredClone(x, {transfer})`, so detaching and clone errors
  behave as with real workers. Queued jobs move over; none is lost. `?workers=off` forces it.
- A fault stops the loop but not the jobs: the inline pump then runs from a timer (added at closing).
- Jobs never feed the sim on their own timing: a result becomes state only through a command at a tick. A result enters as an
  input record with a payload (`sim.input.pushData(type, a, b, words)`, any length, recorded and replayed); a system of phase
  `input` reads `input.data[i]` and writes it where it belongs. Bulk content that does not decide the simulation (meshes,
  textures) goes through asset handles, not through input: a recording keeps every payload of its last two keyframes.
- Other changes from outside a tick (zone loading, the editor): the world's `spawn destroy add remove set` count themselves;
  whoever writes a resource or draws from a stream calls `sim.changed()`. A recording then starts over from a new keyframe, so
  what led up to the change is no longer in it, and a change every tick costs a keyframe every tick: what happens often must be
  input. Verify mode faults an uncounted change. Static resources are in no snapshot: they must follow from build and seed, or
  from state by code that runs after a restore (pass 15 decides how for streamed terrain).
- Both: workers on WebGPU and WebGL2 pages are identical; neither backend matters to this pass.
- Alternative: one new worker per job (start-up cost, no priority); several jobs queued inside each worker (priority inversion).

As built (part 10): a higher priority number runs first. A job hands result buffers over with `ctx.transfer(...)` instead of
returning `{result, transfer}`, which could not be told from a result of that shape. A job may also return a promise (decoders
will). The worker's text reaches the main bundle as the constant `__WORKER_SOURCE__`, not a virtual module, so the guard needs
no exception. Inline running starts when the last worker slot is gone; one bad worker of several is only dropped. A cancelled
running job is answered at once and keeps its worker until the worker replies. `fault.js` ignores `worker-src` violations: a
refused worker is handled. The determinism self-check is now the first real job, which also tests determinism in a worker.
`errors.js` is `core/errors.js`. The behaviour suite runs on test-only jobs (`tests/jobs/`), so none are in the game.
Added at closing: a worker that closes itself or is killed raises no event, and from outside a silent worker cannot be told
from one busy in a job that never yields, so no heartbeat could be trusted. Each job on a worker has a time limit instead
(`run(..., {timeLimit})`, default 120 s, `Infinity` for none), counted from dispatch; past it the worker is taken for dead:
the job fails as `crashed`, and the worker is replaced and counted like any crash.

## 11. Asset handles (`assets/registry.js`)
```
loader(type, {deps(desc), load(desc, {deps, signal}), dispose(value)})
acquire(type, key, desc) -> handle   release(h)   state(h)   get(h)   error(h)   retry(h)   whenReady(h)   update()   rebuild()   report()
```
States `queued -> loading -> ready | failed`, then `released`. Handle = slot and generation, below 2^30. The same type+key returns
the same handle with one more reference. Acquiring takes a reference on each dependency; ready only when all are; a failed
dependency fails the parent with the chain named; a cycle fails at once with its path. Release to zero aborts a load (a late value
is disposed), or disposes parents before children at `update()`. Completions apply in request order at `update()`, never from a
stray microtask. Double release and use of a stale handle are faults. `report()` is the leak report. The sim cannot see load state.
- Alternative: promises plus `FinalizationRegistry`: release at an unknown time is useless for GPU memory.

As built (part 11): "request order" holds among the loads that have arrived by one `update()`; holding back later ones for a
slow one would stall everything behind it. A value is kept by two counts, holders (`acquire`) and dependents, so releasing a
dependency nobody acquired is a fault too. An aborted load keeps its dependencies until it settles. `rebuild()` is new: section 17
promises device-loss rebuild and nothing above could do it. The layer guard refuses any import path from `sim` to the registry
(`load-state`), which is what "the sim cannot see load state" means in code.

## 12. Logging, faults, page
- Log: `{seq, tick, ms, level, channel, code, message, data}` in a fixed ring of 2,048; identical repeats collapse with a count;
  hot paths only bump typed counters. Console sink: warnings and errors only; `?log=debug` opens it. A clean start prints nothing.
- **Fault script**: separate, first, dependency-free, so a syntax error in the main bundle still shows. Catches `error`,
  `unhandledrejection`, `securitypolicyviolation`, boot failure and `fatal()`. Overlay says what broke in plain words, then stack,
  build id, browser, tick, state hash, last 50 log lines; buttons copy and save a report (Blob download). `textContent` only.
  The first fault is kept, later ones are counted; the loop stops.
- Page: the diagnostics panel (build id, tick, rate, determinism check, workers mode, pause/step/scale keys). It stays as a
  toggled panel when later passes add the canvas, so it is not a stand-in. `window.ME` is the driving interface for tests and the
  pass 5 hardware page.
- **Both backends**: nothing in this pass touches a GPU API. **Failure without WebGL2/WebGPU** is pass 2's; the fault screen is ready.

## 13. Browser harness (`tools/browser`)
`launch(kind, {flags}) -> {goto, eval, console, errors, requests, close}`. Chrome over `--remote-debugging-pipe` (DevTools
protocol), Firefox over WebDriver BiDi on Node's `WebSocket`; both prototypes were run during study. Binaries from `CHROME_BIN`,
`FIREFOX_BIN`, else the usual names. **A missing browser fails the test; it never skips.** Fresh temporary profile per launch.
- Alternative: puppeteer-core or playwright: solid, but a large dependency for some 100 lines, and playwright ships its own
  browsers. If the own driver proves flaky, this is the fallback; record it in notes.md.

## 14. Order of work: 12 parts, one session each
Every part: `npm test` green, `npm run prove` green for what exists, breaks written with the tests, commit, notes.
Test names are flat and unique. "Break" is what `x.breaks.json` must contain at least; each named test needs one.

| # | Part (sections) | Delivers | Check | Break it must catch |
|---|---|---|---|---|
| 1 | Guard and build (2, 3) | `package.json` + lock (esbuild, acorn), `npm run build`, `tools/layers.mjs`, `tools/build.mjs`, `page.html`, minimal real `app/main.js`, `.gitattributes`, ARCHITECTURE section 1. Also `tests/proof.test.mjs`: every test file has breaks whose `find` still matches exactly once (issue #1, found in seconds, not at closing) | `layers.test`: real tree clean, and fixture trees with each violation are each named. `build.test`: two builds from two different directories are byte-equal; page has CSP, no external URL | allow an upward edge; drop the closure walk; drop `**` rule; let `Math` be aliased; put `Date.now()` in the output; remove the CSP; make a `find` in a breaks file stale |
| 2 | Harness, log, faults (12, 13) | `tools/browser/*`, `core/log.js`, `platform/fault.js`, fault overlay, panel skeleton, `window.ME` | `file.test` in Chrome and Firefox: opens from disk, zero console messages, zero non-`file:` requests. `fault.test`: a thrown error, a rejection, a CSP violation and a broken main bundle each show on screen with their text; `log.test` in Node | add `console.log` at boot; fetch a URL; remove the rejection listener; let the ring grow without bound; stop collapsing repeats |
| 3 | dmath (5) | the port, golden generator and golden file, both call forms | `dmath.test`: every function matches the netlib-C hashes in Node; `dmath-browser.test`: same hashes in Chrome and Firefox | change one polynomial coefficient in its last digit; skip large-argument reduction; drop one `pow` special case; route one function back to `Math` |
| 4 | Vectors and random (5, 7) | `vec mat4 quat dquat hash rng` | identities and round trips against independent formulas (inverse*m = I, dq = matrix transform, slerp ends and halfway); xoshiro, XXH32, pcg3d against reference-C vectors; stream independence; chi-square on `intBelow` | swap an operand in quat multiply; drop the antipodal flip; change a rotation constant in xoshiro; use modulo in `intBelow`; share one stream between names |
| 5 | Geometry, curves, springs, time (5, 6) | `bounds frustum curves springs time` | frustum against brute-force projection of random points; arc length against fine subdivision; spring: 1 step of dt equals 10 of dt/10 within 1e-9; time: scripted delta sequences at 60/144/75 Hz with jitter, a 3 s stall, pause, scale, no drift over an hour | drop a frustum plane; Euler-integrate the spring; remove the step cap; remove snapping; never repay the snap remainder |
| 6 | Entity storage (8) | `schema world query commands` | random operation fuzz against a simple reference model (100k ops); stale handles; change during iteration; chunk boundaries at 511/512/513; retirement | forget the generation bump; wrong row fix-up on swap-remove; apply commands immediately; reuse a retired slot |
| 7 | Systems, events, input, loop (6, 8) | `schedule events input`, `platform/loop.js`, app loop running a tick and interpolating | order independent of registration; each build error named; verify mode catches an undeclared write; event order; prev/cur across spawn and teleport | skip the conflict check; skip the write check; keep events two ticks; do not copy prev; do not reset prev on teleport |
| 8 | State (9) | `state replay`, desync finder | same seed same hash, different seed differs; every field, stream and resource changes the hash; NaN payloads hash alike; restore + N ticks = straight run; desync finder names tick and section | leave the streams out of `walk`; skip NaN canonicalisation; hash unused rows; restore without the free ring |
| 9 | Determinism and allocation proof (4, 9) | `sim/proving`, build-stamped self-check in the page, fixes for whatever allocates | `determinism.test`: 36,000 ticks, the ten hashes equal in Node, Chrome, Firefox. `alloc.test`: after warm-up, 1,000,000 entity updates in 10 slices, each exactly baseline, in Node **and** Chrome, with an allocating control in the same run that must be seen | use `Math.sin` in one system (guard off in that fixture); allocate one object per chunk; return a double from a non-inlined kernel; unseeded value in a system; remove the control's allocation |
| 10 | Jobs (10) | `core/jobs/*`, `platform/workers.js`, `app/worker.js`, `app/jobs.js`, build embeds the worker | scheduler in Node with a fault-injecting transport (crash, silence, late reply); one behaviour suite run inline in Node and on real workers in Chrome and Firefox; refused workers (test page with `worker-src 'none'`) still finish every job | ignore priority; do not requeue on fallback; swallow worker errors; deliver a cancelled result; copy where transfer was asked |
| 11 | Asset handles (11) | `assets/registry.js` | scripted loaders: order, failure chain, cycle, release while loading, double release, 1,000 random acquire/release leaves nothing | skip dependency release; dispose children first; keep a late value; apply completions out of order |
| 12 | Wiring and closing | panel complete and looked at (screenshot, Read the PNG) in both browsers, `?workers=off`, ten-minute soak of the running page with flat heap, `README`/`ARCHITECTURE` corrected, full prove timed, critic-style self-audit against this file, `status` = complete | `soak.test`: heap after 10 simulated minutes of churn within a stated bound; panel shows match and workers mode | leak one command buffer per tick; show "match" without comparing |

As built (part 12): the built page's world is empty, so `soak.test` has two runs, both ten simulated minutes, counted in
Chrome with heap and array buffers together: the proving scenario under the real loop, clock and recorder (frames called by
hand), and the built page itself at speed 8. "Match without comparing" is caught by `app.test`. The drivers gained `memory()`
(Chrome) and `screenshot()` (both). `hashState` reuses one buffer per simulation. A fault report also says the determinism
verdict and how jobs run; the panel names its keys.

Part 9 is where "Finished means" is proven; parts 6-8 keep rule 4 so it does not become a rewrite. If part 9 finds allocation in
earlier code, fix it there, even if it costs a second session.
Parts 2 and 3 are the tightest. Part 3: fetch netlib sources with curl into a scratch directory, port file by file; if the budget
runs short, commit trig and the oracle first, then end. Part 10: scheduler and Node tests first, browsers second.

## 15. What fails, and how
| Failure | What happens |
|---|---|
| Workers refused or crashing | inline fallback, panel says so, jobs complete |
| Script or boot error | fault screen with report; never a blank page |
| Tab hidden, debugger pause, long stall | at most the step cap, the rest dropped and counted |
| Entity capacity or command buffer exceeded | buffers double (counted, logged); capacity 262,143 is a fault naming the spawner |
| NaN in state | dev/verify: fault naming system, component, entity; release: hash stays stable |
| Big-endian machine | refused at boot with a message |
| Missing browser on a build machine | test fails loudly |

## 16. World class versus merely working
| Merely working | World class | Part |
|---|---|---|
| Tests exist | every test proven able to fail, stale breaks found at once | 1, all |
| Bundle | byte-reproducible, network refused by policy | 1 |
| Errors in console | on-screen report the owner can save, with replay | 2, 8 |
| "Uses the same JS" | matches the C reference in three engines, self-tested on every PC | 3, 9 |
| `dt` accumulator | snapping to the display, no drift, no 0/2 stutter | 5 |
| Arrays of objects | chunked tables, handles that can never go stale silently | 6 |
| Declarations as comments | declarations enforced and ambiguity refused | 7 |
| A hash | snapshot, replay, and the first diverging component named | 8 |
| "Should not allocate" | byte-exact zero in two engines | 9 |
| Promise around postMessage | priority, three kinds of cancel, crash recovery, identical fallback | 10 |
| A cache map | dependency-correct release and a leak report | 11 |

## 17. What later passes get
Pass 2: `log`, fault screen, harness (add screenshots and GPU flags), `loop`, handles for device-loss rebuild. Pass 4: `bounds`,
`frustum`, interpolation columns, events outbox, the time API. Passes 15-16: jobs, positional hashes, f64 positions. Passes 24-26:
command records, replay, events, time scale. Pass 29: snapshot walk (a save file is a snapshot; it carries the game's `version` and
its own layout; pass 29 raises the version when data changes meaning and keeps the migrations).
Not in this pass, on purpose: extract/snapshot for drawing (pass 4), real input devices and storage (24, 29), asset decoding (10).

## 18. Known limits
- Determinism is proven on x86-64 only; ARM is covered by construction (IEEE operations, NaN canonicalised), not measured.
- Allocation is counted in V8 only; Firefox offers no count. Code still warming up allocates; the claim is steady state.
- `alloc.test` takes the best of three attempts of 1,000 ticks each: an allocation rarer than about once in 1,000 ticks can
  pass. A recording's keyframe (once in 3,600 ticks) is one such, by design: it walks the state and allocates a little.
  `soak.test` is what bounds what is kept.
- No frame rate is claimed.
