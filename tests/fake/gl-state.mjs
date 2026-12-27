// The part of the fake WebGL2 context that keeps state as a driver does: what is bound and switched on, what each vertex
// array and framebuffer holds, what was there at each draw, and buffers' bytes. getParameter answers from it.
export function fakeState(gl, { method, extensions, track, untrack, error }) {
  const vertexArray = () => ({ attributes: [], element: null });
  const targets = () => Array.from({ length: 4 }, () => ({ on: false, colorOp: gl.FUNC_ADD, alphaOp: gl.FUNC_ADD, srcColor: gl.ONE,
    dstColor: gl.ZERO, srcAlpha: gl.ONE, dstAlpha: gl.ZERO, mask: 15 }));
  const face = () => ({ func: gl.ALWAYS, ref: 0, read: 0xffffffff, fail: gl.KEEP, zfail: gl.KEEP, pass: gl.KEEP, write: 0xffffffff });
  const bare = vertexArray();
  const s = { program: null, vao: null, drawFramebuffer: null, readFramebuffer: null, unit: 0, buffers: new Map(), points: [],
    textures: new Map(), samplers: new Map(), caps: new Set(), viewport: [0, 0, 300, 150], scissor: [0, 0, 300, 150], depthRange: [0, 1],
    depthFunc: gl.LESS, depthMask: true, cullFace: gl.BACK, frontFace: gl.CCW, offset: [0, 0], blendColor: [0, 0, 0, 0],
    targets: targets(), stencil: [face(), face()] };
  const draws = [], clears = [], waits = [];
  // What readPixels finds: the i-th value of the region, in the type asked for.
  const source = { value: (i) => i };
  const array = () => s.vao ?? bare;
  const bound = (target) => (target === gl.ELEMENT_ARRAY_BUFFER ? array().element : s.buffers.get(target) ?? null);

  method('useProgram', (p) => { s.program = p; });
  method('bindVertexArray', (v) => { if (v) v.state ??= vertexArray(); s.vaoObject = v; s.vao = v?.state ?? null; });
  method('bindFramebuffer', (target, f) => {
    if (target !== gl.READ_FRAMEBUFFER) s.drawFramebuffer = f;
    if (target !== gl.DRAW_FRAMEBUFFER) s.readFramebuffer = f;
  });
  const fb = (target) => {
    const f = target === gl.READ_FRAMEBUFFER ? s.readFramebuffer : s.drawFramebuffer;
    f.attached ??= new Map();
    return f;
  };
  method('framebufferTexture2D', (target, point, face2d, texture, level) => (texture ? fb(target).attached.set(point, { texture, face: face2d, level }) : fb(target).attached.delete(point)));
  method('framebufferTextureLayer', (target, point, texture, level, layer) => fb(target).attached.set(point, { texture, level, layer }));
  method('framebufferRenderbuffer', (target, point, kind, renderbuffer) => fb(target).attached.set(point, { renderbuffer }));
  method('drawBuffers', (list) => { if (s.drawFramebuffer) s.drawFramebuffer.drawBuffers = [...list]; });
  method('readBuffer', (point) => { if (s.readFramebuffer) s.readFramebuffer.readBuffer = point; });
  method('blitFramebuffer', () => {});
  method('invalidateFramebuffer', () => {});
  for (const name of ['clearBufferfv', 'clearBufferuiv', 'clearBufferiv']) {
    method(name, (buffer, i, values) => clears.push({ name, buffer, i, values: [...values], framebuffer: s.drawFramebuffer,
      scissor: s.caps.has(gl.SCISSOR_TEST), mask: s.targets[i].mask, depthMask: s.depthMask, stencilMask: s.stencil.map((f) => f.write) }));
  }

  method('bindBuffer', (target, b) => {
    if (target === gl.ELEMENT_ARRAY_BUFFER) array().element = b;
    else s.buffers.set(target, b);
  });
  method('bindBufferRange', (target, i, buffer, offset, size) => {
    while (s.points.length <= i) s.points.push({ buffer: null, offset: 0, size: 0 });
    s.points[i] = { buffer, offset, size };
    s.buffers.set(target, buffer);
  });
  method('bufferData', (target, data, usage, from, length) => {
    const buffer = bound(target);
    if (!buffer) return;
    if (typeof data === 'number') { buffer.bytes = new Uint8Array(data); return; }
    buffer.data = data.slice(from ?? 0, length === undefined ? undefined : from + length);
    buffer.bytes = new Uint8Array(buffer.data.buffer, buffer.data.byteOffset, buffer.data.byteLength).slice();
  });
  method('bufferSubData', (target, offset, data, from = 0, length = 0) => {
    const unit = data.BYTES_PER_ELEMENT ?? 1;
    bound(target)?.bytes.set(new Uint8Array(data.buffer, data.byteOffset + from * unit, length ? length * unit : data.byteLength - from * unit), offset);
  });
  method('copyBufferSubData', (from, to, fromOffset, toOffset, size) => bound(to).bytes.set(bound(from).bytes.subarray(fromOffset, fromOffset + size), toOffset));
  method('getBufferSubData', (target, offset, out) => out.set(bound(target).bytes.subarray(offset, offset + out.byteLength)));
  method('readPixels', (x, y, width, height, format, type, at) => {
    const Type = type === gl.FLOAT ? Float32Array : type === gl.UNSIGNED_BYTE ? Uint8Array : Uint32Array;
    const count = width * height * (type === gl.UNSIGNED_INT_2_10_10_10_REV ? 1 : 4);
    const to = new Type(bound(gl.PIXEL_PACK_BUFFER).bytes.buffer, at, count);
    for (let i = 0; i < count; i++) to[i] = source.value(i);
  });
  method('flush', () => {});
  method('fenceSync', () => track({ kind: 'Sync' }));
  method('deleteSync', (sync) => untrack(sync));
  method('clientWaitSync', () => waits.shift() ?? gl.CONDITION_SATISFIED);

  method('activeTexture', (unit) => { s.unit = unit - gl.TEXTURE0; });
  method('bindTexture', (target, t) => s.textures.set(`${s.unit},${target}`, t));
  method('bindSampler', (unit, sampler) => s.samplers.set(unit, sampler));
  method('texParameteri', (target, name, value) => {
    const texture = s.textures.get(`${s.unit},${target}`);
    (texture.parameters ??= new Map()).set(name, value);
  });

  // As Chrome: a global switch of BLEND that says what the last global one said is dropped, whatever the targets were set to
  // in between.
  let blendAll = false;
  const blendSwitch = (on) => {
    if (blendAll === on) return;
    blendAll = on;
    s.targets.forEach((t) => { t.on = on; });
  };
  method('enable', (cap) => (cap === gl.BLEND ? blendSwitch(true) : s.caps.add(cap)));
  method('disable', (cap) => (cap === gl.BLEND ? blendSwitch(false) : s.caps.delete(cap)));
  method('viewport', (...v) => { s.viewport = v; });
  method('scissor', (...v) => { s.scissor = v; });
  method('depthRange', (near, far) => { s.depthRange = [near, far]; });
  method('depthFunc', (f) => { s.depthFunc = f; });
  method('depthMask', (on) => { s.depthMask = on; });
  method('cullFace', (mode) => { s.cullFace = mode; });
  method('frontFace', (mode) => { s.frontFace = mode; });
  method('polygonOffset', (factor, units) => { s.offset = [factor, units]; });
  method('blendColor', (...v) => { s.blendColor = v; });
  method('blendEquationSeparate', (colorOp, alphaOp) => s.targets.forEach((t) => Object.assign(t, { colorOp, alphaOp })));
  method('blendFuncSeparate', (srcColor, dstColor, srcAlpha, dstAlpha) => s.targets.forEach((t) => Object.assign(t, { srcColor, dstColor, srcAlpha, dstAlpha })));
  const bits = (r, g, b, a) => (r ? 1 : 0) | (g ? 2 : 0) | (b ? 4 : 0) | (a ? 8 : 0);
  method('colorMask', (...rgba) => s.targets.forEach((t) => { t.mask = bits(...rgba); }));
  const which = (f) => (f === gl.FRONT ? 0 : 1);
  method('stencilFuncSeparate', (f, func, ref, read) => Object.assign(s.stencil[which(f)], { func, ref, read }));
  method('stencilOpSeparate', (f, fail, zfail, pass) => Object.assign(s.stencil[which(f)], { fail, zfail, pass }));
  method('stencilMaskSeparate', (f, write) => { s.stencil[which(f)].write = write; });
  extensions.OES_draw_buffers_indexed = {
    enableiOES: (cap, i) => { s.targets[i].on = true; },
    disableiOES: (cap, i) => { s.targets[i].on = false; },
    blendEquationSeparateiOES: (i, colorOp, alphaOp) => Object.assign(s.targets[i], { colorOp, alphaOp }),
    blendFuncSeparateiOES: (i, srcColor, dstColor, srcAlpha, dstAlpha) => Object.assign(s.targets[i], { srcColor, dstColor, srcAlpha, dstAlpha }),
    colorMaskiOES: (i, ...rgba) => { s.targets[i].mask = bits(...rgba); },
  };

  const attribute = (i) => (array().attributes[i] ??= { enabled: false, divisor: 0 });
  method('enableVertexAttribArray', (i) => { attribute(i).enabled = true; });
  method('vertexAttribDivisor', (i, divisor) => { attribute(i).divisor = divisor; });
  method('vertexAttribPointer', (i, size, type, normalized, stride, offset) =>
    Object.assign(attribute(i), { size, type, normalized, stride, offset, integer: false, buffer: s.buffers.get(gl.ARRAY_BUFFER) }));
  method('vertexAttribIPointer', (i, size, type, stride, offset) =>
    Object.assign(attribute(i), { size, type, normalized: false, stride, offset, integer: true, buffer: s.buffers.get(gl.ARRAY_BUFFER) }));
  method('uniform1ui', (location, value) => { location.value = value; });

  const drawn = (name) => (...args) => draws.push(structuredClone({ name, args, program: s.program?.id, vertexArray: s.vaoObject?.id,
    framebuffer: s.drawFramebuffer?.id ?? null,
    attributes: array().attributes.map((a) => a && { ...a, buffer: a.buffer?.id }), element: array().element?.id ?? null,
    points: s.points.map((p) => ({ buffer: p.buffer?.id, offset: p.offset, size: p.size })),
    textures: [...s.textures].filter(([, t]) => t).map(([at, t]) => [at, t.id]), samplers: [...s.samplers].filter(([, t]) => t).map(([u, t]) => [u, t.id]),
    caps: [...s.caps], viewport: s.viewport, scissor: s.scissor, depthRange: s.depthRange, depthFunc: s.depthFunc, depthMask: s.depthMask,
    cullFace: s.cullFace, frontFace: s.frontFace, offset: s.offset, blendColor: s.blendColor, targets: s.targets, stencil: s.stencil }));
  for (const name of ['drawArrays', 'drawArraysInstanced', 'drawElementsInstanced']) method(name, drawn(name));

  const answers = new Map([
    ['CURRENT_PROGRAM', () => s.program], ['VERTEX_ARRAY_BINDING', () => s.vaoObject ?? null], ['DRAW_FRAMEBUFFER_BINDING', () => s.drawFramebuffer],
    ['READ_FRAMEBUFFER_BINDING', () => s.readFramebuffer], ['ARRAY_BUFFER_BINDING', () => bound(gl.ARRAY_BUFFER)], ['UNIFORM_BUFFER_BINDING', () => bound(gl.UNIFORM_BUFFER)],
    ['PIXEL_PACK_BUFFER_BINDING', () => bound(gl.PIXEL_PACK_BUFFER)], ['PIXEL_UNPACK_BUFFER_BINDING', () => bound(gl.PIXEL_UNPACK_BUFFER)],
    ['COPY_READ_BUFFER_BINDING', () => bound(gl.COPY_READ_BUFFER)], ['COPY_WRITE_BUFFER_BINDING', () => bound(gl.COPY_WRITE_BUFFER)],
    ['ACTIVE_TEXTURE', () => gl.TEXTURE0 + s.unit], ['TEXTURE_BINDING_2D', () => s.textures.get(`${s.unit},${gl.TEXTURE_2D}`) ?? null],
    ['TEXTURE_BINDING_2D_ARRAY', () => s.textures.get(`${s.unit},${gl.TEXTURE_2D_ARRAY}`) ?? null],
    ['TEXTURE_BINDING_CUBE_MAP', () => s.textures.get(`${s.unit},${gl.TEXTURE_CUBE_MAP}`) ?? null],
    ['TEXTURE_BINDING_3D', () => s.textures.get(`${s.unit},${gl.TEXTURE_3D}`) ?? null], ['SAMPLER_BINDING', () => s.samplers.get(s.unit) ?? null],
    ['VIEWPORT', () => s.viewport], ['SCISSOR_BOX', () => s.scissor], ['DEPTH_RANGE', () => s.depthRange], ['BLEND_COLOR', () => s.blendColor],
    ['DEPTH_FUNC', () => s.depthFunc], ['DEPTH_WRITEMASK', () => s.depthMask], ['CULL_FACE_MODE', () => s.cullFace], ['FRONT_FACE', () => s.frontFace],
    ['POLYGON_OFFSET_FACTOR', () => s.offset[0]], ['POLYGON_OFFSET_UNITS', () => s.offset[1]],
    ['COLOR_WRITEMASK', () => [1, 2, 4, 8].map((bit) => !!(s.targets[0].mask & bit))],
    ['BLEND_EQUATION_RGB', () => s.targets[0].colorOp], ['BLEND_EQUATION_ALPHA', () => s.targets[0].alphaOp],
    ['BLEND_SRC_RGB', () => s.targets[0].srcColor], ['BLEND_DST_RGB', () => s.targets[0].dstColor],
    ['BLEND_SRC_ALPHA', () => s.targets[0].srcAlpha], ['BLEND_DST_ALPHA', () => s.targets[0].dstAlpha],
    ...[['', 0], ['_BACK', 1]].flatMap(([side, i]) => [['FUNC', 'func'], ['REF', 'ref'], ['VALUE_MASK', 'read'], ['FAIL', 'fail'],
      ['PASS_DEPTH_FAIL', 'zfail'], ['PASS_DEPTH_PASS', 'pass'], ['WRITEMASK', 'write']].map(([name, key]) => [`STENCIL${side}_${name}`, () => s.stencil[i][key]])),
  ].map(([name, read]) => [gl[name], read]));

  // A framebuffer of the caller's is complete once something is attached. Its stencil bits are its stencil attachment's, the
  // reference is answered clamped to them, and an incomplete one answers that with an error, as Firefox does.
  const complete = () => !s.drawFramebuffer || (s.drawFramebuffer.attached?.size ?? 0) > 0;
  const stencilBits = () => (s.drawFramebuffer?.attached?.has(gl.STENCIL_ATTACHMENT) || s.drawFramebuffer?.attached?.has(gl.DEPTH_STENCIL_ATTACHMENT) ? 8 : 0);
  gl.checkFramebufferStatus = () => (complete() ? gl.FRAMEBUFFER_COMPLETE : gl.FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT);
  answers.set(gl.STENCIL_BITS, stencilBits);
  for (const [name, i] of [['STENCIL_REF', 0], ['STENCIL_BACK_REF', 1]]) {
    answers.set(gl[name], () => {
      if (!complete()) { error(gl.INVALID_FRAMEBUFFER_OPERATION); return null; }
      return Math.min(s.stencil[i].ref, (1 << stencilBits()) - 1);
    });
  }
  const initial = structuredClone(s);
  return {
    // A context that comes back starts from GL's defaults.
    reset() {
      Object.assign(s, structuredClone(initial), { vaoObject: null });
      bare.attributes.length = 0;
      bare.element = null;
      blendAll = false;
    },
    state: s, draws, clears, waits, source,
    answer: (value) => answers.get(value),
    isEnabled: (cap) => (cap === gl.BLEND ? s.targets[0].on : s.caps.has(cap)),
    // Of a uniform binding point, or of a target's blending: whether it is on has no such query, as on the real drivers.
    indexed(name, i) {
      const point = { [gl.UNIFORM_BUFFER_BINDING]: 'buffer', [gl.UNIFORM_BUFFER_START]: 'offset', [gl.UNIFORM_BUFFER_SIZE]: 'size' }[name];
      if (point) return (s.points[i] ?? { buffer: null, offset: 0, size: 0 })[point];
      const target = s.targets[i];
      if (name === gl.COLOR_WRITEMASK) return [1, 2, 4, 8].map((bit) => !!(target.mask & bit));
      const field = { [gl.BLEND_EQUATION_RGB]: 'colorOp', [gl.BLEND_EQUATION_ALPHA]: 'alphaOp', [gl.BLEND_SRC_RGB]: 'srcColor',
        [gl.BLEND_DST_RGB]: 'dstColor', [gl.BLEND_SRC_ALPHA]: 'srcAlpha', [gl.BLEND_DST_ALPHA]: 'dstAlpha' }[name];
      if (field) return target[field];
      error(gl.INVALID_ENUM);
      return null;
    },
    // A deleted object is unbound, except a program, which stays in use.
    forget(object) {
      if (s.vaoObject === object) { s.vaoObject = null; s.vao = null; }
      if (s.drawFramebuffer === object) s.drawFramebuffer = null;
      if (s.readFramebuffer === object) s.readFramebuffer = null;
      for (const [k, v] of s.buffers) if (v === object) s.buffers.set(k, null);
      // As Firefox does: a buffer that was at a numbered point takes the general binding with it, whatever that held.
      if (s.points.some((p) => p.buffer === object)) s.buffers.set(gl.UNIFORM_BUFFER, null);
      for (const p of s.points) if (p.buffer === object) Object.assign(p, { buffer: null, offset: 0, size: 0 });
      for (const [k, v] of s.textures) if (v === object) s.textures.set(k, null);
      for (const [k, v] of s.samplers) if (v === object) s.samplers.set(k, null);
      if (array().element === object) array().element = null;
    },
  };
}
