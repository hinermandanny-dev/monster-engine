# Pass 02, foundation-gpu: critique (third)

**Verdict: FAIL.** `npm run prove` came out red (1). A wrong binding works on WebGL2 and fails on WebGPU, or draws black on
WebGL2 with nothing said (2). The shipped WebGL2 page drops draws without a word (3). The queue, copy and view calls
allocate on every call (4). Encoders that are not submitted are kept for good (5).

## What was run
- `npm test`: 641 of 641 green. `npm run prove`: **exit 1**, `tests/fault.test.mjs: not green to begin with`, so its breaks
  were skipped in that run; `npm run prove -- fault` afterwards caught all 21. The full run took 38 min 44 s.
- Sixteen deliberate breaks in a scratch copy (replay, ring, uploads, copies, textures, deadline, boot, probe, asset
  loader, surface). Fifteen turn Node tests of the hardware layer red, the sixteenth (a resolve into the screen that is
  never presented) turns the browser conformance tests red. None got through.
- Probes in Chrome WebGPU, Chrome WebGL2 and Firefox WebGL2 through the repository's harness, and on its fakes.
- Every conformance picture of Chrome WebGPU on contact sheets, the other three configurations compared with it by number
  (none differs by more than 2; the compute pictures are WebGPU's alone), and screen shots. They are test patterns: ART-BAR
  has nothing to judge yet.
- The second critique's findings have tests and breaks. I did not probe each one again.

## Findings, worst first

### 1. The proof is not green: a page test fails about one run in three
`the report can be saved and copied in chrome` (`tests/fault.test.mjs:75`).

| Tree, whole file run 24 times | failed |
|---|---|
| this branch | 8 |
| `origin/main` | 1 |

The difference, printed from a failing run: `determinism: checking` in the saved report, `determinism: match` in the one it
is compared with. In the page script (line 83) `saved: await blob.text()` comes before `whole: ME_FAULT.report()`, so the
second report is made a turn later than the first, and the determinism job can answer in between. The race came from pass 1;
with this pass's graphics starting beside it, it is hit far more often. A pass merges only with green tests and proven
checks, and `npm test` here was green by luck.

**Fixed looks like:** `whole` taken before the first `await` (both reports in one task). Then the file run some tens of
times, and `npm run prove` green as a whole.

### 2. The two backends do not agree on what a bind group layout means
The plan's own rule (section 2) is that a mistake made on one machine does not first appear on another. Probed with
`validate` on:

| Mistake | WebGL2, Chrome and Firefox | Chrome WebGPU |
|---|---|---|
| uniform block read by the fragment shader, layout says `visibility: VERTEX` | pipeline `ready`, draws right, no error | pipeline `failed` |
| the same for a texture and its sampler | `ready`, draws right, no error | `failed` |
| layout says `viewDimension: '2d'`, shader declares `sampler2DArray` | `ready`, **draws black, no error, nothing in the log** | `failed` |
| a group set at an index the pipeline does not use, holding the pass's own attachment | draws right | command buffer refused, the pass is lost |

The first is the commonest binding slip there is: written on the 2200G it looks finished, and the material is missing on the
RX 6800 and the RTX 3060. The third is a black surface on the 2200G that one saved report cannot explain. Pass 3 and every
material after it build on these layouts.

**Fixed looks like:** refused at link time on WebGL2 (`UNIFORM_BLOCK_REFERENCED_BY_VERTEX_SHADER` / `_FRAGMENT_SHADER` for
blocks, the stage's source for textures, the type from `getActiveUniform` against `viewDimension` and `sampleType`, in
`programs.js`); the validator looks at every group that is set, not only those of the pipeline's layout (`passcheck.js:236`).
For the class: a real-driver test that takes wrong layouts to all three drivers and requires the same answer from each.

### 3. The shipped WebGL2 page drops draws and says nothing
`validate` is off on the shipped page (`app/graphics.js:20`). Three frames of each, then `drainErrors()` and `describe()`:

| Draw | WebGL2, both browsers | Chrome WebGPU |
|---|---|---|
| no bind group set | not made; 0 log entries, `skippedDraws` 0 | error in the log |
| no vertex buffer set | the same | error in the log |
| a texture of the group destroyed | made with nothing bound, black; 0 log entries | error in the log |

`webgl2/replay.js` returns from `prepare` (lines 219, 222, 223), skips an indexed draw (line 260) or skips a texture
(`if (!native) continue`) without counting or logging anything. That is a black screen on the low target with an empty
report: the case the pass names as hard ("design to be diagnosable from one saved report"), against plan section 17 ("counted,
in the report; never silent").

**Fixed looks like:** each such draw is counted (`stats.droppedDraws`) and logged once by the pipeline's label and what was
missing; a destroyed texture or buffer in a group drops the draw and says so. Tests with `validate: false`, and breaks.

### 4. The layer's ordinary per-frame calls allocate
Bytes of heap per call, `validate` off, over the repository's fakes made inert as `frame-probe.js` does (an empty encoder
and submit measures 0); the same on both backends:

| Call | bytes |
|---|---|
| `queue.writeBuffer` with a `Uint8Array` / a `Float32Array` | 128 / 224 |
| `queue.writeTexture` | 384 |
| `encoder.copyBufferToBuffer` / `copyTextureToTexture` | 184 / 360 |
| `texture.createView()` (a view that is already cached) | 584 |

Plan sections 6 and 18 promise none ("zero in our layer, measured"). The proof's frame draws through rings and streams only
and calls none of these (`tests/golden/frame-probe.js`). Pass 4's "zero allocation per frame" meets them at once: camera and
light blocks, a bone texture each frame, a copy of the scene for water. The causes are in this layer: a closure and a new
byte view in `queue.writeBuffer` (`rhi.js:530`), a new region object from `validate.writeTexture`, arrays built in
`copycheck.js` for every copy, a new key string and view description in `rhi.view` for every `createView`.
(`setBlendConstant` and a changing depth range also cost 16 bytes a number on WebGL2, as the probe's comment admits.)

**Fixed looks like:** the pattern `uploads.js` already uses (kept objects, no closure on the path), and these calls added to
the frame of the allocation proof.

### 5. An encoder that is not submitted is kept until a device loss
`encoder.js:360` puts every encoder ever made into `all`, which only `reset()` (a loss) empties. Measured: 10,000 encoders
created and never submitted keep **9,048 bytes each on WebGL2**, 856 on WebGPU. A validation error thrown while recording
strands one too (9.8 KB a frame on WebGL2 where a frame throws). WebGPU lets a caller drop an encoder, for instance when
there turns out to be nothing to copy; here that is a leak that `report()` and `describe()` do not show, in the pass that owns
the leak report.

**Fixed looks like:** nothing of an abandoned encoder is retained (check the generation in the encoder's own calls, or hold
them weakly), or it is counted in the report. A test that drops encoders and measures.

### 6. A `restore` that never settles leaves "restoring" for good, and the report does not say so
A buffer with `restore: () => new Promise(() => {})`, the device lost, 40 s later on both backends: `state` `restoring`,
`doing` **null**, the only log entry is the loss. The game stays paused behind "lost, bringing it back". The notes admit the
hang; they do not say that the report names nothing. An asset's `data` waiting on a job that never answers does this.

**Fixed looks like:** `describe().doing` names the records whose `restore` is still awaited, and after a while a warning does.

### 7. One break does not parse, so it proves nothing
`tests/rhi-encode.breaks.json`, "one texture is seen through two ranges", removes `oneRange(state.groups, i, group);` and
leaves `if (oneView)` with no statement: a `SyntaxError`. Every test of the file goes red because the module does not load,
and `prove` counts it as caught. With `if (oneView) ;` the right test does fail, so only the break is wrong. (Of 833 breaks
on JavaScript files it is the only one that does not parse.)

**Fixed looks like:** the replacement parses.

### 8. Small
`docs/ARCHITECTURE.md` still says "Nothing is drawn yet" with sections 1, 2 and 2b built, and lists `rhi/ webgpu.js |
webgl2.js`.

## For the next passes
- **Proof time.** `prove` takes 39 of the 60 minutes after which the brain stops it, after two passes of 35. Pass 3 or 4
  will cross it unless breaks on browser tests are thinned or the proof is split. This pass is the largest share.
- `uniforms.alloc` and streams give at most one 256 KiB page a call: pass 4's instance batches must be cut at pages.
- `rhi.timings` holds only the latest value by name and there are no draw, triangle or upload-byte counters: pass 5 needs
  both (additive).
- While contents are restored `beginFrame` is false, so no progress picture can be drawn; all `restore` callbacks start at
  once.
- No scene draws depth into an array layer or a cube face and compares against it, which pass 7 will rest on.
- Multisampled depth can be neither resolved nor read (as the second critique said): pass 4 should decide knowingly.

None of this needs the design redone. 1 blocks the merge; 2 to 5 are contained fixes that get dearer once shaders, materials
and a frame graph rest on the layer.
