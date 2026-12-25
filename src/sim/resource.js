// A resource is a singleton piece of simulation state: named typed arrays (plan.md section 8). Anything a system keeps
// between ticks lives in a component or in one of these, so that the state walk and verify mode can see it.
export class Resource {
  constructor(id, name, arrays) {
    this.id = id;
    this.name = name;
    this.keys = Object.keys(arrays).sort();
    for (const key of this.keys) {
      if (!ArrayBuffer.isView(arrays[key]) || arrays[key] instanceof DataView) throw new Error(`resource ${name}.${key}: not a typed array`);
    }
    this.data = Object.freeze({ ...arrays });   // the arrays cannot be swapped for others behind the walk's back
  }

  // In an order that depends only on the names.
  walk(visit) {
    for (const key of this.keys) visit(key, this.data[key]);
  }
}
