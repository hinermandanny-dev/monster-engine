// The determinism self-check (plan.md section 3): the first ten seconds of the proving scenario and the hash they end in. The
// build runs it in Node and stamps the result into the page; the page runs it again, so every machine that opens the file says
// whether it computes what the build machine computed.
import { proving, drive } from './scenario.js';
import { hashState } from '../state.js';

export const CHECK_TICKS = 600;

// Returns a function that runs up to `ticks` more of them: null until all have run, then the hash.
export function createCheck() {
  const { sim } = proving();
  return (ticks) => {
    drive(sim, Math.min(ticks, CHECK_TICKS - sim.tick));
    return sim.tick === CHECK_TICKS ? hashState(sim) : null;
  };
}
