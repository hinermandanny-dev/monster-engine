# Pass 3: foundation-shaders

## Mission
One shader language, two backends, no drift.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Choose and justify the WGSL to GLSL ES 3.00 route; make it part of the build
- Includes, variants declared as data, dead variants refused
- One schema for uniform and vertex layouts that writes both the shader structs and the packing code
- The shared library: BRDF pieces, noise with derivatives, packing, color spaces, sampling patterns, dithering, wind
- Errors that point to the original line
- Live reload in the development page

## Where it gets hard
- Precision and derivative differences between backends
- Alignment rules that fail silently

## Finished means
- Every variant compiles on both backends in a test
- Numerical tests of library functions against reference values computed in Node, on both backends
- A deliberately misaligned layout is caught
