# Pass 9: light-image

## Mission
The final image: occlusion, antialiasing, bloom, grading.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Depth, normal and motion prepass, with motion for skinned and wind-moved geometry
- Ambient occlusion with bent normals on Full, a good cheap one on Core
- Temporal antialiasing and upsampling with history rejection on Full; multisampling with alpha to coverage on Core
- Sharpening, bloom from a mip chain without fireflies, glare for floodlights
- Grading by zone, time and weather through lookup tables, blended
- Depth of field and motion blur for staged shots only, both optional
- Screen-space reflections on Full with a graceful fallback

## Where it gets hard
- Foliage under temporal antialiasing: ghosting against shimmer
- Interface text must never be touched by any of this

## Finished means
- Moving test shots stay under a stated flicker measure
- Grading holds from noon to night with no crushed or clipped regions
