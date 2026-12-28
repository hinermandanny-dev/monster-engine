// The portable rules (plan.md section 5), one module for both backends: what WebGL2 cannot do is refused on WebGPU too.
// Each function takes a caller's descriptor and returns a private copy with every default filled in, or throws an RhiError
// that says which rule and which object. Nothing of the caller's descriptor is kept by reference except rhi objects and data.
import { BufferUsage, TextureUsage, ShaderStage, LIMITS, RhiError } from './types.js';
import { declaredBindings, misdeclared } from './declared.js';
import { formatInfo, maxMipLevels, mipSize, blocksAcross, coverable, SURFACE_BGRA, SURFACE_BGRA_CAN, VERTEX_FORMATS } from './formats.js';

const COMPARE = ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'];
const ADDRESS = ['clamp-to-edge', 'repeat', 'mirror-repeat'];
const FILTER = ['nearest', 'linear'];
const VIEW_DIMENSIONS = ['2d', '2d-array', 'cube', '3d'];
const TOPOLOGY = ['point-list', 'line-list', 'line-strip', 'triangle-list', 'triangle-strip'];
const FACTORS = ['zero', 'one', 'src', 'one-minus-src', 'src-alpha', 'one-minus-src-alpha', 'dst', 'one-minus-dst', 'dst-alpha',
  'one-minus-dst-alpha', 'src-alpha-saturated', 'constant', 'one-minus-constant'];
const BLEND_OPS = ['add', 'subtract', 'reverse-subtract', 'min', 'max'];
const STENCIL_OPS = ['keep', 'zero', 'replace', 'invert', 'increment-clamp', 'decrement-clamp', 'increment-wrap', 'decrement-wrap'];
const USER_BUFFER = BufferUsage.COPY_SRC | BufferUsage.COPY_DST | BufferUsage.INDEX | BufferUsage.VERTEX | BufferUsage.UNIFORM |
  BufferUsage.STORAGE | BufferUsage.INDIRECT;
const USER_TEXTURE = TextureUsage.COPY_SRC | TextureUsage.COPY_DST | TextureUsage.TEXTURE_BINDING | TextureUsage.STORAGE_BINDING |
  TextureUsage.RENDER_ATTACHMENT;
const MAX_BUFFER = 256 * 1024 * 1024;
// Kept: what is looked up on a path that runs every frame makes nothing.
const VIEW_FIELDS = ['label', 'dimension', 'baseMipLevel', 'mipLevelCount', 'baseArrayLayer', 'arrayLayerCount', 'aspect'];
const ASPECTS = ['all', 'depth-only'], NOTHING = Object.freeze({});
const WRITE_DESTINATION = ['texture', 'mipLevel', 'origin', 'aspect'], WRITE_LAYOUT = ['offset', 'bytesPerRow', 'rowsPerImage'];
const MAIN = /\bvoid\s+main\s*\(\s*(?:void\s*)?\)/g;

