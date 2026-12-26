// One draw with a new pipeline's real state into small targets of its formats (plan.md section 10). A driver may build a
// shader only at its first draw, and again for other vertex types or targets (ANGLE on Direct3D), which would be a hitch
// in the middle of play. What the draw raises is what WebGPU refuses when the pipeline is made: an output that does not
// fit its target, an attribute of the wrong type. The vertices and uniforms are zeros, so nothing is seen of it.
import { RhiError, LIMITS } from '../types.js';
import { formatInfo } from '../formats.js';
import { applyPipeline } from './pipeline.js';

const SIZE = 4, VERTICES = 3;
// What each kind of texture binding is given.
const FORMAT = { float: 'rgba8unorm', 'unfilterable-float': 'rgba8unorm', uint: 'rgba8uint', depth: 'depth16unorm' };

export function createWarmup(gl, glc, state, textures, diag) {
  let uniforms = null, vertices = null;
  const dummies = new Map(), samplers = new Map();

  function dummy({ viewDimension, sampleType }) {
    const key = `${viewDimension} ${FORMAT[sampleType]}`;
    let native = dummies.get(key);
    if (!native) {
      dummies.set(key, native = textures.create({ format: FORMAT[sampleType], sampleCount: 1, textureBindingViewDimension: viewDimension,
        width: 1, height: 1, depthOrArrayLayers: viewDimension === 'cube' ? 6 : 1, mipLevelCount: 1 }));
    }
    return native;
  }

  function sampler(compare) {
    let native = samplers.get(compare);
    if (!native) {
      samplers.set(compare, native = textures.createSampler({ addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge',
        magFilter: 'nearest', minFilter: 'nearest', mipmapFilter: 'nearest', lodMinClamp: 0, lodMaxClamp: 32, maxAnisotropy: 1,
        compare: compare ? 'less-equal' : undefined }));
    }
    return native;
  }

  function zeros(target, size) {
    const buffer = gl.createBuffer();
    state.buffer(target, buffer);
    gl.bufferData(target, size, gl.STATIC_DRAW);
    return buffer;
  }

  // The framebuffer of the pipeline's formats. -> what to delete afterwards.
  function targets(desc) {
    const framebuffer = gl.createFramebuffer(), renderbuffers = [], colors = [];
    state.drawFramebuffer(framebuffer);
    const samples = desc.multisample.count > 1 ? desc.multisample.count : 0;
    const attach = (point, format) => {
      const renderbuffer = gl.createRenderbuffer();
      renderbuffers.push(renderbuffer);
      gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, glc(formatInfo(format).gl[0]), SIZE, SIZE);
      gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, point, gl.RENDERBUFFER, renderbuffer);
    };
    (desc.fragment?.targets ?? []).forEach((t, i) => {
      attach(gl.COLOR_ATTACHMENT0 + i, t.format);
      colors.push(gl.COLOR_ATTACHMENT0 + i);
    });
    const depth = desc.depthStencil?.format;
    if (depth) attach(formatInfo(depth).stencil ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT, depth);
    gl.drawBuffers(colors.length ? colors : [gl.NONE]);
    return { framebuffer, renderbuffers };
  }

  // A vertex array of the pipeline's layout over zeros.
  function vertexArray(layout) {
    const vao = gl.createVertexArray();
    state.vertexArray(vao);
    state.buffer(gl.ARRAY_BUFFER, vertices);
    for (const buffer of layout.buffers) {
      for (const a of buffer.attributes) {
        gl.enableVertexAttribArray(a.location);
        if (buffer.instanced) gl.vertexAttribDivisor(a.location, 1);
        if (a.integer) gl.vertexAttribIPointer(a.location, a.components, a.type, buffer.stride, a.offset);
        else gl.vertexAttribPointer(a.location, a.components, a.type, a.normalized, buffer.stride, a.offset);
      }
    }
    return vao;
  }

  // What GL holds from before is not this draw's. It is kept for the report, not thrown away.
  function earlier() {
    for (let e = gl.getError(); e !== gl.NO_ERROR && e !== gl.CONTEXT_LOST_WEBGL; e = gl.getError()) {
      diag.warn('driver', `GL error 0x${e.toString(16)} was waiting before a warm-up draw`);
    }
  }

  return {
    // pipeline: as glPipeline made it. desc: the pipeline's descriptor. Throws where the driver will not draw with it.
    draw(pipeline, desc) {
      uniforms ??= zeros(gl.UNIFORM_BUFFER, LIMITS.uniformBindingSize);
      vertices ??= zeros(gl.ARRAY_BUFFER, VERTICES * LIMITS.vertexStride + LIMITS.vertexStride);
      const groups = desc.layout.record.desc.bindGroupLayouts.map((layout) => layout.record.desc.entries);
      for (const pair of pipeline.textures) {
        const native = dummy(groups[pair.texture.group][pair.texture.entry].texture);
        state.texture(pair.unit, native.target, native.texture);
        state.sampler(pair.unit, sampler(pair.sampler !== null && groups[pair.sampler.group][pair.sampler.entry].sampler.type === 'comparison'));
      }
      for (const list of pipeline.uniforms) for (const u of list) state.uniformRange(u.point, uniforms, 0, LIMITS.uniformBindingSize);
      const made = targets(desc), vao = vertexArray(pipeline.vertex);
      try {
        if (gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          throw new RhiError('draw', 'the driver will not draw into targets of these formats');
        }
        // As a pass starts (replay.js), then the pipeline's own.
        state.enable(gl.SCISSOR_TEST, false);
        state.viewport(0, 0, SIZE, SIZE);
        state.colorMask(-1, 15);
        state.depthMask(true);
        state.stencilMask(0, 0xff);
        state.stencilMask(1, 0xff);
        applyPipeline(gl, state, pipeline, 0);
        earlier();
        gl.drawArraysInstanced(pipeline.mode, 0, VERTICES, 1);
        const error = gl.getError();
        if (error !== gl.NO_ERROR && error !== gl.CONTEXT_LOST_WEBGL) throw new RhiError('draw', `the first draw with it raised GL error 0x${error.toString(16)}`);
      } finally {
        state.forget(vao);
        gl.deleteVertexArray(vao);
        state.forget(made.framebuffer);
        gl.deleteFramebuffer(made.framebuffer);
        for (const r of made.renderbuffers) gl.deleteRenderbuffer(r);
      }
    },
    dispose() {
      for (const native of dummies.values()) textures.destroy(native);
      for (const native of samplers.values()) { state.forget(native); gl.deleteSampler(native); }
      for (const buffer of [uniforms, vertices]) if (buffer) { state.forget(buffer); gl.deleteBuffer(buffer); }
      dummies.clear();
      samplers.clear();
      uniforms = vertices = null;
    },
  };
}
