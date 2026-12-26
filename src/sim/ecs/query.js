// A query is made at setup and keeps itself up to date. Iteration is two plain loops, with no iterator and no callback:
//   for (let c = 0; c < q.chunks.length; c++) { const chunk = q.chunks[c]; for (let i = 0; i < chunk.count; i++) ... }
// The chunks stand in the order (archetype signature, chunk number), which depends on what exists and not on the order it
// came to exist in, so a restored world is walked like the one it was copied from. A chunk that has been emptied stays in
// the list with count 0 until its archetype fills it again.
import { SIGNATURE_WORDS } from './schema.js';

// Signatures as one big number, the highest word first.
export function compareSignatures(a, b) {
  for (let w = SIGNATURE_WORDS - 1; w >= 0; w--) {
    if (a[w] !== b[w]) return a[w] < b[w] ? -1 : 1;
  }
  return 0;
}

export function signatureOf(schema, components) {
  const signature = new Uint32Array(SIGNATURE_WORDS);
  for (const c of components) {
    if (c?.schema !== schema) throw new Error(`component ${c?.name}: not from this world's schema`);
    signature[c.id >>> 5] |= 1 << (c.id & 31);
  }
  return signature;
}

export class Query {
  constructor(schema, { all = [], any = [], none = [] }) {
    this.all = signatureOf(schema, all);
    this.any = signatureOf(schema, any);
    this.none = signatureOf(schema, none);
    this.hasAny = any.length > 0;
    this.archetypes = [];
    this.chunks = [];
  }

  matches(signature) {
    let some = !this.hasAny;
    for (let w = 0; w < SIGNATURE_WORDS; w++) {
      if (((signature[w] & this.all[w]) >>> 0) !== this.all[w] || (signature[w] & this.none[w]) !== 0) return false;
      if ((signature[w] & this.any[w]) !== 0) some = true;
    }
    return some;
  }

  // Cold: how many entities match now.
  count() {
    let n = 0;
    for (const a of this.archetypes) n += a.count;
    return n;
  }

  addArchetype(archetype) {
    if (!this.matches(archetype.signature)) return;
    this.archetypes.push(archetype);
    for (const chunk of archetype.chunks) this.addChunk(archetype, chunk);
  }

  // A new chunk goes after the last chunk of its own archetype and of every archetype before it.
  addChunk(archetype, chunk) {
    if (!this.archetypes.includes(archetype)) return;
    let at = 0;
    while (at < this.chunks.length && compareSignatures(this.chunks[at].archetype.signature, archetype.signature) <= 0) at++;
    this.chunks.splice(at, 0, chunk);
  }
}
