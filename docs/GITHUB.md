# GitHub: how this project uses it, and what to adopt (26 Dec 2026)

Owner's research task 2 of 2. **This study applied nothing** (item 1 of section 1 has been fixed
since). Settings, `.github`, `brain` and `tools/brain` are the owner's.

**Limits of this study.** **S**: read in the page or file named (web pages were condensed by a small model). **A**: read from this
repository, its local git data or GitHub's anonymous API. **R**: a search summary or secondary report, not checked further.
**Ours**: our judgement. Settings that only an administrator can see (branch protection, secret scanning, Actions defaults,
interaction limits) were **not** seen. Nothing was posted anywhere.

## 1. For the owner, in order of harm

| # | Change | Where | Why |
|---|---|---|---|
| 1 | **Done** (commit `60fe73f`, 26 Dec). Only named state fields are published to `brain-state`, and its history starts after the fix | `tools/brain/run.mjs`, `save()` | The report was written before the fix, when the public branch held private material, against CLAUDE.md. See 1.1 |
| 2 | Do not keep a runner waiting. When nothing can start (cap, share, gate), end the shift and let the schedule start the next | `run.mjs` shift loop, `idleShiftMin` | Ours: it restarts itself while idle, so it holds a hosted runner around the clock. GitHub's terms bar a burden "disproportionate to the benefits" [1]. The risk is the account, which cannot be undone by us |
| 3 | Turn on secret scanning and push protection for the repository | Settings → Advanced Security | S: push protection is on for users by default, **not** for a repository [2] |
| 4 | Pull requests: "Collaborators only". Issues: creation by collaborators only | Settings → Features | S, R: both settings exist [3][4]. A: today anyone may open either (`pull_request_creation_policy: all`) |
| 5 | A ruleset on `main` with **only** "Restrict deletions" and "Block force pushes" | Settings → Rules | Free for public repositories [5]. The brain never force-pushes `main`, so nothing changes for it. Not on `brain-state`: nothing here asks for it |
| 6 | Update `actions/checkout` and `actions/setup-node` to v7, pinned by commit | all three workflows | A: they use `@v4`, which declares Node 20; runners now run it on Node 24 regardless [6]. S: GitHub advises pinning to a commit [7] |
| 7 | Pin the Claude Code version that is installed | `brain.yml`, `story.yml`, `selftest.yml` | Ours: an unpinned global install runs on the machine that later receives the secrets; 2026 saw several npm worms aimed at CI (R) [8] |
| 8 | Choose a licence, or choose to have none | repository root | A: there is none, so others may read but have no right to reuse. Nothing forces a choice; contributions from others would |

Pins for item 6 (A, each equal to the newest release on this date):

```
actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1    # v7.0.1, MIT
actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce  # v7.2.0, MIT
```

### 1.1 Item 1 (done)
The fault: the brain wrote one state object, its own counters and what it read from the private side together, with its whole state
folder, to the public branch. Commit `60fe73f` publishes an allowlist of fields plus `STATUS.md`, keeps the rest and the
commander's note and order files on the private side, and adds a test with a break.

Checked on 27 Dec: the code is still in place; the brain's tests pass and `npm run prove:brain` catches its breaks; the fetched
`brain-state` begins with a commit made after the fix, and every commit on it holds only `STATUS.md` and `state.json`, the latter
with only the listed fields. `STATUS.md` also prints the brain's "problem" line, which the field list does not cover; the code
writes that text itself, and no version on the branch had one.

**Not verified:** what is stored on the private side; whether the replaced commits can still be fetched from GitHub by hash, or were
copied by anyone before the rewrite. GitHub Support removes cached views only for data that cannot be made harmless by rotating it
[9]. The owner decides whether what was exposed calls for that.

### 1.2 A risk without a one-line fix
Work sessions hold the Claude login token, may fetch any web page and run any command. A page with planted instructions could
send the token out. In 2026 this was shown against several coding agents running in Actions, fed by issues and comments (R) [10].
What already helps (A): the separate `worker` user, no private token in work sessions, and no input from this repository's issues
or comments. Keep it that way: **the brain must never put text from an issue, comment or pull request into a prompt.** GitHub's own
agent framework goes further, with a read-only agent, writes applied by a separate job after checks, and a network firewall
(gh-aw, MIT) [11]. Worth copying when the brain is next reworked: an outbound allowlist for work sessions (Ours).

## 2. What to adopt, and what not

| GitHub feature | Verdict | Reason |
|---|---|---|
| Passes, pass folders, critic, `npm run prove` | **keep** | They do what issues, review and required checks do elsewhere, and every session can read them offline |
| Branches: one per pass, `story`, `brain-state` | **keep**; owner may delete merged ones | A: `setup` and `pass/01-foundation-core` hold nothing that `main` lacks |
| Tags per merged pass (`pass-01`, …) | **adopt** (brain change) | No tags or releases exist (A). A tag gives bisecting, and a name for "what the owner signed off" |
| Releases at gates | **adopt**, owner publishes or approves | Assets under 2 GiB each, no total or bandwidth limit [12], so `dist/index.html` (up to 150 MB) fits where git would not. Turn on immutable releases: tag and files locked, with an attestation [13] |
| Issues | **owner only** | A place for the owner's hardware results and art references. One is open, the owner's (A). The brain does not read it; if it ever should, filter by author in code, not in a prompt |
| Pull requests | **not now** | The brain merges and pushes `main` itself. A PR per pass would add a page to read, and nothing that gates. Revisit if a person joins |
| Required status checks, required PR, merge queue | **no** | Each would refuse the brain's own push to `main` or need a bypass that empties the rule |
| A CI workflow | **adopt, small** | See 2.1 |
| Dependabot alerts | **adopt** | Only two pinned build tools (`acorn`, `esbuild`); alerts cost nothing |
| Dependabot version updates | **no** | It opens pull requests nobody merges. A pass updates tools when it needs to |
| GitHub Pages | **owner's yes first** | It publishes a playable build; the game is meant to run from `file://` anyway |
| Self-hosted runners on the owner's PCs | **never** | GitHub: "should almost never be used for public repositories" [7]. Real-GPU results come from the hardware page (pass 5) |
| Discussions, Projects, wiki | **no** | A second place for state that sessions cannot read |

