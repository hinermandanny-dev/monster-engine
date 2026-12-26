// Entity storage (plan.md section 8). Entities with the same set of components share an archetype; an archetype keeps its
// rows dense in chunks of 512, each one ArrayBuffer, so a column that someone holds never moves. Removing a row moves the
// archetype's last row into the hole.
//
// A handle is index | generation << 18, below 2^30; 0 means none. The generation goes up when the slot is freed, so an old
// handle never matches again; a slot that has used all its generations is retired.
//
// Outside a tick the world is changed directly (setup code). Inside one only through commands.js, applied after each system.
import { SIGNATURE_WORDS, MAX_COMPONENTS, MAX_FIELDS, VIEWS, F64, F32, I32, U32, I16, U16, I8 } from './schema.js';
import { Query, signatureOf, compareSignatures } from './query.js';

export const CHUNK_ROWS = 512;
export const INDEX_BITS = 18;
export const INDEX_MASK = (1 << INDEX_BITS) - 1;
export const MAX_ENTITIES = INDEX_MASK;           // index 0 is never used
export const RETIRED_GENERATION = 4095;

// What entityArchetype holds for a slot without a row.
const FREE = -1, RESERVED = -2;

export class World {
  // capacity: entities the table starts with room for. maxEntities: the most that may be live. strict: acting on a dead
  // handle throws instead of only being counted.
  constructor(schema, { capacity = 1024, maxEntities = MAX_ENTITIES, strict = false } = {}) {
    schema.sealed = true;
    this.schema = schema;
    this.strict = strict;
    this.inTick = false;
    this.maxEntities = Math.min(maxEntities, MAX_ENTITIES);
    const slots = Math.max(1, Math.min(capacity, this.maxEntities)) + 1;
    this.generation = new Uint16Array(slots);
    this.entityArchetype = new Int32Array(slots).fill(FREE);
    this.entityRow = new Int32Array(slots);
    this.freeRing = new Int32Array(slots);
    this.freeHead = 0;
    this.freeCount = 0;
    this.nextIndex = 1;       // the lowest index never handed out
    this.live = 0;            // entities with a row or reserved
    this.retired = 0;
    this.deadOps = 0;
    this.changes = 0;         // made from outside a tick: a recording starts over when this moves (replay.js)
    this.grown = 0;
    this.archetypes = [];     // by id, the order of creation
    this.ordered = [];        // by signature: the order anything that walks the world must use
    this.bySignature = new Map();
    this.queries = [];
    this.prefabs = [];
    this.empty = this.archetypeFor(new Uint32Array(SIGNATURE_WORDS));
  }

  // ---- handles ----

  // The slot of a live handle, or 0.
  slotOf(eid) {
    const index = eid & INDEX_MASK;
    if (index === 0 || index >= this.nextIndex) return 0;
    if (this.generation[index] !== eid >>> INDEX_BITS || this.entityArchetype[index] < 0) return 0;
    return index;
  }

  alive(eid) { return this.slotOf(eid) !== 0; }

  dead(eid, what) {
    this.deadOps += 1;
    if (this.strict) throw new Error(`${what} on a dead entity (index ${eid & INDEX_MASK}, generation ${eid >>> INDEX_BITS})`);
  }

  // Takes a slot and returns its handle. The entity is not alive until place() gives it a row.
  reserve(spawner = 'setup') {
    if (this.live === this.maxEntities) throw new Error(`more than ${this.maxEntities} entities: spawned by ${spawner}`);
    let index;
    if (this.freeCount > 0) {
      index = this.freeRing[this.freeHead];
      this.freeHead = (this.freeHead + 1) % this.freeRing.length;
      this.freeCount -= 1;
    } else {
      if (this.nextIndex === this.generation.length) this.growTable(spawner);
      index = this.nextIndex++;
    }
    this.live += 1;
    this.entityArchetype[index] = RESERVED;
    return index | (this.generation[index] << INDEX_BITS);
  }

