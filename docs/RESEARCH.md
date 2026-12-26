# Research notes (25 Dec 2026). Search summaries were read, not every source in full.

| Finding | Effect on the plan | Source |
|---|---|---|
| Frostbite expresses a whole frame as a graph of passes and resources | render graph design | https://www.slideshare.net/DICEStudio/framegraph-extensible-rendering-architecture-in-frostbite |
| Chrome WebGPU on Linux: Intel Gen12+ and recent NVIDIA on Wayland; others behind a flag | two tiers; 2200G on Core | https://github.com/gpuweb/gpuweb/wiki/Implementation-Status |
| Core WebGPU has indirect draws but no multi-draw with a count | one indirect draw per bucket | https://gpu.krupitskas.com/culling/ |
| Ghost of Tsushima generates individual grass blades on the GPU | grass design | https://gdcvault.com/play/1027214/ |
| Hillaire's LUT atmosphere scales from mobile to high-end | sky design | https://diglib.eg.org/handle/10.1111/cgf14050 |
| Guerrilla's cloud system targeted about 2 ms on PS4 | clouds at reduced resolution | https://www.guerrilla-games.com/read/the-real-time-volumetric-cloudscapes-of-horizon-zero-dawn |
| GTAO is built for tight budgets; XeGTAO is an MIT reference | ambient occlusion | https://github.com/GameTechDev/XeGTAO |
| Temporal AA and upsampling is the common modern resolve | Full tier antialiasing | https://research.nvidia.com/labs/rtr/publication/yang2020survey |
| Stable cascades need texel-snapped projections | shadow design | https://therealmjp.github.io/posts/shadow-maps |
| DDGI updates probes with hardware ray tracing | we bake probes instead | https://cim.mcgill.ca/~derek/files/DDGI-lowres.pdf |
| Octahedral impostors carry large browser forests | distant trees | https://discourse.threejs.org/t/a-forest-of-octahedral-impostors/85735 |
| Basis/KTX2 transcodes one file to the GPU's own format | texture pipeline | https://github.com/KhronosGroup/3D-Formats-Guidelines/blob/main/KTXArtistGuide.md |
| Poly Haven assets are CC0 | art source option | https://polyhaven.com/license |
| Chrome has failed on data strings around 512 MB (2021 report) | chunked blobs, 150 MB ceiling | https://bugzilla.mozilla.org/show_bug.cgi?id=1721448 |

Still to research before their phase: probe baking without ray tracing, gamepad and audio
behaviour from `file://`, meshoptimizer and Basis transcoder packaging without WASM restrictions.

## The reference look: Pokémon Sword and Shield (25 Dec 2026)
**Limits of this study.** Text only: search summaries and fetched pages, the latter condensed by a small model. No image or video
of the game was viewed, and nothing was downloaded or extracted. Lines under "Confirmed" are what a developer or a published analysis
says. Lines under "Our reading" come from the researcher's general knowledge of the game, are not measured, and lose to the owner's
references wherever they disagree. Numbers marked "target" are ours, not the game's.

### Confirmed by developers or their studio
| Finding | Serves pass | Source |
|---|---|---|
| About half a year went into the tall grass: how far it shows, how densely, how detailed, because it is where creatures are met | 11, 16 | [F] |
| Lighting and glass reflections were named as hard work | 09, 12 | [F] |
| Art direction: the countryside, farmland, small towns and big cities of Britain, convincing through everyday detail (signs restyled from fantasy to real-world conventions); brighter, exaggerated places added for adventure | 18, 32 | [G], [H] |
| Great arenas are modelled on football grounds; the crowd reacts, screens show information | 26 | [G], [I] |
| Weather visibly changes a familiar field and which creatures are there, so players return to it | 17, 23 | [I] |
| A camp shows creatures with each other, with motions seen nowhere else; the team called the workload enormous | 21, 23 | [I] |
| The much larger screen and resolution are what made great size contrast (giant beside trainer) worth staging | 26 | [I] |
| Until this game, creature models were built per title to that title's spec, in Maya, with ShaderFX materials | 20 | [C] |

