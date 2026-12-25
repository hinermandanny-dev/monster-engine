# Pass 10: slice-assets

## Mission
Turn free scans and our own generators into the painted look.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- A downloader that records source and license and refuses anything without one
- The painterly bake: remove photographic noise and baked light, simplify into broad strokes, unify hue and roughness, make it tile
- A side-by-side page of raw against baked for every material
- Compression to KTX2 and meshopt, mip generation that keeps alpha coverage, packing, size budget per category
- Mesh intake: cleanup, detail levels, collision shapes, instancing data
- The first material sets: lawn, dry path, wet mud, pebbles, bark, leaves, old brick, plum-dark wood, roof tile

## Where it gets hard
- A filter alone looks like a filter: masks, edges and palette need care
- Loading a large single file without freezing

## Finished means
- Every material passes the art bar at arm's length and at fifty meters
- The packed file decodes in a worker without a frame over 50 ms
