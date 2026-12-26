// Arrays, cubes and 3d textures: written, fetched and sampled; and layers, faces and a small level drawn into and then read
// back through the same shaders. Every one holds the same pattern, so a face or a row in the wrong place shows.
import { BufferUsage as B, TextureUsage as T } from '../../../rhi/types.js';
import { clearPass } from '../kit.js';
import { over } from './common.js';

// Texel (x, y) of layer, face or slice z, of 2x2.
const colour = (z, x, y) => [40 * z + 20, 60 + 120 * x, 60 + 120 * y, 255];
const texels = (layers) => new Uint8Array(Array.from({ length: layers }, (_, z) => [0, 1, 2, 3].map((i) => colour(z, i & 1, i >> 1))).flat(2));

// Rows of tiles 8x8, a tile to a layer or face, a texel to 4x4 pixels.
const ROWS = [['array', 3], ['volume', 2], ['cube', 6], ['drawn array', 3], ['drawn cube', 6]];
const probes = ROWS.flatMap(([, layers], row) => Array.from({ length: layers }, (_, z) => [0, 1, 2, 3].map((i) =>
  ['out', z * 8 + (i & 1) * 4 + 1, row * 8 + (i >> 1) * 4 + 2, colour(z, i & 1, i >> 1)])).flat());

export default {
  name: 'shapes',
  probes,
  build(kit) {
    const out = kit.target('shapes out', 48, ROWS.length * 8);
    const written = (label, layers, more) => {
      const data = texels(layers);
      return kit.texture(label, { size: [2, 2, layers], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST, ...more },
        (to) => kit.rhi.queue.writeTexture({ texture: to }, data, { bytesPerRow: 8, rowsPerImage: 2 }, [2, 2, layers])).createView();
    };
    // Drawn into at level 1, which is 2x2, and seen through a view of that level alone.
    const drawn = (label, layers, more) => {
      const texture = kit.texture(label, { size: [4, 4, layers], format: 'rgba8unorm', mipLevelCount: 2,
        usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT, ...more });
      return { view: texture.createView({ baseMipLevel: 1 }), layers: Array.from({ length: layers }, (_, z) =>
        texture.createView({ dimension: '2d', baseArrayLayer: z, arrayLayerCount: 1, baseMipLevel: 1, mipLevelCount: 1 })) };
    };
    const array = written('shapes array', 3, { textureBindingViewDimension: '2d-array' });
    const volume = written('shapes volume', 2, { dimension: '3d' });
    const cube = written('shapes cube', 6, { textureBindingViewDimension: 'cube' });
    const drawnArray = drawn('shapes drawn array', 3, { textureBindingViewDimension: '2d-array' });
    const drawnCube = drawn('shapes drawn cube', 6, { textureBindingViewDimension: 'cube' });

    const paint = over(kit, 'shapes paint', {
      declare: ['struct P { z: vec4f };\n@group(0) @binding(0) var<uniform> u: P;', 'layout(std140) uniform P_block_0 { vec4 z; };'],
      wgsl: 'return vec4f(40.0 * u.z.x + 20.0, 60.0 + 120.0 * f32(at.x), 60.0 + 120.0 * f32(at.y), 255.0) / 255.0;',
      glsl: 'o = vec4(40.0 * z.x + 20.0, 60.0 + 120.0 * float(at.x), 60.0 + 120.0 * float(at.y), 255.0) / 255.0;',
      entries: [{ buffer: { minBindingSize: 16 } }], blocks: { P_block_0: 0 },
    });
    const layer = (kind, type, call, glslType, glslCall) => over(kit, `shapes ${kind}`, {
      declare: [`@group(0) @binding(0) var t: ${type};`, `uniform ${glslType} t_0;`],
      wgsl: `let z = i32(at.x / 8u);\n  let p = vec2i((at % vec2u(8u)) / vec2u(4u));\n  return ${call};`,
      glsl: `int z = at.x / 8;\n  ivec2 p = (at % 8) / 4;\n  o = ${glslCall};`,
      entries: [{ texture: { viewDimension: kind === 'volume' ? '3d' : '2d-array' } }], pairs: { t_0: [0, null] },
    });
    const layers = layer('array', 'texture_2d_array<f32>', 'textureLoad(t, p, z, 0)', 'sampler2DArray', 'texelFetch(t_0, ivec3(p, z), 0)');
    const slices = layer('volume', 'texture_3d<f32>', 'textureLoad(t, vec3i(p, z), 0)', 'sampler3D', 'texelFetch(t_0, ivec3(p, z), 0)');
    // The face table is the same in both APIs: the direction through the middle of texel p of face z.
    const faces = over(kit, 'shapes cube', {
      declare: ['@group(0) @binding(0) var t: texture_cube<f32>;\n@group(0) @binding(1) var s: sampler;', 'uniform samplerCube t_0;'],
      wgsl: `let face = at.x / 8u;
  let c = vec2f((at % vec2u(8u)) / vec2u(4u)) - 0.5;
  var d = vec3f(1.0, -c.y, -c.x);
  if (face == 1u) { d = vec3f(-1.0, -c.y, c.x); }
  if (face == 2u) { d = vec3f(c.x, 1.0, c.y); }
  if (face == 3u) { d = vec3f(c.x, -1.0, -c.y); }
  if (face == 4u) { d = vec3f(c.x, -c.y, 1.0); }
  if (face == 5u) { d = vec3f(-c.x, -c.y, -1.0); }
  return textureSampleLevel(t, s, d, 0.0);`,
      glsl: `int face = at.x / 8;
  vec2 c = vec2((at % 8) / 4) - 0.5;
  vec3 d = vec3(1.0, -c.y, -c.x);
  if (face == 1) d = vec3(-1.0, -c.y, c.x);
  if (face == 2) d = vec3(c.x, 1.0, c.y);
  if (face == 3) d = vec3(c.x, -1.0, -c.y);
  if (face == 4) d = vec3(c.x, -c.y, 1.0);
  if (face == 5) d = vec3(-c.x, -c.y, -1.0);
  o = textureLod(t_0, d, 0.0);`,
      entries: [{ texture: { viewDimension: 'cube' } }, { sampler: {} }], pairs: { t_0: [0, 1] },
    });
    const nearest = kit.keep(kit.rhi.createSampler({ label: 'nearest' }));
    const numbers = Array.from({ length: 6 }, (_, z) => paint.group(`shapes z ${z}`,
      [{ buffer: kit.buffer(`shapes z ${z}`, B.UNIFORM, new Float32Array([z, 0, 0, 0])) }]));
    const shown = [
      [layers, layers.group('shapes array', [array])],
      [slices, slices.group('shapes volume', [volume])],
      [faces, faces.group('shapes cube', [cube, nearest])],
      [layers, layers.group('shapes drawn array', [drawnArray.view])],
      [faces, faces.group('shapes drawn cube', [drawnCube.view, nearest])],
    ];

    return {
      outputs: { out: out.texture },
      render(encoder) {
        for (const target of [drawnArray, drawnCube]) {
          target.layers.forEach((view, z) => {
            const pass = encoder.beginRenderPass(clearPass('shapes drawing', view));
            paint.draw(pass, numbers[z], [0, 0, 2, 2]);
            pass.end();
          });
        }
        const pass = encoder.beginRenderPass(clearPass('shapes', out.view));
        shown.forEach(([by, group], row) => by.draw(pass, group, [0, row * 8, ROWS[row][1] * 8, 8]));
        pass.end();
      },
    };
  },
};
