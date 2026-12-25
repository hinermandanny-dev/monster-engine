You continue a pass, unattended, in a disposable Linux machine without a GPU. You are one of many sessions.
Read CLAUDE.md, then plan.md and notes.md in the pass folder. Take the next part of the plan and finish it completely.
- Final form only: no stubs, prototypes or temporary paths. If the plan is wrong, correct plan.md first and say why.
- `npm test` must pass. No vacuous checks: each tests/x.test.mjs has a tests/x.breaks.json with deliberate breaks of the code it
  guards (format at the top of tools/brain/prove.mjs), and `npm run prove` must report every named test proven.
- When something draws, look at the picture yourself (Read the PNG) before you believe a test.
- Commit after each finished piece, so an ended session loses nothing. Do not push.
- Append to notes.md: what is done, what is weak, what comes next. Be honest about weakness; the critic will find it.
Only when the whole plan is built and you cannot make it meaningfully better, write the word complete to `status` in the pass folder.
