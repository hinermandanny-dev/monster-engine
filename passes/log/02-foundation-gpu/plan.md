# Pass 02, foundation-gpu: plan

## 0. How the build sessions work
- One part of section 16 per session, finished: `npm test` green, `npm run prove` green for what the part touched, pictures looked
  at, committed, `notes.md` ends with done, weak, `NEXT: part N, step ...`. Do not push.
- At about two thirds of the session's turns, start nothing new: finish or back out, commit, write notes.
- Read only what the part needs: section 0, the sections the part names, `notes.md`, the files it touches.
- Time limits, measured and written in notes at every part: `npm test` under 8 minutes, `npm run prove` under 40 minutes (the
  brain stops a proof at 60). Most breaks therefore sit on Node tests; a break on a browser test names its `"test"`.
- If a measurement here turns out wrong, correct this file first and say why.

## 1. What was measured and read (this machine, 26 Dec 2026)
Node 22.24.0, Chrome 159, Firefox 162, x86-64, 4 cores, no GPU. Measured with throwaway probes (not kept).

| Finding | Effect |
|---|---|
| Headless Chrome with no flags: no WebGL2 and no WebGPU adapter. | Every GPU test passes flags. The same default is the test of the "no graphics" screen. |
| Chrome with `--enable-unsafe-webgpu --enable-features=Vulkan --use-webgpu-adapter=swiftshader --use-vulkan=swiftshader --use-angle=swiftshader --enable-unsafe-swiftshader` gives both APIs, and a WebGPU canvas presents and shows in a screenshot. Without `--use-vulkan` and `--use-angle`, offscreen WebGPU works but **the first canvas use loses the device**. | This set is `CHROME_GPU` in the harness, exactly. |
| SwiftShader WebGPU offers BC, ETC2, ASTC, timestamps, float32 filtering and blending, rg11b10 rendering, indirect first instance. ANGLE on SwiftShader offers clip control, float color buffers, s3tc (+srgb), bptc, rgtc, etc, astc, indexed draw buffers. | Compressed formats and compute can be tested on both. |
| `KHR_parallel_shader_compile` is absent from both WebGL2 drivers here; timer query was listed by ANGLE with the full flags only, not by Firefox. | Those paths are proven with fake contexts; real behaviour waits for pass 5. |
| Firefox headless: no WebGL2. Firefox on an Xvfb display: WebGL2 on Mesa llvmpipe, a second driver independent of ANGLE. No WebGPU adapter even with prefs (no Vulkan driver installed). `Xvfb -displayfd` starts as an ordinary user. | The harness starts its own Xvfb. Three test configurations: Chrome WebGPU, Chrome WebGL2, Firefox WebGL2. |
| Vertex epilogue `gl_Position.y = -gl_Position.y` with `frontFace` swapped: a triangle CCW in NDC is front facing, its top lands in the first texture rows, `gl_FragCoord.y` is the row index, `dFdy` of it is positive. Same in both drivers. | Section 7.1: WebGPU's conventions hold everywhere with one rewrite. |
| Rendering into mip 1 while sampling mip 0 of one texture, with `BASE_LEVEL = MAX_LEVEL = 0`: correct, no feedback error, both drivers. | Mip generation needs no scratch texture. |
| Chrome/ANGLE: the planning probe saw `blitFramebuffer` to the canvas after a task boundary leave it black. **Part 4 could not reproduce it** (flipped or not, several kinds of task boundary; the canvas showed the picture). | Present stays a draw: it costs the same and the report is unexplained. No test can tell a blit from a draw here, so the break "present by blit" is replaced by "present never happens" and a Node check that present draws. The screen is still read after several frames. |
| A blit with `antialias: true` on the canvas is `INVALID_OPERATION`. | Context attributes are fixed (7.6). |
| `loseContext()`: `isContextLost()` true at once, the event later, `createBuffer()` returns **null**, framebuffer status "unsupported". After restore old objects are invalid. | The GL backend must tolerate null from every create while lost. |
| A `GPUAdapter` cannot make a second device. After `destroy()`: `lost` = `destroyed`, a pending `mapAsync` rejects `AbortError`, an async pipeline started before it may still resolve, calls on the dead device are silent. | Section 12. |
| Real GPU process crash (`Browser.crashGpuProcess`): WebGL gets `contextlost` and is restored in about 1 s; WebGPU resolves `lost` = `unknown`; a new adapter works. A **second** crash soon after blocks 3D for the page (no adapter, no context) unless `--disable-domain-blocking-for-3d-apis --disable-gpu-process-crash-limit`. | Recovery has an end: then say "reload" with a report. Tests use the two flags for repeats. |
| 150 forced losses in one page: all recovered. 5 ms each WebGPU, 3.5 ms WebGL2 in Chrome, 22 ms in Firefox. Browser start: Chrome 0.3 s, Firefox 2.4 s. | Losing the device before **every** operation of every scene is affordable (section 14). |

Read (specifications, sources and vendor pages; fetched this day):
- WebGPU, https://www.w3.org/TR/webgpu/ and its source `spec/index.bs`: NDC y up, z 0..1; framebuffer origin top-left; front face
  is the sign of the area in framebuffer coordinates; an adapter is consumed by `requestDevice`; "No errors are generated from a
  device which is lost"; `sampleCount` is 1 or 4; default limits.
- WebGL 2.0, https://registry.khronos.org/webgl/specs/latest/2.0/ : a buffer holds indices or other data, never both; primitive
  restart is always on; a sync object is signalled no sooner than the next task.
- `EXT_clip_control`, https://registry.khronos.org/OpenGL/extensions/EXT/EXT_clip_control.txt : zero-to-one depth; an upper-left
  origin also negates the winding area.
- naga GLSL backend, https://github.com/gfx-rs/wgpu/tree/trunk/naga/src/back/glsl : resources are named
  `_group_X_binding_Y_{vs|fs}`, uniform blocks `Type_block_N`, combined samplers are reported in `ReflectionInfo.texture_mapping`,
  one texture with two samplers is the error `ImageMultipleSamplers`, `ADJUST_COORDINATE_SPACE` emits
  `gl_Position.yz = vec2(-y, 2z - w)`, first instance is a uniform `naga_vs_first_instance`.
- ANGLE D3D11 compiles HLSL at first draw and may again when the render targets (ANGLE doc) or vertex types (angleproject list)
  change: https://chromium.googlesource.com/angle/angle/+/main/doc/DynamicShaderCompilation.md ,
  https://groups.google.com/g/angleproject/c/J89K5v6jaSw
- Chrome WebGPU on Linux: Intel Gen12+ (144) and NVIDIA on Wayland (147) by default; others only with
  `--enable-unsafe-webgpu --ozone-platform=x11 --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE`; Firefox stable on
  Linux does not ship it: https://github.com/gpuweb/gpuweb/wiki/Implementation-Status . So the 2200G is on WebGL2 by default.
