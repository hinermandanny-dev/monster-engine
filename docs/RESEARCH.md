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
