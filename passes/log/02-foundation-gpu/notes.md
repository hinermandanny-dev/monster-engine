# Pass 02 notes

## Part 1: debts and harness (done)
**Done**
- Debts from pass 1, each with tests and breaks: the ready wait is ten short timers in a row (`scheduler.js`, `READY_SLICES`);
  a cancelled job's unhandled rejection is no fault (`fault.js`, by name and code); the recorder copies payloads;
  `registry.update` allocates nothing when idle and is in the kernel probe; the zeroing in `List.push`, `seq.set` in
  `Channel.grow` and the four smaller lines of finding 4 are watched.
- A report with nothing thrown ("Report, no fault"), `ME_FAULT.save()`, a "Save report" button under the panel's rows.
- Page tests run with graphics: `WITH_GPU` in `tools/browser/launch.mjs` (`CHROME_GPU`; Firefox in a window on its own Xvfb).
  `tests/harness.test.mjs` checks all three configurations on screen, and that the plain headless browsers have none.
- `tools/png.mjs` (`encodePng`, `decodePng`, `pixel`), `until(page, expression)` in `launch.mjs`.

**Times** (this machine): `npm test` 306 tests, 2 min 55 s. Full `npm run prove` 406 breaks in 35 files, 16 min 25 s; after it
the button moved and two test helpers changed, and `fault`, `jobs`, `build` and `file` were proven again.

**Weak**
- Some page tests still sleep a fixed time and then expect something to have happened. Under load two such failed here and
  were made to wait for the condition (`until`); the thread suite's waits for "the job is under way" cannot be observed and are
  only longer (300 ms). Use `until` in new tests.
- `alloc.test` still launches Chrome without the GPU flags: it draws nothing, and its counts were measured that way.
- The "no graphics" tests show only that the APIs are missing; the screen that says so is part 11.
- The busy-start test adds 7 s per browser to `npm test`.
- Xvfb and the Firefox window are tried on this Linux machine only; Windows takes the headless path, untried.

**For later parts**
- Test names must appear literally in the test file (`tools/proofcheck.mjs`); `${kind}` only after "in ".
- `tests/build.test.mjs` runs the page against a fake DOM. A new DOM method used at boot (the canvas of part 11) must be
  added there; run the whole `npm test`, not only the files that look related.

## Part 2: interface and records (done)
**Done**
- `src/rhi/`: `types formats records cache diag validate rhi`. `createRhi` picks a backend (`auto` falls back with the reason,
  also when a device offers less than the portable limits). Every portable rule of section 5 that can be checked at creation
  or at a write is refused by name on both. Shared samplers, layouts and pipelines; owners and dependents counted; report,
  `describe()`, errors kept under the object's label.
- Both backends' resource half, earlier than planned (section 16, "As built"): buffers, textures of every format and shape,
  uploads, samplers, groups, modules, pipelines (WebGL2: epilogue, link, block and sampler places, block size check).
- `tests/fake/` (recording WebGPU and WebGL2 with real constants, `tools/gl-constants.mjs`); `tests/rhi*.test.mjs`, the last on
  the three real drivers.
- The real drivers found what the fakes accepted: no multisampled integers on WebGL2; no BC4/BC5 arrays and only whole-level
  ASTC writes on Firefox. All three are now rules on both backends (plan sections 5 and 8).

**Times:** `npm test` 356 tests, 2 min 55 s. Full `npm run prove` 456 breaks in 39 files, 15 min 41 s.

**Weak**
- Nothing is drawn yet, so no upload is verified by its content on a real driver: a wrong row length or a swapped face would
  only show on the fake. Parts 3 to 5 read the pixels back; until then treat the upload paths as accepted, not proven right.
- The real-driver test accepts pipelines but never draws with them; the GL epilogue and binding points are unproven there.
- GL binds buffers, textures and programs directly. Part 4 must send these through the state cache.
- WebGL2 `compile` links in a microtask, all at once: part 8 adds the one-per-poll and parallel paths and the warm-up.
- The rules for passes and draws (`baseVertex`, bindings against layouts, sampled-and-drawn, use of destroyed objects at
  submit) have no code yet: they come with the passes in parts 3 and 4.
- The largest-index check reads only data as it is written; a `copyBufferToBuffer` into an index buffer is not looked into.
- Nothing handles a lost device yet (part 10). `rhi` is not wired into the page (part 11).

NEXT: part 3 (WebGPU draw path: plan sections 6 and 14). Start at `src/rhi/webgpu/encode.js`; `tests/fake/rhi.mjs` gives an rhi
over either fake.

