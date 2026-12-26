// The upload queue on a real driver: textures and a vertex buffer written a few rows at a time over many frames, through
// source layouts with room between rows and images, a second write over a first one kept in its order although it is more
// urgent, and compressed blocks a row at a time. Every texel is read back or fetched.
import { BufferUsage as B, TextureUsage as T } from '../../../rhi/types.js';
import { floats, clearPass } from '../kit.js';
import { over, coloured, image } from './common.js';
import { block } from './blocks.js';

// A budget that cuts every case here into many slices.
const BUDGET = 72;
const texel = (n, x, y, z) => [(n * 90 + z * 37 + y * 19 + x * 7 + 1) & 255, (x * 53 + 2) & 255, (y * 53 + z * 11 + 3) & 255, (z * 53 + n * 5 + 4) & 255];

// name, size, more, then writes: [origin, size, offset, spare bytes in a row, spare rows in an image]
const CASES = [
  ['array', [8, 8, 3], { textureBindingViewDimension: '2d-array' }, [[[0, 0, 0], [8, 8, 3], 8, 8, 2]]],
  ['volume', [4, 4, 4], { dimension: '3d' }, [[[0, 0, 0], [4, 4, 4], 0, 0, 0], [[1, 1, 1], [2, 3, 2], 4, 12, 1]]],
  ['cube', [4, 4, 6], { textureBindingViewDimension: 'cube' }, [[[0, 0, 0], [4, 4, 6], 16, 0, 0]]],
  ['wide', [32, 4, 1], {}, [[[0, 0, 0], [32, 4, 1], 0, 0, 0]]],
];

function prepare([origin, box, offset, spare, spareRows], n, model) {
  const row = box[0] * 4 + spare, rows = box[1] + spareRows;
  const data = new Uint8Array(offset + row * rows * box[2]).fill(99);
  for (let z = 0; z < box[2]; z++) {
    for (let y = 0; y < box[1]; y++) {
      for (let x = 0; x < box[0]; x++) {
        const value = texel(n, origin[0] + x, origin[1] + y, origin[2] + z);
        data.set(value, offset + (z * rows + y) * row + x * 4);
        model?.set(origin[0] + x, origin[1] + y, origin[2] + z, value);
      }
    }
  }
  return { origin, box, data, layout: { offset, bytesPerRow: row, rowsPerImage: rows } };
}

const models = CASES.map(([, size, , writes]) => {
  const model = image(...size);
  writes.forEach((w, n) => prepare(w, n, model));
  return model;
});

// The compressed texture: 8x16 texels of BC7, 2 blocks across and 4 down.
const BLOCK_ROWS = 4;
const fetched = image(16, 16);
for (let y = 0; y < 16; y++) for (let x = 0; x < 8; x++) fetched.set(x, y, 0, block('bc7-rgba-unorm', (y >> 2) * 2 + (x >> 2)).texel(x % 4, y % 4));
// Beside it: the quad from the uploaded vertices.
for (let y = 0; y < 16; y++) for (let x = 8; x < 16; x++) fetched.set(x, y, 0, x >= 12 ? [0, 255, 255, 255] : [0, 0, 0, 255]);

export default {
  name: 'uploads',
  probes: [...CASES.flatMap(([name], i) => models[i].probes(name)), ...fetched.probes('drawn', 2)],
  build(kit) {
    const rhi = kit.rhi, outputs = {}, budget = rhi.uploads.budget;
    rhi.uploads.budget = BUDGET;
    CASES.forEach(([name, size, more, writes]) => {
      // After a loss the contents are written at once; the queue is for loading.
      const restore = (to) => writes.forEach((w, n) => {
        const { origin, box, data, layout } = prepare(w, n);
        rhi.queue.writeTexture({ texture: to, origin }, data, layout, box);
      });
      const texture = kit.keep(rhi.createTexture({ label: `uploads ${name}`, size, format: 'rgba8unorm', restore,
        usage: T.TEXTURE_BINDING | T.COPY_DST | T.COPY_SRC, ...more }));
      writes.forEach((w, n) => {
        const { origin, box, data, layout } = prepare(w, n);
        rhi.uploads.texture({ texture, origin }, data, layout, box, { priority: n });
      });
      outputs[name] = texture;
    });

    const blocks = new Uint8Array(BLOCK_ROWS * 32);
    for (let k = 0; k < BLOCK_ROWS * 2; k++) blocks.set(block('bc7-rgba-unorm', k).bytes, k * 16);
    const write = (to) => rhi.queue.writeTexture({ texture: to }, blocks, { bytesPerRow: 32 }, [8, 16]);
    const compressed = kit.keep(rhi.createTexture({ label: 'uploads blocks', size: [8, 16], format: 'bc7-rgba-unorm', restore: write,
      usage: T.TEXTURE_BINDING | T.COPY_DST }));
    rhi.uploads.texture({ texture: compressed }, blocks, { bytesPerRow: 32 }, [8, 16]);

    // A quad over the right quarter, in triangles enough to take several slices.
    const strip = (x0, x1, y0, y1) => [x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1];
    const corners = [0, 1, 2, 3].flatMap((i) => strip(0.5, 1, -1 + i / 2, -0.5 + i / 2));
    const data = new Float32Array(corners.length / 2 * 6);
    for (let i = 0; i < corners.length / 2; i++) data.set([corners[i * 2], corners[i * 2 + 1], 0, 1, 1, 1], i * 6);
    const vertices = kit.keep(rhi.createBuffer({ label: 'uploads vertices', size: data.byteLength, usage: B.VERTEX | B.COPY_DST,
      restore: (to) => rhi.queue.writeBuffer(to, 0, data) }));
    rhi.uploads.buffer(vertices, 0, data);

    while (rhi.uploads.pending) {
      rhi.beginFrame();
      rhi.endFrame();
    }
    rhi.uploads.budget = budget;

    const drawn = kit.target('uploads drawn', 16, 16);
    const fetch = over(kit, 'uploads fetch', {
      declare: ['@group(0) @binding(0) var t: texture_2d<f32>;', 'uniform sampler2D t_0;'],
      wgsl: 'return textureLoad(t, at, 0);',
      glsl: 'o = texelFetch(t_0, at, 0);',
      entries: [{ texture: {} }],
      pairs: { t_0: [0, null] },
    });
    const group = fetch.group('uploads blocks', [compressed.createView()]);
    const quad = kit.pipeline('uploads quad', coloured(kit).module, { buffers: floats(2, 4) });
    outputs.drawn = drawn.texture;
    return {
      outputs,
      render(encoder) {
        const pass = encoder.beginRenderPass(clearPass('uploads', drawn.view));
        fetch.draw(pass, group, [0, 0, 8, 16]);
        pass.setViewport(0, 0, 16, 16);
        pass.setPipeline(quad);
        pass.setVertexBuffer(0, vertices);
        pass.draw(data.length / 6);
        pass.end();
      },
    };
  },
};
