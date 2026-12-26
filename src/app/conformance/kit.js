// What a scene builds with: every object is remembered so it can be freed, and everything that holds data can write it again
// (restore), so that a lost device changes no scene. `format` is the colour format of a scene's main output.
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../../rhi/types.js';

export const BOTH = S.VERTEX | S.FRAGMENT;
export const FRAGMENT = S.FRAGMENT;
// Every sampler type states its precision: the ones GLSL ES does not leave unstated default to lowp.
export const GLSL = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp samplerCube;
precision highp sampler2DArray;
precision highp sampler3D;
precision highp sampler2DShadow;
precision highp usampler2D;
`;

export function createKit(rhi, format = 'rgba8unorm') {
  const made = [];
  const keep = (object) => (made.push(object), object);
  const kit = {
    rhi, format, keep,
    buffer(label, usage, data, more = {}) {
      const restore = (buffer) => rhi.queue.writeBuffer(buffer, 0, data);
      const buffer = keep(rhi.createBuffer({ label, size: data.byteLength, usage: usage | B.COPY_DST, restore, ...more }));
      restore(buffer);
      return buffer;
    },
    vertices: (label, numbers) => kit.buffer(label, B.VERTEX, new Float32Array(numbers)),
    // A sampled texture of one level whose rows are tight.
    image(label, width, height, rgba, format = 'rgba8unorm') {
      const data = new Uint8Array(rgba);
      const restore = (texture) => rhi.queue.writeTexture({ texture }, data, { bytesPerRow: width * 4 }, [width, height]);
      const texture = keep(rhi.createTexture({ label, size: [width, height], format, usage: T.TEXTURE_BINDING | T.COPY_DST, restore }));
      restore(texture);
      return texture;
    },
    // A texture that `fill` writes, now and again after a loss.
    texture(label, desc, fill = () => {}) {
      const texture = keep(rhi.createTexture({ label, restore: fill, ...desc }));
      fill(texture);
      return texture;
    },
    // Drawn into and read back; what is in it is made again by drawing.
    target(label, width, height, format = 'rgba8unorm', more = {}) {
      const texture = keep(rhi.createTexture({ label, size: [width, height], format, usage: T.RENDER_ATTACHMENT | T.COPY_SRC, ...more }));
      return { texture, view: texture.createView() };
    },
    // Without GLSL the module is for WebGPU alone: a compute kernel, or a scene that needs one.
    shader(label, { wgsl, vertex, fragment, blocks = {}, textures = {}, firstInstance = null, usesVertexIndex = false }) {
      if (!vertex) return keep(rhi.createShaderModule({ label, wgsl }));
      return keep(rhi.createShaderModule({ label, wgsl, glsl: { vertex: GLSL + vertex, fragment: GLSL + fragment },
        gl: { blocks, textures, firstInstance }, usesVertexIndex }));
    },
    layout: (label, entries) => keep(rhi.createBindGroupLayout({ label, entries })),
    group: (label, layout, resources) => keep(rhi.createBindGroup({ label, layout, entries: resources.map((resource, binding) => ({ binding, resource })) })),
    // A pipeline of one module. targets: formats or whole target states.
    pipeline(label, module, { groups = [], buffers = [], targets = [kit.format], ...more } = {}) {
      const layout = keep(rhi.createPipelineLayout({ label: `${label} layout`, bindGroupLayouts: groups }));
      return keep(rhi.createRenderPipeline({ label, layout, vertex: { module, buffers },
        fragment: { module, targets: targets.map((t) => (typeof t === 'string' ? { format: t } : t)) }, ...more }));
    },
    computePipeline(label, module, groups = []) {
      const layout = keep(rhi.createPipelineLayout({ label: `${label} layout`, bindGroupLayouts: groups }));
      return keep(rhi.createComputePipeline({ label, layout, compute: { module } }));
    },
    destroy() {
      for (let i = made.length - 1; i >= 0; i--) made[i].destroy();
      made.length = 0;
    },
  };
  return kit;
}

// One vertex buffer of consecutive float attributes, by their sizes.
export function floats(...sizes) {
  let offset = 0;
  const attributes = sizes.map((n, shaderLocation) => {
    const attribute = { format: n === 1 ? 'float32' : `float32x${n}`, offset, shaderLocation };
    offset += n * 4;
    return attribute;
  });
  return [{ arrayStride: offset, attributes }];
}

// Two triangles, counter-clockwise, over a rectangle in NDC. Each corner: x, y, then what `rest(u, v)` gives, with (0, 0) at
// the top left.
export function quad(x0, y0, x1, y1, rest = () => []) {
  const corners = [[x0, y0, 0, 1], [x1, y0, 1, 1], [x1, y1, 1, 0], [x0, y0, 0, 1], [x1, y1, 1, 0], [x0, y1, 0, 0]];
  return corners.flatMap(([x, y, u, v]) => [x, y, ...rest(u, v)]);
}

export function clearPass(label, view, color = [0, 0, 0, 1]) {
  return { label, colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: color }] };
}
export function loadPass(label, view) {
  return { label, colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }] };
}
