// What one system is handed when it runs (plan.md section 8). It is made once, when the schedule is built, and it is the only
// way to a column, a resource or an event channel: each request is checked against what the system declared. `chunk.cols`
// is private to this folder (the layer guard sees to that).
import { SIGNATURE_WORDS } from './schema.js';
import { TICK } from '../../core/time.js';

export const place = () => ({ chunk: null, row: 0 });

export class Context {
  // shared: { world, commands, input, state (state[0] is the tick), resources, channels }
  constructor(system, shared, random) {
    this.name = system.name;
    this.structural = system.structural;
    this.readable = new Uint32Array(SIGNATURE_WORDS);   // by component id
    this.writable = new Uint32Array(SIGNATURE_WORDS);
    this.readResource = new Uint8Array(shared.resources.length);
    this.writeResource = new Uint8Array(shared.resources.length);
    this.readChannel = new Uint8Array(shared.channels.length);
    this.writeChannel = new Uint8Array(shared.channels.length);
    for (const c of system.reads.components) this.readable[c.id >>> 5] |= 1 << (c.id & 31);
    for (const c of system.writes.components) {
      this.readable[c.id >>> 5] |= 1 << (c.id & 31);
      this.writable[c.id >>> 5] |= 1 << (c.id & 31);
    }
    for (const r of system.reads.resources) this.readResource[r.id] = 1;
    for (const r of system.writes.resources) this.readResource[r.id] = this.writeResource[r.id] = 1;
    for (const c of system.reads.channels) this.readChannel[c.id] = 1;
    for (const c of system.writes.channels) this.writeChannel[c.id] = 1;
    this.world = shared.world;
    this.commands = shared.commands;
    this.input = shared.input;
    this.state = shared.state;
    this.random = random;   // this system's own stream
    this.dt = TICK;
  }

  get tick() { return this.state[0]; }

  refuse(what) { throw new Error(`system ${this.name}: ${what}`); }

  mayWrite(component) { return (this.writable[component.id >>> 5] & (1 << (component.id & 31))) !== 0; }

  read(chunk, field) {
    const id = field.component.id;
    if ((this.readable[id >>> 5] & (1 << (id & 31))) === 0) this.refuse(`reads ${field.component.name} without declaring it`);
    return chunk.cols[field.id];
  }

  write(chunk, field) {
    const id = field.component.id;
    if ((this.writable[id >>> 5] & (1 << (id & 31))) === 0) this.refuse(`writes ${field.component.name} without declaring it`);
    return chunk.cols[field.id];
  }

  // Another entity, by its handle: targets, followers, attachments. place() is made once per system, at setup.
  //   if (ctx.locate(at, eid) && ctx.has(at.chunk, Pos)) x = ctx.read(at.chunk, Pos.fields.x)[at.row];
  // false: the handle names nothing that is alive. Reading and writing the chunk is checked as ever. The place is good
  // until the system returns: commands move rows.
  locate(at, eid) {
    const world = this.world, index = world.slotOf(eid);
    if (index === 0) return false;
    const row = world.entityRow[index];
    at.chunk = world.archetypes[world.entityArchetype[index]].chunks[row >>> 9];
    at.row = row & 511;
    return true;
  }

  has(chunk, component) { return (chunk.archetype.signature[component.id >>> 5] & (1 << (component.id & 31))) !== 0; }

  resource(resource) {
    if (this.readResource[resource.id] !== 1) this.refuse(`reads ${resource.name} without declaring it`);
    return resource.data;
  }

  resourceMut(resource) {
    if (this.writeResource[resource.id] !== 1) this.refuse(`writes ${resource.name} without declaring it`);
    return resource.data;
  }

  // The channel, to read `count`, `data` and `seq`.
  events(channel) {
    if (this.readChannel[channel.id] !== 1) this.refuse(`reads ${channel.name} without declaring it`);
    return channel;
  }

  // The channel, to push to.
  emitter(channel) {
    if (this.writeChannel[channel.id] !== 1) this.refuse(`emits ${channel.name} without declaring it`);
    return channel;
  }
}
