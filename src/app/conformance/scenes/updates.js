// Upload layouts and partial updates: offsets, padded rows and images, boxes inside a level, a small level, layers and slices.
// Each output is the texture itself, and every texel is probed against the same writes made on the CPU.
import { TextureUsage as T } from '../../../rhi/types.js';
import { image } from './common.js';
import { formatInfo, mipSize } from '../../../rhi/formats.js';

// name, size, format, more, then writes: [mipLevel, origin, size, offset, spare bytes in a row, spare rows in an image]
const CASES = [
  ['flat', [8, 8, 1], 'rgba8unorm', {}, [
    [0, [0, 0, 0], [8, 8, 1], 0, 0, 0],
    [0, [2, 3, 0], [3, 2, 1], 8, 20, 0],
    [0, [7, 7, 0], [1, 1, 1], 4, 0, 0]]],
  ['narrow', [5, 3, 1], 'r8unorm', {}, [
    [0, [0, 0, 0], [5, 3, 1], 1, 2, 0],
    [0, [1, 1, 0], [3, 2, 1], 3, 4, 0]]],
  ['layers', [4, 4, 3], 'rgba8unorm', { textureBindingViewDimension: '2d-array' }, [
    [0, [0, 0, 0], [4, 4, 3], 12, 8, 2],
    [0, [1, 1, 1], [2, 2, 2], 0, 4, 1]]],
  ['volume', [4, 4, 4], 'rgba8unorm', { dimension: '3d' }, [
    [0, [0, 0, 0], [4, 4, 4], 0, 0, 0],
    [0, [1, 2, 1], [3, 2, 2], 4, 12, 3]]],
  ['cube', [4, 4, 6], 'rgba8unorm', { textureBindingViewDimension: 'cube' }, [
    [0, [0, 0, 0], [4, 4, 6], 0, 0, 1],
    [0, [2, 0, 3], [2, 3, 2], 16, 8, 2]]],
  ['small', [8, 8, 1], 'rgba8unorm', { mipLevelCount: 2 }, [
    [1, [0, 0, 0], [4, 4, 1], 0, 0, 0],
    [1, [2, 1, 0], [2, 3, 1], 0, 16, 0]]],
];

// The bytes of write number k of a case, laid out as it says, and the same texels put into the model.
function prepare([, size, format, , writes], k, model) {
  const [mipLevel, origin, box, offset, spare, spareRows] = writes[k], bytes = formatInfo(format).bytes;
  const row = box[0] * bytes + spare, rows = box[1] + spareRows;
  const data = new Uint8Array(offset + row * rows * box[2]).fill(99);
  for (let z = 0; z < box[2]; z++) {
    for (let y = 0; y < box[1]; y++) {
      for (let x = 0; x < box[0]; x++) {
        const value = Array.from({ length: bytes }, (_, c) => (k * 90 + (origin[2] + z) * 37 + (origin[1] + y) * 19 + (origin[0] + x) * 7 + c * 53 + 1) & 255);
        data.set(value, offset + (z * rows + y) * row + x * bytes);
        model?.set(origin[0] + x, origin[1] + y, origin[2] + z, bytes === 1 ? [value[0], 0, 0, 255] : value);
      }
    }
  }
  return { mipLevel, origin, box, data, layout: { offset, bytesPerRow: row, rowsPerImage: rows } };
}

const levelOf = (c) => c[4][0][0];
const models = CASES.map((c) => {
  const [, size] = c, level = levelOf(c);
  const model = image(mipSize(size[0], level), mipSize(size[1], level), size[2]);
  c[4].forEach((_, k) => prepare(c, k, model));
  return model;
});
// One channel reads back as one byte, not four: its probes are made from the whole run of bytes.
const probes = CASES.flatMap(([name, , format], i) => (format === 'r8unorm' ? [] : models[i].probes(name)));
models[1].texels.forEach((value, i) => probes.push(['narrow', i % 5, Math.floor(i / 5), value]));

export default {
  name: 'updates',
  probes,
  build(kit) {
    const outputs = {};
    CASES.forEach((c) => {
      const [name, size, format, more, writes] = c;
      const texture = kit.texture(`updates ${name}`, { size, format, usage: T.TEXTURE_BINDING | T.COPY_DST | T.COPY_SRC, ...more }, (to) => {
        writes.forEach((_, k) => {
          const { mipLevel, origin, box, data, layout } = prepare(c, k);
          kit.rhi.queue.writeTexture({ texture: to, mipLevel, origin }, data, layout, box);
        });
      });
      outputs[name] = { texture, mipLevel: levelOf(c) };
    });
    return { outputs, render() {} };
  },
};
