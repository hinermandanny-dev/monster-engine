// Typed event channels (plan.md section 8). An event lives for the tick it was emitted in. When the tick ends a copy goes to
// the channel's outbox, which presentation drains once per drawn frame (a frame may have run several ticks, or none).
//
//   const i = hits.push(); hits.data.damage[i] = 3;
// Push first, then index: push may replace the arrays in `data` when it grows.
import { VIEWS, TYPES } from './ecs/schema.js';

export class Channel {
  // fields: { name: type }. order: the tick's running emission number, shared by all channels, so a reader of the outboxes
  // can merge them back into the order things happened. present: false for events only the simulation reads.
  constructor(id, name, fields, order, { capacity = 64, present = true, outboxCapacity = capacity * 8 } = {}) {
    this.id = id;
    this.name = name;
    this.order = order;
    this.names = Object.keys(fields);
    this.kinds = this.names.map((field) => {
      const code = TYPES.indexOf(fields[field]);
      if (code < 0) throw new Error(`channel ${name}.${field}: unknown type ${fields[field]}`);
      return VIEWS[code];
    });
    this.count = 0;
    this.grown = 0;
    this.capacity = Math.max(1, capacity);
    this.seq = new Uint32Array(this.capacity);
    this.data = {};
    this.names.forEach((field, i) => { this.data[field] = new this.kinds[i](this.capacity); });
    this.outbox = present ? new Outbox(this, Math.max(1, outboxCapacity)) : null;
  }

  // A new record, all zero; returns its index.
  push() {
    const n = this.count;
    if (n === this.capacity) this.grow();
    for (let f = 0; f < this.names.length; f++) this.data[this.names[f]][n] = 0;
    this.seq[n] = this.order[0]++;
    this.count = n + 1;
    return n;
  }

  grow() {
    this.capacity *= 2;
    const seq = new Uint32Array(this.capacity);
    seq.set(this.seq);
    this.seq = seq;
    for (let f = 0; f < this.names.length; f++) {
      const wider = new this.kinds[f](this.capacity);
      wider.set(this.data[this.names[f]]);
      this.data[this.names[f]] = wider;
    }
    this.grown += 1;
  }
}

// What presentation has not yet looked at. It has a fixed size: if nobody drains it, later events are counted and lost
// there (the simulation is not affected).
export class Outbox {
  constructor(channel, capacity) {
    this.channel = channel;
    this.capacity = capacity;
    this.count = 0;
    this.dropped = 0;
    this.tick = new Float64Array(capacity);
    this.seq = new Uint32Array(capacity);
    this.data = {};
    channel.names.forEach((field, i) => { this.data[field] = new channel.kinds[i](capacity); });
  }

  collect(tick) {
    const channel = this.channel, names = channel.names;
    for (let i = 0; i < channel.count; i++) {
      const n = this.count;
      if (n === this.capacity) { this.dropped += channel.count - i; return; }
      this.tick[n] = tick[0];
      this.seq[n] = channel.seq[i];
      for (let f = 0; f < names.length; f++) this.data[names[f]][n] = channel.data[names[f]][i];
      this.count = n + 1;
    }
  }

  // visit(outbox, index) for each, oldest first; then it is empty.
  drain(visit) {
    for (let i = 0; i < this.count; i++) visit(this, i);
    this.count = 0;
  }
}
