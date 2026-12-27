// The one table of texture and vertex formats (plan.md section 5). What a backend supports comes from this table and the
// adapter's features or the context's extensions; nothing else decides.

// Color: [bytes per texel, sample kind, GL internal format, GL format, GL type, render cost in bytes per sample or 0, flags]
// Flags: b blendable, m multisample, s storage. WebGL2 multisamples no integer format.
const COLOR = {
  r8unorm: [1, 'float', 'R8', 'RED', 'UNSIGNED_BYTE', 1, 'bm'],
  rg8unorm: [2, 'float', 'RG8', 'RG', 'UNSIGNED_BYTE', 2, 'bm'],
  rgba8unorm: [4, 'float', 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', 8, 'bms'],
  'rgba8unorm-srgb': [4, 'float', 'SRGB8_ALPHA8', 'RGBA', 'UNSIGNED_BYTE', 8, 'bm'],
  rgba8snorm: [4, 'float', 'RGBA8_SNORM', 'RGBA', 'BYTE', 0, 's'],
  rgb10a2unorm: [4, 'float', 'RGB10_A2', 'RGBA', 'UNSIGNED_INT_2_10_10_10_REV', 8, 'bm'],
  rg11b10ufloat: [4, 'float', 'R11F_G11F_B10F', 'RGB', 'UNSIGNED_INT_10F_11F_11F_REV', 8, 'bm'],
  r16float: [2, 'float', 'R16F', 'RED', 'HALF_FLOAT', 2, 'bm'],
  rg16float: [4, 'float', 'RG16F', 'RG', 'HALF_FLOAT', 4, 'bm'],
  rgba16float: [8, 'float', 'RGBA16F', 'RGBA', 'HALF_FLOAT', 8, 'bms'],
  r32float: [4, 'float32', 'R32F', 'RED', 'FLOAT', 4, 'ms'],
  rg32float: [8, 'float32', 'RG32F', 'RG', 'FLOAT', 8, 's'],
  rgba32float: [16, 'float32', 'RGBA32F', 'RGBA', 'FLOAT', 16, 's'],
  r8uint: [1, 'uint', 'R8UI', 'RED_INTEGER', 'UNSIGNED_BYTE', 1, ''],
  r16uint: [2, 'uint', 'R16UI', 'RED_INTEGER', 'UNSIGNED_SHORT', 2, ''],
  r32uint: [4, 'uint', 'R32UI', 'RED_INTEGER', 'UNSIGNED_INT', 4, 's'],
  rg32uint: [8, 'uint', 'RG32UI', 'RG_INTEGER', 'UNSIGNED_INT', 8, 's'],
  rgba8uint: [4, 'uint', 'RGBA8UI', 'RGBA_INTEGER', 'UNSIGNED_BYTE', 4, 's'],
  rgba16uint: [8, 'uint', 'RGBA16UI', 'RGBA_INTEGER', 'UNSIGNED_SHORT', 8, 's'],
  rgba32uint: [16, 'uint', 'RGBA32UI', 'RGBA_INTEGER', 'UNSIGNED_INT', 16, 's'],
};
// Depth: [bytes per texel as an estimate, GL internal format, GL format, GL type, stencil, WebGPU feature]
const DEPTH = {
  depth16unorm: [2, 'DEPTH_COMPONENT16', 'DEPTH_COMPONENT', 'UNSIGNED_SHORT', false, null],
  depth24plus: [4, 'DEPTH_COMPONENT24', 'DEPTH_COMPONENT', 'UNSIGNED_INT', false, null],
  'depth24plus-stencil8': [4, 'DEPTH24_STENCIL8', 'DEPTH_STENCIL', 'UNSIGNED_INT_24_8', true, null],
  depth32float: [4, 'DEPTH_COMPONENT32F', 'DEPTH_COMPONENT', 'FLOAT', false, null],
  'depth32float-stencil8': [8, 'DEPTH32F_STENCIL8', 'DEPTH_STENCIL', 'FLOAT_32_UNSIGNED_INT_24_8_REV', true, 'depth32float-stencil8'],
};
// Compressed, all in blocks of 4x4: [name, bytes per block, GL format, GL sRGB format or null, family]
const BLOCKS = [
  ['bc1-rgba-unorm', 8, 'COMPRESSED_RGBA_S3TC_DXT1_EXT', 'COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT', 's3tc'],
  ['bc3-rgba-unorm', 16, 'COMPRESSED_RGBA_S3TC_DXT5_EXT', 'COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT', 's3tc'],
  ['bc4-r-unorm', 8, 'COMPRESSED_RED_RGTC1_EXT', null, 'rgtc'],
  ['bc5-rg-unorm', 16, 'COMPRESSED_RED_GREEN_RGTC2_EXT', null, 'rgtc'],
  ['bc7-rgba-unorm', 16, 'COMPRESSED_RGBA_BPTC_UNORM_EXT', 'COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT', 'bptc'],
  ['etc2-rgb8unorm', 8, 'COMPRESSED_RGB8_ETC2', 'COMPRESSED_SRGB8_ETC2', 'etc'],
  ['etc2-rgba8unorm', 16, 'COMPRESSED_RGBA8_ETC2_EAC', 'COMPRESSED_SRGB8_ALPHA8_ETC2_EAC', 'etc'],
  ['eac-r11unorm', 8, 'COMPRESSED_R11_EAC', null, 'etc'],
  ['eac-rg11unorm', 16, 'COMPRESSED_RG11_EAC', null, 'etc'],
  ['astc-4x4-unorm', 16, 'COMPRESSED_RGBA_ASTC_4x4_KHR', 'COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR', 'astc'],
];
// family: [WebGPU feature, WebGL2 extension for linear, extension for sRGB]
export const FAMILIES = {
  s3tc: ['texture-compression-bc', 'WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb'],
  rgtc: ['texture-compression-bc', 'EXT_texture_compression_rgtc', null],
  bptc: ['texture-compression-bc', 'EXT_texture_compression_bptc', 'EXT_texture_compression_bptc'],
  etc: ['texture-compression-etc2', 'WEBGL_compressed_texture_etc', 'WEBGL_compressed_texture_etc'],
  astc: ['texture-compression-astc', 'WEBGL_compressed_texture_astc', 'WEBGL_compressed_texture_astc'],
};

const table = new Map();
const add = (name, info) => table.set(name, Object.freeze({ name, block: 1, depth: false, stencil: false, compressed: false, srgb: false,
  cost: 0, blend: false, msaa: false, storage: false, feature: null, family: null, extension: null, arrays: true, wholeLevels: false, ...info }));
for (const [name, [bytes, sample, internal, format, type, cost, flags]] of Object.entries(COLOR)) {
  add(name, { bytes, sample, gl: [internal, format, type], cost, srgb: name.endsWith('-srgb'),
    blend: flags.includes('b'), msaa: flags.includes('m'), storage: flags.includes('s') });
}
for (const [name, [bytes, internal, format, type, stencil, feature]] of Object.entries(DEPTH)) {
  add(name, { bytes, sample: 'depth', gl: [internal, format, type], depth: true, stencil, msaa: true, feature });
}
for (const [linear, bytes, format, srgb, family] of BLOCKS) {
  const [feature, extension, srgbExtension] = FAMILIES[family];
  // What Firefox's WebGL2 refuses, so it is refused everywhere: BC4 and BC5 in arrays, and ASTC written in part.
  const shared = { block: 4, bytes, sample: 'float', compressed: true, feature, family, arrays: family !== 'rgtc', wholeLevels: family === 'astc' };
  add(linear, { ...shared, gl: [format], extension });
  if (srgb) add(`${linear}-srgb`, { ...shared, gl: [srgb], extension: srgbExtension, srgb: true });
}

// The one format that is not of the table: a screen's own on most desktops' WebGPU, and nowhere else. It is not asked for by
// name; a caller makes an attachment of rhi.surface.format, to resolve into the screen.
export const SURFACE_BGRA = Object.freeze({ ...table.get('rgba8unorm'), name: 'bgra8unorm', gl: [null, 'RGBA', null], storage: false });
export const SURFACE_BGRA_CAN = Object.freeze({ filterable: true, renderable: true, blendable: true, msaa: true, resolve: true,
  coverage: true, storage: false });
export const formatInfo = (name) => table.get(name) ?? (name === SURFACE_BGRA.name ? SURFACE_BGRA : null);

// Which multisampled formats WebGPU resolves: none of 32 bit floats, integers or depth, though WebGL2 resolves some of them.
export const resolvable = (info) => info.msaa && info.sample === 'float';
// Alpha to coverage takes the alpha of target 0, which WebGPU wants that format to have, and to be blendable.
export const coverable = (info) => info.msaa && info.blend && info.gl[1] === 'RGBA';
export const formatNames = () => [...table.keys()];

// Which formats this device has and what can be done with each. has: the features (WebGPU) or extensions (WebGL2).
// bgra8unorm is only ever the surface's format on WebGPU, and is not listed (SURFACE_BGRA).
export function formatSupport(backend, has) {
  const support = new Map(), float32Filter = has.has(backend === 'webgpu' ? 'float32-filterable' : 'OES_texture_float_linear');
  const float32Blend = has.has(backend === 'webgpu' ? 'float32-blendable' : 'EXT_float_blend');
  for (const info of table.values()) {
    const need = backend === 'webgpu' ? info.feature : info.extension;
    if (need && !has.has(need)) continue;
    let renderable = info.depth || info.cost > 0;
    // WebGL2's EXT_color_buffer_float, which is required, renders it; WebGPU needs a feature.
    if (info.name === 'rg11b10ufloat' && backend === 'webgpu') renderable = has.has('rg11b10ufloat-renderable');
    support.set(info.name, Object.freeze({
      filterable: info.sample === 'float' || (info.sample === 'float32' && float32Filter),
      renderable,
      blendable: renderable && (info.blend || (info.sample === 'float32' && float32Blend)),
      msaa: renderable && info.msaa,
      resolve: renderable && resolvable(info),
      coverage: renderable && coverable(info),
      storage: backend === 'webgpu' && info.storage,
    }));
  }
  return support;
}

export const blocksAcross = (info, texels) => Math.ceil(texels / info.block);
export const mipSize = (size, level) => Math.max(1, size >> level);
export const maxMipLevels = (width, height, depth = 1) => 32 - Math.clz32(Math.max(width, height, depth));
// Estimated bytes of a whole texture, for the memory report.
export function textureBytes(info, desc) {
  let total = 0;
  for (let level = 0; level < desc.mipLevelCount; level++) {
    const depth = desc.dimension === '3d' ? mipSize(desc.depthOrArrayLayers, level) : desc.depthOrArrayLayers;
    total += blocksAcross(info, mipSize(desc.width, level)) * blocksAcross(info, mipSize(desc.height, level)) * depth * info.bytes;
  }
  return total * desc.sampleCount;
}

// name: [bytes, components, GL type, normalized, integer in the shader]
const VERTEX = {};
for (const [kind, size, type] of [['uint8', 1, 'UNSIGNED_BYTE'], ['sint8', 1, 'BYTE'], ['uint16', 2, 'UNSIGNED_SHORT'], ['sint16', 2, 'SHORT']]) {
  const bits = `${size * 8}`, sign = kind.startsWith('u') ? 'u' : 's';
  for (const n of [2, 4]) {
    VERTEX[`${kind}x${n}`] = [size * n, n, type, false, true];
    VERTEX[`${sign}norm${bits}x${n}`] = [size * n, n, type, true, false];
  }
}
for (const n of [2, 4]) VERTEX[`float16x${n}`] = [2 * n, n, 'HALF_FLOAT', false, false];
for (const [kind, type] of [['float32', 'FLOAT'], ['uint32', 'UNSIGNED_INT'], ['sint32', 'INT']]) {
  for (const n of [1, 2, 3, 4]) VERTEX[n === 1 ? kind : `${kind}x${n}`] = [4 * n, n, type, false, kind !== 'float32'];
}
VERTEX['unorm10-10-10-2'] = [4, 4, 'UNSIGNED_INT_2_10_10_10_REV', true, false];
export const VERTEX_FORMATS = Object.freeze(VERTEX);
