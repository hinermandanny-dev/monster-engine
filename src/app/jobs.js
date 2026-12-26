// The job registry: every kind of job the game can run, known alike to the workers and to the inline fallback.
import { createCheck } from '../sim/proving/check.js';

// Small enough that a slice of the executor is not overrun by much on the inline fallback.
const CHECK_STEP = 5;

export const JOBS = {
  // The determinism self-check (sim/proving/check.js): resolves with this thread's hash.
  *determinism() {
    const advance = createCheck();
    let hash = advance(CHECK_STEP);
    while (hash === null) {
      yield;
      hash = advance(CHECK_STEP);
    }
    return hash;
  },
};
