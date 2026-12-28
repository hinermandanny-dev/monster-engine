// Textures and samplers on WebGL2 (plan.md sections 7.5 and 7.6): immutable storage, and uploads through a pixel unpack
// buffer, so that data is bytes as on WebGPU and no view is made per upload.
import { formatInfo, mipSize } from '../formats.js';

// The unit kept for making and filling textures; programs use the 31 below it.
export const UPLOAD_UNIT = 31;
const WRAP = { 'clamp-to-edge': 'CLAMP_TO_EDGE', repeat: 'REPEAT', 'mirror-repeat': 'MIRRORED_REPEAT' };
const COMPARE = { never: 'NEVER', less: 'LESS', equal: 'EQUAL', 'less-equal': 'LEQUAL', greater: 'GREATER', 'not-equal': 'NOTEQUAL',
  'greater-equal': 'GEQUAL', always: 'ALWAYS' };

// glc: a GL constant by name, of the context or of an enabled extension. ext: the enabled extensions by name.
export function createTextures(gl, glc, ext, state) {
  let staging = null, scratch = new Uint8Array(0);

  function bind(target, texture) {
    state.texture(UPLOAD_UNIT, target, texture);
    state.activate(UPLOAD_UNIT);
  }

  function create(d) {
    const info = formatInfo(d.format), internal = glc(info.gl[0]);
    if (d.sampleCount > 1) {
      const renderbuffer = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, d.sampleCount, internal, d.width, d.height);
      return { renderbuffer, texture: null, target: gl.RENDERBUFFER };
    }
    const binding = d.textureBindingViewDimension;
    const target = binding === '3d' ? gl.TEXTURE_3D : binding === 'cube' ? gl.TEXTURE_CUBE_MAP : binding === '2d-array' ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
    const texture = gl.createTexture();
    bind(target, texture);
    if (binding === '3d' || binding === '2d-array') gl.texStorage3D(target, d.mipLevelCount, internal, d.width, d.height, d.depthOrArrayLayers);
    else gl.texStorage2D(target, d.mipLevelCount, internal, d.width, d.height);
    // base and max: the level range last set, GL's own until a view narrows it.
    return { renderbuffer: null, texture, target, base: 0, max: 1000 };
  }

  function destroy(native) {
    if (native?.renderbuffer) gl.deleteRenderbuffer(native.renderbuffer);
    if (native?.texture) {
      state.forget(native.texture);
      gl.deleteTexture(native.texture);
    }
  }

  // Puts bytes [from, from + length) into the staging buffer, which stays bound as the source of the next upload.
  function stage(bytes, from, length) {
    staging ??= gl.createBuffer();
    state.buffer(gl.PIXEL_UNPACK_BUFFER, staging);
    gl.bufferData(gl.PIXEL_UNPACK_BUFFER, bytes, gl.STREAM_DRAW, from, length);
  }

  // Uploads the box `r` from the bound unpack buffer, starting at `base`. Compressed data is tightly packed there.
  function place(d, info, native, r, base) {
    if (info.compressed) {
      const format = glc(info.gl[0]), imageBytes = (r.height / info.block) * (r.width / info.block) * info.bytes;
      // At a small mip the block sticks out of the level; GL wants the level's own size there.
      const width = Math.min(r.width, mipSize(d.width, r.mipLevel) - r.x), height = Math.min(r.height, mipSize(d.height, r.mipLevel) - r.y);
      if (native.target === gl.TEXTURE_2D_ARRAY) {
        gl.compressedTexSubImage3D(native.target, r.mipLevel, r.x, r.y, r.z, width, height, r.depth, format, r.depth * imageBytes, base);
        return;
      }
      for (let i = 0; i < r.depth; i++) {
        const face = native.target === gl.TEXTURE_CUBE_MAP ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + r.z + i : native.target;
        gl.compressedTexSubImage2D(face, r.mipLevel, r.x, r.y, width, height, format, imageBytes, base + i * imageBytes);
      }
      return;
    }
    const format = glc(info.gl[1]), type = glc(info.gl[2]);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, r.bytesPerRow / info.bytes);
    gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, r.rowsPerImage);
    if (native.target === gl.TEXTURE_3D || native.target === gl.TEXTURE_2D_ARRAY) {
      gl.texSubImage3D(native.target, r.mipLevel, r.x, r.y, r.z, r.width, r.height, r.depth, format, type, base);
    } else {
      for (let i = 0; i < r.depth; i++) {
        const face = native.target === gl.TEXTURE_CUBE_MAP ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + r.z + i : native.target;
        gl.texSubImage2D(face, r.mipLevel, r.x, r.y, r.width, r.height, format, type, base + i * r.bytesPerRow * r.rowsPerImage);
      }
    }
  }

  // GL takes compressed data tightly packed only.
  function tight(info, r) {
    const rows = r.height / info.block, rowBytes = (r.width / info.block) * info.bytes;
    return (rows === 1 || r.bytesPerRow === rowBytes) && (r.depth === 1 || (r.bytesPerRow === rowBytes && r.rowsPerImage === rows));
  }

  function writeCompressed(d, info, native, r, bytes) {
    const rows = r.height / info.block, rowBytes = (r.width / info.block) * info.bytes, imageBytes = rows * rowBytes;
    if (tight(info, r)) stage(bytes, r.offset, r.depth * imageBytes);
    else {
      if (scratch.length < r.depth * imageBytes) scratch = new Uint8Array(r.depth * imageBytes);
      for (let z = 0; z < r.depth; z++) {
        for (let y = 0; y < rows; y++) {
          const from = r.offset + (z * r.rowsPerImage + y) * r.bytesPerRow, to = z * imageBytes + y * rowBytes;
          for (let i = 0; i < rowBytes; i++) scratch[to + i] = bytes[from + i];
        }
      }
      stage(scratch, 0, r.depth * imageBytes);
    }
    place(d, info, native, r, 0);
  }

  function write(d, native, r, bytes) {
    if (!native.texture) return;   // the context is lost
    const info = formatInfo(d.format);
    bind(native.target, native.texture);
    if (info.compressed) writeCompressed(d, info, native, r, bytes);
    else {
      stage(bytes, r.offset, r.needed);
      place(d, info, native, r, 0);
    }
    state.buffer(gl.PIXEL_UNPACK_BUFFER, null);
  }

  // As write, with the bytes in a buffer of the caller's, bound as the unpack buffer. Rows of compressed data with space
  // between them cannot be described to GL and cannot be packed closer where they are: one call for each row of blocks.
  const row = { mipLevel: 0, x: 0, y: 0, z: 0, width: 0, height: 0, depth: 1 };
  function writeFromBuffer(d, native, r, layout) {
    if (!native.texture) return;
    const info = formatInfo(d.format);
    bind(native.target, native.texture);
    const box = row;
    box.mipLevel = r.mipLevel;
    box.x = r.x;
    box.y = r.y;
    box.z = r.z;
    box.width = r.width;
    box.height = r.height;
    box.depth = r.depth;
    box.bytesPerRow = layout.bytesPerRow;
    box.rowsPerImage = layout.rowsPerImage;
    if (!info.compressed || tight(info, box)) return place(d, info, native, box, layout.offset);
    box.height = info.block;
    box.depth = 1;
    for (let z = 0; z < r.depth; z++) {
      for (let y = 0; y < r.height / info.block; y++) {
        box.y = r.y + y * info.block;
        box.z = r.z + z;
        place(d, info, native, box, layout.offset + (z * layout.rowsPerImage + y) * layout.bytesPerRow);
      }
    }
  }

  function createSampler(d) {
    const s = gl.createSampler();
    if (!s) return null;
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl[WRAP[d.addressModeU]]);
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl[WRAP[d.addressModeV]]);
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_R, gl[WRAP[d.addressModeW]]);
    gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, gl[d.magFilter.toUpperCase()]);
    gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, gl[`${d.minFilter.toUpperCase()}_MIPMAP_${d.mipmapFilter.toUpperCase()}`]);
    gl.samplerParameterf(s, gl.TEXTURE_MIN_LOD, d.lodMinClamp);
    gl.samplerParameterf(s, gl.TEXTURE_MAX_LOD, d.lodMaxClamp);
    if (d.compare) {
      gl.samplerParameteri(s, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.samplerParameteri(s, gl.TEXTURE_COMPARE_FUNC, gl[COMPARE[d.compare]]);
    }
    const anisotropy = ext.get('EXT_texture_filter_anisotropic');
    if (anisotropy && d.maxAnisotropy > 1) gl.samplerParameterf(s, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, d.maxAnisotropy);
    return s;
  }

  return { create, destroy, write, writeFromBuffer, createSampler, dispose() { if (staging) gl.deleteBuffer(staging); staging = null; } };
}