### Reported by others (secondhand)
| Finding | Serves pass | Source |
|---|---|---|
| Award judges: motions were reused between similar bodies as little as possible; trainers each throw differently | 21, 22 | [J] |
| Digital Foundry: dynamic 1080p docked (down to 864p), 30 fps with drops to 20; cascaded dynamic shadows from characters and branches; creature geometry close to the previous generation, lighting and materials better | 05, 07 | [D], [E] |
| Wild Area follows the console clock for time of day; towns and routes take their time from the story until the game is beaten | 17 | [K] |
| Outside the open area the camera cannot be turned | 24 | [L] |
| Whether creatures carry an outline is described differently by different viewers; no shader breakdown was found | 06, 22 | [M] |

### Weaknesses not to copy
| Weakness | Our rule | Serves pass | Source |
|---|---|---|---|
| Low-resolution, basic textures, shown up by the low camera | texel density floor (ART-BAR) | 10, 11 | [D], [E] |
| Characters and creatures appear suddenly at short range | no appearing in view (ART-BAR) | 16, 22, 23 | [D], [E] |
| Shadows flicker as the camera moves; no antialiasing | already failures in ART-BAR; checks in pass 7 and 9 | 07, 09 | [D] |
| Repeated, copied environment pieces | already a failure in ART-BAR | 16, 18 | [D] |
| Trees and large props in the open area read as crude next to the towns | the open field is held to the same bar as a town | 12, 16 | [N] |
| Weak or generic move animation (a kick with hardly any motion) | every move shows cause, travel and reaction (ART-BAR) | 21, 26 | [N] |
| Battles drag: text and animation play one after another, the menu is slow to arrive | text overlaps action (ART-BAR) | 26 | [O] |
| Routes between towns are very short and partly on rails | open clearings and side paths | 18, 32 | [L] |

### Not found
No trustworthy figure or talk for: polygon or bone counts, rigs, texture sizes, shader structure, rim light, camera distance or
angle, idle timing, water, sky, terrain or lighting by time and weather. Fan-made models were ignored: they say nothing about the game.

### Our reading (unverified)
- **People** (22): lifelike rather than doll-like: long legs, adults near 7 heads tall, the young player near 6; hands and shoes a
  little large; a silhouette carried by one or two bold clothing shapes; clothes flat in color with little fabric noise.
- **Creatures** (20, 21): a few large rounded or tapered forms, a silhouette readable as a black shape, large clear eyes, two to four
  main colors in clean patches. Detail is painted more than modelled.
- **Shading** (06): soft two-tone, shade tinted not darkened to gray, creature detail held by color rather than by normal maps.
- **Motion** (21): an idle that breathes and shifts weight; wind-up and recovery often brief, which is part of why moves feel weak.
- **Lighting** (08, 17): bright, low-contrast, forgiving by day; arenas and caves carry the drama with bloom and colored light.
- **Vegetation and terrain** (11, 12, 15): broad gentle ground with cliffs and ledges as borders; paths, stone walls and hedges lead
  the eye; foliage is the weakest and water and sky are simple. Here our target stands above the reference, not beside it.
- **Architecture** (18): steep roofs, chimneys, brick and stone low houses in villages; one tall landmark visible from far in a city;
  industry shown by large pipes, gears and steam. We take the principle (a landmark and a trade per town), none of the designs.
- **Interface** (26, 29): slanted panels, large touch-sized choices, quick springy entry, high contrast.

**For the commander:** ART-BAR's battle interface line (the owner's choice) is close in arrangement to this game's, while pass 26
requires no shared layout. Pass 26 should settle what differs, with the owner if need be. Whether the camera turns freely stays his question.

[C] https://cedec.cesa.or.jp/2022/session/detail/61.html
[D] https://nintendoeverything.com/pokemon-sword-shield-tech-analysis/
[E] https://www.nintendolife.com/news/2019/11/video_digital_foundry_delivers_its_verdict_on_pokemon_sword_and_shield
[F] https://www.famitsu.com/news/201910/25185773.html
[G] https://docs.pokeamice.com/ja/interview-gi-2019-going-big/ (translation of a Game Informer interview)
[H] https://pokejournal.hatenablog.com/entry/2019/10/12/063535 (translation of a Game Informer interview)
[I] https://www.4gamer.net/games/451/G045125/20191112090/
[J] https://cgworld.jp/interview/202009-cedecawards.html
[K] https://dotesports.com/pokemon/news/how-to-change-the-day-and-night-cycle-manually-in-pokemon-sword-and-shield (search summary only)
[L] https://geektogeekmedia.com/geekery/reviews/pokemon-sword-and-shield-review/
[M] https://www.dexerto.com/pokemon/pokemon-sword-shield-graphics-452329/
[N] https://www.thegamer.com/pokemon-sword-shield-screenshots-bad-good-graphics/
[O] https://www.thegamer.com/pokemon-gen-9-battles-too-long/

