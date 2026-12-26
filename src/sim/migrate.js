// A snapshot of an older layout (plan.md section 9). A snapshot describes itself, so it can be read without the code that
// wrote it: into a document of names and arrays, which a migration may change, and out again in the layout of the
// simulation at hand, matched by name. What the document no longer names is filled with defaults. What it names and the
// simulation lacks is refused: data is only dropped by a migration that deletes it. Cold code.
import { VIEWS, TYPES, SIGNATURE_WORDS } from './ecs/schema.js';

export const ARRAYS = [Float64Array, Float32Array, Int32Array, Uint32Array, Int16Array, Uint16Array, Int8Array, Uint8Array, Uint8ClampedArray];

export function writeLayout(io, components, resources) {
  io.u32(components.length);
  for (const c of components) {
    io.string(c.name);
    io.u32(c.interpolate ? 1 : 0);
    io.u32(c.hash ? 1 : 0);
    io.u32(c.fieldList.length);
    for (const f of c.fieldList) { io.string(f.name); io.u32(f.code); }
  }
  io.u32(resources.length);
  for (const r of resources) {
    io.string(r.name);
    io.u32(r.list ? 1 : 0);
    // A list's count goes with its records, not in the layout.
    const keys = r.keys.filter((key) => !(r.list && key === 'count'));
    io.u32(keys.length);
    for (const key of keys) {
      const kind = ARRAYS.indexOf(r.data[key].constructor);
      if (kind < 0) throw new Error(`resource ${r.name}.${key}: a snapshot cannot describe this kind of array`);
      io.string(key);
      io.u32(kind);
      io.u32(r.list ? 0 : r.data[key].length);
    }
  }
}

const times = (n, fn) => Array.from({ length: n }, fn);
const array = (io, Kind, length) => { const a = new Kind(length); io.array(a, 0, length); return a; };

// io is a reader placed just past the layout's length.
function decode(io, version) {
  const components = times(io.u32(), () => {
    const c = { name: io.string(), interpolate: io.u32() === 1, hash: io.u32() === 1 };
    c.fields = times(io.u32(), () => ({ name: io.string(), type: TYPES[io.u32()] }));
    return c;
  });
  const resources = times(io.u32(), () => {
    const r = { name: io.string(), list: io.u32() === 1 };
    r.keys = times(io.u32(), () => ({ name: io.string(), Kind: ARRAYS[io.u32()], length: io.u32() }));
    return r;
  });
  const doc = { version, seed: io.u32(), tick: io.f64(), components, resources: {}, archetypes: [], random: [] };
  const nextIndex = io.u32(), retired = io.u32(), live = io.u32(), freeCount = io.u32();
  doc.entities = { nextIndex, retired, live, generation: array(io, Uint16Array, nextIndex), free: array(io, Uint32Array, freeCount) };
  doc.archetypes = times(io.u32(), () => {
    const signature = array(io, Uint32Array, SIGNATURE_WORDS);
    const held = components.filter((_, id) => (signature[id >>> 5] >>> (id & 31)) & 1);
    const count = io.u32();
    const archetype = { components: held.map((c) => c.name), count, entities: array(io, Uint32Array, count), columns: {} };
    for (const c of held) {
      archetype.columns[c.name] = Object.fromEntries(c.fields.map((f) => [f.name, array(io, VIEWS[TYPES.indexOf(f.type)], count)]));
    }
    return archetype;
  });
  doc.random = times(io.u32(), () => [io.string(), array(io, Uint32Array, 4)]);
  for (const r of resources) {
    const count = r.list ? io.u32() : 0;
    doc.resources[r.name] = Object.fromEntries(r.keys.map((k) => [k.name, array(io, k.Kind, r.list ? count : k.length)]));
  }
  return doc;
}

const known = (what, names, have) => {
  for (const name of names) if (!have.includes(name)) throw new Error(`restore: the snapshot holds ${what} ${name}, which this simulation lacks: the migration must delete or rename it`);
};

// The document in the simulation's layout, written in the order of the state walk.
function encode(io, sim, resources, doc) {
  const { components } = sim.world.schema;
  io.u32(doc.seed);
  io.f64(doc.tick);
  const { nextIndex, retired, live, generation, free } = doc.entities;
  io.u32(nextIndex); io.u32(retired); io.u32(live); io.u32(free.length);
  io.array(generation, 0, nextIndex);
  for (const index of free) io.u32(index);

  // Archetypes that no longer differ become one.
  const merged = new Map();
  for (const a of doc.archetypes) {
    known('component', a.components, components.map((c) => c.name));
    const held = components.filter((c) => a.components.includes(c.name)), key = held.map((c) => c.id).join();
    if (!merged.has(key)) merged.set(key, { held, parts: [] });
    merged.get(key).parts.push(a);
  }
  io.u32(merged.size);
  for (const { held, parts } of merged.values()) {
    const signature = new Uint32Array(SIGNATURE_WORDS);
    for (const c of held) signature[c.id >>> 5] |= 1 << (c.id & 31);
    const count = parts.reduce((n, a) => n + a.count, 0);
    io.array(signature, 0, SIGNATURE_WORDS);
    io.u32(count);
    const whole = (Kind, take) => {
      const all = new Kind(count);
      let at = 0;
      for (const a of parts) { take(a, all, at); at += a.count; }
      io.array(all, 0, count);
    };
    whole(Uint32Array, (a, all, at) => all.set(a.entities.subarray(0, a.count), at));
    for (const c of held) {
      for (const a of parts) known(`field of ${c.name}`, Object.keys(a.columns[c.name] ?? {}), c.fieldList.map((f) => f.name));
      for (const f of c.fieldList) {
        whole(VIEWS[f.code], (a, all, at) => {
          const old = a.columns[c.name]?.[f.name];
          if (old) all.set(old.subarray(0, a.count), at);
          else all.fill(c.defaults[f.name] ?? 0, at, at + a.count);
        });
      }
    }
  }

  io.u32(doc.random.length);
  for (const [name, state] of doc.random) { io.string(name); io.array(state, 0, 4); }

  known('resource', Object.keys(doc.resources), resources.map((r) => r.name));
  for (const r of resources) {
    const old = doc.resources[r.name] ?? {};
    known(`array of ${r.name}`, Object.keys(old), r.keys);
    if (r.list) {
      const count = Math.max(0, ...Object.values(old).map((a) => a.length));
      io.u32(count);
      for (const key of r.keys) {
        if (key === 'count') continue;
        const all = new r.data[key].constructor(count);
        if (old[key]) all.set(old[key]);
        io.array(all, 0, count);
      }
    } else {
      for (const key of r.keys) {
        const all = r.initial[key].slice();
        if (old[key]) all.set(old[key].subarray(0, all.length));
        io.array(all, 0, all.length);
      }
    }
  }
}

// reader: at a snapshot's layout. writer: holding the new header up to and including the current layout.
export function conform(sim, resources, reader, writer, version, migrate) {
  const doc = decode(reader, version);
  if (reader.at !== reader.words.length) throw new Error('snapshot: it goes on past its end');
  migrate(doc);
  encode(writer, sim, resources, doc);
}
