// Every GL state the backend sets, shadowed, so that a call that would change nothing is not made (plan.md section 7.3).
// Nothing else in webgl2/ binds or enables: a second way in would leave this cache lying. It starts at GL's own defaults;
// verify() compares it with what the driver says, which validating does after every submit.
const UNITS = 32, TARGETS = 4;
const UNKNOWN = -1;

export function createState(gl, ext) {
  const indexed = ext.get('OES_draw_buffers_indexed') ?? null;
  const textureTargets = [gl.TEXTURE_2D, gl.TEXTURE_2D_ARRAY, gl.TEXTURE_CUBE_MAP, gl.TEXTURE_3D];
  const textureQueries = [gl.TEXTURE_BINDING_2D, gl.TEXTURE_BINDING_2D_ARRAY, gl.TEXTURE_BINDING_CUBE_MAP, gl.TEXTURE_BINDING_3D];
  const bufferQueries = new Map([[gl.ARRAY_BUFFER, gl.ARRAY_BUFFER_BINDING], [gl.UNIFORM_BUFFER, gl.UNIFORM_BUFFER_BINDING],
    [gl.PIXEL_PACK_BUFFER, gl.PIXEL_PACK_BUFFER_BINDING], [gl.PIXEL_UNPACK_BUFFER, gl.PIXEL_UNPACK_BUFFER_BINDING],
    [gl.COPY_READ_BUFFER, gl.COPY_READ_BUFFER_BINDING], [gl.COPY_WRITE_BUFFER, gl.COPY_WRITE_BUFFER_BINDING]]);
  const caps = [gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.SCISSOR_TEST, gl.POLYGON_OFFSET_FILL, gl.SAMPLE_ALPHA_TO_COVERAGE];

  let program = null, vao = null, drawFramebuffer = null, readFramebuffer = null, unit = 0;
  const buffers = new Map([...bufferQueries.keys()].map((target) => [target, null]));
  const points = [];
  const textures = new Array(UNITS * textureTargets.length).fill(null);
  const samplers = new Array(UNITS).fill(null);
  const enabled = new Map(caps.map((cap) => [cap, false]));
  // Compared as integers, so that looking whether anything changed makes no number on the heap: V8 boxes a float it loads to
  // compare until the function is fully optimised. So whole texels are integers, and what may be a fraction is kept as its
  // 32 bits and handed over as the floats, the same bytes seen as integers, and a place in both.
  const viewport = new Int32Array(4).fill(UNKNOWN), scissor = new Int32Array(4).fill(UNKNOWN);
  const depthRange = new Int32Array(Float32Array.of(0, 1).buffer), blendColor = new Int32Array(4);
  const polygonOffset = new Float64Array(2);
  let depthFunc = gl.LESS, depthMask = true, cullFace = gl.BACK, frontFace = gl.CCW;
  const blends = Array.from({ length: TARGETS }, () => ({ on: false, colorOp: gl.FUNC_ADD, alphaOp: gl.FUNC_ADD,
    srcColor: gl.ONE, dstColor: gl.ZERO, srcAlpha: gl.ONE, dstAlpha: gl.ZERO, mask: 15 }));
  const stencil = [gl.FRONT, gl.BACK].map((face) => ({ face, func: gl.ALWAYS, ref: 0, read: 0xff, fail: gl.KEEP, zfail: gl.KEEP, pass: gl.KEEP, write: 0xff }));

  function activate(n) {
    if (unit === n) return;
    unit = n;
    gl.activeTexture(gl.TEXTURE0 + n);
  }
  function point(n) {
    while (points.length <= n) points.push({ buffer: null, offset: 0, size: 0 });
    return points[n];
  }
  const same = (kept, a, b, c, d) => kept[0] === a && kept[1] === b && kept[2] === c && kept[3] === d;
  const keep = (kept, a, b, c, d) => { kept[0] = a; kept[1] = b; kept[2] = c; kept[3] = d; };
  // With indexed blending there is, it is switched one target at a time only: Chrome drops a global enable or disable of
  // BLEND that says what the last global one said, whatever the targets were set to in between.
  const toggle = (i, on) => {
    if (indexed) {
      for (let t = i < 0 ? 0 : i; t < (i < 0 ? TARGETS : i + 1); t++) {
        if (on) indexed.enableiOES(gl.BLEND, t); else indexed.disableiOES(gl.BLEND, t);
      }
    } else if (on) gl.enable(gl.BLEND);
    else gl.disable(gl.BLEND);
  };
  const setMask = (mask, i) => {
    const r = (mask & 1) !== 0, g = (mask & 2) !== 0, b = (mask & 4) !== 0, a = (mask & 8) !== 0;
    if (i < 0) gl.colorMask(r, g, b, a);
    else indexed.colorMaskiOES(i, r, g, b, a);
  };

  return {
    activate,
    program(p) { if (program !== p) gl.useProgram(program = p); },
    vertexArray(v) { if (vao !== v) gl.bindVertexArray(vao = v); },
    drawFramebuffer(f) { if (drawFramebuffer !== f) gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFramebuffer = f); },
    readFramebuffer(f) { if (readFramebuffer !== f) gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer = f); },
    // ELEMENT_ARRAY_BUFFER belongs to the vertex array, so it is not remembered: it is bound each time it is asked for.
    buffer(target, b) {
      if (target === gl.ELEMENT_ARRAY_BUFFER) return gl.bindBuffer(target, b);
      if (buffers.get(target) === b) return;
      buffers.set(target, b);
      gl.bindBuffer(target, b);
    },
    uniformRange(n, buffer, offset, size) {
      const p = point(n);
      if (p.buffer === buffer && p.offset === offset && p.size === size) return;
      p.buffer = buffer; p.offset = offset; p.size = size;
      // This binds the generic target too.
      buffers.set(gl.UNIFORM_BUFFER, buffer);
      gl.bindBufferRange(gl.UNIFORM_BUFFER, n, buffer, offset, size);
    },
    texture(n, target, texture) {
      const at = n * TARGETS + textureTargets.indexOf(target);
      if (textures[at] === texture) return;
      activate(n);
      gl.bindTexture(target, textures[at] = texture);
    },
    sampler(n, s) { if (samplers[n] !== s) gl.bindSampler(n, samplers[n] = s); },
    enable(cap, on) {
      if (enabled.get(cap) === on) return;
      enabled.set(cap, on);
      if (on) gl.enable(cap); else gl.disable(cap);
    },
    viewport(x, y, w, h) { if (!same(viewport, x, y, w, h)) { keep(viewport, x, y, w, h); gl.viewport(x, y, w, h); } },
    scissor(x, y, w, h) { if (!same(scissor, x, y, w, h)) { keep(scissor, x, y, w, h); gl.scissor(x, y, w, h); } },
    // [near, far] from place at on.
    depthRange(bits, floats, at) {
      if (depthRange[0] === bits[at] && depthRange[1] === bits[at + 1]) return;
      depthRange[0] = bits[at]; depthRange[1] = bits[at + 1];
      gl.depthRange(floats[at], floats[at + 1]);
    },
    depthFunc(f) { if (depthFunc !== f) gl.depthFunc(depthFunc = f); },
    depthMask(on) { if (depthMask !== on) gl.depthMask(depthMask = on); },
    cullFace(mode) { if (cullFace !== mode) gl.cullFace(cullFace = mode); },
    frontFace(mode) { if (frontFace !== mode) gl.frontFace(frontFace = mode); },
    // of: a pipeline, its slope and bias.
    polygonOffset(of) {
      if (polygonOffset[0] === of.slope && polygonOffset[1] === of.bias) return;
      polygonOffset[0] = of.slope; polygonOffset[1] = of.bias;
      gl.polygonOffset(of.slope, of.bias);
    },
    blendColor(bits, floats, at) {
      if (blendColor[0] === bits[at] && blendColor[1] === bits[at + 1] && blendColor[2] === bits[at + 2] && blendColor[3] === bits[at + 3]) return;
      for (let i = 0; i < 4; i++) blendColor[i] = bits[at + i];
      gl.blendColor(floats[at], floats[at + 1], floats[at + 2], floats[at + 3]);
    },
    // Blend state and write mask of one target (i), or of all of them (i < 0).
    blend(i, on, colorOp, alphaOp, srcColor, dstColor, srcAlpha, dstAlpha) {
      const from = i < 0 ? 0 : i, to = i < 0 ? TARGETS : i + 1;
      let toggled = false, ops = false, factors = false;
      for (let t = from; t < to; t++) {
        const b = blends[t];
        if (b.on !== on) { b.on = on; toggled = true; }
        if (!on) continue;
        if (b.colorOp !== colorOp || b.alphaOp !== alphaOp) { b.colorOp = colorOp; b.alphaOp = alphaOp; ops = true; }
        if (b.srcColor !== srcColor || b.dstColor !== dstColor || b.srcAlpha !== srcAlpha || b.dstAlpha !== dstAlpha) {
          b.srcColor = srcColor; b.dstColor = dstColor; b.srcAlpha = srcAlpha; b.dstAlpha = dstAlpha; factors = true;
        }
      }
      if (toggled) toggle(i, on);
      if (i < 0) {
        if (ops) gl.blendEquationSeparate(colorOp, alphaOp);
        if (factors) gl.blendFuncSeparate(srcColor, dstColor, srcAlpha, dstAlpha);
      } else {
        if (ops) indexed.blendEquationSeparateiOES(i, colorOp, alphaOp);
        if (factors) indexed.blendFuncSeparateiOES(i, srcColor, dstColor, srcAlpha, dstAlpha);
      }
    },
    colorMask(i, mask) {
      let changed = false;
      for (let t = i < 0 ? 0 : i; t < (i < 0 ? TARGETS : i + 1); t++) if (blends[t].mask !== mask) { blends[t].mask = mask; changed = true; }
      if (changed) setMask(mask, i);
    },
    // face: 0 front, 1 back.
    stencilFunc(face, func, ref, read) {
      const s = stencil[face];
      if (s.func === func && s.ref === ref && s.read === read) return;
      s.func = func; s.ref = ref; s.read = read;
      gl.stencilFuncSeparate(s.face, func, ref, read);
    },
    stencilOp(face, fail, zfail, pass) {
      const s = stencil[face];
      if (s.fail === fail && s.zfail === zfail && s.pass === pass) return;
      s.fail = fail; s.zfail = zfail; s.pass = pass;
      gl.stencilOpSeparate(s.face, fail, zfail, pass);
    },
    stencilMask(face, write) {
      const s = stencil[face];
      if (s.write === write) return;
      gl.stencilMaskSeparate(s.face, s.write = write);
    },

    // Before an object is deleted. GL itself unbinds a deleted object everywhere but a program in use. A texture is unbound
    // by hand all the same: Chrome's own record of the units loses track of 3d and array textures on the higher ones, and
    // goes on answering with the deleted one.
    forget(object) {
      if (!object) return;
      if (program === object) gl.useProgram(program = null);
      if (vao === object) vao = null;
      if (drawFramebuffer === object) drawFramebuffer = null;
      if (readFramebuffer === object) readFramebuffer = null;
      for (const [target, b] of buffers) if (b === object) buffers.set(target, null);
      // A buffer at a numbered point: Firefox empties the general uniform binding with it, whatever that holds, and the
      // others keep it. Emptied by hand, so that it is one thing everywhere.
      let pointed = false;
      for (const p of points) if (p.buffer === object) { p.buffer = null; p.offset = 0; p.size = 0; pointed = true; }
      if (pointed) { gl.bindBuffer(gl.UNIFORM_BUFFER, null); buffers.set(gl.UNIFORM_BUFFER, null); }
      for (let i = 0; i < textures.length; i++) {
        if (textures[i] !== object) continue;
        activate(Math.floor(i / TARGETS));
        gl.bindTexture(textureTargets[i % TARGETS], textures[i] = null);
      }
      for (let i = 0; i < UNITS; i++) if (samplers[i] === object) samplers[i] = null;
    },

    // -> what the driver says differs from what is remembered here.
    verify() {
      const wrong = [];
      if (gl.isContextLost()) return wrong;
      const is = (name, got, want) => { if (got !== want) wrong.push(`${name} is not as remembered`); };
      const all = (name, got, want) => { if (want[0] !== UNKNOWN && want.some((v, i) => Math.abs(got[i] - v) > 1e-6)) wrong.push(`${name} is ${[...got]}, remembered ${want}`); };
      is('the program', gl.getParameter(gl.CURRENT_PROGRAM), program);
      is('the vertex array', gl.getParameter(gl.VERTEX_ARRAY_BINDING), vao);
      is('the draw framebuffer', gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), drawFramebuffer);
      is('the read framebuffer', gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), readFramebuffer);
      for (const [target, b] of buffers) is(`buffer target ${target}`, gl.getParameter(bufferQueries.get(target)), b);
      points.forEach((p, i) => {
        is(`uniform point ${i}`, gl.getIndexedParameter(gl.UNIFORM_BUFFER_BINDING, i), p.buffer);
        if (p.buffer) {
          is(`the offset of uniform point ${i}`, gl.getIndexedParameter(gl.UNIFORM_BUFFER_START, i), p.offset);
          is(`the size of uniform point ${i}`, gl.getIndexedParameter(gl.UNIFORM_BUFFER_SIZE, i), p.size);
        }
      });
      is('the active unit', gl.getParameter(gl.ACTIVE_TEXTURE), gl.TEXTURE0 + unit);
      const active = unit;
      for (let n = 0; n < UNITS; n++) {
        activate(n);
        textureQueries.forEach((query, t) => is(`texture ${t} of unit ${n}`, gl.getParameter(query), textures[n * TARGETS + t]));
        is(`the sampler of unit ${n}`, gl.getParameter(gl.SAMPLER_BINDING), samplers[n]);
      }
      activate(active);
      for (const [cap, on] of enabled) is(`capability ${cap}`, gl.isEnabled(cap), on);
      all('the viewport', gl.getParameter(gl.VIEWPORT), viewport);
      all('the scissor', gl.getParameter(gl.SCISSOR_BOX), scissor);
      all('the depth range', gl.getParameter(gl.DEPTH_RANGE), new Float32Array(depthRange.buffer));
      all('the blend colour', gl.getParameter(gl.BLEND_COLOR), new Float32Array(blendColor.buffer));
      is('the depth function', gl.getParameter(gl.DEPTH_FUNC), depthFunc);
      is('the depth mask', gl.getParameter(gl.DEPTH_WRITEMASK), depthMask);
      is('the culled face', gl.getParameter(gl.CULL_FACE_MODE), cullFace);
      is('the front face', gl.getParameter(gl.FRONT_FACE), frontFace);
      is('the offset factor', gl.getParameter(gl.POLYGON_OFFSET_FACTOR), polygonOffset[0]);
      is('the offset units', gl.getParameter(gl.POLYGON_OFFSET_UNITS), polygonOffset[1]);
      // The plain queries answer for target 0. With indexed blending the others are asked too, for all but whether blending
      // is on: there is no query for that (both drivers here refuse BLEND as an indexed one).
      is('blending', gl.isEnabled(gl.BLEND), blends[0].on);
      for (let t = 0; t < (indexed ? TARGETS : 1); t++) {
        const b = blends[t], at = t ? ` of target ${t}` : '', ask = (query) => (t ? gl.getIndexedParameter(query, t) : gl.getParameter(query));
        const mask = ask(gl.COLOR_WRITEMASK);
        is(`the colour mask${at}`, (mask[0] ? 1 : 0) | (mask[1] ? 2 : 0) | (mask[2] ? 4 : 0) | (mask[3] ? 8 : 0), b.mask);
        for (const [name, query, want] of [['the colour equation', gl.BLEND_EQUATION_RGB, b.colorOp], ['the alpha equation', gl.BLEND_EQUATION_ALPHA, b.alphaOp],
          ['the source colour factor', gl.BLEND_SRC_RGB, b.srcColor], ['the destination colour factor', gl.BLEND_DST_RGB, b.dstColor],
          ['the source alpha factor', gl.BLEND_SRC_ALPHA, b.srcAlpha], ['the destination alpha factor', gl.BLEND_DST_ALPHA, b.dstAlpha]]) is(name + at, ask(query), want);
      }
      // Masks are compared in the eight bits there are. The reference is answered for the framebuffer bound, clamped to its
      // stencil bits, and Firefox answers an incomplete one with an error: it is asked only where there is a stencil.
      const stencilled = gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE && gl.getParameter(gl.STENCIL_BITS) > 0;
      stencil.forEach((s, i) => {
        const q = i ? [gl.STENCIL_BACK_FUNC, gl.STENCIL_BACK_REF, gl.STENCIL_BACK_VALUE_MASK, gl.STENCIL_BACK_FAIL, gl.STENCIL_BACK_PASS_DEPTH_FAIL, gl.STENCIL_BACK_PASS_DEPTH_PASS, gl.STENCIL_BACK_WRITEMASK]
          : [gl.STENCIL_FUNC, gl.STENCIL_REF, gl.STENCIL_VALUE_MASK, gl.STENCIL_FAIL, gl.STENCIL_PASS_DEPTH_FAIL, gl.STENCIL_PASS_DEPTH_PASS, gl.STENCIL_WRITEMASK];
        const got = q.map((name, k) => (k === 1 && !stencilled ? s.ref : gl.getParameter(name)));
        const want = [s.func, s.ref, s.read & 0xff, s.fail, s.zfail, s.pass, s.write & 0xff];
        got[2] &= 0xff;
        got[6] &= 0xff;
        if (got.some((v, k) => v !== want[k])) wrong.push(`stencil of face ${i} is ${got}, remembered ${want}`);
      });
      return wrong;
    },
  };
}
