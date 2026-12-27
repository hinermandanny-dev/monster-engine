# Pass 02, foundation-gpu: critique

**Verdict: FAIL.** A lost device leaves every material over a registry asset broken (1). The two backends draw different depth
from the same calls (2). The shipped WebGL2 page records no driver error (3). One self-check step cannot fail (4), and
`npm run prove` did not pass (5).

## What was run
- `npm test`: 582 of 582 green, 5 min 3 s.
- `npm run prove`: **exit 1** (finding 5). The only faults listed were that one pair.
- Real-browser probes through the repository's own harness (Chrome WebGPU and WebGL2, Firefox WebGL2) for findings 1 to 3.
- Deliberate breaks in scratch copies, and each of the 268 refusal sites in `src/rhi` disabled in turn (finding 7).
- Pictures: contact sheets of all four conformance configurations and the screen shots. The configurations agree and nothing
  in them looks wrong. They are test patterns, so ART-BAR's look has nothing to judge yet.

## Findings, worst first

### 1. After a device loss, anything built over a registry asset is dead: black screen, and on WebGL2 not even a log line
`src/assets/gpu.js:71` answers a loss with `registry.rebuild()`, which **destroys** every asset texture and buffer and later
makes **new objects**. A bind group made from the old one stays, pointing at a destroyed texture.

Probe: acquire a `gpu-texture` (one green texel), make one bind group over it as a material would, draw, `debug.lose()`, wait for
`onRestore` and for the registry to say `ready`, draw again.

| Configuration | Before | After, `validate` on | After, `validate` off (the shipped page) |
|---|---|---|---|
| Chrome WebGPU | green | throws `destroyed: material: the texture of binding 0 was destroyed` | 0,0,0,0, three driver errors |
| Chrome WebGL2 | green | throws the same | 0,0,0,0, **0 errors logged** |
| Firefox WebGL2 | green | throws the same | 0,0,0,0, **0 errors logged** |

