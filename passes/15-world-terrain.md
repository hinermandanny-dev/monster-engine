# Pass 15: world-terrain

## Mission
Streaming terrain, and the editor that makes zones.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Chunked terrain with blended levels and no cracks, cliffs and overhangs as meshes
- Streaming with an upload budget; nothing pops, nothing stalls
- Collision and height queries that agree exactly with what is drawn
- Zone files: versioned, readable, merged by hand if needed
- Editor: sculpt, paint, scatter, paths and rivers as curves, placement, prefabs, undo, playtest in place
- Authoring from code as well as by hand, because most zones will be made by sessions, not by a mouse
- Composition tools: sight lines, landmark visibility, walking-time maps

## Where it gets hard
- An editor a session without a screen can drive and check

## Finished means
- A 500 m zone authored from a script and walked end to end without a frame over 33 ms in test conditions
- Editing, saving and loading gives the identical zone
