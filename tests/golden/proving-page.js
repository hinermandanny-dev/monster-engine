// Bundled into a page by determinism.test.mjs: the proving scenario inside a browser, a stretch at a time.
import { proving, drive, HASH_EVERY } from '../../src/sim/proving/scenario.js';
import { hashState } from '../../src/sim/state.js';

let sim = null;
window.startProving = () => { sim = proving().sim; return true; };
window.nextHash = () => { drive(sim, HASH_EVERY); return hashState(sim); };
