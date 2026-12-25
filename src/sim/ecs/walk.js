// The world's part of the state walk (plan.md section 9): the entity table and every row, in an order that depends on what
// exists and not on how it came to exist. `io` writes what it is given and returns it, or (io.reading) ignores what it is
// given and returns what was stored, so one walk is the hash, the snapshot and the restore.
//
// Left out on purpose, because no later tick can see it: rows past a chunk's count, archetypes without rows, the last
// tick's values (the next tick copies over them), where in its array the free ring starts, and how large anything is.
import { SIGNATURE_WORDS } from './schema.js';
import { CHUNK_ROWS, INDEX_BITS, INDEX_MASK } from './world.js';

export function walkWorld(world, io) {
  io.section('entities');
  const nextIndex = io.u32(world.nextIndex), retired = io.u32(world.retired), live = io.u32(world.live), freeCount = io.u32(world.freeCount);
  if (io.reading) {
    world.emptyTable(nextIndex);
    world.nextIndex = nextIndex;
    world.retired = retired;
    world.live = live;
    world.freeCount = freeCount;
  }
  io.array(world.generation, 0, nextIndex);
  const ring = world.freeRing;
  for (let k = 0; k < freeCount; k++) {
    const at = (world.freeHead + k) % ring.length;
    ring[at] = io.u32(ring[at]);
  }

  io.section('archetypes');
  const present = io.reading ? [] : world.ordered.filter((a) => a.count > 0);
  const n = io.u32(present.length);
  for (let a = 0; a < n; a++) {
    io.section('archetypes');
    const signature = io.reading ? new Uint32Array(SIGNATURE_WORDS) : present[a].signature;
    io.array(signature, 0, SIGNATURE_WORDS);
    const archetype = io.reading ? world.archetypeFor(signature) : present[a];
    const count = io.u32(archetype.count);
    if (io.reading) {
      while (archetype.chunks.length * CHUNK_ROWS < count) world.addChunk(archetype);
      archetype.count = count;
      for (let c = 0; c * CHUNK_ROWS < count; c++) archetype.chunks[c].count = Math.min(CHUNK_ROWS, count - c * CHUNK_ROWS);
    }
    const used = Math.ceil(count / CHUNK_ROWS);
    for (let c = 0; c < used; c++) io.array(archetype.chunks[c].entities, 0, archetype.chunks[c].count);
    for (const component of archetype.components) {
      for (const field of component.fieldList) {
        io.section(`${component.name}.${field.name}`, component.hash);
        for (let c = 0; c < used; c++) io.array(archetype.chunks[c].cols[field.id], 0, archetype.chunks[c].count);
      }
    }
    if (io.reading) {
      for (let row = 0; row < count; row++) {
        const eid = archetype.chunks[row >>> 9].entities[row & 511], index = eid & INDEX_MASK;
        if (index === 0 || index >= nextIndex || eid >>> INDEX_BITS !== world.generation[index]) throw new Error('snapshot: a row holds a handle the entity table does not know');
        world.entityArchetype[index] = archetype.id;
        world.entityRow[index] = row;
      }
    }
  }
  // Drawing has nothing to slide from.
  if (io.reading) world.storePrevious();
}
