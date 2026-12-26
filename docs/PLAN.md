# Monster Engine: master plan

Companion files: `ARCHITECTURE.md` (how), `ART-BAR.md` (what finished looks like),
`RESEARCH.md` (sources), `GITHUB.md` (how GitHub is used), `passes/` (the work, in order), `../RUN.md` (how it runs).

## 1. The target, stated honestly
"AAAA" here means: nothing on screen reads as placeholder, the frame holds up in a still and in motion, and every
system behaves like a shipped game. It does not mean matching the content volume of a studio with hundreds of people
over several years. What this project can match is technique and finish in a small, dense world. So the rule is:
**one small area at full quality before any second area**, and the world grows only as fast as it can stay at that quality.

Current state: no engine code. Work starts at the foundation and each layer is finished before the next stands on it.

## 2. Pillars, in priority order
1. **Architecture that does not get rewritten.** Every effect is a pass in a graph, every object comes from data.
2. **Image quality.** Lighting, materials, vegetation, sky, water and a stable antialiased image.
3. **Frame pacing** on three real PCs, with a budget per pass.
4. **A game**: explore, encounter, battle, catch, save.
5. One HTML file, double-click to play.

## 3. What limits quality, and the answer to each
| Limit | Answer |
|---|---|
| Content. Code-generated trees and rocks look generated. | Recommended: CC0 scans (Poly Haven, ambientCG) repainted by our own bake into the chosen style, plus procedural variation. |
| One HTML file must hold everything. | Compressed textures and meshes, a hard size budget, streaming-style decode at load. |
| Weakest PC has no graphics card and likely no WebGPU on Linux. | A complete WebGL2 backend for it, and a launcher that switches WebGPU on where the browser hides it. |
| No multi-draw in core WebGPU. | Batch by mesh and material, compute culling that compacts instances, one indirect draw per bucket. |
| The build machines have no GPU. | Software rendering checks correctness only. A hardware page the owner opens measures speed and correctness on his three PCs. |
| An AI grading its own screenshots drifts toward "good enough". | A written art bar taken from the owner's references, fixed shots, a critic who did not build it, and his sign-off at gates. |

## 4. Phases and gates
A gate is the owner's sign-off. The next pass waits for it.

| Phase | Passes | Gate proof |
|---|---|---|
| F Foundation | 01-05 core, GPU layer, shaders, frame graph and scene, proof | everything exercised on both backends; the hardware page ready for three PCs |
| L Light | 06-09 materials, shadows, indirect light, the final image | reference scenes correct on both backends |
| S The slice | 10-14 one 60 x 60 m lakeside clearing with a cottage, at final quality | **SLICE**: eight shots and frame times on the owner's PCs |
| W World | 15-19 terrain and editor, scale, sky and weather, places, interiors and caves | a 500 m zone that never drops below the slice |
| C Characters | 20-23 skeletons, animation, people, creature behavior | **CREATURES**: a creature and a trainer believable in every light |
| G Game | 24-31 exploring, battle rules, battle staging, catching, story tools, menus, sound, the whole loop | **GAME**: twenty minutes, start to finish |
| P Production | 32-35 the region's plan, first areas, chapter one, polish | **REGION** before building it, then **CHAPTER-ONE** |

## 5. Decisions
Made by the owner on 25 Dec 2026:
- **Creatures** are rigged 3D models from his own files. No sprites. Needed from pass 20 on; until then an original test creature is used.
- **Look and battles** as described in ART-BAR.md.
- **Both backends**, WebGPU and WebGL2, for the life of the project.
- **Models**: Sonnet for every role.

Still his, to be asked when close and not before: the region, story and world layout (before pass 32), followers, how the camera may be
freed, and the size of the creature roster. Working assumption for the file: up to 150 MB, checked by the build.

## 6. Risks
| Risk | Watch | Response |
|---|---|---|
| WebGPU drew black on the RX 6800 in another project | hardware page, pass 5 | nothing visual is signed off before that page is green there |
| naga cannot translate a shader to GLSL | build fails | keep compute WebGPU-only, hand-check shared code |
| Load time or memory from a huge single file | size and load test in CI | cut resolution, split optional packs |
| Supplied models vary in rig, scale and materials | pass 20 import report | a strict importer that names every fault, retargeting, material remapping |
| Two backends drift apart | twin shots in every visual pass | the same scene must match within a tolerance |
| Shallow work or checks that cannot fail | critic, `npm run prove` | a pass cannot close; the commander changes the approach |
| Usage | private ledger | caps, the commanders' split, one worker at a time |

## 7. Content
Original region, story, maps, music, interface and characters. Creature models are the owner's files: placed in `assets/creatures`, never
committed, never published, never made or altered here. A build that contains them stays on his machines.
