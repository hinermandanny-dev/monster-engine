# Pass 4: foundation-frame

## Mission
The frame graph, the scene layer and the frame itself.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- A graph where passes declare what they read and write; order, culling and memory reuse follow
- Graph errors in plain words: cycles, missing writers, format clashes
- A view of any intermediate picture, live
- Scene data: meshes, materials, instances, lights, cameras; a snapshot that the renderer alone reads
- Culling over a spatial structure, detail levels with hysteresis, sorting, batching, instancing
- Large worlds without jitter: camera-relative positions
- Camera rigs, blending and smoothing that do not depend on frame rate
- Quality settings as data, each feature with its own switch and cost
- Resolution scale and resizing without a flash

## Where it gets hard
- Zero allocation per frame
- A graph that is rebuilt every frame yet costs little

## Finished means
- 100,000 instances culled and drawn within a stated CPU budget in Node and Chrome
- Turning any feature off removes its passes and memory
- Every picture in the graph can be opened in the debug view on both backends
