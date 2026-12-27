// Mip levels, made by our own downsample on both backends (plan.md section 9): never gl.generateMipmap, whose filter is the
// driver's. Each level is drawn from the one above with box weights over exact texels, so it is right at odd sizes, the same
// on both, and in linear light for sRGB formats (a fetch decodes and a write encodes). Built on the rhi's own interface.
//
// Along an axis of n texels that becomes m = floor(n / 2), texel i of the smaller level is made of texels 2i, 2i+1, 2i+2:
// for even n half and half of the first two; for odd n = 2m+1 the weights (m-i)/n, m/n and (i+1)/n, so that every texel of
// the larger level counts the same; for n = 1 the one texel.
import { RhiError, ShaderStage } from './types.js';
import { mipSize } from './formats.js';

const GLSL = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
precision highp samplerCube;
precision highp sampler3D;
`;

// One triangle over the target. The layer, face or slice being drawn is in the vertex index, three to each.
const WGSL_VERTEX = `
struct V { @builtin(position) position: vec4f, @location(0) @interpolate(flat, either) layer: u32 };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let k = i % 3u;
  return V(vec4f(vec2f(f32((k << 1u) & 2u), f32(k & 2u)) * 2.0 - 1.0, 0.0, 1.0), i / 3u);
}
fn weights(n: u32, i: u32) -> vec3f {
  if (n == 1u) { return vec3f(1.0, 0.0, 0.0); }
  if ((n & 1u) == 0u) { return vec3f(0.5, 0.5, 0.0); }
  let m = n / 2u;
  return vec3f(f32(m - i), f32(m), f32(i + 1u)) / f32(n);
}`;
const GLSL_VERTEX = `${GLSL}
flat out int layer;
void main() {
  int k = gl_VertexID % 3;
  layer = gl_VertexID / 3;
  gl_Position = vec4(vec2(float((k << 1) & 2), float(k & 2)) * 2.0 - 1.0, 0.0, 1.0);
}`;
const GLSL_WEIGHTS = `
vec3 weights(int n, int i) {
  if (n == 1) return vec3(1.0, 0.0, 0.0);
  if ((n & 1) == 0) return vec3(0.5, 0.5, 0.0);
  int m = n / 2;
  return vec3(float(m - i), float(m), float(i + 1)) / float(n);
}`;

// Per shape a texture is bound as: the WGSL and GLSL type, the size of the level read, and one texel of it. A cube cannot be
// fetched from, so it is sampled without filtering along the direction through the middle of the texel.
const SHAPES = {
  '2d': {
    wgsl: 'texture_2d<f32>', size: 'vec3u(textureDimensions(t), 1u)', fetch: 'textureLoad(t, p.xy, 0)',
    glsl: 'sampler2D', glslSize: 'ivec3(textureSize(t_0, 0), 1)', glslFetch: 'texelFetch(t_0, p.xy, 0)',
  },
  '2d-array': {
    wgsl: 'texture_2d_array<f32>', size: 'vec3u(textureDimensions(t), 1u)', fetch: 'textureLoad(t, p.xy, v.layer, 0)',
    glsl: 'sampler2DArray', glslSize: 'ivec3(textureSize(t_0, 0).xy, 1)', glslFetch: 'texelFetch(t_0, ivec3(p.xy, layer), 0)',
  },
  '3d': {
    wgsl: 'texture_3d<f32>', size: 'textureDimensions(t)', fetch: 'textureLoad(t, p, 0)',
    glsl: 'sampler3D', glslSize: 'textureSize(t_0, 0)', glslFetch: 'texelFetch(t_0, p, 0)',
  },
  cube: {
    wgsl: 'texture_cube<f32>', size: 'vec3u(textureDimensions(t), 1u)', fetch: 'textureSampleLevel(t, s, direction(v.layer, p.xy, textureDimensions(t)), 0.0)',
    glsl: 'samplerCube', glslSize: 'ivec3(textureSize(t_0, 0), 1)', glslFetch: 'textureLod(t_0, direction(layer, p.xy, textureSize(t_0, 0)), 0.0)',
    declare: `