## Memory, pooling and reuse (26 Dec 2026)
**Limits of this study.** **S**: read in the specification or page named. **M**: measured here with a throwaway page opened from
`file://` (Chrome 159 headless, Firefox 162, the test harness's flags, Linux, no GPU). **R**: a developer's report on their own
hardware, fetched and condensed by a small model; not repeated by us. **Ours**: our reading, unmeasured. No source gives a pause length
we could rely on for our frame, and nothing here says anything about speed on the owner's machines. No V8 or Firefox source was
found that compares pooled with fresh `ArrayBuffer`s.

### Garbage collection and pools
| Kind | Finding | Owner pass | Source |
|---|---|---|---|
| S | V8 copies young-generation survivors in a main-thread pause (parallel); the cost follows what survives. Major marking is mostly concurrent, but the collection still ends with a pause; idle time is used when there is some | 04, 05 | [a], [b] |
| S | SpiderMonkey has a nursery and does most major work in slices; root marking, compaction and the first part of sweeping are not sliced | 05 | [c] |
| S | A pool trades pauses for start-up time, memory that does not shrink, and objects that must be reset | 04, 16 | [d] |
| S | `subarray` and every view constructor make a new object. `writeBuffer(…, dataOffset, size)`, `bufferSubData(…, srcOffset, length)` and `getBufferSubData(…, dstOffset, length)` take a range without one | 02 | [e], [f], [g] |
| Ours | Pool only what is made per frame or per tick, or is large. Short-lived load-time objects are cheap; a pool of them only lengthens major collections | all | |
| Ours | Three lifetimes: **frame scratch** (one kept buffer, a bump offset reset each frame, views made once), **fixed-size pools** (chunks, free list of indices, a generation against stale handles), **rings** (power-of-two size, overflow counted or refused, never silently overwritten) | 04, 15, 16 | |

### Workers from `file://`
| Kind | Finding | Owner pass | Source |
|---|---|---|---|
| M | Both browsers: origin `"null"`, not cross-origin isolated, no `SharedArrayBuffer` global (window or worker), and posting shared Wasm memory throws `DataCloneError`. Isolation needs response headers, which a file has none of | 01 (as designed) | [h] |
| M | A Blob URL worker starts in both, and a transferred buffer goes there and back intact. Chrome refuses `new Worker('w.js')` and `fetch` from a file page; this Firefox allowed both, so neither is something to build on | 01, 10 | |
| S, M | Transfer detaches the sender's buffer and every view of it (length 0). The reply is a new `ArrayBuffer` object, so a pool keeps the **memory** but makes new views each trip | 10, 15 | [i] |
| S | A typed array posted without transfer copies its **whole** underlying buffer, also for a small `subarray`. A view in the transfer list throws: list `view.buffer` | 10, 15 | [j] |
| S, M | `WebAssembly.Memory` buffers cannot be transferred (`TypeError`). A Wasm transcoder's output is copied into an ordinary buffer first | 10 | [k] |
| M | `ArrayBuffer.prototype.transfer` and resizable buffers exist in both browsers and in Node 22.24 | 10 | [l] |
| Ours | Pooled job buffers are lent: the worker transfers each one back, also after a cancel or error. A crashed or hard-cancelled worker (`scheduler.js` terminates it) loses what it held, so the pool counts loans and replaces losses. Size classes, not exact sizes | 10, 15 | |
| Ours | Base64 blob text is a string, which cannot be transferred: each block sent to a worker is copied. Keep blocks small, send a few at a time, drop the DOM text and the string afterwards | 10 | |

### GPU buffers
| Kind | Finding | Owner pass | Source |
|---|---|---|---|
| S | `writeBuffer` is the safe default. A ring of mapped staging buffers avoids making buffers and waiting on busy ones, at the price of more code and memory; try it only if writes are measured to be a bottleneck. `mappedAtCreation` works once per buffer | 02, 05 | [m] |
| S | `MAP_WRITE` combines only with `COPY_SRC`, `MAP_READ` only with `COPY_DST`: staging and readback buffers are pools of their own | 02 | [n] |
| S | A mapped range is detached by `unmap` and cannot be transferred: a worker's result cannot be decoded straight into it on another thread; it comes back as an ordinary buffer and is written | 02, 10 | [n] |
| S | `writeBuffer`'s `dataOffset` and `size` count **elements** for a typed array, **bytes** otherwise; size and destination offset are multiples of 4 bytes | 02 | [e] |
| S | In `bufferSubData`, `length` 0 means "all the rest", but WebGPU's `size` 0 means nothing: the WebGL2 twin must skip an empty write. It also needs a view, not a bare `ArrayBuffer`, to take a source offset | 02 (parts 3, 4) | [g] |
| S | A WebGL sync object is not seen signalled until the task returns; the browser may cap the wait at zero. Flush after `fenceSync`, poll with timeout 0 in later tasks, then `getBufferSubData`, from a `_READ` buffer | 02 (part 4) | [g], [o] |
| S | Delete GL objects (and `destroy` GPU ones) when done; do not wait for the collector | 02 | [o] |
| R | Chrome on D3D11, Intel UHD: a partial write into a buffer the GPU still read stalled; orphaning doubled the cost there; two buffers used in turn removed much of it, offsets within one buffer did not help by the author's analysis. No wait on an RTX 4080 | 02 (part 7), 05 | [p] |
| R | A second project found orphaning made no difference on ANGLE D3D11 | 02 | [q] |
| Ours | The plan's three page sets, one per frame in turn, are separate buffers and fit both reports. A second `submit` in one frame that appends to a page already drawn from is the case to time on the hardware page | 02 (part 7), 05 | |

### Seeing it
| Kind | Finding | Owner pass | Source |
|---|---|---|---|
| M, S | From `file://`, `measureUserAgentSpecificMemory` is absent (it needs isolation). `performance.memory` and the `longtask` and `long-animation-frame` observers were there in Chrome and not in Firefox | 05 | [r] |
| Ours | The portable instruments are our own: bytes and counts per pool and GPU record, high-water marks, loans out, and gaps between frame times for hitches. Chrome's DevTools protocol (the harness's `memory()`) is for tests | 02, 05 | |