- No source was found for the cause of the black screen on AMD in the other project. The design does not guess; it records (10).

## 2. The contract: one set of conventions
The interface **is** a subset of WebGPU: same object kinds, descriptor field names, enum strings, coordinate rules. Code above
`rhi` never asks which backend runs, except to read capability flags.
- NDC y up, depth 0..1. Framebuffer and texture origin top-left; row 0 of an upload, a readback and a render target is the same row.
- Reversed depth: 1 near, 0 far; clear 0; compare `greater`/`greater-equal`; `depth32float` for scene depth.
- Triangles CCW in NDC are front facing under `frontFace: 'ccw'`.
- Clip and texture rules identical for cubes (the two APIs share the face table).
- A portable subset is **enforced on both backends**: what WebGL2 cannot do is refused on WebGPU too, so a mistake made on the
  RX 6800 does not first appear on the 2200G. WebGPU-only features sit behind capability flags (9).

Alternatives:
- *Hand out native WebGPU objects and implement their interfaces on GL.* No wrapper cost on WebGPU. Lost: natives die with the
  device, so every holder would have to handle loss; no one place to validate, name, count or report.
- *A high-level "draw this mesh with this material" interface.* Each backend could optimise freely. Lost: pass 4's graph and
  every effect after it need explicit passes, targets and bindings.

## 3. Files
```
src/rhi/      rhi.js (createRhi, selection, frame, submit)   types.js (usage flags, WebGPU's values)   formats.js
              records.js (resource records, live list, leak and memory report)   validate.js   cache.js (keys, samplers,
              layouts, pipelines)   ring.js   uploads.js   mipmap.js   readback.js   loss.js   timing.js   diag.js
              probe.js   builtin.js (the few shaders rhi itself needs, WGSL and GLSL side by side)
              encoder.js (the pooled encoders and passes in front of both backends)   passcheck.js (pass, draw and read rules)
src/rhi/webgpu/  backend.js   encode.js
src/rhi/webgl2/  backend.js   stream.js (record)   replay.js   state.js (cache)   programs.js   epilogue.js   textures.js
                 pipeline.js (pipeline state)   targets.js (framebuffers)   vertex.js (vertex arrays)   idcache.js (both)
                 present.js   readback.js
src/platform/    surface.js (canvas size from ResizeObserver, device pixels)
src/assets/      gpu.js (the registry's loaders for GPU buffers and textures)
src/app/         graphics.js (wires rhi, registry, loop)   conformance/{run.js, scenes/*.js}
tools/           png.mjs (write a PNG, read one)
tests/fake/      gpu.mjs, gl.mjs (recording fakes with fault injection), gl-constants.json (harvested from real Chrome)
```
`rhi` imports `core` and `platform` only and touches no global at import time (Node tests load it with fakes: `gpu`, `canvas`,
`timers`, `now` are arguments of `createRhi`). The layer guard already keeps `GPU*`, `WebGL*` and `getContext` inside `rhi`.

## 4. The interface
```js
const rhi = await createRhi({ canvas, gpu: navigator.gpu, backend: 'auto' /* |'webgpu'|'webgl2' */, validate, log, now, timers,
                              force: { noClipControl, noParallelCompile, noDrawBuffersIndexed } });   // tests and diagnosis
rhi.backend; rhi.caps; rhi.info; rhi.state            // 'ready' | 'lost' | 'restoring' | 'dead'
rhi.createBuffer({ label, size, usage, restore })
rhi.createTexture({ label, size: [w, h, layersOrDepth], format, dimension: '2d'|'3d',
                    textureBindingViewDimension: '2d'|'2d-array'|'cube'|'3d', mipLevelCount, sampleCount, usage, restore })
texture.createView({ dimension, baseMipLevel, mipLevelCount, baseArrayLayer, arrayLayerCount, aspect })   // cached
rhi.createSampler(desc)                               // equal descriptors give one object
rhi.createBindGroupLayout / createBindGroup / createPipelineLayout / createShaderModule(package)
rhi.createRenderPipeline(desc) / createComputePipeline(desc)      // returns at once, .state 'pending'|'ready'|'failed'
rhi.pipelinesReady(onProgress) -> Promise
const enc = rhi.createCommandEncoder(label);          // pooled
const pass = enc.beginRenderPass({ label, colorAttachments, depthStencilAttachment, timer });
pass.setPipeline  setBindGroup(i, group, offsets /*Uint32Array*/, start, count)  setVertexBuffer  setIndexBuffer
pass.setViewport  setScissorRect  setBlendConstant  setStencilReference  draw  drawIndexed  drawIndirect*  drawIndexedIndirect*  end
enc.beginComputePass*  copyBufferToBuffer  copyBufferToTexture  copyTextureToBuffer  copyTextureToTexture  generateMipmaps  finish
rhi.queue.submit(list)  writeBuffer(buffer, offset, data, dataOffset, size)  writeTexture(dst, bytes, layout, size)
rhi.readTexture(texture, opts) / readBuffer(buffer, offset, size) -> Promise
rhi.surface.format; rhi.surface.getCurrentTexture(); rhi.surface.resize(w, h)
rhi.beginFrame() -> boolean (false while not ready)   rhi.endFrame()
rhi.uploads   rhi.uniforms   rhi.stream(usage)   rhi.onLost(fn)   rhi.onRestore(fn)   rhi.onDead(fn)   rhi.whenReady()   rhi.canvas
rhi.report()   rhi.describe()   rhi.stats   rhi.timings   rhi.dispose()   rhi.debug.{lose(), onOp(fn)}
```
(* only where the capability flag says so.) `destroy()` exists on every object, also where WebGPU has none, so that the leak
report is complete.

**Records.** Every object is a stable wrapper over a record `{ id, kind, label, desc (a private copy), native, alive, bytes,
restore }` in one `Map` in creation order. `id` is never reused. Dependencies are always created before dependents, so creation
order is a valid order to make everything again. A label is required (an unnamed resource is a validation error).

