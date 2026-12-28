# Pass 02, foundation-gpu: critique (fourth)

**Verdict: FAIL.** No file in `src/`, `tests/` or `docs/` has changed since the third critique (`5a0799a..HEAD` touches
`story/` only), so its findings are still open. I found its main ones again with my own probes, and two it did not have (1 and 8).

## What was run
- `npm test`: 641 of 641 green (5 min 50 s). `npm run prove`: **green**, 837 breaks in 56 files (32 min).
- Three breaks of my own in a scratch copy, none in any breaks file: WebGL2 ignores `maxAnisotropy`; an indexed draw
  ignores the index buffer's offset; a queued buffer upload ignores the target offset. All three turned Node tests red.
- Probes through the repository's harness in Chrome WebGPU, Chrome WebGL2 and Firefox WebGL2, on its fakes, and on the
  built page.
- Every conformance picture of Chrome WebGPU on contact sheets; the other three configurations compared by number (none
  differs by more than 2; the two compute pictures are WebGPU's alone); screen shots of the scene and of the built page.
  They are test patterns and a text panel: ART-BAR has nothing to judge yet.
- Not run: `ME_LOSS=all`. Its last full run on record predates both reworks that followed part 12.

## Findings, worst first

### 1. The report of a black screen does not say what GPU it was
This is the pass's named hard case: "log adapter, limits and every validation error, and design to be diagnosable from one
saved report". On the built page, with a WebGL2 whose draws do nothing (`?backend=webgl2`), the saved report is 2.7 kB with
the self-check's steps and **no renderer, vendor, extension or limit anywhere**. On the fakes with both backends failing,
`boot.tried[]` holds `backend, code, error, steps, log` and nothing else.

`rhi/boot.js` keeps only `rhi.diag.entries()` and then calls `rhi.dispose()`. Adapter strings are written nowhere but the
panel of a boot that succeeded (`app/graphics.js:24`). So also when WebGPU fails its check on the RX 6800 and WebGL2 takes
over, the report does not say what adapter, features or limits WebGPU had. A failure inside opening (`requestDevice`,
`checkLimits`) loses them the same way. Plan section 10 lists them as part of the report.

**Fixed looks like:** each backend tried keeps `info`, `features`, `limits`, `supported`, `caps` and the canvas format,
recorded as soon as each is known (the adapter's before `requestDevice`). The black-screen test of `boot.test` asserts the
renderer string and a limit in the fault report, with breaks.

### 2. The two backends do not agree on what a bind group layout means
Plan section 2: a mistake made on one machine does not first appear on another. With `validate` on, a right shader and a
wrong layout:

| Mistake in the layout | WebGL2, Chrome and Firefox | Chrome WebGPU |
|---|---|---|
| uniform block read by the fragment stage, `visibility: VERTEX` | `ready`, draws right, no error | pipeline `failed` |
| the same for texture and sampler | `ready`, draws right, no error | `failed` |
| `viewDimension: '2d'` where the shader has `sampler2DArray` | `ready`, **draws black, no error** | `failed` |

The first is the commonest binding slip there is: written on the 2200G it looks finished, and the material is missing on the
other two machines. The third is a black surface that no report explains. Also, by reading (not re-run):
`passcheck.js` `boundGroups` checks only the groups of the pipeline's layout, so a group left set at an unused index that
holds the pass's own attachment passes here and is refused by WebGPU. Pass 3 and every material build on these layouts.

**Fixed looks like:** refused at link on WebGL2 (`UNIFORM_BLOCK_REFERENCED_BY_*_SHADER`; the stage's source for textures;
`getActiveUniform`'s type against `viewDimension` and `sampleType`); the validator looks at every set group. A real-driver
test takes wrong layouts to all three drivers and requires one answer.

### 3. On the shipped page, a mistake draws nothing, or the wrong thing, without a word
`validate` is off there (`app/graphics.js`).

| Case | WebGL2 | Chrome WebGPU |
|---|---|---|
| texture of a group destroyed, after another material drew | **draws with the other material's texture** (green destroyed, red drawn), 0 log entries, both browsers | error logged, submit refused |
| no vertex buffer set (fake driver) | draw not made, 0 log entries, `skippedDraws` 0 | refused by WebGPU (third critique; not re-run) |
| pipeline destroyed, then drawn with | nothing, 0 errors; `pipeline.state` still `ready` | **raw `TypeError` thrown** from `setPipeline` |

`webgl2/replay.js` `prepare` returns, or `if (!native) continue` leaves the unit holding whatever was there. Plan section
17: "logged with the object's label, counted, in the report; never silent".

**Fixed looks like:** such a draw is dropped on both, counted (`stats.droppedDraws`) and logged once with the pipeline's
label and what was missing. A destroyed pipeline does not throw on one backend only. Tests with `validate: false`, and breaks.

### 4. A page test goes red at random
`the report can be saved and copied in chrome` (`tests/fault.test.mjs:83`): 0 failures in 24 idle runs of the file, **4 in
30** runs of the test alone beside six busy loops. `saved: await blob.text()` comes before `whole: ME_FAULT.report()`, so the second report is a
turn younger, and this pass put a value in it that changes during boot: `"doing": "webgpu: requestDevice"` in one,
`"webgpu: the self-check"` in the other. A pass merges only with green checks, and every later pass inherits this one.

**Fixed looks like:** `whole` taken before the first `await`, here and in the same construction at line 108.

### 5. The layer's ordinary per-frame calls allocate
Bytes of heap a call, `validate` off, fakes made inert as `frame-probe.js` does, the same on both backends:
`queue.writeBuffer` 128 (`Uint8Array`) or 224 (`Float32Array`); `queue.writeTexture` 384; `copyBufferToBuffer` 128;
a **cached** `texture.createView()` 584. Plan sections 6 and 18 promise none, "measured"; the measured frame calls none of
these. Pass 4's camera blocks, bone textures and scene copies meet them at once.

**Fixed looks like:** kept objects and no closure on these paths, and the calls added to the frame of the allocation proof.

### 6. An encoder that is not submitted is kept until a device loss
`encoder.js` holds every encoder in `all`, emptied only by `reset()`. 10,000 created and dropped keep 4.9 kB each on
WebGL2 and 3.8 kB on WebGPU; `report().count` stays 0. A validation error thrown while recording strands one too. WebGPU
lets a caller drop an encoder.

**Fixed looks like:** nothing of an abandoned encoder is retained, or the report counts it; a test drops encoders and measures.

### 7. A `restore` that never settles leaves "restoring" for good, and the report does not say what
`restore: () => new Promise(() => {})`, device lost, 120 s later on both backends: `state` `restoring`, `doing` **null**,
the only log entry is the loss. The game stays paused.

**Fixed looks like:** `describe().doing` names the records still awaited, and after a while a warning does.

### 8. The upload queue is quadratic in the targets waiting
1 KiB uploads to distinct buffers, fake backend (so our JavaScript only):

| Targets waiting | worst `pump` | `add` of all |
|---|---|---|
| 500 | 2.5 ms | 1.8 ms |
| 2,000 | 12.8 ms | 6.6 ms |
| 8,000 | **107 ms** | 70 ms |

`next()`, `queueOf()` and `starved()` each scan every queue, for every slice. The queue exists so that loading a zone is no
hitch; a zone of small meshes and textures (passes 10, 16) makes one, on a faster machine than the 2200G.

**Fixed looks like:** a map from record to queue and the order kept in a heap or in buckets by priority; a test that holds
the cost per slice flat from 100 to 10,000 targets.

### 9. One break does not parse, so it proves nothing
`tests/rhi-encode.breaks.json:24`, "one texture is seen through two ranges", leaves `if (oneView)` with no statement. The
module does not load, every test goes red, and `prove` counts it as caught. The only one of 833 JavaScript breaks that
does not parse.

**Fixed looks like:** `find` includes the `if`, so the result parses; better, `prove` rejects a break that does not.

### 10. Small
`docs/ARCHITECTURE.md` still says "Nothing is drawn yet" and lists `rhi/ webgpu.js | webgl2.js`.

## For the next passes
- A WebGL2 context that does not come back replaces the canvas element. Listeners on the old one (pass 24's pointer input)
  are lost, and there is no event that says so.
- `uniforms.alloc` and streams give at most one 256 KiB page a call: pass 4's instance batches are cut at pages.
- `rhi.timings` holds only the latest value by name, and there are no draw, triangle or upload-byte counters (pass 5).
- Depth drawn into layers of an array and compared gives the right values on all three drivers (probed), but no scene holds
  it, and pass 7 rests on it.
- Multisampled depth can be neither resolved nor read, and there is no read-only depth attachment (passes 4, 13).

None of this needs the design redone. 1 to 3 are what the owner's machines would meet first; all are contained fixes that
get dearer once shaders, materials and a frame graph rest on the layer.
