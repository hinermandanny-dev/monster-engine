# Monster Engine: standing brief
One self-contained HTML file: a fully 3D world in the style of a modern console creature RPG, rigged 3D creatures supplied by the
owner, a custom renderer. It is meant to take many months. Quality, depth and completeness outrank speed. RUN.md says how work flows.

## Rules
- `dist/index.html` runs from `file://`. No CDN, no fetching at run time, no engine library.
- Two backends, WebGPU and WebGL2. The game must be complete and look deliberate on both. WebGPU may look better, never different.
- Built bottom-up, once. Nothing is a stand-in to replace later (labelled test creatures excepted). A layer is finished and proven
  before anything stands on it.
- Layers import downward only (docs/ARCHITECTURE.md section 1). `src/game`, `src/sim` and `src/world` hold no GPU code and run in Node.
- The look is held to docs/ART-BAR.md.
- No vacuous checks. Every check has a deliberate break that turns it red: `npm run prove`. Never weaken a check.
- This machine has no GPU. Software rendering proves correctness only. Never claim a frame rate or a look on real hardware that was
  not measured there; the hardware page (pass 5) is how it is measured.
- Find the class of a bug, fix the cause, and leave a check for it. Edits are surgical; a document is changed where it is wrong, not rewritten.
- The owner's three machines: a Ryzen 2200G with integrated graphics (Linux, the low target), an RX 6800, an RTX 3060.

## Content
- Creature models come only from the owner's own files in `assets/creatures`, which are never committed. Do not draw, model, fetch or
  copy creatures or characters from existing games, and do not copy any existing game's logos, interface artwork, maps, music or text.
  "In the style of" means light, color, shape language and pacing. Every design here is our own.
- Other assets are made by our code or come from recorded CC0 sources (assets/SOURCES.md lists each one with its license).

## This repository is public
Never write a token, an e-mail address, account or usage figures, or private mail into a file, a commit message or test output.
Work sessions do not touch `.github`, `brain` or `tools/brain`: changes there are put back.