  growTable(spawner) {
    const slots = Math.min(this.generation.length * 2, INDEX_MASK + 1);
    if (slots === this.generation.length) throw new Error(`no entity slot left (${this.retired} retired): spawned by ${spawner}`);
    const generation = new Uint16Array(slots), archetype = new Int32Array(slots).fill(FREE), row = new Int32Array(slots);
    generation.set(this.generation);
    archetype.set(this.entityArchetype);
    row.set(this.entityRow);
    // The ring is empty here (a free slot would have been taken first), so it needs no copying.
    this.generation = generation;
    this.entityArchetype = archetype;
    this.entityRow = row;
    this.freeRing = new Int32Array(slots);
    this.freeHead = 0;
    this.grown += 1;
  }

  release(index) {
    this.entityArchetype[index] = FREE;
    this.live -= 1;
    if (++this.generation[index] === RETIRED_GENERATION) {
      this.retired += 1;
      return;
    }
    this.freeRing[(this.freeHead + this.freeCount) % this.freeRing.length] = index;
    this.freeCount += 1;
  }

  // For restoring a snapshot: no entity, no row, and room for slots 1 .. nextIndex - 1.
  emptyTable(nextIndex) {
    while (this.generation.length < nextIndex) this.growTable('a snapshot');
    this.generation.fill(0);
    this.entityArchetype.fill(FREE);
    this.freeHead = 0;
    this.inTick = false;
    for (const archetype of this.archetypes) {
      archetype.count = 0;
      for (const chunk of archetype.chunks) chunk.count = 0;
    }
  }

  // ---- archetypes and chunks ----

  archetypeFor(signature) {
    const key = signature.join(',');
    let archetype = this.bySignature.get(key);
    if (archetype) return archetype;
    const components = this.schema.components.filter((c) => (signature[c.id >>> 5] >>> (c.id & 31)) & 1);
    // A column's key is its field's id, plus MAX_FIELDS for the column that holds the last tick's values.
    const columns = [];
    for (const c of components) {
      for (const field of c.fieldList) {
        columns.push({ key: field.id, field, size: field.size, offset: 0 });
        if (c.interpolate) columns.push({ key: field.id + MAX_FIELDS, field, size: field.size, offset: 0 });
      }
    }
    // Widest first: every column starts at a multiple of its own element size.
    columns.sort((a, b) => b.size - a.size || a.key - b.key);
    const offsets = new Int32Array(2 * MAX_FIELDS).fill(-1);
    let bytes = CHUNK_ROWS * 4;   // the entity handles
    for (const column of columns) {
      column.offset = bytes;
      offsets[column.key] = bytes;
      bytes += CHUNK_ROWS * column.size;
    }
    archetype = {
      id: this.archetypes.length, signature: signature.slice(), components, columns, offsets, bytes,
      chunks: [], count: 0,
      withComponent: new Int32Array(MAX_COMPONENTS).fill(-1),       // the archetype one component away, once known
      withoutComponent: new Int32Array(MAX_COMPONENTS).fill(-1),
    };
    this.archetypes.push(archetype);
    this.bySignature.set(key, archetype);
    let at = 0;
    while (at < this.ordered.length && compareSignatures(this.ordered[at].signature, archetype.signature) < 0) at++;
    this.ordered.splice(at, 0, archetype);
    for (const q of this.queries) q.addArchetype(archetype);
    return archetype;
  }

