# Pass 01 notes

Session limit (owner): at most 40-50 tool calls; see plan.md section 0.

## Study (25 Dec 2026)
Done: plan.md. No engine code.
Weak: the measurement probes were throwaway scripts, not kept; parts 2, 3 and 9 rebuild them as harness and tests. ARM not measured.
Parts 2 and 3 are the tightest fit for one session.

NEXT: part 1 (guard and build), plan.md section 14.

## Part 1: guard and build (25 Dec 2026)
Done: `tools/layers.mjs`, `tools/build.mjs` (`npm run build`), `tools/proofcheck.mjs` + `tests/proof.test.mjs`, `page.html`,
`app/main.js`, `core/endian.js`, ARCHITECTURE section 1. 23 tests, 24 breaks proven (prove takes 4 s). The built page was opened
once by hand in headless Chrome from `file://`: no console line. `tests/fixture.mjs` makes temporary trees.
For later parts: the build has one script; part 2 adds the fault script before `main` in the `scripts` list, part 10 the worker
bundle and its virtual module (the guard refuses bare imports, so it must be taught that one name). No `npm run` script for the
guard: the test runs it.
Weak: the guard is syntactic. It does not stop `[].constructor.constructor("...")` or other deliberate reflection, only honest
mistakes and simple aliases. It bans the listed globals by name, so a local variable called `window` in a pure layer is refused too.
The CSP is checked as text here; part 2's browser test must show the browser enforcing it. Reproducibility is shown on one machine
and one Node version.

NEXT: part 2 (harness, log, faults), plan.md section 14.