**Bind groups by rate**, exported constants: 0 frame, 1 view, 2 material, 3 object. A lower group survives a pipeline change
when the layouts up to it are the same (WebGPU's rule, reproduced on GL).

**Shader package** (what pass 3's tool will emit; the contract is fixed here):
```
{ label, wgsl,                                      // entry points are named vs, fs, cs
  glsl: null | { vertex, fragment | null },         // GLSL ES 3.00; each has exactly one `void main()`
  gl: { blocks:   { blockName: [group, binding] },
        textures: { uniformName: { texture: [g, b], sampler: [g, b] | null } },
        firstInstance: uniformName | null },
  usesVertexIndex }
```
One module is one program (vertex and fragment) or one compute kernel. A module with `glsl: null` cannot make a GL pipeline.
- Alternative: modules per stage, linked per pipeline as WebGPU allows. Lost: GL links pairs anyway, and naga reflects per pair.

## 5. Formats and limits
`formats.js` is a table: name, block width, height and bytes, sample type, filterable, renderable, blendable, the GL triple, the
feature needed. A support matrix per backend comes from it and the adapter or extensions; nothing else decides.

| Kind | Formats |
|---|---|
| Color | `r8unorm rg8unorm rgba8unorm rgba8unorm-srgb rgba8snorm rgb10a2unorm rg11b10ufloat r16float rg16float rgba16float r32float rg32float rgba32float r8uint r16uint r32uint rg32uint rgba8uint rgba16uint rgba32uint` |
| Depth | `depth16unorm depth24plus depth24plus-stencil8 depth32float depth32float-stencil8` |
| Compressed | `bc1-rgba bc3-rgba bc4-r bc5-rg bc7-rgba` (unorm, srgb where defined), `etc2-rgb8 etc2-rgba8 eac-r11 eac-rg11 astc-4x4` |

`bgra8unorm` exists only as the surface format on WebGPU; on WebGL2 the surface is `rgba8unorm`. Pipelines that draw to the
screen use `rhi.surface.format`, and so does a texture that is resolved into it: in that one format an attachment (and nothing
else) may be made. (Changed after the second critique: there was no way to resolve into a `bgra8unorm` screen.)

Portable limits (validated on both, checked at boot, the boot fails by name if a driver has less): bind groups 4; uniform
binding at most 16,384 bytes and a multiple of 16; dynamic offsets aligned to 256, at most 8 per pipeline layout; 12 uniform
blocks and 16 texture-sampler pairs per stage, 31 pairs per program (the 32nd unit is kept for uploads); vertex buffers 8,
attributes 16; color targets 4, at most 32 bytes per sample; inter-stage variables 15; 2D textures 4096, 3D 256, array layers
256; samples 1 or 4. `EXT_color_buffer_float` is required. The WebGPU device is requested with **no required limits** (the
defaults cover the table) and only those optional features the adapter lists, so a request cannot fail on a strange adapter.

Portable rules WebGL2 forces (each a named validation error):
- `INDEX` usage combines with neither `VERTEX` nor `UNIFORM`, and buffer copies do not cross that line.
- No index equal to the type's maximum (GL restarts on it even in lists); checked on upload when validating.
- Multisampled textures are attachments only (GL renderbuffers); resolve color, never depth.
- What WebGPU refuses and WebGL2 would do, refused on both (second critique): 32 bit float formats are not resolved; alpha to
  coverage needs a target 0 with alpha that can be blended; lines and points have no depth bias; `depthBias` is whole and the
  slope scale, clamp and level clamps finite; stencil masks are 32 bit; a format with stencil is attached through a view of all
  aspects; a pass, as a pipeline, holds at most 32 bytes a sample. A real-driver test takes every format with every use
  `rhi.formats` allows (`resolve` and `coverage` among them) to all three drivers.
- A bind group keeps its samplers: a destroyed one lives, and is made again after a loss, as long as the group. It does not
  keep buffers and textures.
- A sampled view covers all layers or faces; only the mip range may be narrowed. Its dimension is the declared binding dimension.
- Color targets of one pipeline share blend state and write mask, unless `caps.independentBlend`.
- `sampleMask` is all ones. Depth bias clamp is 0 unless the capability is there. No point primitives beyond size 1.
- Depth textures sampled without a comparison sampler use nearest filtering.
- `baseVertex != 0` is refused for a module with `usesVertexIndex` (GL's vertex id would differ).
- Buffer writes and copies are multiples of 4 bytes.
- Dynamic offsets come in a `Uint32Array`, refused otherwise also without `validate`: GL's replay would take a plain array and
  the WebGPU call would not (part 12).
- Found in part 4: `baseVertex` is not negative (GL has none: attributes are pointed further on); one texture is not bound
  with two level ranges in one draw (a GL view is the texture's own range); a viewport is whole texels (GL truncates);
  `rgba8snorm` is not read back (GL cannot draw into it, and it has no other way out).
- An `INDEX` buffer declares `indexFormat` (ours, not WebGPU's): the largest-index check needs the width when data is written,
  and `setIndexBuffer` must name the same one.
- Integer formats are never multisampled (WebGL2 has no such renderbuffer; found on both real drivers in part 2).
- BC4 and BC5 are never 2d arrays, and ASTC is written only as whole levels, layer by layer: Firefox's WebGL2 refuses the rest
  (measured in part 2; Chrome allows it). Pass 10 picks BC7 where a compressed array of normals is wanted.
- Found in part 5, the copies (`copycheck.js`): a buffer that holds indices is not copied to or from a texture; rows of a
  buffer are 256 bytes apart (WebGPU's rule, asked of both); into a buffer go only `rgba8unorm(-srgb) rgb10a2unorm
  rgba32float rgba32uint` (GL's `readPixels` hands out no other format in its own bytes; `readTexture` reads the rest);
  between textures goes what WebGL2 can draw into, and depth whole levels only (no compressed textures: WebGL2 has no such
  copy); ASTC is not copied from a buffer; depth is not copied to or from a buffer.
- For pass 3 (cannot be checked here): flat varyings are `either` (GL provokes on the last vertex, WebGPU on the first); no
  `mat2x2` in uniforms (std140 stride differs); one sampler per texture per shader.

## 6. WebGPU backend
- `requestAdapter({ powerPreference: 'high-performance' })`; canvas configured with the preferred format, `alphaMode: 'opaque'`,
  `RENDER_ATTACHMENT` (plus `COPY_SRC` only for the boot probe's and tests' canvases).
- Wrappers forward directly; one pass wrapper per encoder, re-pointed. Views are cached per record. `setBindGroup` uses the
  `(data, start, length)` form. Our layer allocates nothing per frame; what the WebGPU API itself returns (encoder, pass,
  command buffer, surface view) cannot be avoided.
- Pipelines with `createRenderPipelineAsync`. `uncapturederror` is always listened to. When validating, each creation and each
  submit sits in an error scope, so an error names the object or pass that caused it.
- Shader messages come from `getCompilationInfo()` with line and column into the log.

## 7. WebGL2 backend
### 7.1 Coordinates, solved in one place (`epilogue.js` and `present.js`, nowhere else)
The backend renames the module's `void main()` (exactly one match, else a named error) to `me_main` and appends:
```glsl
void main() { gl_PointSize = 1.0; me_main(); gl_Position.y = -gl_Position.y;
  /* only without EXT_clip_control: */ gl_Position.z = 2.0 * gl_Position.z - gl_Position.w; }
```
With clip control: `clipControlEXT(LOWER_LEFT, ZERO_TO_ONE)` once, no z line. `frontFace` is the opposite of the pipeline's.
Because row 0 is then GL's y = 0, viewport, scissor, uploads, readbacks, `fragCoord` and derivatives need **no** conversion.
Only the screen is upside down, and only `present.js` knows: the surface texture is a backend-owned `rgba8` texture, and present
draws it to the canvas with a full-screen triangle reading `texelFetch(s, ivec2(x, height - 1 - y))`.
- Without clip control, depth near the far plane keeps about 24 bits (window depth is rebuilt around 0.5). The test suite runs
  once with `force.noClipControl`, and the depth scene states the tolerance for each.
- Alternatives: `clipControlEXT(UPPER_LEFT)` (no shader rewrite, but a second unexercised path for drivers without it);
  render upside down and flip only at the end by flipping UVs (every sample and `fragCoord` drifts); naga's
  `ADJUST_COORDINATE_SPACE` (ties pass 3's choice of generator to the backend and always pays the depth precision). All lost.

### 7.2 Deferred commands
WebGPU promises that a `writeBuffer` made before `submit` is seen by the whole command buffer, even if made after recording.
So GL records: a `Uint32Array` opcode stream (floats through a view of the same buffer) and a preallocated reference array,
both growing by doubling (counted). `submit` replays it. A buffer recorded in one device generation is dropped, counted, if
submitted in another. Encoders are pooled.
- Alternative: issue GL calls while recording. Simpler and a copy cheaper. Lost: uniform and upload ordering would differ
  between backends, the worst kind of drift to find.

### 7.3 State cache (`state.js`)
Shadows program, vertex array, framebuffer, viewport, depth range, scissor, depth test/write/func, bias, cull and front face,
blend per target, color mask, stencil, alpha to coverage, active unit, texture and sampler per unit, uniform range per binding
point, generic buffer bindings. All GL state calls go through it. When validating, `verify()` compares it with `getParameter`
after each submit. It is reset on restore. A pass `clear` first restores full masks and disables scissor (GL clears obey them;
WebGPU's do not). `storeOp: 'discard'` calls `invalidateFramebuffer`.

### 7.4 Bindings
Uniform binding points are assigned from the pipeline layout (group by group), so groups persist across programs that share a
layout; `bindBufferRange` carries the dynamic offset. Texture units are per program (its list of pairs), so a program change
marks the texture groups dirty and the cache drops redundant binds. At link, `UNIFORM_BLOCK_DATA_SIZE` of every block is
compared with the layout's `minBindingSize`: a WGSL/GLSL layout mismatch fails there, by name.
A layout is held to the shader on both (critiques three and four): `declared.js` reads what the WGSL declares at each group and
binding (kind, view dimension, sample type, comparison sampler) and `validate.js` refuses a layout that says otherwise; at
link, WebGL2 refuses a block or sampler that a stage reads and the layout hides from it, and a GLSL sampler type that does not
fit. A group that is set counts as used by its pass, at any index.

### 7.5 Vertex arrays, framebuffers
One vertex array per (vertex layout, buffers, index buffer), found through nested maps keyed by ids (no string, no allocation).
It remembers the offsets it was given; a different offset, `baseVertex` or `firstInstance` re-points only those attributes, so
streaming offsets make no new objects. `firstInstance` also sets the module's uniform. Framebuffers are cached by attachments
(ids, levels, layers) and dropped when a texture is destroyed. A multisampled pass renders to renderbuffers and resolves with a
blit between framebuffers of the same size and format (no flip needed; not the canvas).

### 7.6 Context and uploads
Attributes: `alpha, antialias, depth, stencil, preserveDrawingBuffer` all false, `powerPreference: 'high-performance'`.
`webglcontextlost` calls `preventDefault`. Texture uploads go through a `PIXEL_UNPACK_BUFFER`, so data is bytes as on WebGPU
(no typed-array type to match, no view made per upload); `UNPACK_ROW_LENGTH` and `IMAGE_HEIGHT` carry the layout; compressed
data that is not tightly packed is repacked in a kept scratch buffer. All storage is immutable (`texStorage2D/3D`).
Index buffers are bound with the vertex array unbound. `null` from a create call is accepted while the context is lost.

## 8. Per-frame data and uploads
**Ring** (`ring.js`): pages of 256 KiB, three page sets used in turn by frame number. `rhi.uniforms.alloc(size)` returns a byte
offset aligned to 256 and sets `.page`; the caller writes through `.f32` / `.u32` of the page's CPU copy. The used range is
written to the GPU buffer before the next submit, once per page. A full page chains another (no reallocation, no lost data,
counted); an allocation larger than a page is an error. `uniforms.bindGroup(layout)` returns the cached group for the current
page: a layout holding a ring binding holds only ring bindings. `rhi.stream(usage)` is the same class for vertex and index data.
- Alternatives: a uniform buffer and group per object (allocation and binds grow with objects); `mapAsync`ed staging rings on
  WebGPU (no gain in a browser, and unlike GL); one region reused each frame (GL may stall on a buffer in flight).

An ASTC level is never cut into block rows (section 5): one layer of one level is its smallest slice, whatever the budget.

**Upload queue** (`uploads.js`): `uploads.buffer(target, offset, bytes, {priority})` and `uploads.texture(dst, bytes, layout,
size, {priority})` return `{ promise, cancel() }`. `beginFrame` pumps a byte budget (default 4 MiB). Large writes are cut into
4-byte-aligned ranges or block rows per layer; each pump does at least one slice, so nothing starves. Writes to one target keep
their order whatever their priority. (Changed in part 12: a slice a pump did not keep a stream of urgent writes from holding a
slower target back for good, so a target with none for 60 pumps gets one first.) The bytes must not change until resolved. Destroying the target cancels. After a loss every
unfinished ticket starts again from its first slice.
- Alternative: write when asked (a zone's textures in one frame: a hitch). Alternative: budget in milliseconds (not testable,
  and the cost lands later in the driver); pass 5 measures what a megabyte costs and tunes the default.

## 9. Textures, readback, compute
**Mipmaps**: our own downsample on both (never `gl.generateMipmap`, whose filter is the driver's): a shader reading exact texels
with box weights, and for an odd source size `n = 2m+1`, destination `i`, the three weights `(m-i)/n, m/n, (i+1)/n`. 2D, each
array layer and cube face, and 3D (two or three source slices). sRGB views make it linear. GL narrows the sampled level range
while writing the next.

**Readback**: tight rows, row 0 first, in the texture's own bytes. WebGPU: copy at 256-aligned rows, `mapAsync`. WebGL2:
`readPixels` into a `PIXEL_PACK_BUFFER`, `fenceSync`, polled by a timer and `endFrame`, `getBufferSubData`; float formats are
read as float and packed. Direct formats: `rgba8unorm(-srgb) bgra8unorm rgba16float rgba32float r32float r32uint rgba8uint`;
depth and the rest are first drawn into one of these by a built-in shader. A loss rejects pending reads with `RhiError('lost')`.

**Timestamps**: a pass with `timer: 'name'`. Each command buffer's timed passes are a batch of their own (on WebGPU a query
set, resolved by the buffer itself, and a buffer to read), at most 8 batches of 16 passes. One query set with a ring of three
read buffers, planned first, assumed that what is recorded is submitted in the frame and in order, which nothing promises.
WebGL2: `TIME_ELAPSED_EXT` around the pass, discarded when `GPU_DISJOINT`. `rhi.timings` holds the last milliseconds per name, frames
late; `caps.timestamps` false means empty, never zero.

**WebGPU only**, flags `caps.compute, storageBuffers, storageTextures, indirect, indirectFirstInstance`: compute passes and
pipelines, storage buffers and textures, `dispatchWorkgroups(Indirect)`, indirect draws. On WebGL2 each throws
`RhiError('unsupported')` naming the flag. ARCHITECTURE section 6 already gives Core its own CPU paths.

## 10. Pipelines, validation, diagnosis
**Pipelines.** The cache key is a canonical string of module ids, vertex layout, primitive, depth-stencil, multisample, targets
and layout, built once at creation; frame code holds the object. All creation is asynchronous. A draw with a pipeline that is
not ready is skipped and counted, never waited for; the game loads everything first with `pipelinesReady(progress)`.
- WebGL2: programs are shared by pipelines. With `KHR_parallel_shader_compile`, poll `COMPLETION_STATUS_KHR`; without it, link
  one after another, a step of the timer finishing pipelines for 8 ms and at least one, so the progress bar moves. (Changed
  in part 12: one a step made each cost a turn of the timer, about 4 ms and a second in a hidden tab, so that some hundred
  quick pipelines loaded very slowly.) After linking, **warm up**: one draw with the pipeline's real state into 4x4
  targets of its formats, zero vertex data, dummy textures of each declared kind (also the answer to an unbound slot).
- A failure names the pipeline, the stage and the driver's log; the pipeline is `failed`, its draws are skipped, the error is kept.
- Alternative: create at first use (a hitch each time a new material appears).

**Validation** (`validate.js`, one module for both backends): descriptor and rule checks at creation are always on; per-draw
and per-submit checks (bindings match layouts, offsets in range, no texture both sampled and drawn into, everything referenced is
alive, double destroy, use after destroy) when `validate` is on: development builds, tests, and `?validate` on the shipped page.
Errors are `RhiError { code, label, message }`, thrown where the mistake is.
- Alternative: rely on WebGPU's validation and run everything there first. Lost: WebGL2 errors are silent, and the 2200G has no WebGPU.

**Driver errors on WebGL2.** (Changed after the critique: nothing read them without `validate`.) One drain of GL's error
queue, run every 60 frames without `validate`, before every report, before a warm-up draw, and by the self-check as its last
step. The report lists what the driver has (`supported`), beside what is used.

**Diagnosis from one report.** `diag.js` keeps the first and last 100 errors and warnings with counts. `rhi.describe()` returns:
backend and why it was chosen, adapter or renderer strings, software renderer or not, all features or extensions, all limits,
canvas format and size, pixel ratio, each boot probe step with expected and got, errors, losses with reasons and times,
resource totals by kind with estimated bytes, pipeline counts and failures, skipped draws. The fault report includes it.
Every backend given up is in `boot.tried` with what it said of the hardware (`info`, `supported`, `features`, `limits`, `caps`,
canvas format), recorded as each is learned, the adapter's before `requestDevice`; `boot.trying` holds it while one is tried.
`ME_FAULT.report()` works with nothing thrown ("Report, no fault") and the panel gets a "Save report" button.

**A draw that cannot be made** (critiques three and four), validating or not: the front (`encoder.js`) looks, before either
backend sees it, for a pipeline, its groups, vertex and index buffers, each set, alive and of the right layout and offsets. Such
a draw or dispatch is dropped on both, counted (`stats.droppedDraws`, `droppedDispatches`) and logged once by the pipeline's
label and what was missing (`drops.js`); no dead object is handed to a driver. What is destroyed between recording and submit
is WebGPU's refused command buffer, and on WebGL2 a draw dropped in the replay, said the same way.

**Deadlines** (`deadline.js`; second critique). An adapter and a device are each waited for 10 s, on the injected timers; a
boot then goes on to WebGL2 and names the call, a recovery counts a failed try. In a recovery, 30 s without one pipeline or
check answering is a failed try too. `describe().doing` and, before boot is done, the report's `notUp.doing` name what is
waited for. The self-check keeps its own 30 s.

**Boot probe** (`probe.js`): before the game uses a backend it draws, offscreen: a clear, an indexed textured triangle with a
uniform and a dynamic offset, a depth test, and presents to the canvas; it reads both back and compares with computed values.
`auto` takes WebGPU if it gets an adapter **and** passes; otherwise WebGL2 on a fresh canvas, and the panel and report say why.
WebGL2 failing is the fault screen. `?backend=` forces one. All readback here is the buffer path (a plain `readPixels` prints a
Chrome stall warning, and a clean start prints nothing). This is the check against a black screen on hardware we do not have.

## 11. Surface and page
`platform/surface.js` observes the canvas (`devicePixelContentBoxSize`, else CSS size times pixel ratio). The new size is
applied in `beginFrame`, then drawn in the same task, so no blank frame. The canvas fills the window behind the panel.
`app/graphics.js` creates the rhi, makes the asset registry (its first real user), registers `assets/gpu.js`, passes `log` as
`report`, and in the loop's `frame` does `beginFrame`, `registry.update`, clear, submit, `endFrame`. The game's own picture is a
cleared screen: content is pass 4's. `?conformance` shows the scenes on screen, each with its probe results (pass 5 builds the
hardware page on the same runner). While graphics are lost the simulation is paused and then returned to the pause state it had.

`assets/gpu.js`: loader types `gpu-buffer` and `gpu-texture`; `desc` gives the descriptor and the bytes (or a function giving
them, a promise allowed); `load` uploads through the queue and resolves when written; abort cancels; `dispose` destroys.

## 12. Loss and restore
States: `ready -> lost -> restoring -> ready`, or `dead`.
1. **Lost** (WebGPU `device.lost`, GL `webglcontextlost`): generation + 1, natives set null, frames and submits become no-ops,
   pending reads reject, upload tickets rewind, `onLost` runs (`destroy` on a lost device only removes the record). Asset
   values stay: their `restore` callbacks write them again. (Changed after the critique: the registry's `rebuild()` made new
   objects, and every bind group over an asset was left dead. It is gone.) Creating resources while lost is allowed: a record now, a native later.
2. **Acquire**: WebGPU asks for a new adapter and device (at once, then after 0.25, 1, 4 s). WebGL2 waits 4 s for `restored`;
   if it does not come, replaces the canvas element and makes a new context.
3. **Restoring**: every live record is made again in creation order with empty contents; then each `restore(resource, rhi)`
   callback in the same order (may return a promise); pipelines recompile; `onRestore` runs when the callbacks have resolved.
4. **Ready** when callbacks have resolved and pipelines are built.
A group of a destroyed buffer or texture is not made again: it could never be drawn with. A `restore` that fails is logged,
and an asset's loader also marks the asset `failed` (and whatever was made over it), to be retried.
A loss during 2 or 3 starts 1 again. More than 3 losses in 60 s, or no device or context after the retries, is `dead`: fault
screen, full report, "Reload the page" (with a link to `?backend=webgl2` if WebGPU was running). `dispose()` is not a loss.

Who refills contents: the owner of the data, by `restore` callback or by being an asset. What the GPU computed is computed again
by the same callback. Features that only hold views, groups, targets and pipelines need **no loss code at all**: their objects
are the same JavaScript objects, made again.
- Alternative: the RHI keeps a copy of all data written. Lost: doubles memory for 150 MB of content and still cannot restore
  what the GPU wrote.
- Alternative: owners recreate every object (a registry that loads everything anew). Lost: each of 30 later passes would carry loss
  code, and one stale reference is a black screen found only on the day a driver resets.
- Alternative: reload the page. Lost: the unsaved game.

This refines ARCHITECTURE section 3 ("rebuilding from asset handles"); part 12 corrects the sentence.

## 13. Debts from pass 1 (part 1)
1. `scheduler.start`: the ready wait counts only responsive time: ten 500 ms timers in a row instead of one of 5 s. Browser test
   with a 7 s busy stretch after boot.
2. A rejection that is a `JobError` with code `cancelled` is not a fault: `fault.js` looks at name and code (it imports nothing)
   and calls `preventDefault`. Tested on the built page, also in the `.then` form.
3. `Recorder.input` copies the payload.
4. Tests and breaks for the zeroing in `List.push` and `seq.set` in `Channel.grow` (and the smaller lines of finding 4).
5. `registry.update` allocates nothing when idle: two arrays that change places; in the kernel probe. (As built: the loops over
   empty sets are not guarded. Measured in part 1, V8 allocates nothing for them, with and without inlining; the 88 bytes a
   call were the new array.)

## 14. Proof
**Harness.** `launchChrome({ flags: CHROME_GPU })`; `launchFirefox({ display: true })` starts `Xvfb -displayfd` on Linux and
runs headed (elsewhere, headless). (As built: its own server even where there is a `DISPLAY`, so that no window opens on a
desktop and the driver is llvmpipe everywhere. Headless Firefox has WebGL2 too once a display exists; headed is kept because
it presents as a player's browser does.) A missing Xvfb or browser fails, never skips. Existing page tests
move to these, plus one "no graphics" test per browser on the bare headless default. `tools/png.mjs` turns readbacks into files.

**Fakes** (Node): a `gpu` and a GL context that record calls, hand out objects, count live natives, and can lose the device
before the N-th call or fail a chosen creation. GL constants are harvested from real Chrome so the fake cannot invent them.
They prove our logic (cache, stream, records, restore order, allocation); they prove nothing about drivers, which is what the
browser suite is for.

**Conformance** (`app/conformance`): scenes are data plus `build(rhi)` and `render(rhi)`, at most 128x128, every resource with a
`restore`. Each scene has **probes** (pixels with values computed by formula, with a tolerance) and is also compared whole image
against the other configurations (default: no channel differs by more than 2 in 8-bit; a scene may state less or, with a reason,
more). Probes stop two black pictures from "matching"; comparison stops drift between probes. No golden images are committed:
a browser update must not be able to turn the suite red without a wrong picture. A failure writes both images and their
difference under `dist/conformance/` for looking. Scene shaders are WGSL and GLSL written by hand to the package contract; pass
3 generates the GLSL from the WGSL and deletes the hand-written half, and the suite then proves the generator.

Scenes: clear and load (incl. float and sRGB) · orientation, viewport, scissor · winding and culling · `position` and
derivatives · reversed depth and precision · depth bias · stencil · dynamic offsets across ring pages · every vertex format ·
instancing, `firstInstance`, indexed 16 and 32 with `firstIndex` and `baseVertex` · upload layouts and partial updates ·
sampler filter, wrap, lod clamp, comparison · mip generation (odd sizes, 3D) · array, cube (also rendered into), 3D ·
HDR formats · sRGB decode, encode, linear blend · blend factors and ops, masks, constant · four targets incl. integer · MSAA
resolve and alpha to coverage (interior exact, edges strictly between: sample positions are the driver's) · clear after masks
and scissor · the four copies · compressed formats, whole and partial (blocks made by the test: solid and two-color) · groups
kept across pipeline changes · A, B, A gives A again (state leaks) · depth readback · WebGPU: compute to storage to draw,
storage texture, indirect draw and dispatch, timestamps.
Which compressed formats and features each configuration must support is **listed in the test**; a missing one is a failure,
not a skipped scene.

**Loss suite**: every scene, every configuration: count the rhi operations `N` of a warm run (the first also makes the rhi's
own pipelines and ring pages), then for each `n` in `1..N` (as built, part 10: eight of them spread from 1 to `N` in `npm test`,
since all are about 5,700 losses a configuration, `ring` alone 2,230; `ME_LOSS=all` takes every one) lose
the device before operation `n`, wait, finish, and compare with the clean picture. Plus: during pipeline compile, during a
readback, twice in a row, during restore; and a real GPU process crash (Chrome) with the whole suite run after it.

**Screen**: screenshot after 3 and after 30 frames shows the orientation scene on the canvas, all three configurations.

**Allocation**: with both fakes, a warmed frame of 2,000 draws with dynamic offsets, ring allocations, an upload pump and
`registry.update` allocates exactly the empty-loop baseline (pass 1's method), with an allocating control in the same run.

**Leaks**: 1,000 resources of every kind made and destroyed in random order: `rhi.report()` empty, fake natives zero; in all
three browsers the test page wraps the real `create*`/`delete*`/`destroy` methods from outside and the counts match; heap flat.

## 15. Alternatives for the proof
Golden images only: brittle across browser versions and silent about why. Twin comparison only: two black screens pass. A test
library or a pixel-diff package: a dependency for forty lines. Running GL tests only on ANGLE: hides what ANGLE forgives.

## 16. Order of work: 12 parts, one session each
| # | Part (sections) | Delivers | Check | Break it must catch |
|---|---|---|---|---|
| 1 | Debts and harness (13, 14) | the five findings; report without a fault; `CHROME_GPU`, Xvfb, `png.mjs`; all page tests on them | busy-start and cancel tests in both browsers; harness test: each configuration really has its API and Firefox-on-Xvfb says llvmpipe | one 5 s timer again; drop the cancelled rule; keep the payload reference; remove a zeroing; allocate in `update`; drop `--use-angle` |
| 2 | Interface and records (2-5, 10) | `types formats records validate cache diag`, `rhi.js` against a backend contract, both fakes, constants harvest | Node: each portable rule refused by name on both; leak report; 1,000 create/destroy leave nothing; sampler and layout dedupe | drop one rule; reuse an id; destroy leaves the record; key ignores a descriptor field; fake lets a dead resource through |
| 3 | WebGPU draw path (6, 14) | buffers, textures, groups, pipelines, passes, submit, readback, surface; conformance runner; scenes: clear, orientation, winding, position, depth, dynamic offsets, groups | probes in Chrome WebGPU; screenshot of the canvas; errors land in the log with names | cull the wrong face; forget `bytesPerRow` padding on readback; clear depth 1; ignore dynamic offsets; no error scope |
| 4 | The WebGL2 twin (7) | stream, replay, state cache, epilogue, present, vertex arrays, targets, PBO readback; the same scenes, compared | probes and twin compare in all three; suite again with `noClipControl`; screenshot after 30 frames; `verify()` | no y flip; no front-face swap; no present; clear obeys a mask; cache says "bound" without binding; replay at record time (late `writeBuffer`) |
| 5 | Textures and samplers (5, 7.6, 9) | every format, arrays, cubes, 3D, compressed, partial updates, the four copies, samplers | their scenes, three configurations; support list asserted | wrong `UNPACK_ROW_LENGTH`; cube faces swapped; repack skipped; linear for nearest; compare sampler without compare |
| 6 | Targets and mips (7.5, 9) | MRT, blending, masks, MSAA resolve, alpha to coverage, stencil, depth formats, mip generation, sRGB, HDR, depth readback | their scenes | box weights for odd sizes replaced by 2x2; no resolve; blend in sRGB space; level range not narrowed; second target's mask ignored |
| 7 | Geometry, ring, uploads (7.5, 8) | every vertex format, instancing, base vertex and instance, ring pages, streams, upload queue; allocation proof | scenes; Node: ordering, budget, starvation, page chaining; zero bytes on both | re-point forgotten; `firstInstance` uniform unset; budget ignored; later high priority overtakes its own target; an array literal in replay |
| 8 | Pipelines (10) | cache, async, parallel compile and the one-per-poll path, warm-up, progress, skipped-draw counting, failures; block size check | fakes with and without the extension; browser: ready before first frame, a broken shader names itself, a mismatched block is refused | poll ignores status; warm-up skipped (fake counts draws); failed pipeline drawn; size check removed |
| 9 | Compute and timing (9) | compute, storage, indirect, flags; timestamps on both | WebGPU scenes; on WebGL2 each call refuses by name; timer paths on fakes, real values positive on WebGPU | a flag true on GL; indirect offset ignored; disjoint result kept; timing read the same frame |
| 10 | Loss and restore (12) | state machine, resurrection, canvas replacement, `assets/gpu.js`, registry wiring | loss suite (every operation, three configurations), real crash, `dead` after repeats; Node: order and double loss | restore in reverse order; callbacks skipped; upload not rewound; adapter reused; stale encoder submitted; `rebuild` not called |
| 11 | Boot, diagnosis, page (10, 11) | probe, selection and fallback, `describe`, report button, resize, panel rows, `?backend ?validate ?conformance`, pause on loss | a deliberately broken WebGPU falls back and says which step; a broken WebGL2 shows the fault screen with the report; no graphics says so; resize keeps the picture; clean start prints nothing | probe always passes; fallback silent; describe omits errors; resize applied mid-frame; readPixels stall warning |
| 12 | Stress and closing (14) | browser leak run, soak with rendering and losses, ARCHITECTURE corrected, `npm test` and prove timed, self-audit against this file and the pass, `status` = complete | the leak and soak tests; every screenshot read | one view kept per destroy; a vertex array never deleted; soak with a per-frame object retained |

As built (part 2): the resource half of both backends is written too (`webgpu/backend.js`; `webgl2/backend.js`, `textures.js`,
`programs.js`, `epilogue.js`), because a contract with no real implementation cannot show that the format table and upload
paths are right; `tests/rhi-browser.test.mjs` runs them on the three real drivers and found three rules the fakes could not
(section 5). Part 3 adds encoders, passes, submit, readback and the surface to WebGPU; part 4 the same to WebGL2 with the state
cache and vertex arrays, and routes part 2's direct binds through the cache;
(as built, part 4: the drawn readback path of section 9 exists on WebGL2 for depth32float and depth16unorm, which WebGPU
already copied, so part 6 has only the 24 bit formats left, if it wants them; MSAA resolve is built and has a scene;
stencil, depth bias and per-target blend are set by the twin but have no scene on a real driver until part 6. Chrome raises
INVALID_OPERATION at the next fence for an index-type buffer made with a READ usage hint, so index readback stages with
STATIC_DRAW.)
(as built, part 3: the checks of passes and draws live in the front, so part 4 writes no rule, only a backend encoder of the
shape `encoder.js` states, plus `configure`, `surfaceTexture`, `readTexture` and `readBuffer`; every scene's GLSL is written and
links on both real drivers already. Readback of 24 bit and stencil depth is refused until part 6 adds the drawn path of
section 9; `copy*` on the encoder comes with part 5, compute and timers with part 9, `beginFrame` with part 7.) part 8 adds parallel compile and warm-up to
`compile`. The fakes' "lose before the N-th call" is added by part 10, which is the first to use it.

(as built, part 5: copy rules are in section 5; the twin's copies are `webgl2/copy.js`; the front's are `rhi/copycheck.js`.
Compressed rows with space between them go to GL from a buffer one row of blocks per call. Chrome's `deleteTexture` can leave
a 3d or array texture on a high unit in its own record of bindings, found by `verify()`: the state cache unbinds a texture by
hand before it is deleted.)

(as built, part 6: two things section 4 did not have. A texture made with `mipmaps: true` (ours, like `indexFormat`) has its
pipeline built when it is created, and `encoder.generateMipmaps(texture)` draws the levels in `rhi/mipmap.js`; asking before the
pipeline is ready is refused, never skipped. The rhi's own objects are counted apart in `report().internal`. A colour
attachment takes WebGPU's `depthSlice` to draw into one slice of a 3d texture, without which 3d levels could not be made.
A cube cannot be fetched from, so its levels sample along the direction through each texel. 24 bit depth is still not read
back: scenes fetch or test it instead, and nothing needs the bytes. **Part 10** must compile the rhi's own pipelines before
`restore` callbacks run, since a callback that writes level 0 will ask for the other levels.)

(as built, part 7: `uniforms.alloc(size)` answers for the page it took the range from with `.page`, `.buffer` and `.f32`,
`.u32`, `.u16`, `.u8`, so a range is written at once. A stream is destroyed by its owner and its pages are in the leak report;
the uniform ring's are not. The ring's groups go with their layout. The surface needs no clear in `beginFrame`: WebGL2 clears
it at the first pass of a frame that loads it, which is when WebGPU's new canvas texture would be found empty. `endFrame` polls
nothing on WebGL2; reads are polled by their timer. Uploads lost with a device are part 10's.

Measured, and the allocation proof of section 14 is shaped by it: (1) V8 allocates on every call of a function that holds a
closure over one of its arguments or locals, also when the closure is never reached; hot functions keep such closures in
functions of their own. (2) A number read from a typed array and handed to a browser function is put on the heap, so a
changing blend constant or depth range costs 16 bytes a number on WebGL2; the proven frame changes neither. (3) Comparing
floats allocates until a function is fully optimised, so the state cache compares their bits.)

(as built, part 9: compute passes and indirect draws are in the front (`encoder.js`, `passcheck.js`); WebGL2 is refused them
by flag name whether validating or not. What a dispatch may not do with one resource in two ways at once (written storage and
anything else) is left to WebGPU's own validation, whose error names the command buffer: the calls exist only there. A scene
that names `needs` runs where the flags are and is held by its probes alone; the test lists which configurations lack what.
Times are in `rhi/timing.js` (shared) and `webgl2/timer.js`. Chrome's ANGLE on SwiftShader does answer timer queries;
Firefox here has none.)

(as built, part 11: the choice and the check are `rhi/boot.js` and `rhi/probe.js`, over `createRhi`, not inside it: the check
draws through the rhi's own public calls, so it needs a whole one. The surface read of section 10 shows only our own texture
on WebGL2, so the check reads the canvas itself through a new `rhi.readCanvas()` (after `present.js`, through a pixel pack
buffer), which is what would catch a picture that never reaches the screen. A browser without WebGPU is noted at info level,
so that a clean start prints nothing; a backend that fails its check is a warning. The canvas stays hidden until the first
frame, because the check draws on it. `describe()` also says `boot` (backends given up, each with its steps and log) and
`validating`; `pixelRatio` is added by the app. `fault.fatal(value, links)` carries the reload links. The body of the page
must have no background: it is painted over a canvas behind it.)

Dependencies are in order. The "Finished means" lines are proven by parts 3-9 (matching pictures), 10 (loss) and 2 and 12
(nothing left). From part 3 on, every scene is written restorable, so part 10 changes no scene.

(as built, part 10: the state machine and the stand-in backend are `rhi/loss.js`. A loss throws the whole backend away and
opens a new one, so no cache in either backend knows of loss. Refining section 12: pipelines are built **before** the restore
callbacks run, not after (a callback that writes level 0 may ask for the other levels); `beginFrame` returns false until
ready, but moves the upload queue while callbacks run, so that one may wait for it; `debug.lose()` loses as a driver does,
told in a later task, so `beginFrame` does not look for a loss that has not been told (a synchronous pump loop would then never
end). A command buffer recorded for a lost device is dropped and counted (`stats.droppedSubmits`). The "lose before the N-th
operation" hook is `rhi.debug.onOp`, not in the fakes. The registry wiring is `registerGpuAssets` (`assets/gpu.js`), which
`app/graphics.js` calls in part 11.)

(as built, part 8: pipelines are built from a timer, one finished a step (part 12: as many as fit in 8 ms) (`webgl2/compile.js`), with the warm-up draw of section
10 in `webgl2/warm.js`; `programs.js` asks and looks in two halves so that the parallel path waits on nothing. "Also the answer
to an unbound slot" is dropped: a draw that lacks a group is not made at all. A warm-up draw that raises a GL error fails the
pipeline (code `draw`), which refuses on WebGL2 what WebGPU refuses at creation; so does a block, loose uniform or attribute that
the package or the vertex buffers do not give. Found by the real driver: Chrome drops a global `enable` or `disable` of BLEND
that repeats the last global one, whatever the indexed calls set in between, so with `OES_draw_buffers_indexed` blending is
switched per target only.)

## 17. What fails, and how
| Failure | What happens |
|---|---|
| No WebGPU, or its probe fails | WebGL2; panel and report say why |
| No WebGL2 either, or a required extension or limit missing | fault screen naming it, with the report |
| Software rendering | runs; panel and report say "software" |
| A validation or driver error at run time | logged with the object's label, counted, in the report; never silent |
| A shader fails to compile or link | pipeline `failed`, its draws skipped, named in log and report |
| Device or context lost | section 12; repeated loss ends in "reload" with a report |
| Ring page or command stream full | another page / doubled, counted |
| Upload of a destroyed target, read across a loss | promise rejects with a code a caller can act on |
| Unsupported call on WebGL2 | `RhiError('unsupported')` naming the flag |
| Canvas of zero size (minimised) | frame skipped |

## 18. World class versus merely working
| Merely working | World class | Part |
|---|---|---|
| Two renderers that look alike | one contract, refused alike on both, compared pixel by pixel on two GL drivers | 2, 4 |
| "Tested in Chrome" | screen read after many frames (the blit trap) | 4 |
| Errors in the console | every error named by object, saved in one report, even with nothing thrown | 2, 11 |
| Black screen | self-check per backend, fallback with the reason | 11 |
| Reload on device loss | loss before any operation ends in the right picture; features carry no loss code | 10 |
| Shaders compile when first seen | built ahead, warmed with real state, progress shown | 8 |
| Loading stutters | uploads sliced under a budget, order kept | 7 |
| `generateMipmap` | own filter, right at odd sizes and in linear light, same on both | 6 |
| Garbage each frame | zero in our layer, measured, with a control | 7 |
| "We free things" | counted from outside the engine in three browsers | 12 |

## 19. For later passes
- **Pass 3**: emit the shader package of section 4; keep naga's `ADJUST_COORDINATE_SPACE` **off**; the portable shader rules of
  section 5; naga refuses a texture with two samplers; `Type_block_N` names come from its reflection; generate the GLSL of
  `builtin.js` and the conformance scenes. It decides the route; nothing here depends on naga beyond the reflection's shape.
- **Pass 4**: passes with timers, rings and streams, `pipelinesReady`, the surface, transient targets (cached framebuffers are
  dropped with their textures). The renderer uses the 0..1 projection only; `mat4`'s -1..1 variant has no user.
- **Pass 5**: the conformance runner, `describe()`, the report, `?backend` and `?validate`; the 2200G launcher flags of section 1.
- **Pass 10**: the format table, the upload queue, `assets/gpu.js`.

## 20. Known limits
- Nothing here runs on a GPU. ANGLE's D3D11 path (likely on the owner's Windows PCs), Mesa's AMD driver, real parallel
  compile, warm-up cost and timer queries are first seen on the hardware page (pass 5). No speed is claimed.
- WebGPU is tested on SwiftShader in Chrome only.
- llvmpipe and SwiftShader forgive some things real hardware does not (undefined reads after `discard`, precision). The
  validator is the answer where a rule is known.
