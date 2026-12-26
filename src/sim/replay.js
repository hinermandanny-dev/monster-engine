// Recording and replaying a run (plan.md section 9). A recording is a keyframe (a snapshot) and what the simulation was told
// from there on, tick by tick; the build supplies the rest. It can start at any tick, so also after a load, and it is
// bounded: the keyframe is renewed now and then, and only the one before it is kept. Recording a tick allocates nothing.
// State changed from outside a tick is in no input record, so what led up to the change cannot be played on past it: the
// recording starts over from a keyframe taken before the next tick (world.changes, sim.changed()). In verify mode a change
// that was not counted is a fault; otherwise it shows only as a replay that differs.
import { hashState, hashSections, keyframeInto, keyframeHash, restore } from './state.js';
import { encodeWords, decodeWords } from '../core/base64.js';

export const REPLAY_VERSION = 3;

const COLUMNS = [['tick', Float64Array], ['type', Uint16Array], ['a', Int32Array], ['b', Int32Array], ['x', Float64Array], ['y', Float64Array], ['z', Float64Array]];

// One keyframe and what followed it. Two of them change places; neither is made anew.
class Segment {
  constructor(capacity) {
    this.used = false;
    this.start = 0;
    this.words = null;     // the keyframe, words[0 .. length)
    this.length = 0;
    this.count = 0;        // input records
    this.log = [];         // { tick, hash, sections? }
    for (const [name, Kind] of COLUMNS) this[name] = new Kind(capacity);
    this.data = new Array(capacity).fill(null);   // a record's payload, or null
  }

  grow() {
    for (const [name, Kind] of COLUMNS) {
      const wider = new Kind(2 * this[name].length);
      wider.set(this[name]);
      this[name] = wider;
    }
    this.data = this.data.concat(new Array(this.data.length).fill(null));
  }
}

export class Recorder {
  // Starts where the simulation is, between ticks. every: ticks between state hashes (0: only at keyframes).
  // keyframeEvery: ticks between keyframes; a recording reaches back one to two of them. capacity: input records a
  // segment has room for; a fuller one brings the next keyframe early. sections: keep the hash of every part too, for
  // firstDifference.
  constructor(sim, { build, every = 60, keyframeEvery = 3600, capacity = 8192, sections = false }) {
    if (sim.broken) throw new Error('record: the simulation has failed');
    if (sim.recorder) throw new Error('record: the simulation is already being recorded');
    this.sim = sim;
    this.build = build;
    this.every = every;
    this.keyframeEvery = keyframeEvery;
    this.withSections = sections;
    this.current = new Segment(capacity);
    this.previous = new Segment(capacity);
    this.due = new Float64Array(2);   // [0] the tick of the next hash, [1] of the next keyframe
    this.grown = 0;
    this.seen = 0;          // world.changes as of the last keyframe
    this.expected = '';     // verify mode: the state as the last tick left it
    this.renew();
    sim.recorder = this;
  }

  stop() { if (this.sim.recorder === this) this.sim.recorder = null; }

  // Forgets everything recorded: the simulation is being put into another state.
  clear() {
    this.current.used = false;
    this.previous.used = false;
  }

  // A new keyframe here; what was current becomes previous.
  renew() {
    const sim = this.sim, next = this.previous;
    this.previous = this.current;
    this.current = next;
    next.used = true;
    next.start = sim.tick;
    next.count = 0;
    next.log.length = 0;
    next.data.fill(null);
    this.seen = sim.world.changes;
    keyframeInto(sim, next);
    // The keyframe's hash is left open until the log is read (`log` below).
    next.log.push({ tick: sim.tick, hash: null, ...(this.withSections && { sections: hashSections(sim) }) });
    if (sim.verify) this.expected = hashState(sim);
    this.due[0] = this.every ? sim.tick + this.every : Infinity;
    this.due[1] = sim.tick + this.keyframeEvery;
  }

  entry(sim) {
    const entry = { tick: sim.tick, hash: hashState(sim) };
    if (this.withSections) entry.sections = hashSections(sim);
    return entry;
  }

