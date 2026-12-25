# Pass 6: light-materials

## Mission
Physically based materials that carry the chosen style.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- HDR pipeline, exposure in sensible units, automatic exposure with limits, a tone curve that keeps saturated greens and blues clean
- GGX with energy compensation, cloth, foliage translucency, clear coat, emission that lights and blooms
- Normal, roughness, height and occlusion maps; specular antialiasing from normals
- Texture array materials, blending by height, anti-tiling, detail layers
- Triplanar and stochastic mapping where stretching would show
- The shade-tint curve and the soft two-step ramp for characters, as data
- Procedural variation: hue, wear, moss, wetness
- Material reference scene: spheres, planes, a brick wall, bark, grass card, glass, metal

## Where it gets hard
- Style and physics together: tinting must not break under many lights, at night or indoors
- The same material on both backends

## Finished means
- Energy tests: a white furnace stays white
- Reference scene accepted on both backends, noon, dusk and lamp light
