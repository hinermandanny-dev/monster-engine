// The story track: a fixed list of steps beside the pass line. A step is done when its file ends with the done mark, so it resumes anywhere.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DONE = '<!-- done -->';
const N = [1, 2, 3, 4, 5];
export const STEPS = [
  { stage: 'story-study', out: 'story/PITFALLS.md' },
  ...N.map((n) => ({ stage: 'story-write', n, out: `story/drafts/${n}.md` })),
  ...N.flatMap((n) => [
    { stage: 'story-critic', n, out: `story/review/${n}-critic.md` },
    { stage: 'story-defense', n, out: `story/review/${n}-defense.md` },
    { stage: 'story-final', n, out: `story/${n}.md` },
  ]),
  { stage: 'story-index', out: 'story/README.md' },
];
export const finished = (root, s) => existsSync(join(root, s.out)) && readFileSync(join(root, s.out), 'utf8').trimEnd().endsWith(DONE);
/** The next step, or null when the track is absent or complete. */
export const nextStory = (root) => (existsSync(join(root, 'story/BRIEF.md')) ? STEPS.find((s) => !finished(root, s)) || null : null);
