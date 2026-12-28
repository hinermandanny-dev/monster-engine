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

// What a check returns is its own to keep and refill: the backend reads it at once. A copy a frame makes nothing.
const newSide = () => ({ texture: null, info: null, label: '', mipLevel: 0, x: 0, y: 0, z: 0, width: 0, height: 0, depth: 0, whole: false, aspect: 'all' });
const SIDE_FIELDS = ['texture', 'mipLevel', 'origin', 'aspect'], LAYOUT_FIELDS = ['buffer', 'offset', 'bytesPerRow', 'rowsPerImage'];

export function createCopyChecks({ isLive }) {
  const first = newSide(), second = newSide();
  const rowsOf = { buffer: null, offset: 0, bytesPerRow: 0, rowsPerImage: 0, statedBytesPerRow: undefined, statedRowsPerImage: undefined };
  const pair = [null, null];
  const both = (a, b) => {
    pair[0] = a;
    pair[1] = b;
    return pair;
  };

  function ranged(b, offset, size) {
    if (!whole(offset) || offset % 4 || !whole(size, 4) || size % 4 || offset + size > b.size) {
      fail('range', b.label, `${size} bytes at ${offset}: multiples of 4 inside ${b.size}`);
    }
  }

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
    ranged(from, sourceOffset, size);
    ranged(to, destinationOffset, size);
  }

  // One side of a copy that is a texture: a box of one level. A multisampled texture has neither copy usage (validate.js).
  function side(value, usage, size, what, out) {
    fields(value, value?.texture?.label ?? '', what, SIDE_FIELDS);
    const texture = value.texture;
    if (!isLive(texture, 'texture')) fail('destroyed', texture?.label ?? '', `${what} is not a live texture of this rhi`);
    const d = texture.record.desc, label = d.label, info = formatInfo(d.format);
    if (!(d.usage & usage)) fail('usage', label, `${what} was not made with ${usage === TextureUsage.COPY_SRC ? 'COPY_SRC' : 'COPY_DST'}`);
    const mipLevel = value.mipLevel ?? 0;
    if (!whole(mipLevel) || mipLevel >= d.mipLevelCount) fail('range', label, `there is no level ${mipLevel}`);
    const origin = value.origin, listed = Array.isArray(origin), sized = Array.isArray(size);
    const x = (listed ? origin[0] : origin?.x) ?? 0, y = (listed ? origin[1] : origin?.y) ?? 0, z = (listed ? origin[2] : origin?.z) ?? 0;
    const width = sized ? size[0] : size?.width, height = (sized ? size[1] : size?.height) ?? 1, depth = (sized ? size[2] : size?.depthOrArrayLayers) ?? 1;
    const levelWidth = blocksAcross(info, mipSize(d.width, mipLevel)) * info.block;
    const levelHeight = blocksAcross(info, mipSize(d.height, mipLevel)) * info.block;
    const levelDepth = d.dimension === '3d' ? mipSize(d.depthOrArrayLayers, mipLevel) : d.depthOrArrayLayers;
    if (!whole(x) || !whole(y) || !whole(z) || !whole(width, 1) || !whole(height, 1) || !whole(depth, 1) ||
        x + width > levelWidth || y + height > levelHeight || z + depth > levelDepth) {
      fail('range', label, `${width}x${height}x${depth} at ${x},${y},${z} leaves level ${mipLevel} (${levelWidth}x${levelHeight}x${levelDepth})`);
    }
    if (x % info.block || y % info.block || width % info.block || height % info.block) fail('block-align', label, `a copy of ${d.format} moves whole blocks`);
    const whole2d = x === 0 && y === 0 && width === levelWidth && height === levelHeight;
    out.texture = texture;
    out.info = info;
    out.label = label;
    out.mipLevel = mipLevel;
    out.x = x;
    out.y = y;
    out.z = z;
    out.width = width;
    out.height = height;
    out.depth = depth;
    out.whole = whole2d;
    out.aspect = value.aspect ?? 'all';
    return out;
  }

  // The buffer side, laid out for the box `r`.
  function layout(value, usage, r, what) {
    fields(value, value?.buffer?.label ?? '', what, LAYOUT_FIELDS);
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
    rowsOf.buffer = b;
    rowsOf.offset = offset;
    rowsOf.bytesPerRow = stride;
    rowsOf.rowsPerImage = image;
    rowsOf.statedBytesPerRow = bytesPerRow;
    rowsOf.statedRowsPerImage = rowsPerImage;
    return rowsOf;
  }

  function bufferToTexture(source, destination, size) {
    const to = side(destination, TextureUsage.COPY_DST, size, 'the destination', second);
    if (to.info.depth) fail('depth-copy', to.label, 'a depth texture is not copied to or from a buffer (WebGL2)');
    if (to.info.wholeLevels) fail('whole-level', to.label, `${to.texture.format} is not copied from a buffer: rows of ${ROW_STEP} bytes cannot be given to Firefox's WebGL2`);
    return both(layout(source, BufferUsage.COPY_SRC, to, 'the source'), to);
  }

  function textureToBuffer(source, destination, size) {
    const from = side(source, TextureUsage.COPY_SRC, size, 'the source', first);
    if (!COPY_OUT.includes(from.texture.format)) {
      fail('copy-format', from.label, `${from.texture.format} is not copied into a buffer (WebGL2); ${COPY_OUT.join(', ')} are, and readTexture reads the rest`);
    }
    return both(from, layout(destination, BufferUsage.COPY_DST, from, 'the destination'));
  }

  function textureToTexture(source, destination, size) {
    const from = side(source, TextureUsage.COPY_SRC, size, 'the source', first), to = side(destination, TextureUsage.COPY_DST, size, 'the destination', second);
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
    return both(from, to);
  }

  return { bufferToBuffer, bufferToTexture, textureToBuffer, textureToTexture };
}
