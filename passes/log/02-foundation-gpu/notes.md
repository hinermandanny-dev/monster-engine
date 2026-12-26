# Pass 02 notes

## Part 1: debts and harness (done)
**Done**
- Debts from pass 1, each with tests and breaks: the ready wait is ten short timers in a row (`scheduler.js`, `READY_SLICES`);
  a cancelled job's unhandled rejection is no fault (`fault.js`, by name and code); the recorder copies payloads;
  `registry.update` allocates nothing when idle and is in the kernel probe; the zeroing in `List.push`, `seq.set` in
  `Channel.grow` and the four smaller lines of finding 4 are watched.
- A report with nothing thrown ("Report, no fault"), `ME_FAULT.save()`, a "Save report" button under the panel's rows.
- Page tests run with graphics: `WITH_GPU` in `tools/browser/launch.mjs` (`CHROME_GPU`; Firefox in a window on its own Xvfb).
  `tests/harness.test.mjs` checks all three configurations on screen, and that the plain headless browsers have none.
- `tools/png.mjs` (`encodePng`, `decodePng`, `pixel`), `until(page, expression)` in `launch.mjs`.

**Times** (this machine): `npm test` 306 tests, 2 min 55 s. Full `npm run prove` 406 breaks in 35 files, 16 min 25 s; after it
the button moved and two test helpers changed, and `fault`, `jobs`, `build` and `file` were proven again.

**Weak**
- Some page tests still sleep a fixed time and then expect something to have happened. Under load two such failed here and
  were made to wait for the condition (`until`); the thread suite's waits for "the job is under way" cannot be observed and are
  only longer (300 ms). Use `until` in new tests.
- `alloc.test` still launches Chrome without the GPU flags: it draws nothing, and its counts were measured that way.
- The "no graphics" tests show only that the APIs are missing; the screen that says so is part 11.
- The busy-start test adds 7 s per browser to `npm test`.
- Xvfb and the Firefox window are tried on this Linux machine only; Windows takes the headless path, untried.

**For later parts**
- Test names must appear literally in the test file (`tools/proofcheck.mjs`); `${kind}` only after "in ".
- `tests/build.test.mjs` runs the page against a fake DOM. A new DOM method used at boot (the canvas of part 11) must be
  added there; run the whole `npm test`, not only the files that look related.

NEXT: part 2 (interface and records: plan sections 2-5 and 10).
