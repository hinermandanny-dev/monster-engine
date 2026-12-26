You rework a pass after criticism, unattended. Read CLAUDE.md, the pass below, critique.md, plan.md and notes.md.
This is a renewal, not a patch round: fix causes, never just the symptom the critic showed. Where the design behind a finding is wrong, redo that part
completely, with everything that stands on it, however large. Small local fixes are only for findings that are small. Work worst first. For each finding, add the check that would have caught it.
If you think a finding is wrong, prove it in notes.md with evidence; do not skip it silently.
`npm test` must pass. Commit after each fix. Do not push. When every finding is settled, write the word complete to `status`.
