# Pass 01, foundation-core: critique, third round

Verdict: **PASS**. I found no fault that forces a later rewrite, no missing promised item and no check that cannot fail.
Findings 1 to 3 are real faults, each cheap to fix. Fix them at the start of pass 2, whose loading screen can run into 1.

## What was run, and what held up
Code at `92f4a07`.
- `npm test`: 283 of 283 pass (2 min 47 s). `npm run prove`: 379 breaks caught in 34 files (15 min 10 s). All 377 JS breaks
  still parse.
- Deliberate breaks of my own, in a scratch clone, each run against the test files nearest to it (not the whole suite):
  21 distinct ones that change behaviour, 15 caught, 6 survived (finding 4).
- A random run of the asset registry (3,000 seeds: acquire, release, retry, rebuild, late and failing loads) found no leak,
  double dispose or dead value handed out.
- A fresh build in Chrome and Firefox: no console message, determinism "match", 3 workers. I looked at the start page in both
  and the fault screen in Firefox at full size: legible. The pass commits no images; ART-BAR's scene rules do not apply yet.
- The five findings of the second critique are fixed in the code.
- The three "Finished means" are each tested (`determinism`, `alloc`, `file`) and green.

## 1. A busy main thread at start-up throws every worker away for the whole session
`core/jobs/scheduler.js`, `start()`: one `readyTimeout` timer of 5 s, and when it fires the worker is terminated for good. The
timer counts time in which the main thread could not have received `ready`.

Reproduced in Chrome and Firefox: the built page plus a script that keeps the main thread busy for 7 s right after boot.
Both then report `mode: "inline", workers: 0, reason: "a worker was not ready within 5000 ms"`, and both print two console
warnings. No worker was refused.

Every later job (decode, meshing, scatter) then runs on the main thread, on the slow machine that needs workers most. A long
synchronous stretch at load (shader compiles in passes 2 and 3, assets in pass 10) on the 2200G is the likely way in. This
is what plan section 10 asks for ("no `ready` in 5 s"), so the plan needs the correction too. The same timer guards a
respawned worker. The only test of this path drives the timers by hand.

**Fixed looks like:** only time in which the thread was responsive counts (for example ten 500 ms timers in a row), or the
late workers are kept and taken back when they report, with inline running in the meantime. A browser test with a busy
stretch, and its break.

## 2. Cancelling a job can take the game down
`cancel()` rejects `handle.promise`. If nobody attached a `catch`, `platform/fault.js` takes the unhandled rejection for a
fault, covers the page and stops the loop.

Reproduced in both browsers on the built page: `ME.jobs.run("determinism").cancel()` shows "Something the program was waiting
for failed. JobError: the job was cancelled". A streaming pass that prefetches and then cancels, or writes
`handle.promise.then(apply)` and cancels when the player walks away, hits this. A cancel the caller asked for is not a fault.

**Fixed looks like:** a rule in one place, for both forms. For example the fault script ignores a rejection that is a
`JobError` with code `cancelled` (a `catch` added inside `run` would not cover the `.then` form). A test in the built page.

## 3. A system that works on its payload in place makes the recording wrong, and verify mode says nothing
`Recorder.input` keeps a reference to `records.data[i]` (`sim/replay.js`, `s.data[n] = records.data[i]`), and `ctx.input.data[i]`
hands the system that same array.

Reproduced with verify on: a system that sorts the words and adds one to the first, in place, then stores the result. Five
ticks run without complaint; `playReplay` answers `ok: false, tick 5, the state hash is ...`. Decoding in place is a natural
thing to write for a job result, which plan section 10 sends this way.

**Fixed looks like:** the recorder copies the payload (it was copied once already on the way in, and payloads are rare), or
verify mode compares the input arrays around each system. A test with a break.

## 4. Lines no test watches
Each was removed; the test files tried stayed green.
- **`sim/resource.js`, the zeroing loop in `List.push`.** `push()` promises a zeroed record. Without the loop a list that was
  shortened and pushed again hands out old values. A restored simulation need not hold the same leftovers past the count, so
  the two can part. Channels have the matching test; lists do not.
- **`sim/events.js`, `seq.set(this.seq)` in `grow()`.** Without it, the events emitted before a channel grew lose their emission
  numbers, and presentation merges the channels in the wrong order (passes 21 and 26). Busy ticks are when it grows.
- Smaller, retention or tidiness only: the abort-listener removal in `scheduler.settle`, `wider.held = p.held` in
  `Input.pushAt`, `next.data.fill(null)` in `Recorder.renew`, `sim.commands.access = null` in `restore`.

**Fixed looks like:** a list shortened then pushed; drained `seq` values across a growth. Breaks for both.

## 5. `registry.update()` allocates every frame
It is to be called once a frame. With 50 ready assets and nothing to do it allocates 88 bytes a call (Node, young generation
held large): `const now = arrived; arrived = []`, the sort closure and the set iterators. Plan section 4 rules these out for
per-frame code, and pass 4 owns "zero allocation per frame". No check measures it.

**Fixed looks like:** two arrays that change places, loops skipped when empty, and the call added to the kernel probe.

## For the next passes (additions, not rewrites; not part of the verdict)
- Pass 2: `ME_FAULT.report()` is empty when nothing has thrown, and nothing offers to save one. A silent black screen needs both.
- Pass 4: still no sanctioned way above `sim` to read component columns in bulk.
- Pass 15: static resources "follow from state by code that runs after a restore", and `restore` has no place to hang it yet.