@group(0) @binding(1) var s: sampler;
fn direction(face: u32, p: vec2u, size: vec2u) -> vec3f {
  let c = (vec2f(p) + 0.5) / vec2f(size) * 2.0 - 1.0;
  switch face {
    case 0u: { return vec3f(1.0, -c.y, -c.x); }
    case 1u: { return vec3f(-1.0, -c.y, c.x); }
    case 2u: { return vec3f(c.x, 1.0, c.y); }
    case 3u: { return vec3f(c.x, -1.0, -c.y); }
    case 4u: { return vec3f(c.x, -c.y, 1.0); }
    default: { return vec3f(-c.x, -c.y, -1.0); }
  }
}`,
    glslDeclare: `
vec3 direction(int face, ivec2 p, ivec2 size) {
  vec2 c = (vec2(p) + 0.5) / vec2(size) * 2.0 - 1.0;
  if (face == 0) return vec3(1.0, -c.y, -c.x);
  if (face == 1) return vec3(-1.0, -c.y, c.x);
  if (face == 2) return vec3(c.x, 1.0, c.y);
  if (face == 3) return vec3(c.x, -1.0, -c.y);
  if (face == 4) return vec3(c.x, -c.y, 1.0);
  return vec3(-c.x, -c.y, -1.0);
}`,
  },
};

function source(shape) {
  const s = SHAPES[shape], volume = shape === '3d';
  const wgsl = `@group(0) @binding(0) var t: ${s.wgsl};${s.declare ?? ''}
${WGSL_VERTEX}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let n = ${s.size};
  let at = vec3u(vec2u(v.position.xy), ${volume ? 'v.layer' : '0u'});
  let wx = weights(n.x, at.x);
  let wy = weights(n.y, at.y);
  let wz = weights(n.z, at.z);
  var sum = vec4f(0.0);
  for (var k = 0u; k < 3u; k++) {
    for (var j = 0u; j < 3u; j++) {
      for (var i = 0u; i < 3u; i++) {
        let p = min(at * 2u + vec3u(i, j, k), n - 1u);
        sum += wx[i] * wy[j] * wz[k] * ${s.fetch};
      }
    }
  }
  return sum;
}`;
  const fragment = `${GLSL}