const fail = (code, label, message) => { throw new RhiError(code, message, label); };
const whole = (v, min, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(v) && v >= min && v <= max;

// A misspelt field would otherwise be silently the default.
function fields(value, label, what, names) {
  if (!value || typeof value !== 'object') fail('descriptor', label, `${what} must be an object`);
  for (const name in value) if (!names.includes(name)) fail('unknown-field', label, `${what} has no field "${name}"`);
}
function labelled(desc, names, what) {
  const label = typeof desc?.label === 'string' ? desc.label : '';
  if (!label) fail('label', '', `a ${what} needs a label`);
  fields(desc, label, what, ['label', ...names]);
  return label;
}
function oneOf(value, list, label, what) {
  if (!list.includes(value)) fail('enum', label, `${what} "${value}" is not one of ${list.join(', ')}`);
  return value;
}
function restorer(desc, label) {
  if (desc.restore !== undefined && typeof desc.restore !== 'function') fail('descriptor', label, 'restore must be a function');
  return desc.restore;
}

// caps: the backend's flags. support: formatSupport(). isLive(object, kind): a live object of this rhi.
export function createValidator({ backend, caps, support, isLive, surfaceFormat }) {
  const live = (object, kind, label, what) => {
    if (!isLive(object, kind)) fail('destroyed', label, `${what} is not a live ${kind} of this rhi`);
    return object;
  };
  const need = (flag, label, what) => { if (!caps[flag]) fail('unsupported', label, `${what} needs caps.${flag}, which ${backend} here does not have`); };
  const format = (name, label) => {
    if (name === SURFACE_BGRA.name && surfaceFormat === name) return { info: SURFACE_BGRA, can: SURFACE_BGRA_CAN };
    const info = formatInfo(name), can = support.get(name);
    if (!info || !can) fail('format', label, info ? `format ${name} is not supported by this device` : `there is no format "${name}"`);
    return { info, can };
  };

  function buffer(desc) {
    const label = labelled(desc, ['size', 'usage', 'indexFormat', 'restore'], 'buffer');
    const { size, usage, indexFormat } = desc;
    if (!whole(size, 4, MAX_BUFFER) || size % 4) fail('size', label, `size ${size} must be a multiple of 4 from 4 to ${MAX_BUFFER}`);
    if (!whole(usage, 1) || (usage & ~USER_BUFFER)) fail('usage', label, `usage ${usage} is empty or holds a flag the rhi keeps for itself`);
    if ((usage & BufferUsage.INDEX) && (usage & (BufferUsage.VERTEX | BufferUsage.UNIFORM))) {
      fail('index-usage', label, 'an index buffer cannot also hold vertices or uniforms (WebGL2)');
    }
    if (usage & BufferUsage.STORAGE) need('storageBuffers', label, 'a storage buffer');
    if (usage & BufferUsage.INDIRECT) need('indirect', label, 'an indirect buffer');
    if (usage & BufferUsage.INDEX) oneOf(indexFormat, ['uint16', 'uint32'], label, 'indexFormat of an index buffer');
    else if (indexFormat !== undefined) fail('index-format', label, 'only an index buffer has an indexFormat');
    return { label, size, usage, indexFormat, restore: restorer(desc, label) };
  }

  function texture(desc) {
    const label = labelled(desc, ['size', 'format', 'dimension', 'textureBindingViewDimension', 'mipLevelCount', 'sampleCount', 'usage', 'mipmaps', 'restore'], 'texture');
    const { info, can } = format(desc.format, label);
    let size = desc.size;
    if (size && !Array.isArray(size)) {
      fields(size, label, 'size', ['width', 'height', 'depthOrArrayLayers']);
      size = [size.width, size.height ?? 1, size.depthOrArrayLayers ?? 1];
    }
    const [width, height = 1, depthOrArrayLayers = 1] = size ?? [];
    const dimension = oneOf(desc.dimension ?? '2d', ['2d', '3d'], label, 'dimension');
    const max = dimension === '3d' ? LIMITS.textureSize3d : LIMITS.textureSize2d;
    const maxDepth = dimension === '3d' ? LIMITS.textureSize3d : LIMITS.textureLayers;
    if (!whole(width, 1, max) || !whole(height, 1, max) || !whole(depthOrArrayLayers, 1, maxDepth)) {
      fail('size', label, `size ${width}x${height}x${depthOrArrayLayers} is outside ${max}x${max}x${maxDepth}`);
    }
    const binding = oneOf(desc.textureBindingViewDimension ?? (dimension === '3d' ? '3d' : depthOrArrayLayers > 1 ? '2d-array' : '2d'),
      VIEW_DIMENSIONS, label, 'textureBindingViewDimension');
    if ((binding === '3d') !== (dimension === '3d')) fail('view-dimension', label, `a ${dimension} texture cannot be bound as ${binding}`);
    if (binding === '2d' && depthOrArrayLayers !== 1) fail('view-dimension', label, `${depthOrArrayLayers} layers cannot be bound as 2d`);
    if (binding === 'cube' && (depthOrArrayLayers !== 6 || width !== height)) fail('view-dimension', label, 'a cube is six square layers');

    const mipLevelCount = desc.mipLevelCount ?? 1;
    const most = maxMipLevels(width, height, dimension === '3d' ? depthOrArrayLayers : 1);
    if (!whole(mipLevelCount, 1, most)) fail('mips', label, `mipLevelCount ${mipLevelCount} is outside 1 to ${most}`);
    const usage = desc.usage;
    if (!whole(usage, 1) || (usage & ~USER_TEXTURE)) fail('usage', label, `usage ${usage} is empty or unknown`);
    if (info === SURFACE_BGRA && usage !== TextureUsage.RENDER_ATTACHMENT) fail('surface-format', label, `a texture of the screen's ${info.name} is an attachment only`);
    if (info.compressed) {
      if (usage & (TextureUsage.RENDER_ATTACHMENT | TextureUsage.STORAGE_BINDING)) fail('compressed-usage', label, 'a compressed texture is only sampled and copied');
      if (dimension === '3d') fail('compressed-3d', label, 'a compressed texture cannot be 3d');
      if (width % info.block || height % info.block) fail('block-size', label, `${width}x${height} is not a multiple of the ${info.block}x${info.block} block`);
      if (binding === '2d-array' && !info.arrays) fail('no-arrays', label, `${info.name} cannot be an array (Firefox's WebGL2)`);
    }
    if (info.depth && dimension === '3d') fail('depth-3d', label, 'a depth texture cannot be 3d');
    if ((usage & TextureUsage.RENDER_ATTACHMENT) && !can.renderable) fail('not-renderable', label, `${info.name} cannot be rendered into here`);
    if (usage & TextureUsage.STORAGE_BINDING) {
      need('storageTextures', label, 'a storage texture');
      if (!can.storage) fail('not-storage', label, `${info.name} cannot be a storage texture`);
    }
    const sampleCount = desc.sampleCount ?? 1;
    if (sampleCount !== 1) {
      if (sampleCount !== 4) fail('sample-count', label, `sampleCount ${sampleCount} is not 1 or 4`);
      if (usage !== TextureUsage.RENDER_ATTACHMENT) fail('msaa-usage', label, 'a multisampled texture is an attachment only (WebGL2)');
      if (dimension !== '2d' || depthOrArrayLayers !== 1 || mipLevelCount !== 1) fail('msaa-shape', label, 'a multisampled texture is 2d with one layer and one level');
      if (!can.msaa) fail('not-msaa', label, `${info.name} cannot be multisampled`);
    }
    // Ours, not WebGPU's: the lower levels of this texture are made by generateMipmaps, which draws each from the one above.
    const mipmaps = !!desc.mipmaps;
    if (mipmaps) {
      const both = TextureUsage.TEXTURE_BINDING | TextureUsage.RENDER_ATTACHMENT;
      if (info.compressed || info.depth || info.sample === 'uint') fail('mipmap-format', label, `no mip levels are made for ${info.name}: it is not averaged`);
      if ((usage & both) !== both) fail('usage', label, 'a texture with mipmaps is sampled and drawn into (TEXTURE_BINDING and RENDER_ATTACHMENT)');
    }
    return { label, width, height, depthOrArrayLayers, format: info.name, dimension, textureBindingViewDimension: binding,
      mipLevelCount, sampleCount, usage, mipmaps, restore: restorer(desc, label) };
  }

  // A view is either what a shader samples (the declared dimension, every layer; the levels may be narrowed) or one layer of
  // one level to draw into. WebGL2 has nothing in between.
  // Fills `out` with what the view is.
  function view(tex, desc = NOTHING, out = {}) {
    const d = tex.record.desc, label = d.label;
    fields(desc, label, 'view', VIEW_FIELDS);
    const dimension = oneOf(desc.dimension ?? d.textureBindingViewDimension, VIEW_DIMENSIONS, label, 'view dimension');
    const layers = d.dimension === '3d' ? 1 : d.depthOrArrayLayers;
    const baseMipLevel = desc.baseMipLevel ?? 0, mipLevelCount = desc.mipLevelCount ?? d.mipLevelCount - baseMipLevel;
    const baseArrayLayer = desc.baseArrayLayer ?? 0;
    const arrayLayerCount = desc.arrayLayerCount ?? (dimension === '2d' || dimension === '3d' ? 1 : dimension === 'cube' ? 6 : layers - baseArrayLayer);
    if (!whole(baseMipLevel, 0) || !whole(mipLevelCount, 1) || baseMipLevel + mipLevelCount > d.mipLevelCount) fail('view-range', label, 'the view leaves the mip chain');
    if (!whole(baseArrayLayer, 0) || !whole(arrayLayerCount, 1) || baseArrayLayer + arrayLayerCount > layers) fail('view-range', label, 'the view leaves the layers');
    const sampled = dimension === d.textureBindingViewDimension && baseArrayLayer === 0 && arrayLayerCount === layers;
    // One layer of one level; a 3d texture is drawn into one slice at a time, named by the attachment's depthSlice.
    const target = dimension === d.dimension && arrayLayerCount === 1 && mipLevelCount === 1;
    if (!sampled && !target) fail('view-shape', label, 'a view covers all layers as declared, or is one layer of one level to draw into');
    const aspect = oneOf(desc.aspect ?? 'all', ASPECTS, label, 'aspect');
    if (aspect === 'depth-only' && !formatInfo(d.format).depth) fail('aspect', label, `${d.format} has no depth`);
    out.label = desc.label ?? label;
    out.dimension = dimension;
    out.baseMipLevel = baseMipLevel;
    out.mipLevelCount = mipLevelCount;
    out.baseArrayLayer = baseArrayLayer;
    out.arrayLayerCount = arrayLayerCount;
    out.aspect = aspect;
    out.sampled = sampled;
    return out;
  }

  function sampler(desc) {
    const label = labelled(desc, ['addressModeU', 'addressModeV', 'addressModeW', 'magFilter', 'minFilter', 'mipmapFilter',
      'lodMinClamp', 'lodMaxClamp', 'compare', 'maxAnisotropy'], 'sampler');
    const out = { label };
    for (const name of ['addressModeU', 'addressModeV', 'addressModeW']) out[name] = oneOf(desc[name] ?? 'clamp-to-edge', ADDRESS, label, name);
    for (const name of ['magFilter', 'minFilter', 'mipmapFilter']) out[name] = oneOf(desc[name] ?? 'nearest', FILTER, label, name);
    out.lodMinClamp = desc.lodMinClamp ?? 0;
    out.lodMaxClamp = desc.lodMaxClamp ?? 32;
    if (!(Number.isFinite(out.lodMaxClamp) && out.lodMinClamp >= 0 && out.lodMaxClamp >= out.lodMinClamp)) fail('lod', label, 'needs 0 <= lodMinClamp <= lodMaxClamp, both finite');
    if (desc.compare !== undefined) out.compare = oneOf(desc.compare, COMPARE, label, 'compare');
    out.maxAnisotropy = desc.maxAnisotropy ?? 1;
    if (!whole(out.maxAnisotropy, 1, 16)) fail('anisotropy', label, `maxAnisotropy ${out.maxAnisotropy} is outside 1 to 16`);
    if (out.maxAnisotropy > 1 && [out.magFilter, out.minFilter, out.mipmapFilter].includes('nearest')) fail('anisotropy', label, 'anisotropy needs linear filters');
    return out;
  }

  function layoutEntry(e, label) {
    fields(e, label, 'layout entry', ['binding', 'visibility', 'buffer', 'sampler', 'texture', 'storageTexture']);
    if (!whole(e.binding, 0, 999)) fail('binding', label, `binding ${e.binding} is outside 0 to 999`);
    if (!whole(e.visibility, 1, 7)) fail('visibility', label, `binding ${e.binding} is visible to no stage or an unknown one`);
    const kinds = ['buffer', 'sampler', 'texture', 'storageTexture'].filter((k) => e[k] !== undefined);
    if (kinds.length !== 1) fail('binding', label, `binding ${e.binding} must be exactly one of buffer, sampler, texture, storageTexture`);
    const [kind] = kinds, out = { binding: e.binding, visibility: e.visibility };
    if (e.visibility & ShaderStage.COMPUTE) need('compute', label, 'compute visibility');
    if (kind === 'buffer') {
      fields(e.buffer, label, 'buffer', ['type', 'hasDynamicOffset', 'minBindingSize']);
      const type = oneOf(e.buffer.type ?? 'uniform', ['uniform', 'storage', 'read-only-storage'], label, 'buffer type');
      const minBindingSize = e.buffer.minBindingSize ?? 0;
      if (type !== 'uniform') {
        need('storageBuffers', label, 'a storage binding');
        if (!whole(minBindingSize, 0, LIMITS.storageBindingSize) || minBindingSize % 4) fail('storage-size', label, `binding ${e.binding}: minBindingSize ${minBindingSize} is not a multiple of 4`);
        if (type === 'storage' && (e.visibility & ShaderStage.VERTEX)) fail('storage-in-vertex', label, `binding ${e.binding}: a vertex shader only reads storage (read-only-storage)`);
      }
      // WebGL2 compares the block's size with this at link time, so a uniform binding states it.
      else if (!whole(minBindingSize, 16, LIMITS.uniformBindingSize) || minBindingSize % 16) {
        fail('uniform-size', label, `binding ${e.binding}: minBindingSize must be a multiple of 16 from 16 to ${LIMITS.uniformBindingSize}`);
      }
      out.buffer = { type, hasDynamicOffset: !!e.buffer.hasDynamicOffset, minBindingSize };
    } else if (kind === 'sampler') {
      fields(e.sampler, label, 'sampler', ['type']);
      out.sampler = { type: oneOf(e.sampler.type ?? 'filtering', ['filtering', 'non-filtering', 'comparison'], label, 'sampler type') };
    } else if (kind === 'texture') {
      fields(e.texture, label, 'texture', ['sampleType', 'viewDimension', 'multisampled']);
      if (e.texture.multisampled) fail('msaa-binding', label, 'a shader cannot read a multisampled texture (WebGL2)');
      out.texture = { sampleType: oneOf(e.texture.sampleType ?? 'float', ['float', 'unfilterable-float', 'depth', 'uint'], label, 'sampleType'),
        viewDimension: oneOf(e.texture.viewDimension ?? '2d', VIEW_DIMENSIONS, label, 'viewDimension'), multisampled: false };
    } else {
      need('storageTextures', label, 'a storage texture binding');
      fields(e.storageTexture, label, 'storageTexture', ['access', 'format', 'viewDimension']);
      if (!format(e.storageTexture.format, label).can.storage) fail('not-storage', label, `${e.storageTexture.format} cannot be a storage texture`);
      out.storageTexture = { access: oneOf(e.storageTexture.access ?? 'write-only', ['write-only', 'read-only', 'read-write'], label, 'access'),
        format: e.storageTexture.format, viewDimension: oneOf(e.storageTexture.viewDimension ?? '2d', ['2d', '2d-array', '3d'], label, 'viewDimension') };
      if (out.storageTexture.access !== 'read-only' && (e.visibility & ShaderStage.VERTEX)) fail('storage-in-vertex', label, `binding ${e.binding}: a vertex shader writes no storage texture`);
    }
    return out;
  }

  function bindGroupLayout(desc) {
    const label = labelled(desc, ['entries'], 'bind group layout');
    if (!Array.isArray(desc.entries)) fail('descriptor', label, 'entries must be an array');
    const entries = desc.entries.map((e) => layoutEntry(e, label)).sort((a, b) => a.binding - b.binding);
    for (let i = 1; i < entries.length; i++) if (entries[i].binding === entries[i - 1].binding) fail('binding', label, `binding ${entries[i].binding} appears twice`);
    return { label, entries };
  }

  function pipelineLayout(desc) {
    const label = labelled(desc, ['bindGroupLayouts'], 'pipeline layout');
    const layouts = [...(desc.bindGroupLayouts ?? [])];
    if (layouts.length > LIMITS.bindGroups) fail('bind-groups', label, `${layouts.length} bind groups, at most ${LIMITS.bindGroups}`);
    for (const l of layouts) live(l, 'bind-group-layout', label, 'a bind group layout');
    const entries = layouts.flatMap((l) => l.record.desc.entries);
    const dynamic = entries.filter((e) => e.buffer?.hasDynamicOffset).length;
    if (dynamic > LIMITS.dynamicOffsetsPerLayout) fail('dynamic-offsets', label, `${dynamic} dynamic offsets, at most ${LIMITS.dynamicOffsetsPerLayout}`);
    for (const stage of Object.values(ShaderStage)) {
      const count = (test) => entries.filter((e) => (e.visibility & stage) && test(e)).length;
      const over = (n, max, code, what) => { if (n > max) fail(code, label, `${n} ${what} in one stage, at most ${max}`); };
      over(count((e) => e.buffer?.type === 'uniform'), LIMITS.uniformBuffersPerStage, 'uniform-blocks', 'uniform buffers');
      over(count((e) => e.texture), LIMITS.texturesPerStage, 'textures', 'textures');
      over(count((e) => e.sampler), LIMITS.samplersPerStage, 'samplers', 'samplers');
      over(count((e) => e.buffer && e.buffer.type !== 'uniform'), LIMITS.storageBuffersPerStage, 'storage-buffers', 'storage buffers');
      over(count((e) => e.storageTexture), LIMITS.storageTexturesPerStage, 'storage-textures', 'storage textures');
    }
    return { label, bindGroupLayouts: layouts };
  }

  function bufferBinding(r, entry, label) {
    const at = `binding ${entry.binding}`;
    fields(r, label, at, ['buffer', 'offset', 'size']);
    const b = live(r.buffer, 'buffer', label, `the buffer of ${at}`).record.desc;
    const uniform = entry.buffer.type === 'uniform';
    if (!(b.usage & (uniform ? BufferUsage.UNIFORM : BufferUsage.STORAGE))) fail('usage', label, `${at}: ${b.label} was not made for this use`);
    const offset = r.offset ?? 0, size = r.size ?? b.size - offset;
    if (!whole(offset, 0) || offset % LIMITS.uniformOffsetAlignment) fail('offset-alignment', label, `${at}: offset ${offset} is not a multiple of ${LIMITS.uniformOffsetAlignment}`);
    if (!whole(size, 1) || offset + size > b.size) fail('range', label, `${at}: ${size} bytes at ${offset} leave ${b.label}`);
    if (!uniform && (size % 4 || size > LIMITS.storageBindingSize)) fail('storage-size', label, `${at}: size ${size} must be a multiple of 4 of at most ${LIMITS.storageBindingSize}`);
    if (uniform && (size > LIMITS.uniformBindingSize || size % 16)) fail('uniform-size', label, `${at}: size ${size} must be a multiple of 16 of at most ${LIMITS.uniformBindingSize}`);
    if (size < entry.buffer.minBindingSize) fail('binding-size', label, `${at}: ${size} bytes, the layout needs ${entry.buffer.minBindingSize}`);
    return { buffer: r.buffer, offset, size };
  }

  function viewBinding(v, entry, label) {
    const at = `binding ${entry.binding}`;
    if (v?.surface) fail('usage', label, `${at}: the surface is only drawn into`);
    if (!v?.texture) fail('resource', label, `${at} needs a texture view`);
    const t = live(v.texture, 'texture', label, `the texture of ${at}`).record.desc, info = formatInfo(t.format);
    if (!v.sampled) fail('view-shape', label, `${at}: this view is for drawing into, not for a shader`);
    if (entry.storageTexture) {
      if (!(t.usage & TextureUsage.STORAGE_BINDING)) fail('usage', label, `${at}: ${t.label} was not made for storage`);
      if (t.format !== entry.storageTexture.format || v.mipLevelCount !== 1) fail('sample-type', label, `${at}: a storage binding is one level of ${entry.storageTexture.format}`);
    } else {
      if (!(t.usage & TextureUsage.TEXTURE_BINDING)) fail('usage', label, `${at}: ${t.label} was not made to be sampled`);
      const allowed = info.depth ? ['depth', 'unfilterable-float'] : info.sample === 'uint' ? ['uint'] :
        support.get(info.name).filterable ? ['float', 'unfilterable-float'] : ['unfilterable-float'];
      if (!allowed.includes(entry.texture.sampleType)) fail('sample-type', label, `${at}: ${t.format} cannot be read as ${entry.texture.sampleType}`);
      if (info.stencil && v.aspect !== 'depth-only') fail('aspect', label, `${at}: sample ${t.format} through a depth-only view`);
    }
    const dimension = (entry.texture ?? entry.storageTexture).viewDimension;
    if (v.dimension !== dimension) fail('view-dimension', label, `${at}: a ${v.dimension} view where the layout says ${dimension}`);
    return v;
  }

  function samplerBinding(s, entry, label) {
    const d = live(s, 'sampler', label, `the sampler of binding ${entry.binding}`).record.desc, type = entry.sampler.type;
    if ((type === 'comparison') !== (d.compare !== undefined)) fail('sampler-type', label, `binding ${entry.binding}: ${d.label} does not fit a ${type} binding`);
    if (type === 'non-filtering' && [d.magFilter, d.minFilter, d.mipmapFilter].includes('linear')) fail('sampler-type', label, `binding ${entry.binding}: ${d.label} filters`);
    return s;
  }

  function bindGroup(desc) {
    const label = labelled(desc, ['layout', 'entries'], 'bind group');
    const layout = live(desc.layout, 'bind-group-layout', label, 'the layout');
    const given = new Map();
    for (const e of desc.entries ?? []) {
      fields(e, label, 'entry', ['binding', 'resource']);
      if (given.has(e.binding)) fail('bindings', label, `binding ${e.binding} is given twice`);
      given.set(e.binding, e.resource);
    }
    const want = layout.record.desc.entries;
    if (given.size !== want.length || want.some((e) => !given.has(e.binding))) {
      fail('bindings', label, `gives bindings ${[...given.keys()].join(' ')}, the layout has ${want.map((e) => e.binding).join(' ')}`);
    }
    const entries = want.map((entry) => {
      const r = given.get(entry.binding);
      const resource = entry.buffer ? bufferBinding(r, entry, label) : entry.sampler ? samplerBinding(r, entry, label) : viewBinding(r, entry, label);
      return { binding: entry.binding, resource };
    });
    return { label, layout, entries };
  }

  function shaderModule(desc) {
    const label = labelled(desc, ['wgsl', 'glsl', 'gl', 'usesVertexIndex'], 'shader module');
    if (typeof desc.wgsl !== 'string' || !desc.wgsl) fail('shader', label, 'wgsl is missing');
    let glsl = null, gl = null;
    if (desc.glsl) {
      fields(desc.glsl, label, 'glsl', ['vertex', 'fragment']);
      for (const [stage, source] of [['vertex', desc.glsl.vertex], ['fragment', desc.glsl.fragment]]) {
        if (stage === 'fragment' && source == null) continue;
        if (typeof source !== 'string' || (source.match(MAIN)?.length ?? 0) !== 1) fail('shader-main', label, `the ${stage} GLSL needs exactly one "void main()"`);
      }
      glsl = { vertex: desc.glsl.vertex, fragment: desc.glsl.fragment ?? null };
      fields(desc.gl, label, 'gl', ['blocks', 'textures', 'firstInstance']);
      const pair = (v) => (Array.isArray(v) && whole(v[0], 0, LIMITS.bindGroups - 1) && whole(v[1], 0, 999) ? [v[0], v[1]] : fail('shader', label, `[group, binding] expected, got ${JSON.stringify(v)}`));
      const blocks = Object.entries(desc.gl.blocks ?? {}).map(([name, at]) => [name, pair(at)]);
      const textures = Object.entries(desc.gl.textures ?? {}).map(([name, t]) => {
        fields(t, label, name, ['texture', 'sampler']);
        return [name, { texture: pair(t.texture), sampler: t.sampler ? pair(t.sampler) : null }];
      });
      if (textures.length > LIMITS.texturePairsPerProgram) fail('texture-pairs', label, `${textures.length} texture and sampler pairs, at most ${LIMITS.texturePairsPerProgram}`);
      gl = { blocks: Object.fromEntries(blocks), textures: Object.fromEntries(textures), firstInstance: desc.gl.firstInstance ?? null };
    }
    return { label, wgsl: desc.wgsl, glsl, gl, usesVertexIndex: !!desc.usesVertexIndex, declared: declaredBindings(desc.wgsl) };
  }

  function pipelineBase(desc, label, stage, module) {
    const layout = live(desc.layout, 'pipeline-layout', label, 'the layout (there is no "auto")');
    live(module, 'shader-module', label, `the ${stage} module`);
    const groups = layout.record.desc.bindGroupLayouts;
    for (const [at, declared] of module.record.desc.declared) {
      const [g, b] = at.split(',').map(Number), entry = groups[g]?.record.desc.entries.find((e) => e.binding === b);
      // A binding the layout leaves out may be one this pipeline's stages never use: that is for the link to say.
      const wrong = entry && misdeclared(declared, entry);
      if (wrong) fail('layout-mismatch', label, `group ${g}, binding ${b} of ${module.label}: ${wrong}`);
    }
    return layout;
  }

  function vertexBuffers(list, label) {
    if (list.length > LIMITS.vertexBuffers) fail('vertex-buffers', label, `${list.length} vertex buffers, at most ${LIMITS.vertexBuffers}`);
    const used = new Set();
    return list.map((b) => {
      fields(b, label, 'vertex buffer', ['arrayStride', 'stepMode', 'attributes']);
      const { arrayStride } = b;
      if (!whole(arrayStride, 4, LIMITS.vertexStride) || arrayStride % 4) fail('stride', label, `arrayStride ${arrayStride} must be a multiple of 4 from 4 to ${LIMITS.vertexStride}`);
      const attributes = b.attributes.map((a) => {
        fields(a, label, 'attribute', ['format', 'offset', 'shaderLocation']);
        const f = VERTEX_FORMATS[a.format];
        if (!f) fail('vertex-format', label, `there is no vertex format "${a.format}"`);
        if (!whole(a.offset, 0) || a.offset % Math.min(4, f[0]) || a.offset + f[0] > arrayStride) fail('attribute-range', label, `${a.format} at ${a.offset} is misaligned or leaves the stride`);
        if (!whole(a.shaderLocation, 0, LIMITS.vertexAttributes - 1) || used.has(a.shaderLocation)) fail('shader-location', label, `shaderLocation ${a.shaderLocation} is taken or too high`);
        used.add(a.shaderLocation);
        return { format: a.format, offset: a.offset, shaderLocation: a.shaderLocation };
      });
      return { arrayStride, stepMode: oneOf(b.stepMode ?? 'vertex', ['vertex', 'instance'], label, 'stepMode'), attributes };
    });
  }

  function blendPart(part = {}, label) {
    fields(part, label, 'blend', ['operation', 'srcFactor', 'dstFactor']);
    const out = { operation: oneOf(part.operation ?? 'add', BLEND_OPS, label, 'blend operation'),
      srcFactor: oneOf(part.srcFactor ?? 'one', FACTORS, label, 'srcFactor'), dstFactor: oneOf(part.dstFactor ?? 'zero', FACTORS, label, 'dstFactor') };
    if ((out.operation === 'min' || out.operation === 'max') && (out.srcFactor !== 'one' || out.dstFactor !== 'one')) fail('blend-minmax', label, `${out.operation} takes factors one and one`);
    return out;
  }

  function colorTargets(list, label) {
    if (list.length > LIMITS.colorTargets) fail('color-targets', label, `${list.length} color targets, at most ${LIMITS.colorTargets}`);
    let bytes = 0;
    const out = list.map((t) => {
      if (!t) fail('color-target', label, 'a color target cannot be empty');
      fields(t, label, 'color target', ['format', 'blend', 'writeMask']);
      const { info, can } = format(t.format, label);
      if (info.depth || !can.renderable) fail('not-renderable', label, `${info.name} cannot be a color target`);
      bytes += info.cost;
      const target = { format: info.name, writeMask: t.writeMask ?? 15 };
      if (!whole(target.writeMask, 0, 15)) fail('write-mask', label, `writeMask ${target.writeMask}`);
      if (t.blend) {
        if (!can.blendable) fail('not-blendable', label, `${info.name} cannot be blended into here`);
        fields(t.blend, label, 'blend', ['color', 'alpha']);
        target.blend = { color: blendPart(t.blend.color, label), alpha: blendPart(t.blend.alpha, label) };
      }
      return target;
    });
    if (bytes > LIMITS.colorBytesPerSample) fail('color-bytes', label, `${bytes} bytes per sample, at most ${LIMITS.colorBytesPerSample}`);
    const shared = (t) => JSON.stringify([t.blend ?? null, t.writeMask]);
    if (!caps.independentBlend && out.some((t) => shared(t) !== shared(out[0]))) fail('shared-blend', label, 'the targets need one blend state and write mask here');
    return out;
  }

  function stencilFace(face = {}, label) {
    fields(face, label, 'stencil face', ['compare', 'failOp', 'depthFailOp', 'passOp']);
    const out = { compare: oneOf(face.compare ?? 'always', COMPARE, label, 'stencil compare') };
    for (const name of ['failOp', 'depthFailOp', 'passOp']) out[name] = oneOf(face[name] ?? 'keep', STENCIL_OPS, label, name);
    return out;
  }

  function depthState(d, label) {
    fields(d, label, 'depthStencil', ['format', 'depthWriteEnabled', 'depthCompare', 'stencilFront', 'stencilBack', 'stencilReadMask',
      'stencilWriteMask', 'depthBias', 'depthBiasSlopeScale', 'depthBiasClamp']);
    const { info } = format(d.format, label);
    if (!info.depth) fail('format', label, `${info.name} is not a depth format`);
    if (typeof d.depthWriteEnabled !== 'boolean') fail('descriptor', label, 'depthStencil states depthWriteEnabled');
    const out = { format: info.name, depthWriteEnabled: d.depthWriteEnabled, depthCompare: oneOf(d.depthCompare, COMPARE, label, 'depthCompare'),
      stencilFront: stencilFace(d.stencilFront, label), stencilBack: stencilFace(d.stencilBack, label),
      stencilReadMask: d.stencilReadMask ?? 0xffffffff, stencilWriteMask: d.stencilWriteMask ?? 0xffffffff,
      depthBias: d.depthBias ?? 0, depthBiasSlopeScale: d.depthBiasSlopeScale ?? 0, depthBiasClamp: d.depthBiasClamp ?? 0 };
    const stencils = [out.stencilFront, out.stencilBack].some((f) => f.compare !== 'always' || f.failOp !== 'keep' || f.depthFailOp !== 'keep' || f.passOp !== 'keep');
    if (stencils && !info.stencil) fail('stencil', label, `${info.name} has no stencil`);
    // WebGPU takes a whole number here and would quietly cut a fraction off, which WebGL2 does not.
    if (!whole(out.depthBias, -0x80000000, 0x7fffffff) || !Number.isFinite(out.depthBiasSlopeScale) || !Number.isFinite(out.depthBiasClamp)) {
      fail('depth-bias', label, 'depthBias is a whole number, the slope scale and the clamp are finite');
    }
    if (!whole(out.stencilReadMask, 0, 0xffffffff) || !whole(out.stencilWriteMask, 0, 0xffffffff)) fail('stencil', label, 'the stencil masks are 32 bit whole numbers');
    if (out.depthBiasClamp && !caps.depthBiasClamp) fail('depth-bias-clamp', label, 'depthBiasClamp must be 0 here');
    return out;
  }

  // A texture that cannot be filtered, with a sampler that filters: WebGL2 reads black, WebGPU refuses.
  function pairs(module, layout, label) {
    const groups = layout.record.desc.bindGroupLayouts;
    const entry = ([g, b]) => groups[g]?.record.desc.entries.find((e) => e.binding === b);
    for (const [name, p] of Object.entries(module.record.desc.gl?.textures ?? {})) {
      const t = entry(p.texture), s = p.sampler && entry(p.sampler);
      if (!t?.texture || (p.sampler && !s?.sampler)) fail('layout-mismatch', label, `${name} is not where the layout says textures and samplers are`);
      if (s?.sampler.type === 'filtering' && t.texture.sampleType !== 'float') fail('depth-filtering', label, `${name}: a ${t.texture.sampleType} texture needs a non-filtering or comparison sampler`);
    }
    for (const [name, at] of Object.entries(module.record.desc.gl?.blocks ?? {})) {
      if (!entry(at)?.buffer) fail('layout-mismatch', label, `block ${name} is not where the layout says buffers are`);
    }
  }

  function renderPipeline(desc) {
    const label = labelled(desc, ['layout', 'vertex', 'fragment', 'primitive', 'depthStencil', 'multisample'], 'render pipeline');
    fields(desc.vertex, label, 'vertex', ['module', 'buffers']);
    const module = desc.vertex.module, layout = pipelineBase(desc, label, 'vertex', module);
    if (backend === 'webgl2' && !module.record.desc.glsl) fail('no-glsl', label, `${module.label} has no GLSL`);
    const out = { label, layout, vertex: { module, buffers: vertexBuffers(desc.vertex.buffers ?? [], label) } };
    if (desc.fragment) {
      fields(desc.fragment, label, 'fragment', ['module', 'targets']);
      if (desc.fragment.module !== module) fail('one-module', label, 'vertex and fragment come from one module (WebGL2 links them as one program)');
      if (module.record.desc.glsl && !module.record.desc.glsl.fragment) fail('shader', label, `${module.label} has no fragment GLSL`);
      out.fragment = { module, targets: colorTargets(desc.fragment.targets ?? [], label) };
    }
    const p = desc.primitive ?? {};
    fields(p, label, 'primitive', ['topology', 'stripIndexFormat', 'frontFace', 'cullMode']);
    out.primitive = { topology: oneOf(p.topology ?? 'triangle-list', TOPOLOGY, label, 'topology'),
      frontFace: oneOf(p.frontFace ?? 'ccw', ['ccw', 'cw'], label, 'frontFace'), cullMode: oneOf(p.cullMode ?? 'none', ['none', 'front', 'back'], label, 'cullMode') };
    if (p.stripIndexFormat !== undefined) {
      if (!out.primitive.topology.endsWith('-strip')) fail('strip', label, 'stripIndexFormat belongs to strips');
      out.primitive.stripIndexFormat = oneOf(p.stripIndexFormat, ['uint16', 'uint32'], label, 'stripIndexFormat');
    }
    if (desc.depthStencil) out.depthStencil = depthState(desc.depthStencil, label);
    const bias = out.depthStencil;
    if (bias && !out.primitive.topology.startsWith('triangle') && (bias.depthBias || bias.depthBiasSlopeScale || bias.depthBiasClamp)) {
      fail('depth-bias', label, `a ${out.primitive.topology} pipeline has no depth bias`);
    }
    if (!out.fragment?.targets.length && !out.depthStencil) fail('no-attachments', label, 'a pipeline draws into something');
    const m = desc.multisample ?? {};
    fields(m, label, 'multisample', ['count', 'mask', 'alphaToCoverageEnabled']);
    out.multisample = { count: m.count ?? 1, mask: m.mask ?? 0xffffffff, alphaToCoverageEnabled: !!m.alphaToCoverageEnabled };
    if (out.multisample.count !== 1 && out.multisample.count !== 4) fail('sample-count', label, `count ${out.multisample.count} is not 1 or 4`);
    if (out.multisample.mask !== 0xffffffff) fail('sample-mask', label, 'the sample mask is all ones (WebGL2)');
    if (out.multisample.alphaToCoverageEnabled && (out.multisample.count !== 4 || !out.fragment?.targets.length)) fail('alpha-to-coverage', label, 'alpha to coverage needs 4 samples and a color target');
    const first = out.multisample.alphaToCoverageEnabled && out.fragment.targets[0].format;
    if (first && !coverable(formatInfo(first))) {
      fail('alpha-to-coverage', label, `alpha to coverage takes the alpha of target 0, which ${first} has none of to give`);
    }
    pairs(module, layout, label);
    return out;
  }

  function computePipeline(desc) {
    const label = labelled(desc, ['layout', 'compute'], 'compute pipeline');
    need('compute', label, 'a compute pipeline');
    fields(desc.compute, label, 'compute', ['module']);
    const layout = pipelineBase(desc, label, 'compute', desc.compute.module);
    return { label, layout, compute: { module: desc.compute.module } };
  }

  // bytes: a Uint8Array; what is written is `length` of it from `from`.
  function writeBuffer(target, offset, bytes, from, length, checkIndices) {
    const d = live(target, 'buffer', target?.label ?? '', 'the target of writeBuffer').record.desc, label = d.label;
    if (!(d.usage & BufferUsage.COPY_DST)) fail('usage', label, 'was not made to be written (COPY_DST)');
    if (!whole(from, 0) || !whole(length, 0) || from + length > bytes.length) fail('data-size', label, `${length} bytes from ${from} leave the data's ${bytes.length}`);
    if (!whole(offset, 0) || offset % 4 || length % 4) fail('alignment', label, `${length} bytes at ${offset}: both are multiples of 4`);
    if (offset + length > d.size) fail('range', label, `${length} bytes at ${offset} leave the ${d.size} byte buffer`);
    if (checkIndices && (d.usage & BufferUsage.INDEX)) {
      const width = d.indexFormat === 'uint16' ? 2 : 4;
      for (let i = 0; i < length; i += width) {
        let k = 0;
        while (k < width && bytes[from + i + k] === 255) k++;
        if (k === width) fail('restart-index', label, `index ${(offset + i) / width} is the largest ${d.indexFormat}, which WebGL2 always reads as "restart"`);
      }
    }
  }

  // Fills `out` with the region, every default filled in, in texels, and the layout in bytes. -> out
  function writeTexture(dst, bytes, layout, size, out) {
    fields(dst, '', 'destination', WRITE_DESTINATION);
    const d = live(dst.texture, 'texture', dst.texture?.label ?? '', 'the target of writeTexture').record.desc, label = d.label;
    const info = formatInfo(d.format);
    if (!(d.usage & TextureUsage.COPY_DST)) fail('usage', label, 'was not made to be written (COPY_DST)');
    if (info.depth) fail('depth-write', label, 'a depth texture cannot be written');
    const mipLevel = dst.mipLevel ?? 0;
    if (!whole(mipLevel, 0, d.mipLevelCount - 1)) fail('range', label, `there is no level ${mipLevel}`);
    const origin = dst.origin, listed = Array.isArray(origin), sized = Array.isArray(size);
    const x = (listed ? origin[0] : origin?.x) ?? 0, y = (listed ? origin[1] : origin?.y) ?? 0, z = (listed ? origin[2] : origin?.z) ?? 0;
    const width = sized ? size[0] : size?.width, height = (sized ? size[1] : size?.height) ?? 1, depth = (sized ? size[2] : size?.depthOrArrayLayers) ?? 1;
    const levelWidth = blocksAcross(info, mipSize(d.width, mipLevel)) * info.block;
    const levelHeight = blocksAcross(info, mipSize(d.height, mipLevel)) * info.block;
    const levelDepth = d.dimension === '3d' ? mipSize(d.depthOrArrayLayers, mipLevel) : d.depthOrArrayLayers;
    if (!whole(x, 0) || !whole(y, 0) || !whole(z, 0) || !whole(width, 1) || !whole(height, 1) || !whole(depth, 1) ||
        x + width > levelWidth || y + height > levelHeight || z + depth > levelDepth) {
      fail('range', label, `${width}x${height}x${depth} at ${x},${y},${z} leaves level ${mipLevel} (${levelWidth}x${levelHeight}x${levelDepth})`);
    }
    if (x % info.block || y % info.block || width % info.block || height % info.block) fail('block-align', label, `a write of ${d.format} moves whole blocks`);
    if (info.wholeLevels && (width !== levelWidth || height !== levelHeight)) fail('whole-level', label, `${d.format} is written a whole level at a time (Firefox's WebGL2)`);
    fields(layout, label, 'layout', WRITE_LAYOUT);
    const rows = height / info.block, rowBytes = (width / info.block) * info.bytes;
    const offset = layout.offset ?? 0;
    if (layout.bytesPerRow === undefined && (rows > 1 || depth > 1)) fail('row-bytes', label, 'bytesPerRow is needed for more than one row');
    const bytesPerRow = layout.bytesPerRow ?? rowBytes, rowsPerImage = layout.rowsPerImage ?? rows;
    // Whole texels, because WebGL2 states a row's length in texels.
    if (!whole(bytesPerRow, rowBytes) || bytesPerRow % info.bytes) fail('row-bytes', label, `bytesPerRow ${bytesPerRow} must hold ${rowBytes} bytes in whole ${info.bytes} byte texels`);
    if (!whole(rowsPerImage, rows)) fail('rows-per-image', label, `rowsPerImage ${rowsPerImage} is less than the ${rows} rows written`);
    const needed = (depth - 1) * bytesPerRow * rowsPerImage + (rows - 1) * bytesPerRow + rowBytes;
    if (!whole(offset, 0) || offset + needed > bytes.byteLength) fail('data-size', label, `needs ${needed} bytes at ${offset}, the data has ${bytes.byteLength}`);
    out.mipLevel = mipLevel;
    out.x = x;
    out.y = y;
    out.z = z;
    out.width = width;
    out.height = height;
    out.depth = depth;
    out.offset = offset;
    out.bytesPerRow = bytesPerRow;
    out.rowsPerImage = rowsPerImage;
    out.needed = needed;
    out.aspect = dst.aspect ?? 'all';
    return out;
  }

  return { buffer, texture, view, sampler, bindGroupLayout, pipelineLayout, bindGroup, shaderModule, renderPipeline, computePipeline, writeBuffer, writeTexture };
}