This breaks "Losing the device ... recovered in full", plan 12 ("need **no loss code at all**: their objects are the same
JavaScript objects") and ARCHITECTURE section 3. Also `onRestore` fires, and the game unpauses (`app/graphics.js`), before any
asset has been reloaded, and the registry announces no reload. Every material, mesh and effect of passes 4, 6, 10 and later would
have to compare `registry.get(h)` each frame and remake its groups: the rewrite the design says it avoids.

Why it passed: no test holds a bind group across a loss over an asset. `gpu-assets.test.mjs` checks only that assets load again,
and every conformance scene uses `restore` callbacks, not the registry.

**Fixed looks like:** asset objects keep their identity across a loss. The loaders give the texture or buffer a `restore` that
writes the bytes again (the rhi already supports this and awaits it before `ready`), and `registry.rebuild()` is not called for
them. A test on both backends draws through a group made once over an asset, loses the device, and gets the same picture.

### 2. A depth-only pipeline runs the fragment shader on WebGL2 and not on WebGPU
`src/rhi/webgl2/programs.js:26` always links `module.glsl.fragment` when there is one, also for a pipeline with no `fragment`
field. WebGPU then has no fragment stage at all. The program cache (`compile.js:28`) does not tell the two apart.

Probe: a module whose fragment stage discards where x < 4, a pipeline with `depthStencil` only, draw at depth 0.5, read depth:

| | left texel | right texel |
|---|---|---|
| Chrome WebGPU | 0.5 | 0.5 |
| Chrome WebGL2, Firefox WebGL2 | **0** (discarded) | 0.5 |

No error on either. This is exactly the depth prepass and the shadow caster for foliage (passes 4 and 7): one backend gets
cut-out shadows and the other solid ones, against "WebGPU may look better, never different".

**Fixed looks like:** a pipeline without `fragment` links the empty fragment shader (with its own program cache key), and a
conformance scene with such a module holds the two backends to one depth picture, with and without `fragment: { targets: [] }`.

### 3. The shipped WebGL2 page records no GL error, so one saved report cannot explain a black screen
`webgl2/backend.js:107-108`: `check()` returns at once unless validating. Apart from warm-up draws, nothing else calls
`getError`. Probe in Chrome, game boot path, `validate` false: after boot every `bufferSubData` was made to raise
`INVALID_ENUM` for a buffer upload and a frame was drawn. `describe()` then says `errorCount: 0, log: []`.

The pass names this as a hard part ("every validation error ... diagnosable from one saved report"). Plan 17 promises "logged
with the object's label, counted, in the report; never silent". By the plan's own research the 2200G runs WebGL2 by default.

Also promised in plan 10 and missing: "all features or extensions, all limits". The WebGL2 report lists only the extensions the
rhi asked for (`backend.js:167`; `getSupportedExtensions` is never called) and only the mapped limits. WebGPU likewise drops the
adapter's other features and limits.

**Fixed looks like:** without `validate`, GL errors are still drained at a cheap cadence (every so many frames, and always at
the end of the self-check) and logged as `driver`; `describe()` carries the full supported lists. A test with `validate` off
makes the fake driver raise and finds it in the report.

### 4. A check that cannot fail: "no error from the driver"
`src/rhi/probe.js:129-130` counts new entries in `diag`. On WebGL2 without `validate` nothing can add one (finding 3).
- Chrome, real driver, every indexed draw of the boot followed by `INVALID_ENUM` (four raised): the step says
  `expected [0], got [0], ok: true` and WebGL2 is accepted.
- `ok: raised === 0` replaced by `ok: true`: `rhi-boot.test.mjs` and `boot.test.mjs` stay 27 of 27, and the whole suite
  stays green. No break in any `.breaks.json` targets it.

**Fixed looks like:** the step asks the backend for its errors itself, and a test with a driver that draws rightly but raises
fails at this step, with a break.

### 5. `npm run prove` fails; one check depends on the machine's load
The full run (43 min, while I was running other work beside it) ended:
```
- tests/jobs.test.mjs: nobody noticed "the ready wait is one timer of 5 s again"
- tests/jobs.test.mjs: "a main thread busy for longer than the ready wait keeps its workers in chrome" never failed
```
`prove -- jobs` alone: idle machine, proven 4 of 4; with six busy processes beside it, the same two faults. So under load the
test passes with the fix removed. It is the check this pass added for pass 1's first debt.

**Fixed looks like:** the break is caught whatever the load. Drive the scheduler's injected timers in Node so that the order of
"timer fired" and "ready arrived" is chosen by the test, and keep the browser test as a smoke test.

### 6. `gpu-buffer` cannot load half of all index lists
`assets/gpu.js:36` creates the buffer at `data.byteLength`, and `validate.js:63` requires a multiple of 4. Probe, both backends:
`data: new Uint16Array([0, 1, 2])` ends `failed: tri: size 6 must be a multiple of 4`. Every uint16 mesh with an odd number of
triangles does this. **Fixed looks like:** the loader (or `createBuffer` with its writes) pads to 4, with that case tested.

### 7. Portable rules and refusals that no test holds
Each `fail(...)`, `refuse(...)` and `throw new RhiError` in validate, passcheck, copycheck, encoder, rhi, ring and uploads was
disabled alone and the 15 Node test files for the hardware layer run: **37 of 268 went unnoticed**. Plan 16 part 2 promises
"each portable rule refused by name on both". Two listed in plan 5, `shared-blend` and `depth-bias-clamp`, were then disabled
together and the **whole** suite stayed green (the only red was `proof.test` seeing its `find` text change).

Unheld (line numbers):
- `validate.js`: 29, 100, 111, 163, 170, 201, 211, 255, 259, 260, 286, 363, 370, 380, 395, 403, 430, 483
- `passcheck.js`: 17, 103, 113-115, 123 (all the resolve target rules), 159, 177, 183, 242, 247 (use of destroyed things), 325, 351
- `copycheck.js`: 14, 41. `rhi.js`: 375, 376, 495. `ring.js`: 92

The other 35 were not run against the browser tests. **Fixed looks like:** a row in the refusal tables for each, and breaks.

### 8. Two more breaks the whole suite does not notice
Applied together with those of 4 and 7: 581 of 582, the one red being `proof.test` again.
- `webgl2/replay.js:120`, `reference = 0;` removed: the stencil reference carries from one pass into the next on WebGL2, while
  WebGPU resets it. A silent backend difference. Needs a two-pass stencil case in a scene.
- `webgl2/readback.js:23`, the rounding term of `half()` removed: readbacks of half floats truncate. No test reads a value that
  is not exact.

Caught, as they should be: resets of viewport, depth range and blend constant, stencil left out of a copy, sampler LOD clamp,
3D copy slice, ring rotation, loss window, views not remade, vertex arrays, framebuffers and programs not dropped, WebGPU errors
and shader messages dropped.

### 9. Smaller
- `gpu-texture` with `mipmaps: true` and no `usage`, as the header of `assets/gpu.js` documents it (`usage?`), fails on both
  backends: the loader does not add `RENDER_ATTACHMENT` (`assets/gpu.js:46`). The test passes `usage: 0x10` by hand.
- From reading, not probed: `rhi.caps` and `rhi.formats` are fixed from the first device (`rhi.js:131, 388`). A recovery onto
  another adapter leaves them claiming what it may not have.

## For the next passes
- Findings 1 and 2 should be settled before anything is built on them; both get dearer with every material and pass.
- Pass 4 wants 100,000 instances. One `stream.alloc` is at most 256 KiB (`ring.js`), so instance data must be split over many
  draws or kept in buffers of the renderer's own. No rewrite, but plan for it.
