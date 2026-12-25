# Pass 2: foundation-gpu

## Mission
Build the hardware layer properly on WebGPU and on WebGL2, behind one interface shaped like WebGPU.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Buffers, a per-frame uniform ring, staging uploads with a budget
- Textures: arrays, cubes, 3D, mips, HDR formats, compressed formats, partial updates
- Samplers and bind groups by how often they change
- Pipelines: cached by state, created without hitches
- Several targets, multisampling and resolve, depth formats, reversed depth on both backends
- Compute, storage and indirect draws on WebGPU, with capability flags
- The WebGL2 twin: state cache, uniform buffers, vertex arrays, instancing, the coordinate differences solved in one place
- Readback for tests, timestamps where present
- Device and context loss at any moment, recovered in full
- Debug names, validation in development builds, a leak report

## Where it gets hard
- A black screen on real AMD hardware in another project: log adapter, limits and every validation error, and design to be diagnosable from one saved report
- WebGPU in software (SwiftShader) for tests on machines without a GPU

## Finished means
- One conformance suite of small rendered scenes gives matching pictures on both backends
- Losing the device during every test still ends in the right picture
- A thousand resources made and destroyed leaves nothing behind
