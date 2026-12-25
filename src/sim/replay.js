// Recording and replaying a run (plan.md section 9). A run is a seed and what the simulation was told, tick by tick; the
// build supplies the rest. The recording carries a state hash every second, so playing it proves that it went the same way.
import { hashState, hashSections } from './state.js';

export const REPLAY_VERSION = 1;

export class Recorder {
  // Starts at tick 0, after setup. sections: keep the hash of every part too, for firstDifference.
  constructor(sim, { build, every = 60, sections = false }) {
    if (sim.tick !== 0 || sim.broken) throw new Error('record: a recording starts at tick 0');
    if (sim.recorder) throw new Error('record: the simulation is already being recorded');
    this.sim = sim;
    this.build = build;
    this.every = every;
    this.inputs = [];     // [tick, type, a, b, x, y, z]
    this.log = [];        // { tick, hash, sections? }
    this.withSections = sections;
    this.note(sim);
    sim.recorder = this;
  }

  stop() { if (this.sim.recorder === this) this.sim.recorder = null; }

  entry(sim) {
    const entry = { tick: sim.tick, hash: hashState(sim) };
    if (this.withSections) entry.sections = hashSections(sim);
    return entry;
  }

  note(sim) { this.log.push(this.entry(sim)); }

  // Called by Sim.step.
  input(state, records) {
    for (let i = 0; i < records.count; i++) {
      this.inputs.push([state[0], records.type[i], records.a[i], records.b[i], records.x[i], records.y[i], records.z[i]]);
    }
  }
  ticked(sim) {
    if (sim.tick % this.every === 0) this.note(sim);
  }

  // The recording so far, as plain data for JSON. After a tick that failed it ends with that tick, so that playing it
  // fails there again.
  replay() {
    const sim = this.sim, failed = sim.broken;
    const hashes = this.log.map((e) => [e.tick, e.hash]);
    if (!failed && this.log.at(-1).tick !== sim.tick) hashes.push([sim.tick, hashState(sim)]);
    return {
      version: REPLAY_VERSION, build: this.build, seed: sim.random.seed, ticks: sim.tick + (failed ? 1 : 0), failed,
      inputs: this.inputs.map((r) => r.slice()), hashes,
    };
  }
}

// make(seed) returns a built simulation at tick 0, set up as the recorded one was. Returns { ok: true, ticks } or
// { ok: false, tick, reason }.
export function playReplay(replay, make, { build }) {
  if (replay.version !== REPLAY_VERSION) throw new Error(`replay: version ${replay.version}, this build reads ${REPLAY_VERSION}`);
  if (replay.build !== build) throw new Error(`replay: recorded by build ${replay.build}, this is ${build}`);
  const sim = make(replay.seed);
  if (sim.tick !== 0) throw new Error('replay: the simulation must be at tick 0');
  const { inputs, hashes, ticks, failed } = replay;
  let input = 0, hash = 0;
  const differs = () => {
    if (hash === hashes.length || hashes[hash][0] !== sim.tick) return null;
    const [tick, expected] = hashes[hash++], got = hashState(sim);
    return got === expected ? null : { ok: false, tick, reason: `the state hash is ${got}, the recording has ${expected}` };
  };
  let wrong = differs();
  while (!wrong && sim.tick < ticks) {
    const tick = sim.tick;
    for (; input < inputs.length && inputs[input][0] === tick; input++) {
      const [, type, a, b, x, y, z] = inputs[input];
      sim.input.push(type, a, b, x, y, z);
    }
    try {
      sim.step();
    } catch (error) {
      if (failed && tick === ticks - 1) return { ok: true, ticks, failure: error.message };
      return { ok: false, tick, reason: `the tick failed: ${error.message}` };
    }
    wrong = differs();
  }
  if (wrong) return wrong;
  if (failed) return { ok: false, tick: ticks - 1, reason: 'the recorded run failed here, this one did not' };
  if (input !== inputs.length || hash !== hashes.length) return { ok: false, tick: sim.tick, reason: 'the recording holds input or hashes that were never reached' };
  return { ok: true, ticks };
}

// The desync finder: two logs from Recorder (with sections) -> null, or the first tick at which they differ and the parts
// that do, in walk order. A log that stops early differs at the first tick it lacks.
export function firstDifference(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i], y = b[i];
    if (!x || !y || x.tick !== y.tick) return { tick: Math.min(x?.tick ?? Infinity, y?.tick ?? Infinity), sections: [] };
    if (x.hash === y.hash) continue;
    const names = new Set([...Object.keys(x.sections ?? {}), ...Object.keys(y.sections ?? {})]);
    return { tick: x.tick, sections: [...names].filter((n) => x.sections?.[n] !== y.sections?.[n]) };
  }
  return null;
}
