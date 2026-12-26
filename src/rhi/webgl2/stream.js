// A recorded command buffer (plan.md section 7.2): WebGL2 has none, and WebGPU promises that what is written to a buffer
// before submit is seen by every command recorded, so commands are kept as words and replayed by submit. Numbers are copied
// as they are recorded; objects go into `refs`. Both arrays grow by doubling and are kept.
import { formatInfo } from '../formats.js';

export const OP = Object.freeze({ PASS: 1, PIPELINE: 2, BIND_GROUP: 3, VERTEX: 4, INDEX: 5, VIEWPORT: 6, SCISSOR: 7, BLEND_CONSTANT: 8,
  STENCIL_REFERENCE: 9, DRAW: 10, DRAW_INDEXED: 11, END_PASS: 12, COPY_BUFFER: 13, BUFFER_TO_TEXTURE: 14, TEXTURE_TO_BUFFER: 15, COPY_TEXTURE: 16 });
export const CLEAR = 1, DISCARD = 2, STENCIL_CLEAR = 4, STENCIL_DISCARD = 8;

// counters: { streamGrowths }, the rhi's.
export function createStream(counters) {
  const stream = {
    words: new Uint32Array(1024), floats: null, ints: null, length: 0,
    refs: new Array(128).fill(null), count: 0,

    reset() {
      stream.refs.fill(null, 0, stream.count);
      stream.length = 0;
      stream.count = 0;
    },
    // Room for n more words.
    room(n) {
      if (stream.length + n <= stream.words.length) return;
      let size = stream.words.length * 2;
      while (size < stream.length + n) size *= 2;
      const words = new Uint32Array(size);
      words.set(stream.words.subarray(0, stream.length));
      view(words);
      counters.streamGrowths++;
    },
    word(v) { stream.words[stream.length++] = v; },
    int(v) { stream.ints[stream.length++] = v; },
    float(v) { stream.floats[stream.length++] = v; },
    ref(object) {
      if (stream.count === stream.refs.length) {
        for (let i = stream.count; i > 0; i--) stream.refs.push(null);
        counters.streamGrowths++;
      }
      stream.refs[stream.count++] = object;
    },
  };
  function view(words) {
    stream.words = words;
    stream.floats = new Float32Array(words.buffer);
    stream.ints = new Int32Array(words.buffer);
  }
  view(stream.words);
  return stream;
}

