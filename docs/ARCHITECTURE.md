# Architecture (target)

Status: the foundation is built (layers, build, math, time, randomness, entities, systems, state and replay, jobs, asset
handles, log and fault screen; sections 1, 2 and 2b) and so is the hardware layer on both APIs (section 3). The game's own
picture is still a cleared screen: there is no renderer yet, and what is drawn are the hardware layer's conformance scenes
(`?conformance`). The rest is design.
Timings are budgets to measure, not results.

## 1. Layers and rules
```
app/      composition root: the only place that wires everything
game/     rules, creatures, battles, story, saves          pure, runs in Node
sim/      world state, ECS, movement, collision, time      pure
world/    zones, terrain data, scatter, weather state      pure
scene/    cameras, lights, instances, LOD choice, culling  pure
assets/   runtime decode, GPU upload, handles
render/   render graph, features, quality settings
rhi/      the hardware layer: rhi.js in front of webgpu/ and webgl2/
platform/ input, audio, storage, workers
core/     math, time, randomness, hashing, logging, job logic           pure
tools/    asset bake, shader build, packer, brain, checks
```
Order, low to high: core, platform, rhi, render, assets, scene, world, sim, game, app. A layer imports only its own
or a lower one; a pure layer's whole import closure never reaches platform, rhi, render or app (`tools/layers.mjs`, a test).
In `core` and the pure layers the guard also allows only the language's own globals and the exact `Math` functions, and no
`**` (other results come from `core/dmath.js`). Entity columns are private to `sim/ecs`, and `sim` has no import path to
the asset registry.
Only `rhi/` touches a GPU API. Features never call each other:
they declare graph resources.

The build (`tools/build.mjs`) makes one HTML file, the same bytes for the same source: a content security policy that
refuses the network, the fault script, then the program with the worker's code inside it as text.

## 2. Frame and threads
- Fixed 60 Hz simulation, interpolated rendering (`core/time.js`, `platform/loop.js`): display snapping, a step cap,
  pause, single step and time scale. Deterministic random streams per system.
- Entity storage: a small struct-of-arrays ECS (typed arrays, chunks of 512 rows), so systems iterate without allocating.
  Changes made while systems run are commands, applied after each system.
- Systems run by phase (`input think act move resolve late`) and declared order, never registration order. They reach
  data through a context that checks their declarations; verify mode (dev and tests) checks that nothing else changed.
  Conflicting systems without an order are a build error. Events live for one tick and are copied to outboxes.
- Workers from Blob URLs (works from `file://`): asset decode, terrain meshing, scatter. No SharedArrayBuffer;
  transferable buffers only. Priority, cancel, time limits, crash replacement, and inline running when workers are
  refused. So far the only game job is the determinism self-check.
- A transferred buffer belongs to the other side until it is sent back. Pooled job buffers are lent and returned; a pool
  replaces what a terminated worker held (not built: nothing pools yet).
- Memory is reused by lifetime (design): per-frame scratch reset each frame, fixed-size pools with generations, rings that
  count or refuse an overflow. Only per-frame, per-tick or large things are pooled (RESEARCH, memory).
- Zero per-frame allocation by our code in render and sim hot paths; a test counts it (so far: the simulation and `core`).
  What the graphics APIs themselves return (WebGPU's encoder, pass, command buffer, canvas view) cannot be avoided.
- Each frame (from "extract" on is design): sim → extract (snapshot of what is drawn) → cull → build graph → record → submit.
  The renderer reads only the snapshot, never live game state.

## 2b. State, determinism and conventions
- What the simulation is told from outside arrives as per-tick input records (a job's result as a record's payload).
  State is the tick, the entity table, every row, the random streams that have drawn and every resource not marked
  static. Hash, snapshot and restore are one walk over it (`sim/state.js`). Snapshots describe their own layout and
  migrate by name.
- Every run of the page is recorded from a keyframe; a fault report carries it and `npm run replay` plays it.
- The same results on every machine: own transcendental functions, checked against the fdlibm C. The page repeats a
  600-tick run and compares its hash with the build's. Measured on x86-64 only.
- Budget: 50,000 entities until a keyframe has been measured on the low target.
- Conventions: right-handed, +Y up, camera along -Z, metres, radians; column-major matrices; quaternion `[x,y,z,w]`;
  `mul(a,b)` applies b first; projection is reversed Z with an infinite far plane (depth 0..1, and a -1..1 variant).

## 3. RHI (built)
Shaped on WebGPU: immutable pipelines, bind groups by update rate (frame / view / material / object), explicit passes,
compute, indirect draws, timestamp queries, texture arrays, mip chains, MSAA, compressed formats.
- Uniform ring buffer with dynamic offsets; no per-draw buffer creation.
- Pipeline cache keyed by shader variant and state; all pipelines built at load with a progress bar.
- Capabilities reported as flags (`rhi.caps`: `compute`, `storageBuffers`, `storageTextures`, `indirect`, `timestamps`,
  `float32Filter` and their like); which formats there are, compressed ones too, in `rhi.formats`.
- Device and context loss is recovered inside the RHI: every object is a record made again on the new device, and whoever
  holds data writes it again by a `restore` callback, which the asset loaders (`assets/gpu.js`) give their buffers and
  textures: an asset's value stays the same object. What only holds views, groups, targets and pipelines carries no loss code.

## 4. Render graph
Modelled on Frostbite's FrameGraph: setup (passes declare reads and writes), compile (order, cull unused passes,
assign transient textures and reuse them), execute. Rebuilt each frame from the quality settings.
Gives: features as plugins, automatic resource lifetimes, per-pass timing, a debug view of any intermediate target.

