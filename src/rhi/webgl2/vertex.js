// Vertex arrays, one per vertex layout, set of buffers and index buffer (plan.md section 7.5). WebGL2 has no base vertex and
// no first instance, so an array remembers where its attributes point and only those that must move are pointed again.
import { VERTEX_FORMATS } from '../formats.js';
import { createIdCache } from './idcache.js';

export function createVertexArrays(gl, state) {
  const cache = createIdCache((entry) => { state.forget(entry.vao); gl.deleteVertexArray(entry.vao); });
  const layouts = new Map(), keys = [];

  // A pipeline's vertex buffers, made ready once: { id, buffers }. Equal layouts share their id and their arrays.
  function layout(buffers) {
    const key = JSON.stringify(buffers);
    let known = layouts.get(key);
    if (!known) {
      known = { id: layouts.size + 1, buffers: buffers.map((b) => ({ stride: b.arrayStride, instanced: b.stepMode === 'instance',
        attributes: b.attributes.map((a) => {
          const [, components, type, normalized, integer] = VERTEX_FORMATS[a.format];
          return { location: a.shaderLocation, offset: a.offset, components, type: gl[type], normalized, integer };
        }) })) };
      layouts.set(key, known);
    }
    return known;
  }

  function make(known, records, index) {
    const entry = { vao: gl.createVertexArray(), at: new Array(known.buffers.length).fill(-1) };
    state.vertexArray(entry.vao);
    for (const buffer of known.buffers) {
      for (const a of buffer.attributes) {
        gl.enableVertexAttribArray(a.location);
        if (buffer.instanced) gl.vertexAttribDivisor(a.location, 1);
      }
    }
    if (index) state.buffer(gl.ELEMENT_ARRAY_BUFFER, index.native);
    const ids = [];
    for (let slot = 0; slot < known.buffers.length; slot++) ids.push(records[slot].id);
    if (index) ids.push(index.id);
    return cache.add(keys, known.buffers.length + 2, entry, ids);
  }

  return {
    layout,
    // records and offsets: what is set in each slot. Leaves the array bound, pointing where this draw starts.
    bind(known, records, offsets, index, baseVertex, firstInstance) {
      const count = known.buffers.length;
      keys[0] = known.id;
      for (let slot = 0; slot < count; slot++) keys[slot + 1] = records[slot].id;
      keys[count + 1] = index ? index.id : 0;
      const entry = cache.get(keys, count + 2) ?? make(known, records, index);
      state.vertexArray(entry.vao);
      for (let slot = 0; slot < count; slot++) {
        const buffer = known.buffers[slot];
        const start = offsets[slot] + (buffer.instanced ? firstInstance : baseVertex) * buffer.stride;
        if (entry.at[slot] === start) continue;
        entry.at[slot] = start;
        state.buffer(gl.ARRAY_BUFFER, records[slot].native);
        for (let i = 0; i < buffer.attributes.length; i++) {
          const a = buffer.attributes[i];
          if (a.integer) gl.vertexAttribIPointer(a.location, a.components, a.type, buffer.stride, start + a.offset);
          else gl.vertexAttribPointer(a.location, a.components, a.type, a.normalized, buffer.stride, start + a.offset);
        }
      }
    },
    drop: (id) => cache.drop(id),
    // An array of no buffers is made of nothing that is ever destroyed.
    dispose: () => cache.clear(),
    get size() { return cache.size; },
  };
}