// The backend's encoder, in the shape rhi/encoder.js states.
export function createRecorder(counters) {
  const s = createStream(counters);
  const flags = (load, store) => (load === 'clear' ? CLEAR : 0) | (store === 'discard' ? DISCARD : 0);
  // The four numbers of a colour, straight into the stream: handed back from a function, a fraction would be boxed. Integers
  // and floats are written by a function each, for one that writes either array boxes too.
  function floatColor(c) {
    const to = s.floats, at = s.length;
    if (!c) to[at] = to[at + 1] = to[at + 2] = to[at + 3] = 0;
    else if (Array.isArray(c)) { to[at] = c[0]; to[at + 1] = c[1]; to[at + 2] = c[2]; to[at + 3] = c[3]; }
    else { to[at] = c.r; to[at + 1] = c.g; to[at + 2] = c.b; to[at + 3] = c.a; }
    s.length = at + 4;
  }
  function uintColor(c) {
    const to = s.words, at = s.length;
    if (!c) to[at] = to[at + 1] = to[at + 2] = to[at + 3] = 0;
    else if (Array.isArray(c)) { to[at] = c[0]; to[at + 1] = c[1]; to[at + 2] = c[2]; to[at + 3] = c[3]; }
    else { to[at] = c.r; to[at + 1] = c.g; to[at + 2] = c.b; to[at + 3] = c.a; }
    s.length = at + 4;
  }
  const op = (code, words) => { s.room(words + 1); s.word(code); };

  // One side of a copy: its record, then where in it.
  const box = (r) => { s.ref(r.texture.record); s.word(r.mipLevel); s.word(r.x); s.word(r.y); s.word(r.z); };
  const rows = (l) => { s.ref(l.buffer.record); s.word(l.offset); s.word(l.bytesPerRow); s.word(l.rowsPerImage); };
  const extent = (r) => { s.word(r.width); s.word(r.height); s.word(r.depth); };

  return {
    label: '',
    stream: s,
    begin(label) {
      this.label = label;
      s.reset();
    },
    beginPass(desc) {
      const colors = desc.colorAttachments, count = colors?.length ?? 0, d = desc.depthStencilAttachment;
      op(OP.PASS, 4 + count * 6);
      s.ref(desc.label);
      s.ref(desc.timer ?? null);
      s.word(count);
      for (let i = 0; i < count; i++) {
        const a = colors[i], uint = !a.view.surface && formatInfo(a.view.texture.format).sample === 'uint';
        s.ref(a.view);
        s.ref(a.resolveTarget ?? null);
        s.word(flags(a.loadOp, a.storeOp));
        s.word(a.depthSlice ?? 0);
        if (uint) uintColor(a.clearValue);
        else floatColor(a.clearValue);
      }
      s.ref(d?.view ?? null);
      if (!d) return;
      s.word(flags(d.depthLoadOp, d.depthStoreOp) | (d.stencilLoadOp === 'clear' ? STENCIL_CLEAR : 0) | (d.stencilStoreOp === 'discard' ? STENCIL_DISCARD : 0));
      s.floats[s.length++] = d.depthClearValue ?? 0;
      s.word(d.stencilClearValue ?? 0);
    },
    setPipeline(record) { op(OP.PIPELINE, 0); s.ref(record); },
    setBindGroup(index, record, offsets, start, count) {
      op(OP.BIND_GROUP, 2 + count);
      s.ref(record);
      s.word(index);
      s.word(count);
      for (let i = 0; i < count; i++) s.word(offsets[start + i]);
    },
    setVertexBuffer(slot, record, offset) { op(OP.VERTEX, 2); s.ref(record); s.word(slot); s.word(offset); },
    setIndexBuffer(record, format, offset) { op(OP.INDEX, 2); s.ref(record); s.word(format === 'uint16' ? 2 : 4); s.word(offset); },
    setViewport(x, y, width, height, minDepth, maxDepth) {
      op(OP.VIEWPORT, 6);
      s.float(x); s.float(y); s.float(width); s.float(height); s.float(minDepth); s.float(maxDepth);
    },
    setScissorRect(x, y, width, height) { op(OP.SCISSOR, 4); s.word(x); s.word(y); s.word(width); s.word(height); },
    setBlendConstant(constant) {
      op(OP.BLEND_CONSTANT, 4);
      floatColor(constant);
    },
    setStencilReference(reference) { op(OP.STENCIL_REFERENCE, 1); s.word(reference); },
    draw(vertices, instances, firstVertex, firstInstance) {
      op(OP.DRAW, 4);
      s.word(vertices); s.word(instances); s.word(firstVertex); s.word(firstInstance);
    },
    drawIndexed(indices, instances, firstIndex, baseVertex, firstInstance) {
      op(OP.DRAW_INDEXED, 5);
      s.word(indices); s.word(instances); s.word(firstIndex); s.int(baseVertex); s.word(firstInstance);
    },
    endPass() { op(OP.END_PASS, 0); },
    copyBufferToBuffer(source, sourceOffset, destination, destinationOffset, size) {
      op(OP.COPY_BUFFER, 3);
      s.ref(source);
      s.ref(destination);
      s.word(sourceOffset); s.word(destinationOffset); s.word(size);
    },
    copyBufferToTexture(from, to) { op(OP.BUFFER_TO_TEXTURE, 10); rows(from); box(to); extent(to); },
    copyTextureToBuffer(from, to) { op(OP.TEXTURE_TO_BUFFER, 10); box(from); rows(to); extent(from); },
    copyTextureToTexture(from, to) { op(OP.COPY_TEXTURE, 11); box(from); box(to); extent(from); },
    finish() {},
  };
}
