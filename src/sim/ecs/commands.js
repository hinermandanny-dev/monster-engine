// Changes asked for while systems run (plan.md section 8). They are kept in typed arrays and applied after the system, in
// the order they were issued, so no row moves under a loop. spawn returns its handle at once; the entity comes alive when
// the buffer is applied, and later commands in the same buffer may already name it.
const SPAWN = 0, SET = 1, ADD = 2, REMOVE = 3, DESTROY = 4, TELEPORT = 5;

export class Commands {
  constructor(world, { capacity = 1024 } = {}) {
    this.world = world;
    this.owner = 'setup';   // the running system, named when spawning fails
    this.length = 0;
    this.grown = 0;
    this.access = null;     // the running system's declarations (context.js); null outside a schedule
    this.allocate(Math.max(1, capacity));
  }

  allocate(capacity) {
    const op = new Uint8Array(capacity), eid = new Int32Array(capacity), arg = new Int32Array(capacity), value = new Float64Array(capacity);
    if (this.length) {
      op.set(this.op);
      eid.set(this.eid);
      arg.set(this.arg);
      value.set(this.value);
    }
    this.op = op;
    this.eid = eid;
    this.arg = arg;
    this.value = value;
  }

  push(op, eid, arg) {
    const n = this.length;
    if (n === this.op.length) {
      this.allocate(n * 2);
      this.grown += 1;
    }
    this.op[n] = op;
    this.eid[n] = eid;
    this.arg[n] = arg;
    this.length = n + 1;
    return n;
  }

  // What a system may ask for is part of its declaration: the build orders systems by it.
  needStructural(what) {
    if (this.access !== null && !this.access.structural) this.access.refuse(`${what} needs structural: true`);
  }
  needWrite(field) {
    const access = this.access;
    if (access !== null && !access.mayWrite(field.component)) access.refuse(`set ${field.component.name}.${field.name} needs ${field.component.name} in writes`);
  }

  spawn(prefab) {
    this.needStructural('spawn');
    if (prefab.world !== this.world) throw new Error('spawn: the prefab belongs to another world');
    const eid = this.world.reserve(this.owner);
    this.push(SPAWN, eid, prefab.id);
    return eid;
  }
  // The value is from[o]. set() is the same for code that is not hot.
  // push first, then this.value: `this.value[this.push()] = v` would write into the array that push has just replaced.
  setAt(eid, field, from, o) {
    this.needWrite(field);
    const n = this.push(SET, eid, field.id);
    this.value[n] = from[o];
  }
  set(eid, field, value) {
    this.needWrite(field);
    const n = this.push(SET, eid, field.id);
    this.value[n] = value;
  }
  add(eid, component) { this.needStructural('add'); this.push(ADD, eid, component.id); }
  remove(eid, component) { this.needStructural('remove'); this.push(REMOVE, eid, component.id); }
  destroy(eid) { this.needStructural('destroy'); this.push(DESTROY, eid, 0); }
  // The entity jumped: draw it where it is, not on the way there.
  teleport(eid) { this.needStructural('teleport'); this.push(TELEPORT, eid, 0); }

  apply() {
    const world = this.world, { fields, components } = world.schema;
    const n = this.length, op = this.op, eid = this.eid, arg = this.arg;
    if (n !== 0 && !world.inTick) world.changes += 1;
    for (let i = 0; i < n; i++) {
      const kind = op[i];
      if (kind === SPAWN) world.place(eid[i], world.prefabs[arg[i]]);
      else if (kind === SET) world.applySet(eid[i], fields[arg[i]], this.value, i);
      else if (kind === ADD) world.applyAdd(eid[i], components[arg[i]]);
      else if (kind === REMOVE) world.applyRemove(eid[i], components[arg[i]]);
      else if (kind === DESTROY) world.applyDestroy(eid[i]);
      else if (!world.alive(eid[i])) world.dead(eid[i], 'teleport');
    }
    // Only now do new and jumped things hold their final values: what was set after a spawn counts as where it started.
    for (let i = 0; i < n; i++) {
      const kind = op[i];
      if (kind === SPAWN || kind === TELEPORT) world.snap(eid[i]);
      else if (kind === ADD) world.snap(eid[i], components[arg[i]]);
    }
    this.length = 0;
  }
}