## Part 3: the WebGPU draw path (done)
**Times:** `npm test` 373 tests, 2 min 55 s. Full `npm run prove` 486 breaks in 41 files, 15 min 57 s.
**Done**
- `rhi/encoder.js`: pooled command encoders (an encoder is its own command buffer), one re-pointed pass per encoder, state
  rules, liveness of everything referred to at submit, skipped draws counted. `rhi/passcheck.js`: pass, draw, binding,
  feedback and readback rules, one module for both backends.
- `rhi/webgpu/encode.js`: kept pass descriptors, submit, readback (textures and buffers). Surface: configured while the
  backend is opened, so a canvas that refuses WebGPU falls back.
- `app/conformance/` (kit, runner, seven scenes: clear, orientation, winding, position, depth, offsets, groups), each with
  WGSL and hand-written GLSL, restorable. `tests/conformance.test.mjs` runs them on Chrome WebGPU, reads the screen after 3
  and 30 frames, and links every scene's GLSL on both real WebGL2 drivers. Pictures land in `dist/conformance/`; I looked at
  all of them and at the canvas.
- `tests/rhi-encode.test.mjs` on the fake, which now records encoders, maps buffers and has a canvas.

**Weak**
- WebGL2 has no encoder: `createCommandEncoder` there fails until part 4, and `rhi.surface` is null there.
- The GLSL links but has never drawn. Part 4 may find scene shaders wrong as well as backend code.
- The twin comparison and the difference pictures need a second backend: part 4.
- The allocation proof is part 7. Known for it: `passcheck` refills arrays by `length = 0` and `checkColor` uses `every`
  (validating only); WebGPU's `viewOf` asks the canvas for a view per pass (unavoidable).
- Without `validate`, a pipeline that does not fit its pass is the driver's to notice; WebGL2 will not.
- The surface has not been resized on a real driver, only on the fake.

NEXT: part 4 (the WebGL2 twin: plan sections 7 and 14). Write `webgl2/{stream,replay,state,present,vertex,targets}.js` to the
encoder shape in `rhi/encoder.js`; then run `tests/conformance.test.mjs`'s scenes there and compare with WebGPU's pictures.

