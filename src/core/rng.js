// Seeded random streams: xoshiro128** 1.1 (https://prng.di.unimi.it/xoshiro128starstar.c), one stream per system, so
// that one system drawing more never changes what another gets. A stream's whole state is its `state` words.
import { xxh32 } from './hash.js';
import { logAt, cosAt } from './dmath.js';

const TWO_PI = 6.283185307179586;
const T = new Float64Array(3);   // [0] uniform or result, [1] scratch for the logarithm, [2] the angle

function asciiBytes(name) {
  const bytes = new Uint8Array(name.length);
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c < 32 || c > 126) throw new Error(`stream name "${name}" must be printable ASCII`);
    bytes[i] = c;
  }
  return bytes;
}

export class Rng {
  constructor(name, seed) {
    this.name = name;
    this.seed = seed >>> 0;
    this.state = new Uint32Array(4);
    this.word = new Uint32Array(1);   // the last word drawn
    const bytes = asciiBytes(name);
    for (let k = 0; k < 4; k++) this.state[k] = xxh32(bytes, (this.seed ^ k) >>> 0);
    // The one state the generator cannot leave.
    if ((this.state[0] | this.state[1] | this.state[2] | this.state[3]) === 0) this.state[0] = 1;
    this.initial = this.state.slice();
    this.registry = null;             // createStreams: where forks are kept
  }

  // Nothing has been drawn: the same as a stream that does not exist yet.
  get fresh() {
    const s = this.state, i = this.initial;
    return s[0] === i[0] && s[1] === i[1] && s[2] === i[2] && s[3] === i[3];
  }

  step() {
    const s = this.state;
    const s1 = s[1];
    const m = Math.imul(s1, 5);
    this.word[0] = Math.imul((m << 7) | (m >>> 25), 9);
    const t = s1 << 9;
    s[2] ^= s[0];
    s[3] ^= s1;
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    const d = s[3];
    s[3] = (d << 11) | (d >>> 21);
  }

  // Cold code. Hot paths use u32Into.
  u32() { this.step(); return this.word[0]; }
  u32Into(out, o) { this.step(); out[o] = this.word[0]; }

  // An integer in [0, n), each equally likely; 1 <= n <= 2^32 (below 2^30 on hot paths).
  intBelow(n) {
    if (!(n >= 1 && n <= 4294967296 && Math.floor(n) === n)) throw new Error(`intBelow(${n}): need a whole number from 1 to 2^32`);
    // Words below the remainder of 2^32 / n would make the low results more likely: draw again.
    const reject = (4294967296 - n) % n;
    for (;;) {
      this.step();
      const r = this.word[0];
      if (r >= reject) return r % n;
    }
  }

  // Uniform in [0, 1) with 53 bits.
  unitInto(out, o) {
    this.step();
    const high = this.word[0] >>> 5;
    this.step();
    out[o] = (high * 67108864 + (this.word[0] >>> 6)) * 1.1102230246251565e-16;
  }

  fill(out, from, count) {
    for (let i = from, end = from + count; i < end; i++) this.unitInto(out, i);
  }

  // Uniform in [bounds[b], bounds[b + 1]).
  rangeInto(out, o, bounds, b) {
    const low = bounds[b], high = bounds[b + 1];
    this.unitInto(T, 0);
    out[o] = low + (high - low) * T[0];
  }

  // Normal with mean 0 and deviation 1 (Box-Muller). The second value of the pair is not kept: it would be hidden state.
  gaussianInto(out, o) {
    this.unitInto(T, 0);
    T[1] = 1 - T[0];   // (0, 1], so the logarithm is finite
    logAt(T, 1, T, 1);
    this.unitInto(T, 0);
    T[2] = TWO_PI * T[0];
    cosAt(T, 0, T, 2);
    out[o] = Math.sqrt(-2 * T[1]) * T[0];
  }

  // Fisher-Yates over array[from .. from + count).
  shuffle(array, from = 0, count = array.length - from) {
    for (let i = count - 1; i > 0; i--) {
      const j = this.intBelow(i + 1);
      const keep = array[from + i];
      array[from + i] = array[from + j];
      array[from + j] = keep;
    }
  }

  // A stream of its own for a part of this one. It starts from the names and the seed, not from what has been drawn. A
  // fork of a simulation's stream is that simulation's: asking again gives the same stream, going on, and the state walk
  // sees it. A fork of a stream made by hand is new each time and the caller's to keep.
  fork(name) {
    if (name.includes('/')) throw new Error(`fork name "${name}" may not contain "/"`);
    const full = `${this.name}/${name}`;
    return this.registry ? this.registry(full) : new Rng(full, this.seed);
  }
}

// The streams of one simulation, forks included, by name. `names()` is the canonical order in which state is walked.
export function createStreams(seed) {
  const streams = new Map();
  const get = (name) => {
    let found = streams.get(name);
    if (!found) {
      streams.set(name, found = new Rng(name, seed));
      found.registry = get;
    }
    return found;
  };
  return {
    seed: seed >>> 0,
    stream(name) {
      if (name.includes('/') && !streams.has(name)) throw new Error(`stream name "${name}" may not contain "/": that names a fork`);
      return get(name);
    },
    restored: get,   // a snapshot may hold a fork that has not been asked for here yet
    rewind() { for (const s of streams.values()) s.state.set(s.initial); },
    names: () => [...streams.keys()].sort(),
  };
}