### What this changes
ARCHITECTURE: section 2 gains buffer ownership and the three lifetimes, and its zero-allocation line now excepts the objects the
graphics APIs return; section 12 says blob text and Wasm output are copied; section 14 says what a soak can measure. No pass file
changes: each pass above already owns "all of it" in its area.

### Tidbits, good for any browser game
- A typed array sent to a worker takes its whole buffer with it, however small the view. [j]
- Transfer the buffer and have the worker transfer it back: one block of memory can shuttle all game long. [i]
- From a double-clicked HTML file, do not count on `SharedArrayBuffer`; do start workers from a Blob URL. [h]
- `bufferSubData` and `writeBuffer` accept a source offset and length, so an upload needs no `subarray`. In WebGL, length 0 means everything. [e], [g]
- Make a fence now, ask about it in a later task; it cannot be done sooner. [g]

[a] https://v8.dev/blog/trash-talk
[b] https://v8.dev/blog/orinoco-parallel-scavenger
[c] https://source.firefox.dev/docs/js/gc.html
[d] https://web.dev/articles/speed-static-mem-pools
[e] https://www.w3.org/TR/webgpu/#dom-gpuqueue-writebuffer (read in the specification's source, gpuweb `spec/index.bs`)
[f] https://tc39.es/ecma262/multipage/indexed-collections.html#sec-%typedarray%.prototype.subarray
[g] https://registry.khronos.org/webgl/specs/latest/2.0/ (read in the repository's source)
[h] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer
[i] https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects
[j] https://html.spec.whatwg.org/multipage/structured-data.html#structuredserializeinternal
[k] https://webassembly.github.io/spec/js-api/#memories
[l] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/ArrayBuffer/transfer
[m] https://toji.dev/webgpu-best-practices/buffer-uploads.html
[n] https://www.w3.org/TR/webgpu/#buffer-mapping (read in the specification's source)
[o] https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices
[p] https://github.com/d954mas/neotolis-engine/issues/755
[q] https://github.com/flutter/flutter/pull/191845
[r] https://developer.mozilla.org/en-US/docs/Web/API/Performance/measureUserAgentSpecificMemory