  // Forgets what led here and starts from the state as it is.
  restart() {
    this.clear();
    this.renew();
  }

  // Called by Sim.step, before anything of the tick.
  before() {
    const sim = this.sim;
    if (sim.commands.length !== 0) throw new Error('record: commands issued between ticks are not recorded: change the world directly, or send input');
    if (sim.world.changes !== this.seen) this.restart();
    else if (sim.verify && hashState(sim) !== this.expected) throw new Error('record: the state was changed from outside and sim.changed() was not called');
  }

  // Called by Sim.step.
  input(state, records) {
    const s = this.current;
    for (let i = 0; i < records.count; i++) {
      const n = s.count;
      if (n === s.type.length) { s.grow(); this.grown += 1; }
      s.tick[n] = state[0]; s.type[n] = records.type[i]; s.a[n] = records.a[i]; s.b[n] = records.b[i];
      s.x[n] = records.x[i]; s.y[n] = records.y[i]; s.z[n] = records.z[i];
      // A copy: the systems are handed the same array, and one may work on it in place.
      s.data[n] = records.data[i] === null ? null : records.data[i].slice();
      s.count = n + 1;
    }
  }
  ticked(sim) {
    if (sim.state[0] >= this.due[1] || 2 * this.current.count > this.current.type.length) this.renew();
    else if (sim.state[0] >= this.due[0]) {
      this.current.log.push(this.entry(sim));
      this.due[0] += this.every;
    }
    if (sim.verify) this.expected = hashState(sim);
  }

  segments() { return [this.previous, this.current].filter((s) => s.used); }

  // The hashes kept, oldest first, one to a tick.
  get log() {
    const all = [];
    for (const s of this.segments()) {
      if (s.log[0].hash === null) s.log[0].hash = keyframeHash(s);
      for (const e of s.log) {
        if (all.length && all.at(-1).tick === e.tick) all.pop();
        all.push(e);
      }
    }
    return all;
  }

  // The recording, as plain data for JSON; null if there is none (a restore failed). After a tick that failed it ends
  // with that tick, so that playing it fails there again.
  replay() {
    const sim = this.sim, failed = sim.broken;
    if (!failed && sim.world.changes !== this.seen) this.restart();
    const segments = this.segments();
    if (!segments.length) return null;
    const first = segments[0], inputs = [];
    for (const s of segments) {
      for (let i = 0; i < s.count; i++) {
        const row = [s.tick[i], s.type[i], s.a[i], s.b[i], s.x[i], s.y[i], s.z[i]];
        if (s.data[i] !== null) row.push(encodeWords(s.data[i]));
        inputs.push(row);
      }
    }
    const log = this.log, hashes = log.map((e) => [e.tick, e.hash]);
    if (!failed && log.at(-1).tick !== sim.tick) hashes.push([sim.tick, hashState(sim)]);
    return {
      version: REPLAY_VERSION, build: this.build, seed: sim.random.seed, start: first.start, ticks: sim.tick + (failed ? 1 : 0), failed,
      keyframe: encodeWords(first.words, first.length), inputs, hashes,
    };
  }
}

// make(seed) returns a built simulation, set up as the recorded one was; the keyframe puts it where the recording starts. Returns { ok: true, ticks } or
// { ok: false, tick, reason }.
export function playReplay(replay, make, { build }) {
  if (replay.version !== REPLAY_VERSION) throw new Error(`replay: version ${replay.version}, this build reads ${REPLAY_VERSION}`);
  if (replay.build !== build) throw new Error(`replay: recorded by build ${replay.build}, this is ${build}`);
  const sim = make(replay.seed);
  restore(sim, decodeWords(replay.keyframe));
  if (sim.tick !== replay.start) throw new Error('replay: the keyframe is not of the tick the recording starts at');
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
      const [, type, a, b, x, y, z, data] = inputs[input];
      if (data === undefined) sim.input.push(type, a, b, x, y, z);
      else sim.input.pushData(type, a, b, decodeWords(data));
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