## 5. Shader system
- WGSL is the source and GLSL ES 3.00 is generated from it (`naga` is the first candidate; pass 3 decides). Output is cached in `shaders/gen`.
- A small preprocessor adds includes and `#ifdef` variants; variants are listed in data and all compiled by a test.
- Shared chunks: BRDF, shadows, fog, atmosphere, noise, wind. One definition each.
- Uniform layouts generated from one schema into both WGSL and JS, so offsets cannot drift.

## 6. Feature tiers
| | Core (WebGL2) | Full (WebGPU) |
|---|---|---|
| Culling | CPU, chunked, instanced | compute frustum + two-phase occlusion on a depth pyramid |
| Lights | CPU-binned clusters in a data texture | compute-binned clusters |
| Vegetation | instanced meshes, impostors | compute-generated blades and instances |
| Particles | CPU | compute |
| Atmosphere, clouds | low-resolution fragment LUTs, 2D clouds | compute LUTs, volumetric clouds |
| Antialiasing | FXAA or MSAA | temporal with upsampling |

Core must be complete and look deliberate. The same scene on both must read as the same picture.

## 7. Frame order and budget (Full, 1080p, 16.6 ms on an RTX 3060)
| Pass | Budget ms |
|---|---|
| Sim, extract, cull (CPU, overlapping GPU) | 3.0 CPU |
| GPU culling, depth pyramid | 0.5 |
| Shadow cascades + contact shadows | 2.5 |
| Depth, normal, motion prepass | 1.2 |
| Ambient occlusion | 1.0 |
| Opaque: terrain, objects, vegetation, characters | 5.0 |
| Sky, clouds, aerial perspective | 1.5 |
| Water | 1.5 |
| Volumetric fog, particles, transparents | 1.2 |
| Temporal AA and upsampling | 1.0 |
| Bloom, exposure, grade, UI | 0.8 |
The sum is above 16.6, so High renders below native and upsamples. Core targets 33 ms at 720p internal on the 2200G.

## 8. Lighting and materials
- Clustered forward shading: many lights, MSAA-friendly, one path for characters and transparents.
- Metallic-roughness BRDF (GGX, height-correlated visibility, energy compensation), sheen and translucency for foliage
  and cloth.
- Indirect light: a sparse grid of irradiance probes baked per zone for a few times of day and blended. Probes first;
  ray-traced dynamic GI is out of reach without hardware ray tracing in WebGPU.
- Reflections: prefiltered sky and local probes, planar for water, screen-space on Full.
- Ambient occlusion: GTAO with bent normals, temporally filtered (Full); baked and blob occlusion (Core).
- Shadows: 4 stable, texel-snapped cascades, depth bounds fitted to visible pixels on Full, contact-hardening filter near
  the camera, screen-space contact shadows, alpha-tested foliage casters, cached far cascade.
- Exposure in physical-ish units with auto exposure, filmic tone curve, 3D LUT grade per time of day and weather.

- Style lives in the lighting, not in a filter on top: a shade-tint curve moves shadowed surfaces toward the zone's shadow color, people and
  creatures use a soft two-step ramp fed by the same lights, and both are data per zone and time of day.

## 9. Atmosphere, clouds, water
- Sky: Hillaire's LUT method (transmittance, multi-scattering, sky view, aerial perspective). Sun, moon, stars.
- Clouds: ray-marched layered volumes from 3D noise and a weather map at quarter resolution with temporal
  reprojection (the Nubis approach, scaled down); they shadow the ground.
