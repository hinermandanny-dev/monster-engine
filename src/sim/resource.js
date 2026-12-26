// A resource is a singleton piece of simulation state: named typed arrays (plan.md section 8). Anything a system keeps
// between ticks lives in a component or in one of these, so that the state walk and verify mode can see it.
//   static: content that setup makes and no tick changes (terrain heights): not hashed, not saved, not writable by systems.
//   list (List below): records that grow, walked and saved up to their count.
import { VIEWS, TYPES } from './ecs/schema.js';

export class Resource {
  constructor(id, name, arrays, { fixed = false } = {}) {
    this.id = id;
    this.name = name;
    this.fixed = fixed;
    this.list = false;
    this.keys = Object.keys(arrays).sort();
    for (const key of this.keys) {
      if (!ArrayBuffer.isView(arrays[key]) || arrays[key] instanceof DataView) throw new Error(`resource ${name}.${key}: not a typed array`);
    }
    this.data = Object.freeze({ ...arrays });   // the arrays cannot be swapped for others behind the walk's back
    // What a restore of a snapshot without this resource gives it.
    this.initial = fixed ? null : Object.fromEntries(this.keys.map((key) => [key, arrays[key].slice()]));
  }

  // In an order that depends only on the names.
  walk(visit) {
    for (const key of this.keys) visit(key, this.data[key]);
  }
}

// data.count[0] records in one typed array per field. push() returns the new record's index, all zero; it may replace the
// arrays in data, so push first, then index.
export class List extends Resource {
  constructor(id, name, fields, { capacity = 16 } = {}) {
    const arrays = { count: new Uint32Array(1) };
    for (const [field, type] of Object.entries(fields)) {
      if (field === 'count' || !TYPES.includes(type)) throw new Error(`list ${name}.${field}: cannot be a field of type ${type}`);
      arrays[field] = new VIEWS[TYPES.indexOf(type)](Math.max(1, capacity));
    }
    super(id, name, arrays);
    this.list = true;
    this.capacity = Math.max(1, capacity);
    this.grown = 0;
    this.data = { ...arrays };   // grow() swaps them; nothing else does
  }

  reserve(count) {
    if (count <= this.capacity) return;
    while (this.capacity < count) this.capacity *= 2;
    for (const key of this.keys) {
      if (key === 'count') continue;
      const wider = new this.data[key].constructor(this.capacity);
      wider.set(this.data[key]);
      this.data[key] = wider;
    }
    this.grown += 1;
  }

  resize(count) {
    this.reserve(count);
    this.data.count[0] = count;
  }

  push() {
    const n = this.data.count[0];
    this.resize(n + 1);
    for (let k = 0; k < this.keys.length; k++) if (this.keys[k] !== 'count') this.data[this.keys[k]][n] = 0;
    return n;
  }
}
