# How the work flows
The brain (`.github/workflows/brain.yml`, `tools/brain/`) works on GitHub's machines with every computer of the owner switched off.

**Passes, not a queue.** `passes/NN-name.md` run in order, and each owns a whole system.
design (study) → build, session after session → a critic who did not build it → repair until the critic agrees → handoff → merge → next.
A pass merges only with green tests, proven checks and the critic's PASS. There is no limit after which a refusal is ignored: repeated
refusals go to the commander, who changes the approach.

**Who does what.** One commander, and one worker at a time, all on Sonnet.
| Role | Job |
|---|---|
| commander | reads mail, agrees the usage split with the sister project's commander, unblocks passes, pages the owner |
| architect (study) | designs the pass and how it will be proven |
| builder (build) | builds it, a finished part per session |
| critic (critique) | tries to refuse it |
| repairer (rework), scribe (handoff) | settle the findings, write it up for the next pass |
| tester (harden, tester) | attacks finished work, on its own at every gate |
| fixer | sent by the commander for one fault |

**Usage.** One plan is shared with a sister project. The caps in `tools/brain/config.json` are the owner's and bind both. Under them the
two commanders bargain: at each new 5-hour window, each new week, when one is blocked or idle, and when either writes. A split counts
when both have agreed to it. With none in force, a default half share applies. Usage, mail and the ledger stay in a private place.

**Gates.** A pass with a `Gate:` line holds everything after it until the owner adds `passes/approved/<GATE>`. Meanwhile testers attack
what is built. The next pass does not start.

**Switch.** `brain/switch` on the main branch: `on` or `off`. **Progress:** STATUS.md on the `brain-state` branch.

An interactive session takes over by switching the brain off, then reading the current pass and its folder in `passes/log/`.