uniform ${s.glsl} t_0;
flat in int layer;
out vec4 o;${s.glslDeclare ?? ''}${GLSL_WEIGHTS}
void main() {
  ivec3 n = ${s.glslSize};
  ivec3 at = ivec3(ivec2(gl_FragCoord.xy), ${volume ? 'layer' : '0'});
  vec3 wx = weights(n.x, at.x), wy = weights(n.y, at.y), wz = weights(n.z, at.z);
  vec4 sum = vec4(0.0);
  for (int k = 0; k < 3; k++) {
    for (int j = 0; j < 3; j++) {
      for (int i = 0; i < 3; i++) {
        ivec3 p = min(at * 2 + ivec3(i, j, k), n - 1);
        sum += wx[i] * wy[j] * wz[k] * ${s.glslFetch};
      }
    }
  }
  o = sum;
}`;
  return { wgsl, vertex: GLSL_VERTEX, fragment };
}

// own(fn): runs fn with what it creates counted as the rhi's own. Modules and pipelines are kept for the rhi's life; the
// passes and groups of a texture live as long as it does.
export function createMipmaps(rhi, own) {
  const kits = new Map();      // `${shape} ${format}` -> { pipeline, layout, sampler }
  const textures = new Map();  // texture record -> { kit, steps } (steps: null until first asked for)

  function build(shape, format) {
    const label = `mipmaps ${shape} ${format}`, cube = shape === 'cube';
    const code = source(shape);
    const module = rhi.createShaderModule({ label: `mipmaps ${shape}`, wgsl: code.wgsl, glsl: { vertex: code.vertex, fragment: code.fragment },
      gl: { textures: { t_0: { texture: [0, 0], sampler: cube ? [0, 1] : null } } }, usesVertexIndex: true });
    const entries = [{ binding: 0, visibility: ShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: shape } }];
    if (cube) entries.push({ binding: 1, visibility: ShaderStage.FRAGMENT, sampler: { type: 'non-filtering' } });
    const layout = rhi.createBindGroupLayout({ label: `mipmaps ${shape}`, entries });
    const pipelineLayout = rhi.createPipelineLayout({ label: `mipmaps ${shape}`, bindGroupLayouts: [layout] });
    const pipeline = rhi.createRenderPipeline({ label, layout: pipelineLayout, vertex: { module }, fragment: { module, targets: [{ format }] } });
    return { pipeline, layout, sampler: cube ? rhi.createSampler({ label: 'mipmaps nearest' }) : null };
  }

  // One pass per level below the first and per layer, face or slice of it.
  function steps(texture, kit) {
    const shape = texture.record.desc.textureBindingViewDimension, volume = shape === '3d', list = [];
    for (let level = 1; level < texture.mipLevelCount; level++) {
      const resources = [{ binding: 0, resource: texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }) }];
      if (kit.sampler) resources.push({ binding: 1, resource: kit.sampler });
      const group = rhi.createBindGroup({ label: `mipmaps of ${texture.label}, level ${level}`, layout: kit.layout, entries: resources });
      const layers = volume ? mipSize(texture.depthOrArrayLayers, level) : texture.depthOrArrayLayers;
      for (let layer = 0; layer < layers; layer++) {
        const view = volume ? texture.createView({ baseMipLevel: level, mipLevelCount: 1 })
          : texture.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: level, mipLevelCount: 1 });
        const attachment = { view, loadOp: 'clear', storeOp: 'store' };
        if (volume) attachment.depthSlice = layer;
        list.push({ pass: { label: `mipmaps of ${texture.label}`, colorAttachments: [attachment] }, group, owns: layer === 0, first: layer * 3 });
      }
    }
    return list;
  }

  return {
    // What the levels of this texture are made with, or undefined where it was not made with mipmaps.
    pipelineFor: (texture) => textures.get(texture?.record)?.kit.pipeline,

    prepare(texture) {
      const d = texture.record.desc, key = `${d.textureBindingViewDimension} ${d.format}`;
      let kit = kits.get(key);
      if (!kit) kits.set(key, kit = own(() => build(d.textureBindingViewDimension, d.format)));
      textures.set(texture.record, { kit, steps: null });
    },

    generate(encoder, texture) {
      const entry = texture?.record && textures.get(texture.record);
      if (!entry) encoder.shared.refuse('mipmaps', texture?.label ?? '', 'generateMipmaps takes a live texture of this rhi made with mipmaps: true');
      const { kit } = entry;
      // Without a device there is nothing to make them on: they are made again when the contents are.
      if (kit.pipeline.state === 'pending' && rhi.state !== 'ready') return;
      // Skipping would leave levels that are never made, and nothing would say so.
      if (kit.pipeline.state !== 'ready') {
        encoder.shared.caught(kit.pipeline.error ?? new RhiError('pipeline-pending', 'its mipmap pipeline is not compiled yet: await pipelinesReady()', texture.label));
      }
      entry.steps ??= own(() => steps(texture, kit));
      for (let i = 0; i < entry.steps.length; i++) {
        const step = entry.steps[i];
        const pass = encoder.beginRenderPass(step.pass);
        pass.setPipeline(kit.pipeline);
        pass.setBindGroup(0, step.group);
        pass.draw(3, 1, step.first);
        pass.end();
      }
    },

    // The texture is gone: so are its groups.
    forget(record) {
      const steps = textures.get(record)?.steps;
      textures.delete(record);
      if (steps) for (const step of steps) if (step.owns) rhi.destroy(step.group);
    },
  };
}