  addChunk(archetype) {
    const buffer = new ArrayBuffer(archetype.bytes);
    // One view of each type over the whole chunk: code that must handle any column goes through these, so that each
    // access site only ever sees one kind of array and no number is boxed.
    const chunk = {
      archetype, count: 0, buffer,
      f64: new Float64Array(buffer, 0, archetype.bytes >>> 3), f32: new Float32Array(buffer), i32: new Int32Array(buffer),
      u32: new Uint32Array(buffer), i16: new Int16Array(buffer), u16: new Uint16Array(buffer), i8: new Int8Array(buffer),
      u8: new Uint8Array(buffer),
      entities: new Uint32Array(buffer, 0, CHUNK_ROWS),
      cols: new Array(this.schema.fields.length).fill(null),   // by field id
      prev: new Array(this.schema.fields.length).fill(null),
    };
    for (const { key, field, offset } of archetype.columns) {
      const view = new VIEWS[field.code](buffer, offset, CHUNK_ROWS);
      if (key < MAX_FIELDS) chunk.cols[field.id] = view;
      else chunk.prev[field.id] = view;
    }
    archetype.chunks.push(chunk);
    for (const q of this.queries) q.addChunk(archetype, chunk);
  }

  // Appends a zeroed row for the slot and returns it.
  insertRow(archetype, index) {
    const row = archetype.count;
    if (row === archetype.chunks.length * CHUNK_ROWS) this.addChunk(archetype);
    const chunk = archetype.chunks[row >>> 9], i = row & 511;
    const columns = archetype.columns;
    for (let c = 0; c < columns.length; c++) {
      const size = columns[c].size, offset = columns[c].offset;
      if (size === 8) { const w = (offset >>> 2) + 2 * i; chunk.i32[w] = 0; chunk.i32[w + 1] = 0; }
      else if (size === 4) chunk.i32[(offset >>> 2) + i] = 0;
      else if (size === 2) chunk.i16[(offset >>> 1) + i] = 0;
      else chunk.u8[offset + i] = 0;
    }
    chunk.entities[i] = index | (this.generation[index] << INDEX_BITS);
    chunk.count += 1;
    archetype.count += 1;
    this.entityArchetype[index] = archetype.id;
    this.entityRow[index] = row;
    return row;
  }

  // Copies, bit for bit, every column the two archetypes share.
  copyRow(from, fromRow, to, toRow) {
    const source = from.chunks[fromRow >>> 9], target = to.chunks[toRow >>> 9];
    const i = fromRow & 511, j = toRow & 511;
    const columns = to.columns, offsets = from.offsets;
    for (let c = 0; c < columns.length; c++) {
      const s = offsets[columns[c].key];
      if (s < 0) continue;
      const size = columns[c].size, t = columns[c].offset;
      if (size === 8) {
        const a = (t >>> 2) + 2 * j, b = (s >>> 2) + 2 * i;
        target.i32[a] = source.i32[b];
        target.i32[a + 1] = source.i32[b + 1];
      } else if (size === 4) target.i32[(t >>> 2) + j] = source.i32[(s >>> 2) + i];
      else if (size === 2) target.i16[(t >>> 1) + j] = source.i16[(s >>> 1) + i];
      else target.u8[t + j] = source.u8[s + i];
    }
  }

  removeRow(archetype, row) {
    const last = archetype.count - 1;
    const tail = archetype.chunks[last >>> 9];
    if (row !== last) {
      this.copyRow(archetype, last, archetype, row);
      const moved = tail.entities[last & 511];
      archetype.chunks[row >>> 9].entities[row & 511] = moved;
      this.entityRow[moved & INDEX_MASK] = row;
    }
    tail.count -= 1;
    archetype.count -= 1;
  }

  move(index, to) {
    const from = this.archetypes[this.entityArchetype[index]], fromRow = this.entityRow[index];
    const toRow = this.insertRow(to, index);
    this.copyRow(from, fromRow, to, toRow);
    this.removeRow(from, fromRow);
  }

  // ---- changes. The `apply` forms work in a tick and are what commands.js calls. ----

  place(eid, prefab) {
    const index = eid & INDEX_MASK;
    const row = this.insertRow(prefab.archetype, index);
    const chunk = prefab.archetype.chunks[row >>> 9];
    for (let k = 0; k < prefab.fields.length; k++) this.store(chunk, row & 511, prefab.fields[k], prefab.values, k);
  }

