// Runs a recorded command buffer (plan.md sections 7.2 to 7.5). Everything a draw needs is applied at the draw, through the
// state cache, which drops what is already so.
import { LIMITS } from '../types.js';
import { formatInfo, mipSize } from '../formats.js';
import { OP, CLEAR, DISCARD, STENCIL_CLEAR, STENCIL_DISCARD } from './stream.js';

// deps: { gl, state, targets, vertex, copies, fallback (the sampler of a pair without one), check(label), frame: { fresh } }
export function createReplay({ gl, state, targets, vertex, copies, fallback, check, frame }) {
  // The two sides of the copy being run, kept so that replaying one makes nothing.
  const newSide = () => ({ record: null, mipLevel: 0, x: 0, y: 0, z: 0, offset: 0, bytesPerRow: 0, rowsPerImage: 0, width: 0, height: 0, depth: 0 });
  const from = newSide(), to = newSide();

  function box(s, side, at) {
    const words = s.words;
    side.record = s.refs[s.at++];
    side.mipLevel = words[at]; side.x = words[at + 1]; side.y = words[at + 2]; side.z = words[at + 3];
    return at + 4;
  }
  function rows(s, side, at) {
    const words = s.words;
    side.record = s.refs[s.at++];
    side.offset = words[at]; side.bytesPerRow = words[at + 1]; side.rowsPerImage = words[at + 2];
    return at + 3;
  }
  function extent(words, side, at) {
    side.width = words[at]; side.height = words[at + 1]; side.depth = words[at + 2];
    return at + 3;
  }
  const groups = new Array(LIMITS.bindGroups).fill(null);
  const offsets = new Uint32Array(LIMITS.bindGroups * LIMITS.dynamicOffsetsPerLayout);
  const buffers = new Array(LIMITS.vertexBuffers).fill(null), bufferOffsets = new Array(LIMITS.vertexBuffers).fill(0);
  const colors = new Array(LIMITS.colorTargets).fill(null), resolves = new Array(LIMITS.colorTargets).fill(null);
  const colorFlags = new Array(LIMITS.colorTargets).fill(0), slices = new Array(LIMITS.colorTargets).fill(0);
  const nothing = new Float32Array(4), whole01 = Float32Array.of(0, 1);
  const nothingBits = new Int32Array(nothing.buffer), whole01Bits = new Int32Array(whole01.buffer);
  const clearFloats = new Float32Array(4), clearUints = new Uint32Array(4), clearDepth = new Float32Array(1), clearStencil = new Int32Array(1);
  // What a pass discards, one kept list for each length: a list that is emptied and filled again allocates.
  const invalids = Array.from({ length: LIMITS.colorTargets + 2 }, (_, n) => new Array(n).fill(0));
  const invalid = new Array(LIMITS.colorTargets + 1).fill(0);
  // A resolve target is a 2d view: it has no slice.
  const one = [null], whole = [0];
  let pipeline = null, applied = null, index = null, indexOffset = 0, indexWidth = 2, reference = 0;
  let count = 0, depth = null, depthFlags = 0, depthPoint = 0, label = '', drewSurface = false;

  function fullMasks() {
    state.colorMask(-1, 15);
    state.depthMask(true);
    state.stencilMask(0, 0xff);
    state.stencilMask(1, 0xff);
  }

  function beginPass(s, at) {
    const words = s.words;
    label = s.refs[s.at++];
    count = words[at++];
    let width = 0, height = 0;
    const clears = at;
    for (let i = 0; i < count; i++) {
      const view = s.refs[s.at++];
      colors[i] = view;
      resolves[i] = s.refs[s.at++];
      colorFlags[i] = words[at];
      slices[i] = words[at + 1];
      at += 6;
      width = mipSize(view.texture.width, view.baseMipLevel);
      height = mipSize(view.texture.height, view.baseMipLevel);
      if (view.surface) drewSurface = true;
      if (resolves[i]?.surface) drewSurface = true;
    }
    depth = s.refs[s.at++];
    depthFlags = 0;
    let stencilValue = 0, hasStencil = false;
    if (depth) {
      depthFlags = words[at++];
      clearDepth[0] = s.floats[at++];
      stencilValue = words[at++];
      hasStencil = formatInfo(depth.texture.format).stencil;
      depthPoint = hasStencil ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT;
      width = mipSize(depth.texture.width, depth.baseMipLevel);
      height = mipSize(depth.texture.height, depth.baseMipLevel);
    }
    targets.get(colors, count, depth, depthPoint, slices);

    // What WebGPU resets at every pass, and what a GL clear obeys and WebGPU's does not. The scissor is off already: it is
    // on only inside a pass that asked for it.
    state.viewport(0, 0, width, height);
    state.depthRange(whole01Bits, whole01, 0);
    state.blendColor(nothingBits, nothing, 0);
    fullMasks();
    for (let i = 0; i < count; i++) {
      if (!(colorFlags[i] & CLEAR)) {
        // Loaded for the first time this frame: empty, as a new canvas texture is on WebGPU.
        if (frame.fresh && colors[i].surface) gl.clearBufferfv(gl.COLOR, i, nothing);
        continue;
      }
      const from = clears + i * 6 + 2;
      if (!colors[i].surface && formatInfo(colors[i].texture.format).sample === 'uint') {
        for (let k = 0; k < 4; k++) clearUints[k] = words[from + k];
        gl.clearBufferuiv(gl.COLOR, i, clearUints);
      } else {
        for (let k = 0; k < 4; k++) clearFloats[k] = s.floats[from + k];
        gl.clearBufferfv(gl.COLOR, i, clearFloats);
      }
    }
    if (drewSurface) frame.fresh = false;
    if (depthFlags & CLEAR) {
      gl.clearBufferfv(gl.DEPTH, 0, clearDepth);
    }
    if (hasStencil && (depthFlags & STENCIL_CLEAR)) {
      clearStencil[0] = stencilValue;
      gl.clearBufferiv(gl.STENCIL, 0, clearStencil);
    }
    pipeline = null;
    applied = null;
    index = null;
    reference = 0;
    groups.fill(null);
    buffers.fill(null);
    return at;
  }

  function endPass() {
    // The next clear and the resolve here obey the scissor.
    state.enable(gl.SCISSOR_TEST, false);
    let framebuffer = null;
    for (let i = 0; i < count; i++) {
      const to = resolves[i];
      if (!to) continue;
      framebuffer ??= targets.get(colors, count, depth, depthPoint, slices);
      const width = mipSize(to.texture.width, to.baseMipLevel), height = mipSize(to.texture.height, to.baseMipLevel);
      one[0] = to;
      targets.get(one, 1, null, 0, whole);
      state.readFramebuffer(framebuffer);
      gl.readBuffer(gl.COLOR_ATTACHMENT0 + i);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    let n = 0;
    for (let i = 0; i < count; i++) if (colorFlags[i] & DISCARD) invalid[n++] = gl.COLOR_ATTACHMENT0 + i;
    if (depth) {
      const stencil = formatInfo(depth.texture.format).stencil;
      if ((depthFlags & DISCARD) && (!stencil || (depthFlags & STENCIL_DISCARD))) invalid[n++] = depthPoint;
      else if (depthFlags & DISCARD) invalid[n++] = gl.DEPTH_ATTACHMENT;
      else if (depthFlags & STENCIL_DISCARD) invalid[n++] = gl.STENCIL_ATTACHMENT;
    }
    if (n) {
      targets.get(colors, count, depth, depthPoint, slices);
      const list = invalids[n];
      for (let i = 0; i < n; i++) list[i] = invalid[i];
      gl.invalidateFramebuffer(gl.DRAW_FRAMEBUFFER, list);
    }
    colors.fill(null);
    resolves.fill(null);
    depth = null;
    check(label);
  }

  function applyState(p) {
    state.program(p.linked.program);
    state.enable(gl.CULL_FACE, p.cull !== 0);
    if (p.cull) state.cullFace(p.cull);
    state.frontFace(p.front);
    state.enable(gl.DEPTH_TEST, p.depthTest);
    if (p.depthTest) {
      state.depthFunc(p.depthFunc);
      state.depthMask(p.depthWrite);
    }
    state.enable(gl.POLYGON_OFFSET_FILL, p.bias !== 0 || p.slope !== 0);
    state.polygonOffset(p);
    state.enable(gl.STENCIL_TEST, p.stencil !== null);
    if (p.stencil) {
      for (let face = 0; face < 2; face++) {
        const f = p.stencil[face];
        state.stencilFunc(face, f.func, reference, p.stencilRead);
        state.stencilOp(face, f.fail, f.zfail, f.pass);
        state.stencilMask(face, p.stencilWrite);
      }
    }
    state.enable(gl.SAMPLE_ALPHA_TO_COVERAGE, p.alphaToCoverage);
    // One state for all targets unless they differ, which the front allows only where each can have its own.
    const n = p.independent ? p.targets.length : Math.min(1, p.targets.length);
    for (let i = 0; i < n; i++) {
      const t = p.targets[i], at = p.independent ? i : -1;
      state.blend(at, t.blend, t.colorOp, t.alphaOp, t.srcColor, t.dstColor, t.srcAlpha, t.dstAlpha);
      state.colorMask(at, t.mask);
    }
  }

  // Everything but the draw call itself. -> false where there is nothing to draw with.
  function prepare(baseVertex, firstInstance) {
    const p = pipeline;
    // Without validation a draw may lack what it needs, or use what was destroyed: nothing is drawn, nothing throws.
    if (!p) return false;
    for (let g = 0; g < p.uniforms.length; g++) if (!groups[g]) return false;
    for (let slot = 0; slot < p.vertex.buffers.length; slot++) if (!buffers[slot]?.native) return false;
    if (applied !== p) {
      applyState(p);
      applied = p;
    }
    for (let g = 0; g < p.uniforms.length; g++) {
      const list = p.uniforms[g], entries = groups[g].desc.entries;
      let dynamic = g * LIMITS.dynamicOffsetsPerLayout;
      for (let i = 0; i < list.length; i++) {
        const u = list[i], r = entries[u.entry].resource;
        state.uniformRange(u.point, r.buffer.record.native, r.offset + (u.dynamic ? offsets[dynamic++] : 0), r.size);
      }
    }
    for (let i = 0; i < p.textures.length; i++) {
      const pair = p.textures[i];
      const view = groups[pair.texture.group].desc.entries[pair.texture.entry].resource, native = view.texture.record.native;
      if (!native) continue;
      state.texture(pair.unit, native.target, native.texture);
      // A GL view is its texture with the level range narrowed.
      const last = view.baseMipLevel + view.mipLevelCount - 1;
      if (native.base !== view.baseMipLevel || native.max !== last) {
        state.activate(pair.unit);
        gl.texParameteri(native.target, gl.TEXTURE_BASE_LEVEL, native.base = view.baseMipLevel);
        gl.texParameteri(native.target, gl.TEXTURE_MAX_LEVEL, native.max = last);
      }
      state.sampler(pair.unit, pair.sampler ? groups[pair.sampler.group].desc.entries[pair.sampler.entry].resource.record.native : fallback());
    }
    vertex.bind(p.vertex, buffers, bufferOffsets, index, baseVertex, firstInstance);
    const linked = p.linked;
    if (linked.firstInstance && linked.instance !== firstInstance) gl.uniform1ui(linked.firstInstance, linked.instance = firstInstance);
    return true;
  }

  // Runs one stream. -> whether it drew into the surface.
  return function replay(s) {
    const words = s.words, floats = s.floats;
    let at = 0;
    s.at = 0;
    drewSurface = false;
    while (at < s.length) {
      switch (words[at++]) {
        case OP.PASS: at = beginPass(s, at); break;
        case OP.PIPELINE: {
          const record = s.refs[s.at++];
          pipeline = record.native;
          break;
        }
        case OP.BIND_GROUP: {
          const record = s.refs[s.at++], i = words[at++], n = words[at++];
          groups[i] = record;
          for (let k = 0; k < n; k++) offsets[i * LIMITS.dynamicOffsetsPerLayout + k] = words[at++];
          break;
        }
        case OP.VERTEX: {
          const record = s.refs[s.at++], slot = words[at++];
          buffers[slot] = record;
          bufferOffsets[slot] = words[at++];
          break;
        }
        case OP.INDEX:
          index = s.refs[s.at++];
          indexWidth = words[at++];
          indexOffset = words[at++];
          break;
        case OP.VIEWPORT:
          // Whole texels, as the front has seen to.
          state.viewport(floats[at] | 0, floats[at + 1] | 0, floats[at + 2] | 0, floats[at + 3] | 0);
          state.depthRange(s.ints, floats, at + 4);
          at += 6;
          break;
        case OP.SCISSOR:
          state.enable(gl.SCISSOR_TEST, true);
          state.scissor(words[at], words[at + 1], words[at + 2], words[at + 3]);
          at += 4;
          break;
        case OP.BLEND_CONSTANT:
          state.blendColor(s.ints, floats, at);
          at += 4;
          break;
        case OP.STENCIL_REFERENCE:
          reference = words[at++];
          applied = null;
          break;
        case OP.DRAW: {
          const vertices = words[at], instances = words[at + 1], first = words[at + 2], firstInstance = words[at + 3];
          at += 4;
          // A draw without an index buffer must not be given an array that has one of another draw.
          const kept = index;
          index = null;
          if (prepare(0, firstInstance)) gl.drawArraysInstanced(pipeline.mode, first, vertices, instances);
          index = kept;
          break;
        }
        case OP.DRAW_INDEXED: {
          const indices = words[at], instances = words[at + 1], first = words[at + 2], baseVertex = s.ints[at + 3], firstInstance = words[at + 4];
          at += 5;
          if (index?.native && prepare(baseVertex, firstInstance)) {
            gl.drawElementsInstanced(pipeline.mode, indices, indexWidth === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT, indexOffset + first * indexWidth, instances);
          }
          break;
        }
        case OP.END_PASS: endPass(); break;
        case OP.COPY_BUFFER: {
          const source = s.refs[s.at++], destination = s.refs[s.at++];
          copies.buffer(source, words[at], destination, words[at + 1], words[at + 2]);
          at += 3;
          break;
        }
        case OP.BUFFER_TO_TEXTURE:
          at = extent(words, to, box(s, to, rows(s, from, at)));
          copies.bufferToTexture(from, to);
          break;
        case OP.TEXTURE_TO_BUFFER:
          at = extent(words, from, rows(s, to, box(s, from, at)));
          copies.textureToBuffer(from, to);
          break;
        case OP.COPY_TEXTURE:
          at = extent(words, from, box(s, to, box(s, from, at)));
          copies.textureToTexture(from, to);
          break;
        default: throw new Error(`rhi: no command ${words[at - 1]}`);
      }
    }
    return drewSurface;
  };
}
