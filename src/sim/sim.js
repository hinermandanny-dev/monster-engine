// One simulation: a world, its systems and everything they share. step() is one tick of 1/60 s, and the only way time passes
// in it. Setup: make the schema and the world, then resources, channels and systems, then build().
import { Commands } from './ecs/commands.js';
import { Context } from './ecs/context.js';
import { Verifier } from './ecs/verify.js';
import { Resource, List } from './resource.js';
import { Channel } from './events.js';
import { Input } from './input.js';
import { orderSystems } from './schedule.js';
import { createStreams } from '../core/rng.js';

export class Sim {
  // verify: check every system against its declarations (slow; development and tests).
  // version: the game's own number for what its data means (units, species numbering, rules). It goes into every snapshot;
  // raise it when a snapshot from before needs a migration, also when the layout stays the same.
  constructor(world, { seed = 1, version = 0, verify = false, commandCapacity, inputCapacity } = {}) {
    if (version >>> 0 !== version) throw new Error(`version ${version}: need a whole number from 0 to 4294967295`);
    this.version = version;
    this.world = world;
    this.verify = verify;
    if (verify) world.strict = true;
    this.state = new Float64Array(1);      // [0] the number of the tick that runs next
    this.order = new Uint32Array(1);       // events emitted so far in this tick
    this.random = createStreams(seed);
    this.commands = new Commands(world, { capacity: commandCapacity });
    this.input = new Input({ capacity: inputCapacity });
    this.resources = [];
    this.channels = [];
    this.declared = [];
    this.systems = null;                   // [{ run, context }] once built
    this.broken = false;
    this.recorder = null;                  // replay.js, while recording
  }

  get tick() { return this.state[0]; }

  // Call after writing state from outside a tick in a way the world cannot see: a resource's arrays, a random stream. The
  // world's own spawn, destroy, add, remove and set count themselves.
  changed() { this.world.changes += 1; }

  setupOnly(what) {
    if (this.systems) throw new Error(`${what}: the simulation is already built`);
  }

  named(list, name, kind) {
    this.setupOnly(`${kind} ${name}`);
    if (list.some((x) => x.name === name)) throw new Error(`${kind} ${name}: declared twice`);
  }

  resource(name, arrays, options) {
    this.named(this.resources, name, 'resource');
    const resource = new Resource(this.resources.length, name, arrays, options);
    this.resources.push(resource);
    return resource;
  }

  // A resource that grows: { field: type }, as a component's.
  list(name, fields, options) {
    this.named(this.resources, name, 'resource');
    const list = new List(this.resources.length, name, fields, options);
    this.resources.push(list);
    return list;
  }

  channel(name, fields, options) {
    this.named(this.channels, name, 'channel');
    const channel = new Channel(this.channels.length, name, fields, this.order, options);
    this.channels.push(channel);
    return channel;
  }

  // { name, phase, reads, writes, after, before, structural, run(context) }. reads and writes list components, resources and
  // channels; writing a channel is emitting on it. structural: creates, destroys, reshapes or teleports entities.
  system({ name, phase, reads = [], writes = [], after = [], before = [], structural = false, run }) {
    this.setupOnly(`system ${name}`);
    if (typeof run !== 'function') throw new Error(`system ${name}: has no run function`);
    const sort = (list, verb) => {
      const sorted = { components: [], resources: [], channels: [] };
      for (const thing of list) {
        if (thing?.schema === this.world.schema) sorted.components.push(thing);
        else if (this.resources.includes(thing)) sorted.resources.push(thing);
        else if (this.channels.includes(thing)) sorted.channels.push(thing);
        else throw new Error(`system ${name} ${verb} ${thing?.name}, which is not part of this simulation`);
      }
      return sorted;
    };
    const system = { name, phase, after, before, structural, run, reads: sort(reads, 'reads'), writes: sort(writes, 'writes') };
    const both = system.reads.channels.find((c) => system.writes.channels.includes(c));
    if (both) throw new Error(`system ${name}: cannot both emit and read ${both.name}`);
    const content = system.writes.resources.find((r) => r.fixed);
    if (content) throw new Error(`system ${name}: ${content.name} is static, no system writes it`);
    this.declared.push(system);
  }

  build() {
    this.setupOnly('build');
    const shared = { world: this.world, commands: this.commands, input: this.input.current, state: this.state, resources: this.resources, channels: this.channels };
    this.systems = orderSystems(this.declared).map((s) => ({ run: s.run, context: new Context(s, shared, this.random.stream(s.name)) }));
    if (this.verify) this.verifier = new Verifier(this.world, this.resources, this.channels);
    return this;
  }

  get systemNames() { return this.systems.map((s) => s.context.name); }

  step() {
    if (!this.systems) throw new Error('step: build the simulation first');
    // A tick that failed half way has left the state half changed: going on would only hide the first fault.
    if (this.broken) throw new Error('step: an earlier tick failed');
    if (this.recorder !== null) this.recorder.before();
    this.broken = true;
    const { world, commands, channels, systems } = this;
    world.beginTick();
    this.input.take();
    if (this.recorder !== null) this.recorder.input(this.state, this.input.current);
    this.order[0] = 0;
    for (let c = 0; c < channels.length; c++) channels[c].count = 0;
    for (let s = 0; s < systems.length; s++) {
      const { run, context } = systems[s];
      commands.owner = context.name;
      commands.access = context;
      if (this.verify) this.verifier.before(context);
      run(context);
      if (this.verify) this.verifier.after(context);
      commands.access = null;
      commands.apply();
      if (this.verify) this.verifier.numbers(context);
    }
    world.endTick();
    for (let c = 0; c < channels.length; c++) channels[c].outbox?.collect(this.state);
    this.state[0] += 1;
    this.broken = false;
    if (this.recorder !== null) this.recorder.ticked(this);
  }
}