  // Writes from[o] into one field of one row. Returns nothing: a number returned or passed as an argument may be boxed.
  store(chunk, i, field, from, o) {
    const offset = chunk.archetype.offsets[field.id], code = field.code;
    if (code === F64) chunk.f64[(offset >>> 3) + i] = from[o];
    else if (code === F32) chunk.f32[(offset >>> 2) + i] = from[o];
    else if (code === I32) chunk.i32[(offset >>> 2) + i] = from[o];
    else if (code === I16) chunk.i16[(offset >>> 1) + i] = from[o];
    else if (code === U16) chunk.u16[(offset >>> 1) + i] = from[o];
    else if (code === I8) chunk.i8[offset + i] = from[o];
    else if (code === U32 || field.size === 4) chunk.u32[(offset >>> 2) + i] = from[o];
    else chunk.u8[offset + i] = from[o];
  }

  applySet(eid, field, from, o) {
    const index = this.slotOf(eid);
    if (index === 0) return this.dead(eid, `set ${field.component.name}.${field.name}`);
    const archetype = this.archetypes[this.entityArchetype[index]], row = this.entityRow[index];
    if (archetype.offsets[field.id] < 0) throw new Error(`set ${field.component.name}.${field.name}: the entity has no ${field.component.name}`);
    this.store(archetype.chunks[row >>> 9], row & 511, field, from, o);
  }

  // Destroying what is already gone is harmless.
  applyDestroy(eid) {
    const index = this.slotOf(eid);
    if (index === 0) return;
    this.removeRow(this.archetypes[this.entityArchetype[index]], this.entityRow[index]);
    this.release(index);
  }

  applyAdd(eid, component) {
    const index = this.slotOf(eid);
    if (index === 0) return this.dead(eid, `add ${component.name}`);
    const from = this.archetypes[this.entityArchetype[index]], id = component.id;
    if ((from.signature[id >>> 5] >>> (id & 31)) & 1) return;
    let to = from.withComponent[id];
    if (to < 0) {
      const signature = from.signature.slice();
      signature[id >>> 5] |= 1 << (id & 31);
      to = from.withComponent[id] = this.archetypeFor(signature).id;
    }
    this.move(index, this.archetypes[to]);
  }

  applyRemove(eid, component) {
    const index = this.slotOf(eid);
    if (index === 0) return this.dead(eid, `remove ${component.name}`);
    const from = this.archetypes[this.entityArchetype[index]], id = component.id;
    if (!((from.signature[id >>> 5] >>> (id & 31)) & 1)) return;
    let to = from.withoutComponent[id];
    if (to < 0) {
      const signature = from.signature.slice();
      signature[id >>> 5] &= ~(1 << (id & 31));
      to = from.withoutComponent[id] = this.archetypeFor(signature).id;
    }
    this.move(index, this.archetypes[to]);
  }

  // "This did not move here, it is here": the last tick's values become the current ones, so drawing does not slide.
  // For all of the entity's components, or for one.
  snap(eid, component = null) {
    const index = this.slotOf(eid);
    if (index === 0) return;
    const archetype = this.archetypes[this.entityArchetype[index]], row = this.entityRow[index];
    const chunk = archetype.chunks[row >>> 9], i = row & 511;
    const columns = archetype.columns;
    for (let c = 0; c < columns.length; c++) {
      const { key, field, size, offset } = columns[c];
      if (key < MAX_FIELDS || (component !== null && field.component !== component)) continue;
      const s = archetype.offsets[field.id];
      if (size === 8) {
        const a = (offset >>> 2) + 2 * i, b = (s >>> 2) + 2 * i;
        chunk.i32[a] = chunk.i32[b];
        chunk.i32[a + 1] = chunk.i32[b + 1];
      } else chunk.i32[(offset >>> 2) + i] = chunk.i32[(s >>> 2) + i];
    }
  }

