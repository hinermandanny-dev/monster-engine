// What the simulation is told from outside (plan.md section 8): small typed records. The platform queues them whenever they
// happen; a tick begins by taking all that are queued, and they are what its systems see. Nothing else reaches the sim,
// which is why a recording of these records replays a run.
// What does not fit a record's numbers (a job's result) is its payload: words, read by a system as input.data[i].
const FIELDS = [['type', Uint16Array], ['a', Int32Array], ['b', Int32Array], ['x', Float64Array], ['y', Float64Array], ['z', Float64Array]];

function records(capacity) {
  const r = { count: 0 };
  for (const [name, Kind] of FIELDS) r[name] = new Kind(capacity);
  r.data = new Array(capacity).fill(null);   // payloads
  r.held = 0;                                // how many are not null
  return r;
}

export class Input {
  constructor({ capacity = 64 } = {}) {
    this.pending = records(Math.max(1, capacity));
    this.current = records(Math.max(1, capacity));   // the running tick's: count, type, a, b, x, y, z
    this.grown = 0;
    this.scratch = new Float64Array(3);
  }

  // x, y and z are read from src[at..at+2], so that a command queued every frame boxes no number (plan.md section 4): for
  // a source that runs that often. src is a Float64Array; another kind of array would make the reads here box again.
  pushAt(type, a, b, src, at) {
    if (!(Number.isInteger(type) && type >= 0 && type <= 0xffff)) throw new Error(`input type ${type}: need a whole number from 0 to 65535`);
    if ((a | 0) !== a || (b | 0) !== b) throw new Error(`input ${type}: a and b must be 32-bit whole numbers`);
    // A recording is text, which has no way to say NaN, an infinity or -0: none of them reaches the sim.
    if (!(Number.isFinite(src[at]) && Number.isFinite(src[at + 1]) && Number.isFinite(src[at + 2]))) throw new Error(`input ${type}: x, y and z must be finite numbers`);
    let p = this.pending;
    const n = p.count;
    if (n === p.type.length) {
      const wider = records(2 * n);
      for (const [name] of FIELDS) wider[name].set(p[name]);
      for (let i = 0; i < n; i++) wider.data[i] = p.data[i];
      wider.held = p.held;
      wider.count = n;
      p = this.pending = wider;
      this.grown += 1;
    }
    p.type[n] = type; p.a[n] = a; p.b[n] = b; p.x[n] = src[at] + 0; p.y[n] = src[at + 1] + 0; p.z[n] = src[at + 2] + 0;
    p.data[n] = null;
    p.count = n + 1;
  }

  // A record with a payload of any length. It is copied: the caller keeps its array.
  pushData(type, a, b, words) {
    if (!(words instanceof Uint32Array)) throw new Error(`input ${type}: a payload is a Uint32Array`);
    this.push(type, a, b);
    const p = this.pending;
    p.data[p.count - 1] = words.slice();
    p.held += 1;
  }

  push(type, a = 0, b = 0, x = 0, y = 0, z = 0) {
    const s = this.scratch;
    // Anything that is not a finite number goes in as NaN, to be refused, not converted.
    s[0] = Number.isFinite(x) ? x : NaN; s[1] = Number.isFinite(y) ? y : NaN; s[2] = Number.isFinite(z) ? z : NaN;
    this.pushAt(type, a, b, s, 0);
  }

  // The start of a tick. `into` is the object systems hold on to; its arrays change places with the queue's.
  take() {
    const p = this.pending, c = this.current;
    for (let f = 0; f < FIELDS.length; f++) {
      const name = FIELDS[f][0], keep = c[name];
      c[name] = p[name];
      p[name] = keep;
    }
    const data = c.data;
    c.data = p.data;
    p.data = data;
    // What has been seen is let go.
    if (c.held !== 0) data.fill(null);
    c.held = p.held;
    p.held = 0;
    c.count = p.count;
    p.count = 0;
  }
}
