// Verify mode (plan.md section 8), for development builds and tests. Around each system it keeps a copy of everything the
// system did not declare as written and compares afterwards, so that a declaration cannot quietly become untrue; and it
// looks for NaN in what was written. It costs and allocates what it likes.
import { CHUNK_ROWS, INDEX_MASK } from './world.js';
import { MAX_FIELDS, F64, F32 } from './schema.js';

const bytesOf = (view) => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
const same = (a, b, from, to) => {
  for (let i = from; i < to; i++) if (a[i] !== b[i]) return false;
  return true;
};

export class Verifier {
  constructor(world, resources, channels) {
    this.world = world;
    this.resources = resources;
    this.channels = channels;
    this.chunks = new Map();    // chunk -> the copy of its bytes
    this.kept = [];             // [what, live bytes, copy]
    this.counts = [];
  }

  before(context) {
    for (const archetype of this.world.archetypes) {
      for (const chunk of archetype.chunks) {
        let copy = this.chunks.get(chunk);
        if (!copy) this.chunks.set(chunk, copy = new Uint8Array(archetype.bytes));
        copy.set(chunk.u8);
      }
    }
    this.kept.length = 0;
    const keep = (what, view) => { const live = bytesOf(view); this.kept.push([what, live, live.slice()]); };
    for (const r of this.resources) {
      if (context.writeResource[r.id] !== 1) r.walk((key, view) => keep(`resource ${r.name}.${key}`, view));
    }
    this.counts = this.channels.map((c) => c.count);
    for (const c of this.channels) {
      if (context.writeChannel[c.id] === 1) continue;
      for (const field of c.names) keep(`channel ${c.name}.${field}`, c.data[field]);
    }
  }

  // Straight after run(), before its commands are applied: those are changes it is allowed to ask for.
  after(context) {
    for (const archetype of this.world.archetypes) {
      for (const chunk of archetype.chunks) {
        const copy = this.chunks.get(chunk);
        if (!same(chunk.u8, copy, 0, CHUNK_ROWS * 4)) context.refuse('changed the entity handles of a chunk');
        for (const { key, field, size, offset } of archetype.columns) {
          const previous = key >= MAX_FIELDS;
          if (!previous && context.mayWrite(field.component)) continue;
          if (same(chunk.u8, copy, offset, offset + CHUNK_ROWS * size)) continue;
          const what = `${field.component.name}.${field.name}`;
          context.refuse(previous ? `changed the last tick's value of ${what}` : `changed ${what}, which it did not declare as written`);
        }
      }
    }
    for (const [what, live, copy] of this.kept) {
      if (!same(live, copy, 0, live.length)) context.refuse(`changed ${what}, which it did not declare as written`);
    }
    this.channels.forEach((c, i) => {
      if (context.writeChannel[c.id] !== 1 && c.count !== this.counts[i]) context.refuse(`emitted on ${c.name} without declaring it`);
    });
  }

  // After the commands: nothing the system could have written is NaN.
  numbers(context) {
    for (const archetype of this.world.archetypes) {
      for (const chunk of archetype.chunks) {
        for (const { key, field } of archetype.columns) {
          if (key >= MAX_FIELDS || (field.code !== F64 && field.code !== F32)) continue;
          if (!context.structural && !context.mayWrite(field.component)) continue;
          const column = chunk.cols[field.id];
          for (let i = 0; i < chunk.count; i++) {
            if (Number.isNaN(column[i])) context.refuse(`left NaN in ${field.component.name}.${field.name} of entity ${chunk.entities[i] & INDEX_MASK}`);
          }
        }
      }
    }
    const scan = (what, view, length) => {
      if (!(view instanceof Float64Array || view instanceof Float32Array)) return;
      for (let i = 0; i < length; i++) if (Number.isNaN(view[i])) context.refuse(`left NaN in ${what}[${i}]`);
    };
    for (const r of this.resources) {
      if (context.writeResource[r.id] === 1) r.walk((key, view) => scan(`${r.name}.${key}`, view, view.length));
    }
    for (const c of this.channels) {
      if (context.writeChannel[c.id] === 1) for (const field of c.names) scan(`${c.name}.${field}`, c.data[field], c.count);
    }
  }
}