## Part 4: the WebGL2 twin (done)
**Times:** `npm test` 401 tests, 2 min 57 s. Full `npm run prove` 547 breaks in 42 files, 16 min 32 s.
**Done**
- `rhi/webgl2/`: `stream` (recorded commands, numbers copied, grown and counted), `replay`, `state` (every GL state through
  one cache, `verify()` after each submit when validating), `pipeline`, `targets` and `vertex` over `idcache`, `present`,
  `readback` (pixel pack buffer and fence; depth copied aside and drawn into a float texture; bytes packed back into the
  texture's own format).
- Every scene gives the same pictures on Chrome WebGPU, Chrome WebGL2, Firefox WebGL2 and Chrome WebGL2 without
  `EXT_clip_control`; the screen is read after 3 and 30 frames on the first three. New scenes: `state`, `msaa`; `depth` also
  compares the depth buffer itself. I looked at every picture and at a screen shot.
- `tests/rhi-webgl2.test.mjs` on the fake, which now keeps GL state (`tests/fake/gl-state.mjs`).
- The real-driver test now writes and reads back every drawable colour format, layers of every shape, a small mip, two depth
  formats and two buffers: the upload paths part 2 could only accept are now proven by content (not the compressed ones).
- Four new portable rules (plan section 5). The real driver found one thing the fake accepted (the READ usage on an index
  buffer, plan section 16). The blit finding of plan section 1 did not reproduce; corrected there.

**Weak**
- Stencil, depth bias, per-target blend and mask, alpha to coverage, sRGB blending: set by the twin and checked on the fake
  only. Part 6's scenes are their first real drivers.
- Instancing, `firstInstance`, base vertex and the vertex formats have no real-driver scene yet (part 7). The first-instance
  uniform is set as `uint`; that naga emits it so is from reading, not from a run.
- A GL surface keeps its picture between frames; WebGPU's starts empty. A pass that *loads* the surface in a new frame would
  differ. Nothing does; `beginFrame` (part 7) is where a frame starts and could clear it.
- A blend constant outside 0..1 may be clamped by GL and not by WebGPU; `verify()` would report it. Part 6 should try it.
- `storeOp: 'discard'` leaves WebGPU zeros and WebGL2 undefined contents.
- Depth is read one layer and one copy at a time, making its textures and framebuffers each call: fine for tests, not for
  use every frame.
- The state cache and replay are not yet measured for allocation (part 7). `replay` and `vertex.bind` were written to make
  none; `verify()` and `state.blend` paths were not looked at with that in mind.
- Vertex arrays and framebuffers hold natives: part 10 must empty both caches, reset `state` and make `present` anew on
  restore. Recorded streams from before a loss are not yet dropped by generation (plan 7.2): part 10.

NEXT: part 5 (textures and samplers: plan sections 5, 7.6 and 9): every format, arrays, cubes, 3D, compressed, partial
updates, the four copies (`copy*` on the encoder, both backends), samplers, as conformance scenes.

## Part 5: textures, samplers and the copies (done)
**Times:** `npm test` 413 tests, 3 min. Full `npm run prove` 17 min; its one fault was a test name the proof check could not
find, after which `proof` and `rhi-copy` were proven again on their own.
**Done**
- The four copies on the encoder, both backends: `rhi/copycheck.js` (rules, the same for both), `webgl2/copy.js`, recorded and
  replayed in order. New portable rules in plan section 5.
- Six scenes, each probed texel by texel against a CPU model, same pictures in all four configurations: `formats` (every
  sampled format, fetched), `samplers` (addressing, mag and min, level clamps, implicit level, comparison), `shapes` (array,
  3d, cube; layers, faces and level 1 drawn into), `updates` (layouts and partial writes), `compressed` (all 16 formats, four
  levels, partial, array, cube; blocks made in `scenes/blocks.js`), `copies` (all four, sRGB, depth, 3d, cube, compressed
  from a buffer). I looked at the pictures.
- A test says the format scenes name every format of the table.
- Found by `verify()`: Chrome's `deleteTexture` can leave a 3d texture on unit 31 in its record of bindings. The state cache
  now unbinds textures by hand.

**Weak**
- Filtering: anisotropy is set and never seen to do anything; linear comparison (PCF) is not probed, because what it gives is
  the driver's to choose; linear filtering of float formats has no scene.
- Compressed blocks use one mode per format. That shows the bytes arrive where they should, not the drivers' decoders.
- Each copy makes a small region object or two in the front (WebGPU also makes descriptors). Copies are not meant for every
  frame; if pass 10 copies every frame, part 7's allocation proof should include them.
- Nothing copies to or from the surface. A copy into an index buffer still escapes the largest-index check.
- The copy framebuffers are two more natives for part 10 to make anew (`copies.dispose()` drops them).
- The sRGB copy is proven on three software drivers only; a blit that decoded and re-encoded on real hardware would be exact
  for 8 bits, but that is reasoning, not a measurement.

NEXT: part 6 (targets and mips: plan sections 7.5 and 9): MRT, blending, masks, alpha to coverage, stencil, depth formats,
mip generation (`generateMipmaps` on the encoder), sRGB and HDR, as scenes. `over()` in `scenes/common.js` draws a fetch or a
sample over a viewport; `image()` is the CPU model the probes come from.

## Part 6: targets and mips (done)
**Times:** `npm test` 427 tests, 2 min 45 s. Full `npm run prove` 599 breaks in 44 files, 16 min 33 s; after it one probe was added
to `blending`, then `npm test` and the conformance proof (45 breaks) were run again.
**Done**
- `rhi/mipmap.js`: `mipmaps: true` on a texture and `encoder.generateMipmaps(texture)`; 2d, arrays, cubes, 3d, box weights
  right at odd sizes, linear light for sRGB, the same on both. Pipelines built when the texture is made; its passes and groups
  go with it. The rhi's own objects are counted apart (`report().internal`).
- `depthSlice`: drawing into a slice of a 3d texture, both backends (not in the plan; 3d levels need it).
- Seven scenes, same pictures in all four configurations: `targets` (four kinds at once, own masks and blend), `blending`
  (every factor and operation, masks, constant, HDR), `srgb` (encode, linear blend, decode, HDR formats), `stencil` (both
  formats), `bias` (all five depth formats), `coverage` (alpha to coverage, store then load of samples), `mips`. I looked at them.
- Firefox found what ANGLE forgave: `verify()` asked for the stencil reference of an incomplete framebuffer, which is a GL error
  there, and of one with no stencil, where the answer is 0.
- The open question of part 4: a blend constant outside 0..1 behaves the same on all three drivers. No rule needed.

**Weak**
- 24 bit and stencil formats are still not read back to the CPU. Scenes test them; nothing yet needs the bytes.
- Cube levels are made by sampling along the direction of each texel; exact on three software drivers at 5x5, not measured on
  large faces or on hardware.
- Mips of rg11b10, rgb10a2, r8, rg8, rg16f and rg32f have no scene of their own (same code, other format).
- `generateMipmaps` makes a bind group and a view per level and face on first use of a texture. Meant for load time; part 7's
  allocation proof should show that a repeat on the same texture allocates nothing before anything calls it every frame.
- Alpha to coverage is only held to "about alpha times four": the sample pattern is the driver's.
- Firefox's sRGB encode rounds 187.52 down (llvmpipe). Probes near such edges need their byte tolerance.

**For part 10:** compile the rhi's own pipelines before `restore` callbacks run (a callback that writes level 0 asks for the
rest); the groups `mipmap.js` keeps per texture are records and come back with the others.

