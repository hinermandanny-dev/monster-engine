# Pass 1: foundation-core

## Mission
Lay the base everything stands on: the build, layers, time, randomness, entities, math, jobs. And first of all, the habit of proof.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- No vacuous checks, before any engine code (issue #1): every test file ships with its deliberate breaks, and the proof run is part of closing
- The build: `src` to one self-contained `dist/index.html` that opens from `file://`, reproducible byte for byte
- Layer folders and a test that refuses an upward import
- Fixed 60 Hz simulation, interpolated drawing, catch-up limits, pause and time scale
- Seeded random streams per system, and a hash of the whole simulation state
- Entity storage in typed arrays, queries that allocate nothing, safe creation and removal while iterating
- Systems with declared order and declared reads and writes
- Worker jobs from Blob URLs: transfer, cancel, priority, errors that reach the caller, a fallback when workers are refused
- Vectors, matrices, quaternions, dual quaternions, bounds, frustums, curves, springs
- Asset handles with states, dependencies, reference counts and clean release
- Structured logging and an in-page fault screen that says what broke

## Where it gets hard
- Browser differences under `file://`
- Keeping results identical across machines: which Math functions may differ, and what to use instead

## Finished means
- Ten simulated minutes give the same state hash in Node and in Chrome
- A million entity updates with zero bytes allocated, measured
- The built file opens from disk with no console message
