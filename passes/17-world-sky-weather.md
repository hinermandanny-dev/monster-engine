# Pass 17: world-sky-weather

## Mission
A living sky, day and night, and weather that touches everything.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Atmosphere tables with aerial perspective, sunrise and dusk
- Volumetric clouds on Full, layered clouds on Core, one weather map for both
- Fog banks, light shafts
- Weather as a state machine with slow believable changes: clear, overcast, rain, storm, snow, fog, wind
- Wet surfaces, puddles, snow cover, drips under roofs, ripples
- Lightning that lights the scene
- Calendar and clock with per-zone rules

## Where it gets hard
- Every material and light must look right in every state: test the matrix, not samples

## Finished means
- A full day and every weather change with no visible jump
- Rain never falls indoors or under a roof
