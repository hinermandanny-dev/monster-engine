# Pass 8: light-indirect

## Mission
Light that bounces: skies, probes, interiors.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Prefiltered sky light that follows the time of day
- Reflection probes with box projection and blending
- Irradiance probes: placement, a baker that runs in our build, leak prevention by visibility
- Blending across times of day and lamp states
- Large-scale occlusion for forests and streets
- Emissive surfaces included in the bake

## Where it gets hard
- Bake time on a machine without a GPU
- Size of probe data in a single file

## Finished means
- A room with one window and one lamp looks right at noon, dusk and night
- Probe data within its size budget, with the error against a path-traced reference stated