### 2.1 A CI workflow
S: a push made with the workflow's own token starts no new run; `workflow_dispatch` and `repository_dispatch` are the exceptions
[14]. So `on: push` would **never** fire for the brain's commits and would look green by absence.

Proposed (for the owner; `.github/workflows/ci.yml`): `on: schedule` (daily, off the hour) and `workflow_dispatch`, permissions
`contents: read`, no secrets, pinned actions, `npm ci`, `npm test`, then `npm run prove` on `main`. It adds what the brain does not
have: a clean machine, a proof run between gates, and a public mark on the commit. Standard runners are free for public repositories
[15]; a job may run 6 hours [16]; a full proof run took under 20 minutes here (pass 2 notes).

S: scheduled workflows in a public repository are disabled after 60 days without repository activity [17]. The page does not say
whether pushes by the brain count. After a long wait at a gate, check that the schedules are still on.

### 2.2 Releases must never carry the owner's creatures
PLAN section 7 forbids it, and a public release cannot be taken back once downloaded. So a release is built only by a workflow from
a clean checkout, which has no `assets/creatures`. Never upload a `dist/` built on the owner's machines. The build gives the same
bytes for the same source, so anyone can check a released file.

## 3. What other long-running projects do, and what we take

| Project (licence) | Practice | For us | Source |
|---|---|---|---|
| Godot (MIT; docs CC BY 3.0) | Triage team labels and milestones; area maintainers approve; a second opinion before merge, never one's own | We have the second opinion (critic). Labels and milestones serve many contributors: skip | [18][19] |
| Ruffle (MIT or Apache-2.0) | Image tests carry their own `tolerance` and `max_outliers`; a `known_failure` **fails when it starts passing** | Take both for the conformance suite (pass 2) and the shots: tolerance per picture, never one global; no silent skips | [20] |
| three.js (MIT) | Screenshot tests on a software Vulkan driver, fixed random numbers, a named exception list, actual/expected/diff saved on failure | Save all three pictures on a failure. Do **not** take its retry of all-black frames: a black screen is the fault we hunt | [21] |
| wgpu (Apache-2.0 or MIT) | Perceptual image comparison (`nv-flip`); its Linux CI makes the software driver fill new memory with junk to expose missing initialization | Ours: our backends could do the same in tests by filling new buffers with junk. A look for pass 2's harden or tester stage | [22] |
| Bevy example runner (Apache-2.0 or MIT) | Runs examples in CI with a screenshot at a fixed frame, compared with the last run; reports run separately from the untrusted build | If pictures are ever published from CI, keep the job that has write access apart from the one that runs the code | [23] |
| Anthropic's long-running agents (articles) | Progress file, commit per piece, a session-start routine, a verifier the agent may not weaken, short logs with detail in files | Already ours. Keep test output short enough to read | [24][25] |

## 4. Licences of anything reused
Nothing was copied into this repository: no code, text or settings. The only things proposed for reuse are the two actions in
item 6 (MIT) and, for item 7, the Claude Code package that is already installed (under Anthropic's own terms). Ideas in section 3
are practices, not copied material. GitHub's documentation is CC BY 4.0.

## 5. Needs the owner's yes first
- Anything outside this repository: a comment, issue, pull request, star or message to another project, a GitHub Support ticket
  (item 1) included.
- Publishing a release or a Pages site.
- Every row of section 1 (settings, workflows, the brain).

## Sources
[1] https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features
[2] https://docs.github.com/en/code-security/concepts/secret-security/push-protection
[3] https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/disabling-pull-requests
[4] https://github.blog/changelog/2026-06-29-restrict-issue-creation-to-collaborators-only/ (R: search summary)
[5] https://github.com/github/docs/blob/main/data/reusables/gated-features/repo-rules.md
[6] https://github.blog/changelog/2026-09-23-node-20-is-no-longer-available-in-github-actions/
[7] https://docs.github.com/en/actions/reference/security/secure-use
[8] https://github.blog/security/supply-chain-security/disrupting-supply-chain-attacks-on-npm-and-github-actions/ (R)
[9] https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository
[10] https://labs.cloudsecurityalliance.org/research/csa-research-note-ai-coding-agent-ci-prompt-injection-202608/ (R)
[11] https://github.github.com/gh-aw/introduction/architecture/ (R), https://github.com/github/gh-aw
[12] https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases
[13] https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases
[14] https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow
[15] https://docs.github.com/en/billing/concepts/product-billing/github-actions
[16] https://docs.github.com/en/actions/reference/limits
[17] https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
[18] https://contributing.godotengine.org/en/latest/pull_requests/pr_workflow.html (R)
[19] https://github.com/godotengine/godot-contributing-docs (`development/workflows`: release_management, triage)
[20] https://github.com/ruffle-rs/ruffle/blob/master/tests/README.md
[21] https://github.com/mrdoob/three.js/blob/dev/test/e2e/puppeteer.js
[22] https://github.com/gfx-rs/wgpu/blob/trunk/docs/testing.md
[23] https://github.com/bevyengine/bevy-example-runner (its workflow list and licence; behaviour from a search summary, R)
[24] https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
[25] https://www.anthropic.com/engineering/building-c-compiler
