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
- One command for the GPU, screenshot and picture-comparison checks: run now, run at a given ISO 8601 time, or clear a pending run. It needs no edit to `.github`, `brain` or `tools/brain`, and `npm test` runs its own checks as before, pending run or not
- Reference pictures that are neither our own nor CC0, and anything made from them, such as difference images, stay in a git-ignored folder and are never committed

## Where it gets hard
- Software rendering is slow: keep the whole test run under 15 minutes
- The hardware page must be useful to someone who will not open a console

## What a run on the owner's machines needs
The pass cannot provide these. The owner does:
- A checkout with Node 22, `npm install` done, and Chrome
- The machine switched on and awake at the chosen time, with the waiting command left running. To survive a closed terminal or a reboot, or to wake the machine, it needs an entry in the operating system's own scheduler, which the owner installs once
- Carrying the report back: nothing is sent by itself

## Finished means
- A one-pixel shift, a wrong gamma and a missing light are each caught by the picture tests
- The report page finds a deliberately broken backend and says which step failed
- The run command is tested with a supplied clock: nothing runs before the chosen time, it runs once when the time arrives, now runs at once, and a cleared run never starts. A deliberate break turns that test red
