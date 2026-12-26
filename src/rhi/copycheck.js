// The rules of the four copies (plan.md sections 5 and 9), the same for both backends: what WebGL2 cannot do is refused on
// WebGPU too. Each check returns the region with every default filled in, so a backend has nothing left to decide.
import { BufferUsage, TextureUsage, RhiError } from './types.js';
import { formatInfo, mipSize, blocksAcross } from './formats.js';

// What a texture can be copied into a buffer from: the formats whose own bytes WebGL2's readPixels hands out.
export const COPY_OUT = Object.freeze(['rgba8unorm', 'rgba8unorm-srgb', 'rgb10a2unorm', 'rgba32float', 'rgba32uint']);
// WebGPU's own step for the rows of a buffer that a texture is copied from or into.
export const ROW_STEP = 256;

const fail = (code, label, message) => { throw new RhiError(code, message, label); };
const whole = (v, min = 0) => Number.isInteger(v) && v >= min && v <= 0xffffffff;
function fields(value, label, what, names) {
  if (!value || typeof value !== 'object') fail('descriptor', label, `${what} must be an object`);
  for (const name in value) if (!names.includes(name)) fail('unknown-field', label, `${what} has no field "${name}"`);
}

export function createCopyChecks({ isLive }) {
  function buffer(b, usage, what) {
    if (!isLive(b, 'buffer')) fail('destroyed', b?.label ?? '', `${what} is not a live buffer of this rhi`);
    if (!(b.usage & usage)) fail('usage', b.label, `${what} was not made with ${usage === BufferUsage.COPY_SRC ? 'COPY_SRC' : 'COPY_DST'}`);
    return b;
  }

  function bufferToBuffer(source, sourceOffset, destination, destinationOffset, size) {
    const from = buffer(source, BufferUsage.COPY_SRC, 'the source'), to = buffer(destination, BufferUsage.COPY_DST, 'the destination');
    if (from === to) fail('copy-self', from.label, 'a buffer is not copied into itself');
    // WebGL2 keeps index data apart from all other data.
    if ((from.usage & BufferUsage.INDEX) !== (to.usage & BufferUsage.INDEX)) fail('index-copy', to.label, `${from.label} cannot be copied into it: one of them holds indices`);
    for (const [b, offset] of [[from, sourceOffset], [to, destinationOffset]]) {
      if (!whole(offset) || offset % 4 || !whole(size, 4) || size % 4 || offset + size > b.size) {
        fail('range', b.label, `${size} bytes at ${offset}: multiples of 4 inside ${b.size}`);
      }
    }
  }

  // One side of a copy that is a texture: a box of one level. A multisampled texture has neither copy usage (validate.js).
  function side(value, usage, size, what) {
    fields(value, value?.texture?.label ?? '', what, ['texture', 'mipLevel', 'origin', 'aspect']);
    const texture = value.texture;
    if (!isLive(texture, 'texture')) fail('destroyed', texture?.label ?? '', `${what} is not a live texture of this rhi`);
    const d = texture.record.desc, label = d.label, info = formatInfo(d.format);
    if (!(d.usage & usage)) fail('usage', label, `${what} was not made with ${usage === TextureUsage.COPY_SRC ? 'COPY_SRC' : 'COPY_DST'}`);
    const mipLevel = value.mipLevel ?? 0;
    if (!whole(mipLevel) || mipLevel >= d.mipLevelCount) fail('range', label, `there is no level ${mipLevel}`);
    const [x = 0, y = 0, z = 0] = Array.isArray(value.origin) ? value.origin : [value.origin?.x, value.origin?.y, value.origin?.z];
    const [width, height = 1, depth = 1] = Array.isArray(size) ? size : [size?.width, size?.height, size?.depthOrArrayLayers];
    const levelWidth = blocksAcross(info, mipSize(d.width, mipLevel)) * info.block;
    const levelHeight = blocksAcross(info, mipSize(d.height, mipLevel)) * info.block;
    const levelDepth = d.dimension === '3d' ? mipSize(d.depthOrArrayLayers, mipLevel) : d.depthOrArrayLayers;
    if (!whole(x) || !whole(y) || !whole(z) || !whole(width, 1) || !whole(height, 1) || !whole(depth, 1) ||
        x + width > levelWidth || y + height > levelHeight || z + depth > levelDepth) {
      fail('range', label, `${width}x${height}x${depth} at ${x},${y},${z} leaves level ${mipLevel} (${levelWidth}x${levelHeight}x${levelDepth})`);
    }
    if (x % info.block || y % info.block || width % info.block || height % info.block) fail('block-align', label, `a copy of ${d.format} moves whole blocks`);
    const whole2d = x === 0 && y === 0 && width === levelWidth && height === levelHeight;
    return { texture, info, label, mipLevel, x, y, z, width, height, depth, whole: whole2d, aspect: value.aspect ?? 'all' };
  }

  // The buffer side, laid out for the box `r`.
  function layout(value, usage, r, what) {
    fields(value, value?.buffer?.label ?? '', what, ['buffer', 'offset', 'bytesPerRow', 'rowsPerImage']);
    const b = buffer(value.buffer, usage, what), label = b.label, info = r.info;
    if (b.usage & BufferUsage.INDEX) fail('index-copy', label, 'an index buffer is not copied to or from a texture (WebGL2)');
    const rows = r.height / info.block, rowBytes = (r.width / info.block) * info.bytes;
    const { bytesPerRow, rowsPerImage } = value, offset = value.offset ?? 0;
    if (bytesPerRow === undefined && (rows > 1 || r.depth > 1)) fail('row-bytes', label, 'bytesPerRow is needed for more than one row');
    if (bytesPerRow !== undefined && (!whole(bytesPerRow, rowBytes) || bytesPerRow % ROW_STEP)) {
      fail('row-bytes', label, `bytesPerRow ${bytesPerRow} must be a multiple of ${ROW_STEP} that holds ${rowBytes} bytes`);
    }
    if (rowsPerImage !== undefined && !whole(rowsPerImage, rows)) fail('rows-per-image', label, `rowsPerImage ${rowsPerImage} is less than the ${rows} rows copied`);
    const stride = bytesPerRow ?? rowBytes, image = rowsPerImage ?? rows;
    const needed = (r.depth - 1) * stride * image + (rows - 1) * stride + rowBytes;
    if (!whole(offset) || offset % info.bytes || offset % 4) fail('alignment', label, `offset ${offset} is not a multiple of 4 and of the ${info.bytes} bytes of a ${info.compressed ? 'block' : 'texel'}`);
    if (offset + needed > b.size) fail('range', label, `the copy needs ${needed} bytes at ${offset} of ${b.size}`);
    // stated*: what the caller said, which is what WebGPU is told; the others are what the bytes really are.
    return { buffer: b, offset, bytesPerRow: stride, rowsPerImage: image, statedBytesPerRow: bytesPerRow, statedRowsPerImage: rowsPerImage };
  }

  function bufferToTexture(source, destination, size) {
    const to = side(destination, TextureUsage.COPY_DST, size, 'the destination');
    if (to.info.depth) fail('depth-copy', to.label, 'a depth texture is not copied to or from a buffer (WebGL2)');
    if (to.info.wholeLevels) fail('whole-level', to.label, `${to.texture.format} is not copied from a buffer: rows of ${ROW_STEP} bytes cannot be given to Firefox's WebGL2`);
    return [layout(source, BufferUsage.COPY_SRC, to, 'the source'), to];
  }

  function textureToBuffer(source, destination, size) {
    const from = side(source, TextureUsage.COPY_SRC, size, 'the source');
    if (!COPY_OUT.includes(from.texture.format)) {
      fail('copy-format', from.label, `${from.texture.format} is not copied into a buffer (WebGL2); ${COPY_OUT.join(', ')} are, and readTexture reads the rest`);
    }
    return [from, layout(destination, BufferUsage.COPY_DST, from, 'the destination')];
  }

  function textureToTexture(source, destination, size) {
    const from = side(source, TextureUsage.COPY_SRC, size, 'the source'), to = side(destination, TextureUsage.COPY_DST, size, 'the destination');
    const format = from.texture.format;
    if (to.texture.format !== format) fail('copy-format', to.label, `${format} is not copied into ${to.texture.format}`);
    // WebGL2 copies by drawing one framebuffer onto another.
    if (!from.info.depth && !from.info.cost) fail('copy-format', from.label, `${format} is not copied between textures: WebGL2 cannot draw into it`);
    if (from.info.depth && !(from.whole && to.whole)) fail('depth-copy', from.label, 'depth is copied a whole level at a time');
    if (from.aspect !== 'all' || to.aspect !== 'all') fail('aspect', from.label, 'a copy between textures takes every aspect');
    if (from.texture === to.texture && from.mipLevel === to.mipLevel &&
        (from.texture.record.desc.dimension === '3d' || (from.z < to.z + to.depth && to.z < from.z + from.depth))) {
      fail('copy-self', from.label, 'a copy within one texture goes to another level or other layers');
    }
    return [from, to];
  }

  return { bufferToBuffer, bufferToTexture, textureToBuffer, textureToTexture };
}
