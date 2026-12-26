# Pass 01, foundation-core: critique, second round

Verdict: **FAIL**, on finding 1: a promised guarantee does not hold. It is narrow and cheap to fix now. Findings 2 and 3 should
be fixed in the same session. This round's faults are much smaller than the last round's.

## What was run, and what held up
- `npm test`: 272 of 272 pass (2 min 59 s).
- `npm run prove`, in a scratch clone: 346 breaks caught in 33 files. No JS break is only a syntax error.
- 27 breaks of my own, in another clone. 23 were caught, including: restore keeping queued input or outbox events, migration
  defaults and archetype merging, both schedule rules for structure and events, the structural checks on commands, a stale
  worker transport, the frame and after-fault job pumps, and query order. Four survived (finding 3).
- The eight findings of the first critique: fixed as described, apart from what findings 1, 3 and 5 say here.
- A fresh build in Chrome and Firefox: no console message, determinism "match", 3 workers. I looked at the start page and fault
  screen at full size in both: legible. The pass commits no images. ART-BAR's scene rules do not apply yet.

Timings below are Node on this machine. They are not hardware claims.

## 1. Two systems can depend on each other's order by name alone, and `build()` accepts it
`sim/schedule.js:80` counts a system as touching entities only if it is structural or declares a component. A system can see
which entities exist without declaring any: iterate a query (`chunk.count`, `chunk.entities`), call `ctx.locate(at, eid)`, or
call `ctx.has`. Such a system is never ordered against one that destroys, spawns or reshapes.

Reproduced with verify mode on, using only the context and a query made at setup. Phase `late`: `kill` (`structural: true`)
destroys one tagged entity; `census` (writes a resource) counts the tag and asks whether a stored handle is alive.
`build()` accepts both namings:

| Name of the census system | Order | Count | Target alive |
|---|---|---|---|
| `a-census` | census, kill | 2 | yes |
| `z-census` | kill, census | 1 | no |

Renaming a system changes the simulation. Plan section 8 promises that conflicting systems of a phase must be ordered. Spawn
limits, "is my target still there", battle directors and population counts have this shape. Every one written from now on can
carry a silent dependency, to be found one at a time later.

**Fixed looks like:** a structural system conflicts with every system of its phase, or `locate`, `has` and query iteration need
a declaration. I tried the first (`const entities = () => true`): the proving scenario still builds, and of the schedule, sim,
ECS, state, replay and events tests only "a structural system conflicts with everything that touches entities" fails, the one
that states the old rule. Add the census case as a test, with a break.

## 2. A direct change to the world while recording is accepted, and the replay is then wrong
`world.spawn/destroy/add/remove/set` and writes to resources are refused only inside a tick. The page records every run
(`app/main.js:116`), and `sim/replay.js` sees only input records. Reproduced: record 30 ticks, `sim.world.spawn(prefab)`,
30 more: `playReplay` gives `ok: false, tick 40, the state hash is ...`. Nothing said anything when the spawn happened.

The obvious code for zone loading (passes 15-16), the editor (28) and applying a job's result does exactly this. Plan section 10
says a job result "becomes state only through a command at a tick", but nothing enforces that, and the only road from outside
is an input record of two ints and three doubles. The fault report would then replay something other than what happened.

**Fixed looks like:** after setup, a direct change while a recorder is attached either throws, or marks the recording so that it
starts again from a new keyframe (a change counter on the world is enough; resources written from outside need a stated way
too). Say how a job result with a variable-length payload enters the sim. A test for each, with breaks.

## 3. Lines that matter and that no test watches
Each was removed or changed; the tests of that code stayed green.
- **`assets/registry.js`, `e.loads += 1` in `rebuild()`.** Without it, a load that was in flight at the device loss and lands
  before the next `update()` is handed out: `get(h)` returns `OLD-DEVICE value`, waiters get it, and it is never disposed.
  With the line it is disposed. The break on `turn !== e.loads` covers only a late value arriving after the restart. Pass 2's
  "losing the device during every test still ends in the right picture" stands on this.
- **`app/watch.js`, the `world.deadOps` row** replaced by `() => 0`. In the release page, acting on dead handles again leaves
  no trace, which was the first round's finding 5. `world.retired` and most other rows are not asserted either.
- **`sim/ecs/walk.js`, `world.retired = retired`** removed. No restore test has a retired slot, so a restore that forgets it
  passes. The header is hashed, so the restored world would disagree with the original.
- Smaller: the worker pool size replaced by 1 in `app/main.js` goes unnoticed.

**Fixed looks like:** the rebuild-then-land-before-update case in `registry.test`; a dead-handle operation in the built page's
log test; a retired slot in the restore test. Breaks for all three.

## 4. A snapshot says what its fields are called, not which version of the game wrote it
`migrate(doc)` gets `seed, tick, components, resources, archetypes, random, entities`, and no version number of the game's own.
A change of meaning with the same layout (units, the numbering of a species id, a rule for `hp`) cannot be told from current
data, so it cannot be migrated. `FORMAT` is the walk's format, not the content's. Plan section 17 asks pass 29 for "versioned
migrations" and still speaks of a "schema fingerprint", which no longer exists.

**Fixed looks like:** a schema version given to `Sim`, written into the snapshot and shown as `doc.version`, with a test that
migrates by it. Or a written decision that pass 29's save file carries it around the snapshot. Correct section 17.

## 5. The keyframe still walks and hashes the whole state inside a tick
`Recorder.renew` calls `keyframeInto`, which serialises and then hashes everything (`sim/state.js:196`), in the shipped page.
Median here, with position, velocity and rotation per entity: 0.35 ms at 1,000 entities, 1.4 ms at 10,000, 15 ms at 100,000,
38 ms at 250,000 (a report is then 29 MB of base64 per keyframe). At one input record a tick it comes once a minute; at 8, every
9 s, and the recording reaches back only 10 s. Harmless at the sizes now planned.

**Fixed looks like:** do not hash at the keyframe (hash the stored words when a report is made), and write down the entity
budget at which the keyframe must be spread or switched off, for pass 16.

## For the next passes (additions, not rewrites; not part of the verdict)
- Pass 2 wants a black screen "diagnosable from one saved report". `ME_FAULT.report()` returns `""` when nothing has thrown,
  and there is no button to save one then. A silent black screen produces no report.
- Pass 4: nothing above `sim` can read component columns in bulk in a sanctioned way. `cols` is private to `sim/ecs`,
  `drawnInto` gives only interpolated floats, and `world.get` is per entity. Extracting a model or clip id will need a read view.
