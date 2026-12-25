# Pass 5: foundation-proof

## Mission
The instruments. After this pass, no claim about looks or speed goes unmeasured.

## It owns
Not a list of tickets. The pass owns all of it, decides the order, and adds what is missing.
- Fixed shots as data, rendered headless on both backends
- Picture comparison with a perceptual measure, tolerances per shot, a difference image, accepted pictures that change only on purpose
- Twin comparison: the same shot on both backends must read as the same picture
- Timings per pass, CPU and GPU, with percentiles and hitch detection
- Counters for draws, triangles, memory and uploads
- Soak runs that fly a path and watch memory
- The hardware page: one file the owner opens on each PC. It runs conformance, shots and timings, says pass or fail in plain words, and saves one small report
- A launcher for the Linux machine that switches WebGPU on in Chrome, and the same page to prove it worked

## Where it gets hard
- Software rendering is slow: keep the whole test run under 15 minutes
- The hardware page must be useful to someone who will not open a console

## Finished means
- A one-pixel shift, a wrong gamma and a missing light are each caught by the picture tests
- The report page finds a deliberately broken backend and says which step failed
