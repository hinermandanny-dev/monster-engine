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