  // ---- the tick ----

  beginTick() {
    this.inTick = true;
    this.storePrevious();
  }

  endTick() { this.inTick = false; }

  storePrevious() {
    for (let a = 0; a < this.archetypes.length; a++) {
      const { chunks, columns, offsets } = this.archetypes[a];
      for (let n = 0; n < chunks.length; n++) {
        const chunk = chunks[n];
        for (let c = 0; c < columns.length; c++) {
          const { key, field, size, offset } = columns[c];
          if (key < MAX_FIELDS) continue;
          const from = offsets[field.id];
          chunk.i32.copyWithin(offset >>> 2, from >>> 2, (from + chunk.count * size + 3) >>> 2);
        }
      }
    }
  }

  // ---- direct use: setup and other code outside a tick ----

  setupOnly(what) {
    if (this.inTick) throw new Error(`${what} inside a tick: use commands`);
  }

  query(spec) {
    this.setupOnly('query');
    const query = new Query(this.schema, spec);
    for (const archetype of this.archetypes) query.addArchetype(archetype);
    this.queries.push(query);
    return query;
  }

  // What spawn makes: a set of components and the values its fields start with (else 0).
  // values: [[field, number], ...]
  prefab(components, values = []) {
    this.setupOnly('prefab');
    const archetype = this.archetypeFor(signatureOf(this.schema, components));
    for (const [field] of values) {
      if (field.component.schema !== this.schema || archetype.offsets[field.id] < 0) throw new Error(`prefab: it has no ${field.component.name} to hold ${field.name}`);
    }
    const prefab = {
      world: this, id: this.prefabs.length, archetype,
      fields: values.map(([field]) => field), values: Float64Array.from(values, ([, v]) => v),
    };
    this.prefabs.push(prefab);
    return prefab;
  }

  spawn(prefab) {
    this.setupOnly('spawn');
    if (prefab.world !== this) throw new Error('spawn: the prefab belongs to another world');
    const eid = this.reserve();
    this.changes += 1;
    this.place(eid, prefab);
    this.snap(eid);
    return eid;
  }

  destroy(eid) { this.setupOnly('destroy'); this.changes += 1; this.applyDestroy(eid); }

  add(eid, component) {
    this.setupOnly('add');
    signatureOf(this.schema, [component]);
    this.changes += 1;
    this.applyAdd(eid, component);
  }

  remove(eid, component) {
    this.setupOnly('remove');
    signatureOf(this.schema, [component]);
    this.changes += 1;
    this.applyRemove(eid, component);
  }

  // Sets the current value and the last tick's: setup places things, it does not move them.
  set(eid, field, value) {
    this.setupOnly('set');
    scalar[0] = value;
    this.changes += 1;
    this.applySet(eid, field, scalar, 0);
    this.snap(eid, field.component);
  }

  // Cold readers, for setup, tools and drawing between ticks. A system uses Context.locate, which is checked.
  has(eid, component) {
    this.setupOnly('has');
    const index = this.slotOf(eid);
    if (index === 0) return false;
    const signature = this.archetypes[this.entityArchetype[index]].signature;
    return ((signature[component.id >>> 5] >>> (component.id & 31)) & 1) === 1;
  }

  get(eid, field) { this.setupOnly('get'); return this.read(eid, field, 'cols'); }
  getPrevious(eid, field) { this.setupOnly('getPrevious'); return this.read(eid, field, 'prev'); }

  read(eid, field, which) {
    const index = this.slotOf(eid);
    if (index === 0) return this.dead(eid, `get ${field.component.name}.${field.name}`);
    const row = this.entityRow[index];
    const column = this.archetypes[this.entityArchetype[index]].chunks[row >>> 9][which][field.id];
    return column ? column[row & 511] : undefined;
  }
}

const scalar = new Float64Array(1);
