# Pass 02, foundation-gpu: critique (second)

**Verdict: FAIL.** A browser that never answers leaves the page "starting" or "restoring" for good (1). A destroyed sampler
draws wrongly on WebGL2 and turns a material black on WebGPU after a loss (2). The two backends do not refuse the same
things (3). A multisampled picture cannot reach a BGRA screen on WebGPU (4). Seven deliberate breaks pass the suite (5).

## What was run
- `npm test`: 604 of 604 green, 5 min 30 s. `npm run prove`: 786 breaks in 56 files, all caught.
- Probes in Chrome WebGPU, Chrome WebGL2 and Firefox WebGL2 through the repository's harness, and on its fakes.
- Twenty deliberate breaks in a scratch copy (finding 5).
- Pictures: every conformance picture of Chrome WebGPU on contact sheets, the other three configurations compared with it
  by number (none differs by more than 2), and screen shots. The compute scene's two pictures exist on WebGPU only, as
  they should. They are test patterns; ART-BAR's look has nothing to judge yet.
- The first critique's findings have tests that pass and are proven. I did not probe each one again.

## Findings, worst first

### 1. A graphics request that never answers hangs the game, at boot and after a loss
`openWebGPU` awaits `requestAdapter` and `requestDevice` with no deadline (`rhi/webgpu/backend.js:23, 26`). The 30 s limit
in `probe.js` starts only once a device exists, and `loss.js` waits on `host.open` with none.

Probe, built page in Chrome, one of the two calls replaced by a promise that never settles:

| | after 45 s |
|---|---|
| boot, `requestAdapter` hangs | panel "starting", no fault screen, no console line, report `"not up yet"` |
| boot, `requestDevice` hangs | the same |
| game running, device lost, `requestAdapter` hangs | "lost (destroyed), bringing it back", state `restoring`, simulation paused, no fault screen |

WebGL2 is never tried. This is the black screen the pass calls hard, and the one saved report says nothing: not which call,
not which adapter. The code's own rule, "a driver that never answers is one that does not work", stops short of the calls
most likely to be left unanswered.

**Fixed looks like:** a deadline on opening a backend, on the injected timers. At boot it falls back to WebGL2 and names the
call that did not answer; in recovery it counts as a failed try and ends in `dead`. The report says which step is under way
while boot is not done. Tests for all three rows of the table.

### 2. A sampler can be destroyed under a bind group
`createBindGroup` holds only the layout (`rhi/rhi.js:422`). Buffers and textures are checked at draw
(`passcheck.js`, `sampled`), samplers are neither held nor checked. In WebGPU a group keeps its sampler alive.

Probe: texels red and green, a nearest clamping sampler, sampled at u = 0; then `sampler.destroy()` with the group kept.
`validate` on:

| | before | after |
|---|---|---|
| Chrome WebGPU | 255,0,0 | 255,0,0 |
| Chrome WebGL2 | 255,0,0 | **128,128,0**, no error |
| Firefox WebGL2 | 255,0,0 | **128,127,0**, no error |

WebGL2 deletes the GL sampler and draws with the texture's default one. Then a device loss: on WebGPU the group cannot be
made again ("Failed to read the 'resource' property"), every draw with it fails from then on, and the picture stays black
("No bind group set at group index 0"). A material system that releases a shared sampler, or a pass that destroys its
sampler before its group, meets this. "Losing the device ... recovered in full" does not hold for it.

**Fixed looks like:** the group holds its samplers (their records among its `deps`), so that the native object lives as long
as the group does and is made again before it. A scene or test on both backends: destroy the sampler, draw, lose, draw.

### 3. The portable rules are not the same on both backends
Plan section 2: "what WebGL2 cannot do is refused on WebGPU too, so a mistake made on the RX 6800 does not first appear on
the 2200G". The other direction is open: each of these is accepted by the validator, works on WebGL2 (the 2200G's path, and
so where it would be written) and fails on WebGPU.