- Water: mesh with layered waves, depth absorption, refraction, planar or screen-space reflection, foam from depth and
  flow, caustics projected onto the bed, ripples from characters, shoreline wetness.

## 10. Terrain and vegetation
- Heightfield in chunks with distance-blended levels (CDLOD), no cracks, up to 8 material layers from texture arrays
  blended by height, anti-tiling sampling, cliffs as meshes.
- Grass: after Ghost of Tsushima. Full: compute places and culls Bezier blades with clumping; wind from a shared field;
  blades widen as density drops with distance. Core: instanced clump meshes with the same wind and palette.
- Trees: trunk and branch mesh, leaf cards with alpha-to-coverage and translucency, three mesh levels, then octahedral
  impostors with dithered transitions.
- Props, flowers, pebbles: rule-based scatter from the map data with exclusion masks, seeded and reproducible.

## 11. Characters: creatures and people
All are skinned meshes with skeletons. Creatures come from the owner's glTF files; people are ours.
- **Import** checks and reports every fault by name (scale, axes, missing clips, too many influences, bad materials), then bakes: 4 influences
  per vertex, compressed clips, material remap to our character shading, bounds per clip, three levels of detail.
- **Skinning** in compute on Full, in the vertex stage from a bone texture on Core. Same result, compared by a test.
- **Animation**: clips, blend spaces for speed and turn, additive layers (breathing, flinch), masks by body part, root motion, and a state
  machine with interrupts and events (footstep, strike, cry) written as data.
- **On top of clips**: feet planted on slopes, look-at for head and eyes, spring bones for ears, tails and cloth, blinking and mouth shapes
  where the model has them. These make few clips feel like many.
- **Missing clips** fall back along a declared chain and are listed in the import report. The engine never invents a creature's motion silently.
- **Grounding**: contact shadow and occlusion, grass bending, ripples, footprints, breath in cold zones.

## 11b. Battle staging
Rules and presentation are separate programs. The rules emit events; a director turns events into shots.
- **Director**: a library of shots (rest, command, attacker, impact, reaction, faint, entrance), each with framing rules that adapt to creature
  size and terrain, never clip through anything, and never cross the line of action. Seeded, so a battle replays the same.
- **Moves** are timelines of tracks: pose, camera, particles, light, sound, time scale, screen shake. New moves are data.
- **Arena**: found in the surrounding terrain by a search for flat open ground, or a built stadium with an instanced crowd that reacts to events.

## 12. Assets and the single file
```
assets/src (CC0 downloads, the owner's files) → bake (resize, pack channels, KTX2/Basis, meshopt, LODs, impostors)
→ pack (manifest + binary blobs) → dist/index.html
```
- Blobs are stored as many separate base64 script blocks, decoded in workers, then removed from the DOM, so no single
  giant string is built. Strings cannot be transferred, so each block is copied to its worker; Wasm transcoder output is
  copied into an ordinary buffer before it is transferred.
- Transcoder chooses BC7, ETC2 or ASTC at load.
- Size budget per category, enforced by the build. Every third-party file has a recorded source and licence;
  the build refuses one that does not.

## 13. Game layer
- Data first: creatures, moves, types, encounter tables, maps, dialogue are JSON with schema validation.
- Battle core: deterministic state machine emitting events; presentation replays events. Fully testable in Node.
- World scripting: small event graphs for triggers, dialogue and cutscenes.
- Saves: versioned with migrations, localStorage plus export to file.
- UI: a retained layer drawn in DOM over the canvas; keyboard, mouse and gamepad.
- Audio: WebAudio buses, positional ambience, adaptive music layers, original or CC0 sound.
- In-game editor (dev builds): place props, paint terrain and scatter, save map files.

## 14. Proof
- Node tests for pure layers; layer-import test; browser tests of the built page in Chrome and Firefox from `file://`
  (`tools/browser`); shader-variant compile test (to come).
- Determinism (36,000 ticks, same hashes in Node, Chrome, Firefox) and allocation (a million entity updates, none) tests.
- Fixed camera shots on both backends compared with an accepted image and a tolerance; changes need review.
- Every check proves it can fail: `npm run prove`.
- The critic compares every shot with `ART-BAR.md`.
- Per-pass timings saved per machine; the hardware page, opened on each of the owner's PCs, shows and saves the results.
- Soak test: fly a path for minutes and check memory stays flat. From `file://` a page cannot measure its memory in
  Firefox, so the page counts its own pools and GPU records; the test harness adds Chrome's heap and buffer bytes.
