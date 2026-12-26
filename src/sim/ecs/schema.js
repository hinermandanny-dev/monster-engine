// What an entity can be made of (plan.md section 8). One schema per world, filled before the world is built. A component is
// a named set of typed fields; one without fields is a tag. Anything of variable length belongs in a resource.
export const MAX_COMPONENTS = 128;
export const SIGNATURE_WORDS = MAX_COMPONENTS / 32;
export const MAX_FIELDS = 1024;

// The type codes, in the order of TYPES. `eid` is an entity handle, stored as u32.
export const F64 = 0, F32 = 1, I32 = 2, U32 = 3, I16 = 4, U16 = 5, I8 = 6, U8 = 7, EID = 8;
export const TYPES = ['f64', 'f32', 'i32', 'u32', 'i16', 'u16', 'i8', 'u8', 'eid'];
const SIZES = [8, 4, 4, 4, 2, 2, 1, 1, 4];
export const VIEWS = [Float64Array, Float32Array, Int32Array, Uint32Array, Int16Array, Uint16Array, Int8Array, Uint8Array, Uint32Array];

export class Schema {
  constructor() {
    this.components = [];
    this.fields = [];
    this.sealed = false;   // set when a world is built: its chunk layouts cannot take a late component
  }

  // fields: { name: type }. defaults: { name: number }, for a field that a restored snapshot lacks. interpolate: drawing gets the last tick's values too. hash: part of the state hash.
  component(name, fields = {}, { interpolate = false, hash = true, defaults = {} } = {}) {
    if (this.sealed) throw new Error(`component ${name}: the schema already has a world`);
    if (this.components.some((c) => c.name === name)) throw new Error(`component ${name}: declared twice`);
    if (this.components.length === MAX_COMPONENTS) throw new Error(`component ${name}: more than ${MAX_COMPONENTS} components`);
    const component = { schema: this, id: this.components.length, name, interpolate, hash, defaults, fields: {}, fieldList: [] };
    const made = Object.entries(fields).map(([field, type], i) => {
      const code = TYPES.indexOf(type);
      if (code < 0) throw new Error(`component ${name}.${field}: unknown type ${type}`);
      if (interpolate && code !== F64 && code !== F32) throw new Error(`component ${name}.${field}: only f64 and f32 can be interpolated`);
      return { id: this.fields.length + i, name: field, type, code, size: SIZES[code], component };
    });
    if (this.fields.length + made.length > MAX_FIELDS) throw new Error(`component ${name}: more than ${MAX_FIELDS} fields`);
    for (const f of made) {
      this.fields.push(f);
      component.fields[f.name] = f;
      component.fieldList.push(f);
    }
    this.components.push(component);
    return component;
  }
}