| Accepted with `validate` on | WebGL2, both browsers | Chrome WebGPU |
|---|---|---|
| resolve of a multisampled `r32float` | the value, 7 | 0; "does not support being used as resolve target" |
| `alphaToCoverageEnabled` with target 0 `rg11b10ufloat` or `r8unorm` | pipeline `ready` | pipeline `failed`: "has no alpha channel" |
| `depthBias` on a `line-list` | pipeline `ready` | pipeline `failed` |

The second is a likely one: Core is to use alpha to coverage for foliage (pass 9), and `rg11b10ufloat` is an ordinary HDR
target. There, grass draws on the 2200G and is missing on the RX 6800.

**Fixed looks like:** the three rules in `validate.js` / `passcheck.js`, refused by name on both, with rows in the refusal
tables. For the class: a real-driver test that takes every format with every use the rhi says it allows (target, blend,
multisample, resolve, alpha to coverage) and requires both drivers to accept it.

### 4. Multisampling cannot be resolved to a BGRA screen
`bgra8unorm` "is no format a caller can create" (`validate.js`). A resolve needs a multisampled texture of the target's own
format. So where the canvas is `bgra8unorm` there is no way to resolve into the surface, although `passcheck.js:112`
accepts the surface as a resolve target and a pipeline may name the format.

Probe on the repository's fakes (their WebGPU canvas is `bgra8unorm` by default), a 4-sample texture of
`rhi.surface.format` resolved into the surface: WebGPU `there is no format "bgra8unorm"`, WebGL2 accepted. On the real
Chrome here the preferred format is `rgba8unorm`, so it works, and no real-driver test can see it. As far as I know (not
measured here) desktop Chrome, on Windows in particular, commonly answers `bgra8unorm`. A multisampled pipeline and pass
that draw straight to the screen then work on the 2200G and are refused on the other two machines.

**Fixed looks like:** a texture may be made in `rhi.surface.format` for attachment use (or the surface has one format on
both). A test with a `bgra8unorm` canvas resolves into it. No scene resolves into the surface today; one should.

### 5. Seven deliberate breaks pass the whole suite
Twenty single breaks were run against the Node tests of the hardware layer and the asset loaders; thirteen were caught. The
other seven were then applied together and the whole of `npm test` run: 603 of 604, the one red being `proof.test` saying a
break's `find` text no longer matches.

| Break | What it would do |
|---|---|
| `app/graphics.js:31` `paused ??= clock.paused` to `=` | a second loss during recovery leaves the game paused for good |
| `app/graphics.js:58` `size.watch(rhi.canvas)` removed | after a canvas is replaced the window's size is never followed again |
| `rhi/timing.js:40` epoch test of `give` removed | a batch from before a loss, with dead queries, goes back into use |
| `rhi/uploads.js:34` `raise(queue)` not called after a removal | a target keeps an urgent priority after the urgent write is done |
| `assets/gpu.js:78` the buffer's `priority` dropped | asset priorities do nothing |
| `rhi/webgl2/replay.js:119` `index = null` at pass start removed | without `validate`, a pass draws with the last pass's indices |
| `rhi/webgl2/replay.js:121` `groups.fill(null)` removed | the same for bind groups |

The first has a comment in the code saying why it is there, and no test.

**Fixed looks like:** a test and a break for each.

### 6. Smaller, from reading, not probed
- An asset whose `restore` fails (its `data` function throws or rejects after a loss) is logged and stays `ready` and empty
  (`rhi.js`, `refill`). Nothing retries it and the registry cannot tell. It should become `failed`, so `retry` works.
- A texture asset with `mipmaps` waits on `rhi.pipelinesReady()`, which is every pipeline there is (`assets/gpu.js`,
  `finish`). Where pipelines keep being asked for, such textures wait with them. It needs only its own pipeline.

## For the next passes (additive, no rewrite)
- A multisampled depth buffer can be neither resolved nor read, and there is no read-only depth attachment. Core with MSAA
  has no scene depth for water, contact shadows or pass 4's view of "every picture in the graph" without a second,
  single-sample depth prepass. Pass 4 should decide that knowingly.

No finding needs the design redone; 1 to 4 are contained fixes. The verdict is FAIL because the pass's own promises (one
contract on both, recovery in full, diagnosable from one report, resolve) do not hold in the cases above, and each gets
dearer once renderer code relies on what WebGL2 happens to accept.
