// Readback on WebGL2 (plan.md section 9): pixels go into a pixel pack buffer when asked for, so they are what was there then,
// and are fetched once a fence says the driver is done. Rows need no turning: row 0 is row 0 (present.js). What GL will not
// read is made readable first: depth is copied aside and drawn into a float texture.
import { BufferUsage, RhiError } from '../types.js';
import { formatInfo } from '../formats.js';
import { ownProgram, plainState } from './present.js';

const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }`;
const DEPTH = `#version 300 es
precision highp float;
uniform highp sampler2D s;
out vec4 o;
void main() { o = vec4(texelFetch(s, ivec2(gl_FragCoord.xy), 0).r); }`;

const scratch = new Float32Array(1), bits = new Uint32Array(scratch.buffer);
// A float that was read from a half, as that half again. Every value that comes is one: what GL reads out of a half target is
// exact, so there is nothing to round.
export function half(value) {
  scratch[0] = value;
  const u = bits[0], sign = (u >>> 16) & 0x8000, exponent = ((u >>> 23) & 255) - 112, mantissa = u & 0x7fffff;
  if (exponent >= 31) return sign | 0x7c00 | (((u >>> 23) & 255) === 255 && mantissa ? 0x200 : 0);
  if (exponent <= 0) return exponent < -10 ? sign : sign | ((mantissa | 0x800000) >> (14 - exponent));
  return sign | (exponent << 10) | (mantissa >> 13);
}
// The unsigned floats of rg11b10: a half without its sign, with a shorter mantissa. What came from one fits exactly.
const small = (value, drop) => (Number.isNaN(value) ? 0x7c00 >> drop | 1 : half(Math.max(0, value)) >> drop);

const CHANNELS = { r: 1, rg: 2, rgb: 3, rgba: 4 };
// What GL is asked for, and how it becomes the texture's own bytes. Depth arrives as RGBA floats from the drawn copy.
function plan(gl, format) {
  const info = formatInfo(format);
  const channels = info.depth ? 1 : CHANNELS[/^(rgba|rgb|rg|r)/.exec(format)[0]];
  if (format === 'rgb10a2unorm') return { format: gl.RGBA, type: gl.UNSIGNED_INT_2_10_10_10_REV, size: 4, pack: (raw, n) => new Uint8Array(raw, 0, n * 4) };
  if (info.sample === 'uint') {
    const Type = { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array }[info.bytes / channels];
    return { format: gl.RGBA_INTEGER, type: gl.UNSIGNED_INT, size: 16, pack: narrow(Type, Uint32Array, channels, (v) => v) };
  }
  if (format === 'depth16unorm') return { format: gl.RGBA, type: gl.FLOAT, size: 16, pack: narrow(Uint16Array, Float32Array, 1, (v) => Math.round(v * 65535)) };
  if (format === 'rg11b10ufloat') {
    return { format: gl.RGBA, type: gl.FLOAT, size: 16, pack(raw, n) {
      const from = new Float32Array(raw), to = new Uint32Array(n);
      for (let i = 0; i < n; i++) to[i] = small(from[i * 4], 4) | (small(from[i * 4 + 1], 4) << 11) | (small(from[i * 4 + 2], 5) << 22);
      return new Uint8Array(to.buffer);
    } };
  }
  if (info.depth || info.sample === 'float32') return { format: gl.RGBA, type: gl.FLOAT, size: 16, pack: narrow(Float32Array, Float32Array, channels, (v) => v) };
  if (format.endsWith('float')) return { format: gl.RGBA, type: gl.FLOAT, size: 16, pack: narrow(Uint16Array, Float32Array, channels, half) };
  return { format: gl.RGBA, type: gl.UNSIGNED_BYTE, size: 4, pack: narrow(Uint8Array, Uint8Array, channels, (v) => v) };
}
// Keeps the first `channels` of every four values.
const narrow = (To, From, channels, value) => (raw, n) => {
  const from = new From(raw), to = new To(n * channels);
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) to[i * channels + c] = value(from[i * 4 + c]);
  return new Uint8Array(to.buffer);
};

export function createReadback(gl, glc, state, targets, fallback, timers) {
  let program = null, vao = null;
  // The reads still waiting for their fence, by what rejects them.
  const waiting = new Set();

  // Resolves when everything asked of GL so far is done; rejects if the context goes.
  function finished(label) {
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    return new Promise((resolve, reject) => {
      const lost = () => reject(new RhiError('lost', 'the read failed: the context was lost', label));
      waiting.add(lost);
      const poll = () => {
        // Abandoned: the fence is of a context that is gone.
        if (!waiting.has(lost)) return;
        const status = gl.isContextLost() ? null : gl.clientWaitSync(sync, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) return timers.setTimeout(poll, 1);
        gl.deleteSync(sync);
        waiting.delete(lost);
        if (status === null) lost();
        else if (status === gl.WAIT_FAILED) reject(new RhiError('read', 'the read failed', label));
        else resolve();
      };
      // A fence is never signalled in the task that made it.
      timers.setTimeout(poll, 0);
    });
  }

  // The bytes a readPixels put into a pixel pack buffer, once they are there; the buffer goes with them.
  async function packed(label, pack, size) {
    try {
      await finished(label);
      const raw = new Uint8Array(size);
      state.buffer(gl.PIXEL_PACK_BUFFER, pack);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, raw);
      state.buffer(gl.PIXEL_PACK_BUFFER, null);
      return raw;
    } finally { state.forget(pack); gl.deleteBuffer(pack); }
  }

  function framebuffer() {
    const f = gl.createFramebuffer();
    state.drawFramebuffer(f);
    return f;
  }
  const discard = (f) => { state.forget(f); gl.deleteFramebuffer(f); };
  const texture = (internal, width, height) => {
    const t = gl.createTexture();
    state.activate(0);
    state.texture(0, gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, width, height);
    return t;
  };

  // Copies a region of one depth layer into a float texture, so that it can be read. -> what to delete after reading.
  function drawDepth(native, r, layer) {
    const internal = glc(formatInfo(r.format).gl[0]);
    const aside = texture(internal, r.width, r.height), copy = framebuffer();
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, aside, 0);
    const source = framebuffer();
    targets.attach(gl.DRAW_FRAMEBUFFER, gl.DEPTH_ATTACHMENT, native, r.mipLevel, layer);
    state.readFramebuffer(source);
    state.drawFramebuffer(copy);
    state.enable(gl.SCISSOR_TEST, false);
    state.depthMask(true);
    gl.blitFramebuffer(r.x, r.y, r.x + r.width, r.y + r.height, 0, 0, r.width, r.height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);

    const out = texture(gl.RGBA32F, r.width, r.height), drawn = framebuffer();
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
    if (!program) {
      program = ownProgram(gl, VERTEX, DEPTH);
      vao = gl.createVertexArray();
    }
    plainState(gl, state, r.width, r.height);
    state.program(program);
    state.vertexArray(vao);
    state.texture(0, gl.TEXTURE_2D, aside);
    state.sampler(0, fallback());
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    state.readFramebuffer(drawn);
    return () => {
      for (const f of [copy, source, drawn]) discard(f);
      for (const t of [aside, out]) { state.forget(t); gl.deleteTexture(t); }
    };
  }

  return {
    // native: the texture's, or the surface's. r: checkReadTexture's. -> tight rows, row 0 first, layer after layer.
    async readTexture(label, native, r) {
      if (!native?.texture) throw new RhiError('lost', 'the read failed: the context was lost', label);
      const how = plan(gl, r.format), texels = r.width * r.height, layer = texels * how.size;
      const pack = gl.createBuffer();
      state.buffer(gl.PIXEL_PACK_BUFFER, pack);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, layer * r.depth, gl.STREAM_READ);
      for (let k = 0; k < r.depth; k++) {
        let done;
        if (formatInfo(r.format).depth) done = drawDepth(native, r, r.z + k);
        else {
          const source = framebuffer();
          targets.attach(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, native, r.mipLevel, r.z + k);
          state.readFramebuffer(source);
          done = () => discard(source);
        }
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        const depth = formatInfo(r.format).depth;
        state.buffer(gl.PIXEL_PACK_BUFFER, pack);
        gl.readPixels(depth ? 0 : r.x, depth ? 0 : r.y, r.width, r.height, how.format, how.type, k * layer);
        done();
      }
      state.buffer(gl.PIXEL_PACK_BUFFER, null);
      const raw = await packed(label, pack, layer * r.depth);
      return how.pack(raw.buffer, texels * r.depth);
    },

    // The default framebuffer, which is what is shown: GL counts its rows from the bottom, ours are from the top.
    async readCanvas(label, width, height) {
      const pack = gl.createBuffer(), size = width * height * 4;
      state.buffer(gl.PIXEL_PACK_BUFFER, pack);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
      state.readFramebuffer(null);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      state.buffer(gl.PIXEL_PACK_BUFFER, null);
      const raw = await packed(label, pack, size), out = new Uint8Array(size), row = width * 4;
      for (let y = 0; y < height; y++) out.set(raw.subarray((height - 1 - y) * row, (height - y) * row), y * row);
      return out;
    },

    async readBuffer(label, native, usage, offset, size) {
      if (!native) throw new RhiError('lost', 'the read failed: the context was lost', label);
      // WebGL2 copies index data only into a buffer that holds index data.
      const copy = gl.createBuffer(), kind = usage & BufferUsage.INDEX ? gl.ELEMENT_ARRAY_BUFFER : gl.COPY_WRITE_BUFFER;
      if (kind === gl.ELEMENT_ARRAY_BUFFER) state.vertexArray(null);
      state.buffer(kind, copy);
      // Not a READ usage for index data: Chrome then raises INVALID_OPERATION on its own at the next fence.
      gl.bufferData(kind, size, kind === gl.ELEMENT_ARRAY_BUFFER ? gl.STATIC_DRAW : gl.STREAM_READ);
      state.buffer(gl.COPY_WRITE_BUFFER, copy);
      state.buffer(gl.COPY_READ_BUFFER, native);
      gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, offset, 0, size);
      state.buffer(gl.COPY_READ_BUFFER, null);
      state.buffer(gl.COPY_WRITE_BUFFER, null);
      try {
        await finished(label);
        const out = new Uint8Array(size);
        state.buffer(gl.COPY_READ_BUFFER, copy);
        gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, out);
        state.buffer(gl.COPY_READ_BUFFER, null);
        return out;
      } finally { state.forget(copy); gl.deleteBuffer(copy); }
    },

    abandon() {
      for (const lost of waiting) lost();
      waiting.clear();
    },

    dispose() {
      state.forget(program);
      state.forget(vao);
      if (program) gl.deleteProgram(program);
      if (vao) gl.deleteVertexArray(vao);
      program = vao = null;
    },
  };
}
