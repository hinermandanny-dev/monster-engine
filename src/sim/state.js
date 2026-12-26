// The simulation's state (plan.md section 9). `walk` visits all of it, in one canonical order; the hash, the snapshot and
// the restore are that walk, so they cannot disagree about what state is. State is: the tick, the entity table, every row,
// every random stream that has drawn, and every resource. Nothing else may carry anything from one tick to the next.
import { walkWorld } from './ecs/walk.js';
import { conform, writeLayout } from './migrate.js';
import { hashReset, hashWords, hashDigestInto, HASH_STATE_WORDS } from '../core/hash.js';

export const FORMAT = 3;
const MAGIC = 0x4d455354;   // "MEST"
const SEEDS = [0, 0x3c6ef372];

const F = new Float64Array(1), W = new Uint32Array(F.buffer);

// Static resources are content, not state: neither hashed nor in a snapshot.
const sortedResources = (sim) => sim.resources.filter((r) => !r.fixed).sort((a, b) => (a.name < b.name ? -1 : 1));

// The description a snapshot carries of itself: the names, types and lengths of components and resources.
const layouts = new WeakMap();
function layoutOf(sim) {
  let layout = layouts.get(sim);
  if (!layout) {
    const io = new Writer();
    writeLayout(io, sim.world.schema.components, sortedResources(sim));
    layout = io.words.slice(0, io.at);
    if (sim.systems) layouts.set(sim, layout);
  }
  return layout;
}

function walk(sim, io) {
  io.section('header');
  io.expect(MAGIC, 'this is not a state snapshot');
  io.expect(FORMAT, 'the snapshot has another format version');
  io.expect(sim.version, 'the snapshot is of another version of the game: it needs a migration');
  const layout = layoutOf(sim), other = 'the snapshot is of other components or resources';
  io.expect(layout.length, other);
  for (let i = 0; i < layout.length; i++) io.expect(layout[i], other);
  io.expect(sim.random.seed, 'the snapshot has another seed');
  sim.state[0] = io.f64(sim.state[0]);

  walkWorld(sim.world, io);

  io.section('random');
  const drawn = io.reading ? [] : sim.random.names().filter((name) => !sim.random.stream(name).fresh);
  const n = io.u32(drawn.length);
  if (io.reading) sim.random.rewind();
  for (let i = 0; i < n; i++) {
    io.section('random');
    const name = io.string(drawn[i]);
    io.section(`random ${name}`);
    io.array(sim.random.restored(name).state, 0, 4);
  }

  for (const resource of sortedResources(sim)) {
    // A list is as long as what is in it.
    let count = 0;
    if (resource.list) {
      io.section(`resource ${resource.name}.count`);
      count = io.u32(resource.data.count[0]);
      if (io.reading) resource.resize(count);
    }
    resource.walk((key, array) => {
      if (resource.list && key === 'count') return;
      io.section(`resource ${resource.name}.${key}`);
      io.array(array, 0, resource.list ? count : array.length);
    });
  }
}

// A snapshot of another layout, rewritten into this simulation's (migrate.js).
function adapted(sim, words, migrate) {
  const reader = new Reader(words), writer = new Writer(), layout = layoutOf(sim);
  reader.expect(MAGIC, 'this is not a state snapshot');
  reader.expect(FORMAT, 'the snapshot has another format version');
  const version = reader.u32();
  reader.u32();   // the layout's length: the reader goes through it name by name
  writer.u32(MAGIC);
  writer.u32(FORMAT);
  writer.u32(sim.version);
  writer.u32(layout.length);
  for (let i = 0; i < layout.length; i++) writer.u32(layout[i]);
  conform(sim, sortedResources(sim), reader, writer, version, migrate);
  return writer.words.slice(0, writer.at);
}

// Words of little-endian data, in named stretches.
class Writer {
  constructor() {
    this.reading = false;
    this.words = new Uint32Array(1024);
    this.at = 0;
    this.sections = [];   // { name, hashed, from }
  }

  need(count) {
    if (this.at + count <= this.words.length) return;
    const wider = new Uint32Array(Math.max(2 * this.words.length, this.at + count));
    wider.set(this.words);
    this.words = wider;
  }

  section(name, hashed = true) { this.sections.push({ name, hashed, from: this.at }); }

  u32(value) {
    this.need(1);
    this.words[this.at++] = value;
    return value;
  }

  expect(value) { this.u32(value); }

  f64(value) {
    F[0] = value;
    this.u32(W[0]);
    this.u32(W[1]);
    return value;
  }

  string(value) {
    this.u32(value.length);
    for (let i = 0; i < value.length; i++) this.u32(value.charCodeAt(i));
    return value;
  }

  // view[from .. from + count), its bytes padded to whole words. Every NaN is written as the same one.
  array(view, from, count) {
    const size = view.BYTES_PER_ELEMENT, bytes = count * size, length = (bytes + 3) >>> 2;
    if (length === 0) return;
    this.need(length);
    const at = this.at, words = this.words;
    words[at + length - 1] = 0;
    new Uint8Array(words.buffer, 4 * at, bytes).set(new Uint8Array(view.buffer, view.byteOffset + from * size, bytes));
    if (view instanceof Float64Array) {
      for (let i = 0; i < count; i++) if (view[from + i] !== view[from + i]) { words[at + 2 * i] = 0; words[at + 2 * i + 1] = 0x7ff80000; }
    } else if (view instanceof Float32Array) {
      for (let i = 0; i < count; i++) if (view[from + i] !== view[from + i]) words[at + i] = 0x7fc00000;
    }
    this.at = at + length;
  }
}