NEXT: part 7 (geometry, ring, uploads: plan sections 7.5 and 8): every vertex format, instancing, `firstInstance`, base vertex,
`ring.js`, `uploads.js`, `beginFrame` (which may clear the GL surface, part 4's note), the allocation proof on both.

## Part 7: geometry, ring, uploads (done)
**Times:** `npm test` 462 tests, 2 min 57 s. Full `npm run prove` 633 breaks in 46 files, 18 min.
**Done**
- `rhi/ring.js` (`rhi.uniforms`, `rhi.stream(usage)`), `rhi/uploads.js` (`rhi.uploads`), `beginFrame`/`endFrame`, the surface
  empty at the start of a frame on both backends.
- Scenes `vertex` (all 31 formats, byte by byte for integers), `instances`, `ring`, `uploads`, same pictures in all four
  configurations; I looked at them. Each configuration is also checked for the empty surface of a new frame.
- `tests/rhi-frame.test.mjs` (both fakes), `tests/rhi-alloc.test.mjs`: a warmed frame of 2,000 draws with ring, streams, an
  upload under way and `registry.update` grows the heap by exactly nothing on both, with and without inlining.
- Allocations found by that proof and removed (plan, "as built, part 7"): closures in the ring and in the WebGPU write,
  finish and submit paths; the encoder pool; lists in replay and present; boxed floats in the recorder and state cache; an
  iterator in `registry.update`.

**Weak**
- The allocation proof runs over fakes made inert at frame time: what a real browser allocates inside its own calls is not
  in it. It leaves out a changing blend constant and depth range (16 bytes a number on WebGL2), and copies, mip generation,
  readback and `verify()`. It depends on warm-up: with much less of it, V8's lower tiers box a few numbers a frame.
- The upload queue has no aging: a stream of urgent writes can hold a low one back for as long as it lasts.
- The budget counts the bytes written, not what a driver does with them; 4 MiB is a guess until pass 5 measures.
- A texture upload is cut to block rows, never narrower: with a budget under one row (16 KiB at 4096 rgba8) a pump writes one.
- The ring keeps the pages a heavy frame made for ever.
- `uploads.buffer` has no `dataOffset` or `size` as `writeBuffer` has: it takes a whole view or ArrayBuffer.
- Nothing restarts uploads or empties the rings after a loss yet.

NEXT: part 8 (pipelines: plan section 10): parallel compile and one-per-poll on WebGL2, warm-up draws, progress, failures,
block size check. `webgl2/backend.js` `compile` links everything in one microtask today. The dummy textures of the warm-up are
also the answer to an unbound slot.

## Part 8: pipelines (done)
**Times:** `npm test` 472 tests, 2 min 58 s. Full `npm run prove` about 25 min (18 at part 7); its one fault was a break the new
cancel path had made unnoticeable, after which `rhi.test` was proven again on its own.
**Done**
- `rhi/webgl2/compile.js`: pipelines built from a timer, one finished a step; `KHR_parallel_shader_compile` polled, else one
  program compiled a step; destroy cancels; a lost context fails what waits.
- `rhi/webgl2/warm.js`: one draw of the pipeline's own state into 4x4 targets of its formats, stand-in textures of each declared
  kind. An error it raises fails the pipeline, which refuses on WebGL2 what WebGPU refuses at creation.
- A block, loose uniform or attribute that nothing gives is refused by name. A misfit block, output type and missing attribute
  are refused on all three real drivers (`rhi-browser.test.mjs`).
- `pipelinesReady` progress only goes forward, also when more pipelines are asked for during it.
- `tests/rhi-pipeline.test.mjs` on the fake; the conformance suite runs every scene through the warm-up.
- Two faults the real drivers showed. (1) Chrome drops a global BLEND switch that repeats the last global one after indexed
  calls: a pipeline without blend drew blended. It was there before part 8 and the warm-up exposed it (scene `targets`); the fake
  now does as Chrome does. (2) A WebGPU pipeline failure was kept under code `0` (a DOMException's numeric code): `codeOf`.

**Weak**
- The parallel path has run on the fake only: neither driver here has the extension.
- Whether one degenerate triangle makes ANGLE on Direct3D build what play will need is from its documentation, not measured.
- One pipeline a step costs at least the browser's timer clamp (about 4 ms) each, and a background tab slows timers to about a
  second: a few hundred pipelines would then load very slowly. A time budget per step would answer both.
- A warm-up reads `getError` twice, a round trip each. Meant for load time.
- `present`, readback and copy programs of the backend's own are still built at first use (small, but not warmed).
- `verify()` looks at blend state of target 0 only, which is how fault (1) went unseen: nothing reads targets 1 to 3 back from
  the driver except the pictures.
- Recompiling after a loss, and emptying the compiler's list then, are part 10's. The warm-up's stand-ins must be dropped there.

NEXT: part 9 (compute and timing: plan section 9): compute, storage, indirect draws and their flags, timestamps on both.

## Part 9: compute and timing (done)
**Times:** `npm test` 490 tests, 2 min 57 s. Full `npm run prove` 681 breaks in 48 files, 25 min 12 s (limit 40).
**Done**
- `encoder.beginComputePass` (`setPipeline`, `setBindGroup`, `dispatchWorkgroups(Indirect)`), `drawIndirect`,
  `drawIndexedIndirect`; rules in `passcheck.js`. WebGL2 refuses each by the flag's name, validating or not.
- Storage layout rules (no writes from a vertex shader, per-stage counts, sizes) and four new portable limits.
- Pass times by name in `rhi.timings` and `describe()`: `rhi/timing.js`, `webgpu/encode.js`, `webgl2/timer.js`. The plan's
  one query set and ring of three became a batch per command buffer (plan section 9 says why).
- Scene `compute` (WebGPU only): arguments written by one kernel, quads written by the next and drawn from them, first
  instance and base vertex from the buffer, a storage texture. I looked at both pictures. The conformance test lists what
  each configuration lacks, so a lost flag fails.
- On real drivers: times in Chrome on WebGPU (80 million loop steps took 37 ms on SwiftShader) and on WebGL2 (ANGLE answers
  timer queries); Firefox has no timer and gives none. `tests/rhi-compute.test.mjs` covers the rest on the fakes.

**Weak**
- Chrome's WebGL2 times on SwiftShader are microseconds for four clears: the path runs, and nothing shows the numbers mean
  anything. Disjoint has run on the fake only.
- A command buffer with a timed pass that is finished and never submitted keeps its batch for good (WebGPU only). After eight
  such, passes go untimed and `stats.untimedPasses` counts them. Nothing does that today. **Part 10** must give back the
  batches of command buffers it drops after a loss, and make query sets and GL queries anew.
- A timed frame allocates (`mapAsync`, the mapped range, two closures): the allocation proof has no timers, and no compute.
- One resource used two ways within a dispatch is left to WebGPU's validation; only `validate`'s error scope names it, and
  only by command buffer.
- Indirect arguments are the GPU's: a count that leaves a buffer is the driver's to notice.
- `describe()`'s `pipelines` counts compute pipelines with the render ones.

NEXT: part 10 (loss and restore: plan section 12).

## Part 10: loss and restore (done; notes written by the next session)
**Times:** full `npm run prove` of the tree at the end of part 10: 710 breaks in 51 files, 40 min 45 s, all proven.
**Done** (see the plan, "as built, part 10"): `rhi/loss.js` (a loss throws the backend away and opens a new one; a stand-in
takes the calls meanwhile), `assets/gpu.js`, the loss suite (`tests/loss.test.mjs`: every scene, four configurations, a
spread of eight operations each, the moments between operations, a real GPU process crash), `tests/rhi-loss.test.mjs`.

**Every operation (`ME_LOSS=all`):** Chrome WebGPU passed, every scene at every operation, in 11 min 42 s (with the WebGL2
run beside it). **Not finished:** Chrome WebGL2 was stopped at 18 min with no result, and Firefox and no-clip-control were
not run; on those three only the spread of eight is proven. Part 12 should run them one at a time, or a few scenes a call.

## Part 11: boot, diagnosis, page (done)
**Times:** `npm test` 572 tests, 6 min 20 s to 8 min here. `boot` and `rhi-boot` proven (28 breaks, 7 min), `surface` proven.
**Done**
- `rhi/boot.js` and `rhi/probe.js`: each backend draws a clear, an indexed textured pair of quads with a dynamic offset and a
  depth test, offscreen and onto the canvas, and both are read back (`rhi.readCanvas()` is new). WebGPU that fails is given up
  for WebGL2 on a fresh canvas, with the step, expected and got. No backend: fault screen with every step and log.
- `app/graphics.js`: the page's canvas, asset registry and frame; sizes from `platform/surface.js`; the simulation pauses
  while graphics are lost; given up: fault screen with reload links. `?backend ?validate ?conformance`; report and panel rows.
- `tests/boot.test.mjs` on the built page in three configurations; `tests/rhi-boot.test.mjs` on the fakes.
- Two faults the tests found. (1) The page's `body` had a background, painted over the canvas behind it: the game's picture
  would never have been seen, and looked right because both were one colour. (2) Dynamic offsets as a plain array: only
  `validate` refuses it, WebGL2 draws with it, WebGPU throws. The self-check found it in its own first run.

**Weak**
- That second one is a class: a per-draw mistake behaves differently on the two backends when `validate` is off, which is the
  shipped page. It is how section 10 was designed (checks cost time); run new drawing code with `?validate` or the dev build
  on both. The WebGPU fake accepted the plain array.
- The self-check covers little: no compressed, float or multisampled formats, no instancing. It catches a driver that draws
  nothing, turns the picture or ignores depth or offsets; not one that is wrong in one format.
- It reads the canvas in the task that drew it. A picture lost between that and the screen (Chrome's blit trap) is caught only
  by the screenshot tests, not on a player's machine.
- Its 30 s timeout is a guess. A very slow first shader compile would give up a good backend.
- `rhi.createRhi`'s own `auto` (no self-check) is still there for tests; the game goes through `bootRhi`.
- A resize is tried by changing the canvas's CSS size, not the real window; `devicePixelRatio` other than 1 is tried only on
  the stand-in window of `surface.test.mjs`. Where a browser cannot say device pixels, a change of the ratio alone is not seen.
- `?conformance` runs while the game loop clears the screen; on a slow machine it is slow and says only "running".
- The bundle now carries the conformance scenes, whose tables are made at load (tens of ms in Node) on every start.

**Proof time is a risk:** the brain gives `prove.mjs` 60 minutes (`tools/brain/run.mjs`); it is now about 48. Part 12 and later
passes must give breaks a `"test"` field where they can, and keep new browser tests with many breaks short.

NEXT: part 12 (stress and closing: plan section 16): browser leak run counted from outside, soak with rendering and losses,
ARCHITECTURE section 3's sentence on loss corrected, `npm test` and `prove` timed, self-audit, `status`.

## Part 12: stress and closing (done)
**Times:** `npm test` 582 tests, 6 min 9 s (limit 8). Full `npm run prove` 753 breaks in 55 files, 30 min 54 s (limit 40),
all proven. It was run before the last two changes (`verify()`, upload patience); after them every file whose breaks touch the
changed code was proven again on its own (`rhi-frame`, `rhi-webgl2`, `conformance`, `rhi-alloc`, `rhi-loss`, `rhi-mips`), and
`npm test` is of the final tree.

**Done**
- Browser leak run counted from outside and a soak with some hundreds of losses, three configurations (`leak.test.mjs`); they
  led to a program kept per set of binding points (not per layout), and `dispose` giving back timers and the empty vertex array.
- `docs/ARCHITECTURE.md` section 3 says how loss is recovered as built.
- Offsets in a plain array are refused on both backends also without `validate`; quick pipelines are built several to a step.
- Loss before **every** operation (`ME_LOSS=all`), which part 10 left open: passed on Chrome WebGL2 (20 min), Firefox WebGL2
  (12 min) and Chrome WebGL2 without clip control (19 min); Chrome WebGPU passed in part 10. These ran on the tree before the
  last two changes; `npm test` runs the spread of eight on the final one.
- `verify()` reads the blend equations, factors and write mask of all four targets (it read target 0 only, part 8's weak point).
- A slow upload gets a slice after 60 pumps without one, so endless urgent writes cannot hold it back (part 7's weak point).
- Self-audit against this plan and the pass file. Looked at: every conformance picture of the four configurations (contact
  sheets) and the screen shots of the built page, before the loss, after it and at a clean start.

**Weak** (what is still true at the end of the pass)
- Nothing has run on a GPU. ANGLE on Direct3D, Mesa on AMD, real parallel compile, real timer values, warm-up cost and the
  30 s self-check timeout are first met on the hardware page (pass 5).
- WebGPU is Chrome on SwiftShader only.
- Whether blending is **on** for targets 1 to 3 cannot be asked of GL (no indexed query on either driver), so `verify()` does
  not see it; only the pictures do.
- Without `validate` (the shipped page), many per-draw mistakes behave differently: WebGPU refuses and logs, WebGL2 draws.
  Develop new drawing code with the dev build or `?validate`, on both backends.
- The self-check of boot draws little: no compressed, float or multisampled format, no instancing.
- 24 bit and stencil depth are not read back. The uniform ring keeps the most pages any frame ever took.
- Some page tests still wait a fixed time (part 1); use `until` in new ones.

NEXT: nothing of the plan is left. The critic.

## Rework after the critique (done)
Every finding is settled. Each has a check, and breaks for it.

1. **Assets across a loss.** The design was wrong, not a line of it: `registry.rebuild()` made new objects. The loaders now
   give each buffer and texture a `restore` that asks for the bytes again; `rebuild()` and its two tests are gone, having no
   other user. Held by `loss.test` (a group made once over assets, three configurations, `validate` on and off, and a loss
   while loading) and `gpu-assets.test`.
2. **Depth-only on WebGL2.** No `fragment`, no fragment shader, with its own program key; scene `depth-only`. The same class
   the other way (a fragment stage without GLSL under `targets: []`) is now refused.
3, 4. **Driver errors.** See plan section 10. `boot.test` has a real driver that draws rightly and raises.
5. **The load-dependent proof.** The order of "timer fired" and "ready heard" is chosen by a Node test; the page test is a
   smoke test whose break does not turn on that order (a deadline by the clock). Proven idle and beside six busy loops.
6, 9. Odd uint16 index lists are padded to 4; mipmaps need no usage said; a recovery onto a device that offers less than
   `rhi.caps` or `rhi.formats` said is refused and ends on the reload screen.
7. **Unheld refusals.** `refusals.test` runs the layer's Node tests under block coverage and names any refusal never reached.
   Coverage cannot see a refusal shadowed by a second one, so each of the 270 sites was also disabled alone once (scratch
   script, not kept): one was unheld (`beginFrame` after dispose), and has its row. `msaa-write` and `msaa-read` could never
   fire (such a texture has neither copy usage, `msaa-usage`) and are removed.
8. **Stencil reference** is held by the `stencil` scene. **`half()`**: the finding's "readbacks of half floats truncate" does
   not hold on a driver: GL reads a half target out as exactly the stored half, so the rounding term could not change a byte.
   It is removed, and every one of the 65536 halves is held to come back as itself (`rhi-webgl2.test`).

**Also.** The leak run warms the uniform ring before it counts, as the soak did: the new scene changed the shuffle, and a
page more in one of the three sets read as a leak.

**Times:** `npm test` 604 tests, 7 min 30 s (limit 8: little room left for new browser tests).

**For pass 4** (from the critic): one `stream.alloc` is at most 256 KiB, so 100,000 instances go in several draws or in
buffers of the renderer's own. An asset's value keeps its identity, so materials may make their bind groups once.

## Closing the rework (done)
The session above ended without a full proof and without `status`. The full proof, run afterwards, was red:
- The break "the canvas is emptied outside the frame that draws it" went unnoticed. The check asked from a `setTimeout(0)`,
  which a late animation frame can overtake. It now asks in a microtask, as the resizing callback ends. With the break in,
  all three resize tests were red in 6 of 6 runs, idle and beside six busy loops.
- `fault.test` was "not green to begin with" that once. **Not explained and not fixed:** the proof does not say which test
  failed; it passed alone, 4 times beside eight busy loops, and in the second full proof. It still has fixed waits (part 1's
  weak point); if it recurs, look there first.

**Then, on the final code:** `npm test` 604 of 604 (7 min 26 s). Full proof: 786 breaks in 56 files, all caught, 36 min 28 s
(the brain stops it at 60). It ran from a scratch copy of `prove.mjs` that only also prints times and a failing base run.

## Second rework, after the second critique (done)
Every finding is settled; each has a test that fails without its fix, and breaks for it. No finding is disputed.

1. **A browser that never answers.** `rhi/deadline.js`: 10 s for an adapter and for a device, 30 s without any answer from a
   recovering device's pipelines or checks. Boot falls back and names the call; recovery counts a try and ends in `dead`; the
   report says what is waited for. Beyond the finding: the same hang was possible after the device opened (a pipeline or an
   error scope that never answers left "restoring" for good).
2. **Destroyed sampler.** Bind groups hold their samplers. Scene `held` draws it on every configuration and under the loss
   suite. Beside it: a group of a destroyed buffer or texture was made again after a loss and logged "not restored"; skipped.
3. **Backends refusing alike.** The three rules, and others of the same kind found by reading WebGPU's rules (plan section 5).
   `rhi-browser.test` takes every format with every allowed use to the three drivers. One rule I wrote and removed: the
   per-format alignment of colour bytes cannot push 4 targets past 32 bytes when the plain sum fits (all orders tried).
4. **bgra8unorm.** An attachment may be made in the surface's format. Chrome here is told to prefer `bgra8unorm` in one test,
   so the resolve into such a screen runs on a real driver.
5. **The seven breaks.** A test and a break each.
6. **Smaller.** A failed restore fails the asset (`broke` in the registry's load context). Mipmaps wait for their own
   pipeline (`rhi.mipmapsReady`).

**Found on the way:** Firefox empties the general `UNIFORM_BUFFER` binding when a buffer at any numbered point is deleted.
The state cache remembered otherwise; only the leak run's shuffle, changed by the new scene, met it. It now unbinds by hand,
and the fake context does as Firefox does.

**For pass 4** (from the critic, not acted on): multisampled depth can be neither resolved nor read, and there is no read-only
depth attachment. Scene depth with MSAA needs a single-sample prepass.

**Weak**
- The deadlines (10 s, 30 s) are guesses; nothing has run on a GPU. A tab hidden for minutes throttles timers, deadlines
  and compile steps alike; a recovery there is not tried.
- A `restore` callback of a game's own that never resolves still leaves "restoring": it is waiting on our code, not the browser.
- `npm test` is at 8 minutes, the plan's limit: no room for more browser tests without making others quicker.

**Times:** `npm test` 641 of 641, 7 min 59 s. Full `npm run prove` 39 min 36 s (the brain stops it at 60): every break caught;
two new tests had no break, one was added for each, and their two files proven again on their own (`rhi-browser`,
`rhi-encode`).

## Fourth rework, after the third and fourth critiques (done)
The fourth critique found the third's findings untouched. All ten are fixed, each with a check and breaks for it; none is disputed.

1. **Report names the GPU.** Each backend fills `found` as it learns it; `boot.tried[]` keeps it, `boot.trying` while one is
   tried. A driver refused for samples or a limit has said its renderer and limits first.
2. **Layouts.** `declared.js` holds a layout to the WGSL's declarations on both backends; WebGL2 also holds it, at link, to
   what each stage reads and to the GLSL sampler types. A set group counts as used by its pass at any index.
3. **Silent draws.** The front drops a draw or dispatch that lacks something or uses what is gone, on both, counted and said
   once. The replay's three resets that nothing could reach any more are removed.
4. **Page test race.** Both reports are of one turn, and the test makes a late one differ every time, not now and then.
5. **Allocations.** Writes, copies and cached views make nothing; the measured frame now makes them.
6. **Dropped encoders.** Nothing holds them. A dropped one's timing batch comes back through a `FinalizationRegistry`, else
   eight dropped encoders would have ended all timing.
7. **Endless restore.** `doing` names what is awaited; a warning after 30 s. It is still not given up.
8. **Upload queue.** A map, a heap and a list; the order rule is held by a test against a plain reference model.
9. **The break that did not parse** is mended, and `proofcheck.mjs` refuses such a break (`tools/brain/prove.mjs` is not a
   work session's to change).
10. **ARCHITECTURE.md** says what is built; its layer map is held to the tree.

**Weak**
- The WGSL reader knows declarations, not use: a declared binding that no stage uses is still held to a layout that has an
  entry for it, which WebGPU would not do.
- GLSL names the stages that declare a sampler, not that use it: one declared and unused in a stage must be visible to it.
- The upload cost test is timed, with bounds some four to six times off both sides.
- Nothing was run on a GPU. Commits were not pushed: the session had no credentials for the remote.