class Reader {
  constructor(words) {
    this.reading = true;
    this.words = words;
    this.at = 0;
  }

  take(count) {
    const at = this.at;
    if (at + count > this.words.length) throw new Error('snapshot: it ends too soon');
    this.at = at + count;
    return at;
  }

  section() {}
  u32() { return this.words[this.take(1)]; }

  expect(value, complaint) {
    if (this.u32() !== value >>> 0) throw new Error(`restore: ${complaint}`);
  }

  f64() {
    W[0] = this.u32();
    W[1] = this.u32();
    return F[0];
  }

  string() {
    let text = '';
    for (let n = this.u32(); n > 0; n--) text += String.fromCharCode(this.u32());
    return text;
  }

  array(view, from, count) {
    const size = view.BYTES_PER_ELEMENT, bytes = count * size;
    const at = this.take((bytes + 3) >>> 2);
    new Uint8Array(view.buffer, view.byteOffset + from * size, bytes).set(new Uint8Array(this.words.buffer, this.words.byteOffset + 4 * at, bytes));
  }
}

// One buffer per simulation, kept: the page hashes once a second while recording, and a new buffer of the whole state each
// time would be garbage in step with the size of the world. What it holds is good until the next walk of the same simulation.
const writers = new WeakMap();

// Between ticks, or after a tick that failed (to say what the state was): never from inside a system.
function written(sim) {
  if (sim.world.inTick && !sim.broken) throw new Error('the state cannot be read while a tick runs');
  if (!sim.broken && sim.commands.length) throw new Error('the state cannot be read while commands wait to be applied');
  let writer = writers.get(sim);
  if (!writer) writers.set(sim, writer = new Writer());
  writer.at = 0;
  writer.sections.length = 0;
  walk(sim, writer);
  return writer;
}

// A keyframe for replay.js, copied into holder.words (which only grows), holder.length long. It is not hashed here, inside a
// tick: keyframeHash does that when somebody asks.
export function keyframeInto(sim, holder) {
  const writer = written(sim);
  if (!holder.words || holder.words.length < writer.at) holder.words = new Uint32Array(writer.words.length);
  holder.words.set(writer.words.subarray(0, writer.at));
  holder.length = writer.at;
  holder.sections = writer.sections.slice();
}

export function keyframeHash({ words, length, sections }) { return hashWritten({ words, at: length, sections }); }

// Two XXH32 lanes, fed stretch by stretch.
function lanes() {
  const states = SEEDS.map((seed) => {
    const state = new Int32Array(HASH_STATE_WORDS);
    hashReset(state, seed);
    return state;
  });
  return {
    add(words, from, count) { for (const state of states) hashWords(state, words, from, count); },
    hex() {
      const out = new Uint32Array(1);
      return states.map((state) => { hashDigestInto(out, 0, state); return out[0].toString(16).padStart(8, '0'); }).join('');
    },
  };
}

function eachSection({ sections, at }, visit) {
  for (let i = 0; i < sections.length; i++) {
    const { name, hashed, from } = sections[i];
    if (hashed) visit(name, from, (i + 1 < sections.length ? sections[i + 1].from : at) - from);
  }
}

// 16 hex digits over everything but the components declared with hash: false.
export function hashState(sim) { return hashWritten(written(sim)); }

function hashWritten(writer) {
  const total = lanes();
  eachSection(writer, (name, from, count) => total.add(writer.words, from, count));
  return total.hex();
}

// { name: hash } for each component field, random stream and resource array, and for the header, the entity table and the
// archetypes: where two states differ, not just that they do. The names are in walk order.
export function hashSections(sim) {
  const writer = written(sim), named = new Map();
  eachSection(writer, (name, from, count) => {
    if (!named.has(name)) named.set(name, lanes());
    named.get(name).add(writer.words, from, count);
  });
  return Object.fromEntries([...named].map(([name, h]) => [name, h.hex()]));
}

export function snapshot(sim) {
  const writer = written(sim);
  return writer.words.slice(0, writer.at);
}

// migrate(doc): needed when the snapshot's version, components or resources are not the simulation's; it may change the
// document (doc.version says which game wrote it; rename, delete, compute), and what matches by name is then loaded (migrate.js). An empty one is fine for mere additions.
// Puts a built simulation of the same seed into the snapshot's state. What was on its way (queued
// input, undrained events) is dropped. A snapshot that turns out to be bad leaves the simulation refusing to step.
export function restore(sim, words, { migrate } = {}) {
  if (!sim.systems) throw new Error('restore: build the simulation first');
  if (sim.world.inTick && !sim.broken) throw new Error('restore: not while a tick runs');
  // A snapshot that cannot be adapted leaves the simulation as it was.
  if (migrate) words = adapted(sim, words, migrate);
  const reader = new Reader(words);
  sim.broken = true;
  sim.recorder?.clear();
  sim.commands.length = 0;
  sim.commands.access = null;
  sim.input.pending.count = 0;
  sim.input.current.count = 0;
  for (const channel of sim.channels) {
    channel.count = 0;
    if (channel.outbox) channel.outbox.count = 0;
  }
  walk(sim, reader);
  if (reader.at !== words.length) throw new Error('snapshot: it goes on past its end');
  sim.broken = false;
  // What was recorded led to another state: the recording starts over from this one.
  sim.recorder?.renew();
}
