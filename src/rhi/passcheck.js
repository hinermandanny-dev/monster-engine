// The rules of passes, draws and readbacks (plan.md sections 5 and 10), the same for both backends. The pass and draw checks
// run only when validating; they allocate nothing that a passing frame keeps, and write what they learn into the caller's
// `target` (the attachments of the open pass) instead of returning new objects.
import { BufferUsage, TextureUsage, LIMITS, RhiError } from './types.js';
import { formatInfo, mipSize, resolvable, VERTEX_FORMATS } from './formats.js';

const fail = (code, label, message) => { throw new RhiError(code, message, label); };
const whole = (v, min = 0, max = 0xffffffff) => Number.isInteger(v) && v >= min && v <= max;
const PASS_FIELDS = ['label', 'colorAttachments', 'depthStencilAttachment', 'timer'];
const COMPUTE_PASS_FIELDS = ['label', 'timer'];
const COLOR_FIELDS = ['view', 'depthSlice', 'resolveTarget', 'clearValue', 'loadOp', 'storeOp'];
const DEPTH_FIELDS = ['view', 'depthClearValue', 'depthLoadOp', 'depthStoreOp', 'stencilClearValue', 'stencilLoadOp', 'stencilStoreOp'];
const LOAD = ['load', 'clear'];
const STORE = ['store', 'discard'];

function fields(value, label, what, names) {
  if (!value || typeof value !== 'object') fail('descriptor', label, `${what} must be an object`);
  for (const name in value) if (!names.includes(name)) fail('unknown-field', label, `${what} has no field "${name}"`);
}
// The name under which rhi.timings gives a pass's milliseconds.
function timerName(desc, label) {
  if (desc.timer !== undefined && (typeof desc.timer !== 'string' || !desc.timer)) fail('timer', label, 'timer is a name');
}
function op(value, list, label, what) {
  if (!list.includes(value)) fail('enum', label, `${what} "${value}" is not one of ${list.join(', ')}`);
}
export function checkColor(c, label, what) {
  const ok = Array.isArray(c) ? c.length === 4 && c.every(Number.isFinite)
    : !!c && Number.isFinite(c.r) && Number.isFinite(c.g) && Number.isFinite(c.b) && Number.isFinite(c.a);
  if (!ok) fail('color', label, `${what} is four finite numbers, as [r, g, b, a] or { r, g, b, a }`);
}

// What the open pass draws into.
export const newTarget = () => ({ label: '', width: 0, height: 0, samples: 0, colors: [], depth: '', textures: [], levels: [], layers: [] });

// isLive(object, kind): a live object of this rhi. surface(): the surface's view, or null.
export function createPassValidator({ isLive, surface }) {
  const isSurface = (view) => view !== null && view === surface();

  // A view to draw into: the surface, or one layer of one level of a live texture that was made to be drawn into.
  function attachment(view, target, label, what, depth, slice) {
    const volume = view?.dimension === '3d';
    if (!isSurface(view)) {
      if (!view?.texture || !isLive(view.texture, 'texture')) fail('destroyed', label, `${what} is not a view of a live texture`);
      if (!(view.texture.usage & TextureUsage.RENDER_ATTACHMENT)) fail('usage', label, `${what}: ${view.texture.label} was not made to be drawn into`);
      if ((view.dimension !== '2d' && !volume) || view.arrayLayerCount !== 1 || view.mipLevelCount !== 1) fail('view-shape', label, `${what} is one layer of one level`);
    }
    const texture = view.texture, info = formatInfo(texture.format);
    if (volume) {
      const slices = mipSize(texture.depthOrArrayLayers, view.baseMipLevel);
      if (!whole(slice, 0, slices - 1)) fail('depth-slice', label, `${what}: a 3d view is drawn into one slice, depthSlice 0 to ${slices - 1}`);
    } else if (slice !== undefined) fail('depth-slice', label, `${what}: only a 3d view has a depthSlice`);
    const layer = volume ? slice : view.baseArrayLayer;
    // WebGPU attaches every aspect a format has; WebGL2 would not notice.
    if (info?.stencil && view.aspect !== 'all') fail('aspect', label, `${what}: ${texture.format} is drawn into with its stencil, through a view of all aspects`);
    if (!!info?.depth !== depth) fail('format', label, `${what}: ${texture.format} is ${depth ? 'not ' : ''}a depth format`);
    const width = mipSize(texture.width, view.baseMipLevel), height = mipSize(texture.height, view.baseMipLevel);
    if (!target.samples) { target.width = width; target.height = height; target.samples = texture.sampleCount; }
    else if (width !== target.width || height !== target.height) fail('attachment-size', label, `${what} is ${width}x${height}, the others ${target.width}x${target.height}`);
    else if (texture.sampleCount !== target.samples) fail('attachment-samples', label, `${what} has ${texture.sampleCount} samples, the others ${target.samples}`);
    for (let i = 0; i < target.textures.length; i++) {
      if (target.textures[i] === texture && target.levels[i] === view.baseMipLevel && target.layers[i] === layer) {
        fail('attachment-twice', label, `${what} is attached already`);
      }
    }
    target.textures.push(texture);
    target.levels.push(view.baseMipLevel);
    target.layers.push(layer);
  }

  function renderPass(desc, target) {
    const label = typeof desc?.label === 'string' ? desc.label : '';
    if (!label) fail('label', '', 'a render pass needs a label');
    fields(desc, label, 'render pass', PASS_FIELDS);
    timerName(desc, label);
    target.label = label;
    target.samples = 0;
    target.depth = '';
    target.colors.length = 0;
    target.textures.length = 0;
    target.levels.length = 0;
    target.layers.length = 0;
    const colors = desc.colorAttachments ?? [];
    if (!Array.isArray(colors) || colors.length > LIMITS.colorTargets) fail('color-targets', label, `colorAttachments is an array of at most ${LIMITS.colorTargets}`);
    for (let i = 0; i < colors.length; i++) {
      const a = colors[i], what = `color attachment ${i}`;
      fields(a, label, what, COLOR_FIELDS);
      attachment(a.view, target, label, what, false, a.depthSlice);
      target.colors.push(a.view.texture.format);
      op(a.loadOp, LOAD, label, `${what}: loadOp`);
      op(a.storeOp, STORE, label, `${what}: storeOp`);
      if (a.clearValue !== undefined) checkColor(a.clearValue, label, `${what}: clearValue`);
    }
    let bytes = 0;
    for (let i = 0; i < target.colors.length; i++) bytes += formatInfo(target.colors[i]).cost;
    if (bytes > LIMITS.colorBytesPerSample) fail('color-bytes', label, `${bytes} bytes per sample, at most ${LIMITS.colorBytesPerSample}`);
    const d = desc.depthStencilAttachment;
    if (d) {
      fields(d, label, 'depth attachment', DEPTH_FIELDS);
      attachment(d.view, target, label, 'the depth attachment', true);
      target.depth = d.view.texture.format;
      op(d.depthLoadOp, LOAD, label, 'depthLoadOp');
      op(d.depthStoreOp, STORE, label, 'depthStoreOp');
      if (d.depthLoadOp === 'clear' && !(d.depthClearValue >= 0 && d.depthClearValue <= 1)) fail('depth-clear', label, 'a depth clear needs depthClearValue from 0 to 1');
      if (formatInfo(target.depth).stencil) {
        op(d.stencilLoadOp, LOAD, label, 'stencilLoadOp');
        op(d.stencilStoreOp, STORE, label, 'stencilStoreOp');
        if (d.stencilClearValue !== undefined && !whole(d.stencilClearValue, 0, 255)) fail('stencil-clear', label, 'stencilClearValue is 0 to 255');
      } else if (d.stencilLoadOp !== undefined || d.stencilStoreOp !== undefined) fail('stencil', label, `${target.depth} has no stencil`);
    }
    if (!target.samples) fail('no-attachments', label, 'a pass draws into something');
    for (let i = 0; i < colors.length; i++) {
      const to = colors[i].resolveTarget;
      if (to === undefined) continue;
      const what = `resolve target ${i}`, from = colors[i].view.texture;
      if (target.samples !== 4) fail('resolve', label, `${what}: only a multisampled attachment is resolved`);
      if (!resolvable(formatInfo(from.format))) fail('resolve', label, `${what}: ${from.format} is not resolved (WebGPU)`);
      if (!isSurface(to)) {
        if (!to?.texture || !isLive(to.texture, 'texture')) fail('destroyed', label, `${what} is not a view of a live texture`);
        if (!(to.texture.usage & TextureUsage.RENDER_ATTACHMENT)) fail('usage', label, `${what}: ${to.texture.label} was not made to be drawn into`);
        if (to.dimension !== '2d' || to.arrayLayerCount !== 1 || to.mipLevelCount !== 1) fail('view-shape', label, `${what} is one layer of one level`);
      }
      const width = mipSize(to.texture.width, to.baseMipLevel), height = mipSize(to.texture.height, to.baseMipLevel);
      if (to.texture.sampleCount !== 1 || to.texture.format !== from.format || width !== target.width || height !== target.height) {
        fail('resolve', label, `${what} is one sample of ${from.format}, ${target.width}x${target.height}`);
      }
      // A texture both resolved into and drawn or resolved into already would be written twice.
      for (let j = 0; j < target.textures.length; j++) {
        if (target.textures[j] === to.texture && target.levels[j] === to.baseMipLevel && target.layers[j] === to.baseArrayLayer) fail('attachment-twice', label, `${what} is attached already`);
      }
      target.textures.push(to.texture);
      target.levels.push(to.baseMipLevel);
      target.layers.push(to.baseArrayLayer);
    }
  }

  // A compute pass has no attachments: what its draws are checked against stays empty.
  function computePass(desc, target) {
    const label = typeof desc?.label === 'string' ? desc.label : '';
    if (!label) fail('label', '', 'a compute pass needs a label');
    fields(desc, label, 'compute pass', COMPUTE_PASS_FIELDS);
    timerName(desc, label);
    target.label = label;
    target.textures.length = 0;
    target.levels.length = 0;
    target.layers.length = 0;
  }

  function computePipeline(p, label) {
    if (!isLive(p, 'compute-pipeline')) fail('destroyed', label, 'setPipeline: not a live compute pipeline of this rhi');
  }

  function pipeline(p, target) {
    if (!isLive(p, 'render-pipeline')) fail('destroyed', target.label, 'setPipeline: not a live render pipeline of this rhi');
    const d = p.record.desc, targets = d.fragment?.targets ?? [];
    const mismatch = (what) => fail('pipeline-mismatch', d.label, `${what} of pass ${target.label}`);
    if (targets.length !== target.colors.length) mismatch(`has ${targets.length} color targets, not the ${target.colors.length}`);
    for (let i = 0; i < targets.length; i++) if (targets[i].format !== target.colors[i]) mismatch(`target ${i} is ${targets[i].format}, not the ${target.colors[i]}`);
    if ((d.depthStencil?.format ?? '') !== target.depth) mismatch(`depth is ${d.depthStencil?.format ?? 'none'}, not the ${target.depth || 'none'}`);
    if (d.multisample.count !== target.samples) mismatch(`has ${d.multisample.count} samples, not the ${target.samples}`);
  }

  function bindGroup(index, group, offsets, start, count, label, target) {
    if (!whole(index, 0, LIMITS.bindGroups - 1)) fail('bind-groups', label, `there is no bind group ${index}`);
    if (!isLive(group, 'bind-group')) fail('destroyed', label, `bind group ${index} is not a live bind group of this rhi`);
    const d = group.record.desc, entries = d.layout.record.desc.entries;
    if (count && !(whole(start) && start + count <= offsets.length)) fail('dynamic-offsets', d.label, `offsets ${start} to ${start + count} leave the array`);
    let n = 0;
    for (let i = 0; i < entries.length; i++) {
      if (!entries[i].buffer?.hasDynamicOffset) continue;
      if (n < count) {
        const offset = offsets[start + n], bound = d.entries[i].resource;
        if (offset % LIMITS.uniformOffsetAlignment) fail('offset-alignment', d.label, `dynamic offset ${offset} is not a multiple of ${LIMITS.uniformOffsetAlignment}`);
        if (bound.offset + offset + bound.size > bound.buffer.size) fail('range', d.label, `dynamic offset ${offset} leaves ${bound.buffer.label}`);
      }
      n++;
    }
    if (n !== count) fail('dynamic-offsets', d.label, `the layout has ${n} dynamic offsets, ${count} were given`);
    // WebGPU counts what a pass has had set as used by it, whether or not a pipeline ever looks at that index.
    sampled(group, target);
  }

  function vertexBuffer(slot, buffer, offset, size, label) {
    if (!whole(slot, 0, LIMITS.vertexBuffers - 1)) fail('vertex-buffers', label, `there is no vertex buffer slot ${slot}`);
    if (!isLive(buffer, 'buffer')) fail('destroyed', label, `vertex buffer ${slot} is not a live buffer of this rhi`);
    if (!(buffer.usage & BufferUsage.VERTEX)) fail('usage', buffer.label, 'was not made to hold vertices');
    if (!whole(offset) || offset % 4 || !whole(size) || offset + size > buffer.size) fail('range', buffer.label, `vertex buffer ${slot}: ${size} bytes at ${offset}`);
  }

  function indexBuffer(buffer, format, offset, size, label) {
    if (!isLive(buffer, 'buffer')) fail('destroyed', label, 'the index buffer is not a live buffer of this rhi');
    if (!(buffer.usage & BufferUsage.INDEX)) fail('usage', buffer.label, 'was not made to hold indices');
    const own = buffer.record.desc.indexFormat;
    if (format !== own) fail('index-format', buffer.label, `was made for ${own}, set as ${format}`);
    const width = own === 'uint16' ? 2 : 4;
    if (!whole(offset) || offset % width || !whole(size) || offset + size > buffer.size) fail('range', buffer.label, `index buffer: ${size} bytes at ${offset}`);
  }

  // What a shader samples may not include a level that the pass draws into (WebGL2 refuses the whole level).
  function sampled(group, target) {
    const entries = group.record.desc.entries;
    for (let i = 0; i < entries.length; i++) {
      const view = entries[i].resource;
      if (view.buffer) {
        if (!isLive(view.buffer, 'buffer')) fail('destroyed', group.label, `the buffer of binding ${entries[i].binding} was destroyed`);
      } else if (view.texture) {
        if (!isLive(view.texture, 'texture')) fail('destroyed', group.label, `the texture of binding ${entries[i].binding} was destroyed`);
        for (let j = 0; j < target.textures.length; j++) {
          if (target.textures[j] === view.texture && target.levels[j] >= view.baseMipLevel && target.levels[j] < view.baseMipLevel + view.mipLevelCount) {
            fail('feedback', group.label, `${view.texture.label} is sampled and drawn into by pass ${target.label}`);
          }
        }
      }
    }
  }

  // A WebGL2 view is its texture's level range: one texture cannot be seen through two ranges in one draw.
  function oneRange(groups, upTo, group) {
    const entries = group.record.desc.entries;
    const layout = group.record.desc.layout.record.desc.entries;
    for (let i = 0; i < entries.length; i++) {
      const view = entries[i].resource;
      // A storage binding does not exist on WebGL2, so the rule says nothing about one.
      if (!view.texture || layout[i].storageTexture) continue;
      for (let g = 0; g <= upTo; g++) {
        const others = groups[g].record.desc.entries;
        for (let j = 0; j < others.length; j++) {
          const other = others[j].resource;
          if (other.texture === view.texture && !groups[g].record.desc.layout.record.desc.entries[j].storageTexture && (other.baseMipLevel !== view.baseMipLevel || other.mipLevelCount !== view.mipLevelCount)) {
            fail('two-ranges', group.label, `${view.texture.label} is bound with two different level ranges in one draw (WebGL2)`);
          }
        }
      }
    }
  }

  // Every group of the pipeline's layout is set, with that layout, and what is in it still exists. oneView: WebGL2's rule.
  function boundGroups(state, d, label, oneView) {
    const groups = d.layout.record.desc.bindGroupLayouts;
    for (let i = 0; i < groups.length; i++) {
      const group = state.groups[i];
      if (!group) fail('no-bind-group', label, `bind group ${i} is not set`);
      if (group.record.desc.layout !== groups[i]) fail('layout-mismatch', label, `bind group ${i} (${group.label}) has another layout`);
      sampled(group, state.target);
      if (oneView) oneRange(state.groups, i, group);
    }
  }
  function indexSet(state, label) {
    if (!state.index) fail('no-index-buffer', label, 'an indexed draw before setIndexBuffer');
    if (!isLive(state.index, 'buffer')) fail('destroyed', label, 'the index buffer was destroyed');
  }
  function vertexSet(state, slot, label) {
    const buffer = state.vertex[slot];
    if (!buffer) fail('no-vertex-buffer', label, `vertex buffer ${slot} is not set`);
    if (!isLive(buffer, 'buffer')) fail('destroyed', label, `vertex buffer ${slot} was destroyed`);
    return buffer;
  }

  // Arguments the GPU reads from a buffer: `words` numbers of four bytes at `offset`.
  function indirectArguments(buffer, offset, words, label) {
    if (!isLive(buffer, 'buffer')) fail('destroyed', label, 'the indirect buffer is not a live buffer of this rhi');
    if (!(buffer.usage & BufferUsage.INDIRECT)) fail('usage', buffer.label, 'was not made to hold indirect arguments');
    if (!whole(offset) || offset % 4 || offset + words * 4 > buffer.size) fail('range', buffer.label, `${words * 4} bytes of arguments at ${offset} leave ${buffer.size}, or are not aligned to 4`);
  }

  // What the GPU will read (counts, ranges) is not known here: only that everything a draw needs is there.
  function drawIndirect(state, buffer, offset, indexed) {
    const { pipeline: p, target } = state;
    if (!p) fail('no-pipeline', target.label, 'a draw before setPipeline');
    const d = p.record.desc, label = d.label;
    boundGroups(state, d, label, true);
    if (indexed) indexSet(state, label);
    for (let slot = 0; slot < d.vertex.buffers.length; slot++) vertexSet(state, slot, label);
    indirectArguments(buffer, offset, indexed ? 5 : 4, label);
  }

  function dispatching(state) {
    const { pipeline: p, target } = state;
    if (!p) fail('no-pipeline', target.label, 'a dispatch before setPipeline');
    boundGroups(state, p.record.desc, p.record.desc.label, false);
    return p.record.desc.label;
  }
  function dispatch(state, x, y, z) {
    const label = dispatching(state), most = LIMITS.dispatchSize;
    if (!whole(x, 0, most) || !whole(y, 0, most) || !whole(z, 0, most)) fail('dispatch', label, `dispatch ${x}, ${y}, ${z}: whole numbers from 0 to ${most}`);
  }
  function dispatchIndirect(state, buffer, offset) {
    indirectArguments(buffer, offset, 3, dispatching(state));
  }

  // state: { pipeline, groups[], vertex[], vertexSize[], index, indexSize, target }. first and count are of vertices, or of
  // indices when indexed.
  function draw(state, count, instances, first, baseVertex, firstInstance, indexed) {
    const { pipeline: p, target } = state;
    if (!p) fail('no-pipeline', target.label, 'a draw before setPipeline');
    const d = p.record.desc, label = d.label;
    if (!whole(count) || !whole(instances) || !whole(first) || !whole(firstInstance) || !whole(baseVertex, -0x80000000, 0x7fffffff)) {
      fail('draw', label, `draw ${count}, ${instances}, ${first}, ${baseVertex}, ${firstInstance}: whole numbers in range`);
    }
    if (baseVertex && d.vertex.module.record.desc.usesVertexIndex) fail('base-vertex', label, 'baseVertex must be 0 for a shader that reads the vertex index (WebGL2)');
    // WebGL2 has no base vertex: the attributes are pointed further on, and a pointer cannot go before its buffer.
    if (baseVertex < 0) fail('base-vertex', label, 'baseVertex cannot be negative (WebGL2)');
    boundGroups(state, d, label, true);
    if (indexed) {
      indexSet(state, label);
      const format = state.index.record.desc.indexFormat;
      if ((first + count) * (format === 'uint16' ? 2 : 4) > state.indexSize) fail('range', label, `${count} indices from ${first} leave the index buffer`);
      const strip = d.primitive.topology.endsWith('-strip');
      if (strip && d.primitive.stripIndexFormat !== format) fail('strip', label, `an indexed strip states stripIndexFormat ${format}`);
    }
    const buffers = d.vertex.buffers;
    for (let slot = 0; slot < buffers.length; slot++) {
      const layout = buffers[slot], buffer = vertexSet(state, slot, label);
      // Which vertices an indexed draw reads is in the indices; only the instances can be checked.
      const perInstance = layout.stepMode === 'instance';
      // As WebGPU counts it: also a draw of nothing reaches what its first vertex or instance says.
      const reached = perInstance ? firstInstance + instances : first + count;
      if (!reached || (indexed && !perInstance)) continue;
      const last = reached - 1;
      let end = 0;
      for (let i = 0; i < layout.attributes.length; i++) end = Math.max(end, layout.attributes[i].offset + VERTEX_FORMATS[layout.attributes[i].format][0]);
      if (last * layout.arrayStride + end > state.vertexSize[slot]) fail('range', label, `the draw leaves vertex buffer ${slot} (${buffer.label})`);
    }
  }

  return { renderPass, computePass, pipeline, computePipeline, bindGroup, vertexBuffer, indexBuffer, draw, drawIndirect, dispatch, dispatchIndirect };
}

// Readback: what both backends can give in the texture's own bytes. -> the region with every default filled in.
export function checkReadTexture(texture, options, { isLive, surface }) {
  const own = surface && texture === surface.texture;
  if (!own && !isLive(texture, 'texture')) fail('destroyed', texture?.label ?? '', 'readTexture: not a live texture of this rhi');
  const label = texture.label;
  if (!(texture.usage & TextureUsage.COPY_SRC)) fail('usage', label, 'was not made to be read (COPY_SRC)');
  const info = formatInfo(texture.format);
  if (info?.compressed) fail('compressed-read', label, 'a compressed texture cannot be read back (WebGL2)');
  if (texture.format === 'rgba8snorm') fail('snorm-read', label, 'a signed normalised texture cannot be read back (WebGL2 draws into none)');
  // 24 bit depth has no bytes of its own that a copy could give.
  if (info?.depth && texture.format !== 'depth32float' && texture.format !== 'depth16unorm') {
    fail('depth-read', label, `${texture.format} is not read back; depth32float and depth16unorm are`);
  }
  fields(options, label, 'readTexture options', ['mipLevel', 'origin', 'size']);
  const mipLevel = options.mipLevel ?? 0;
  if (!whole(mipLevel, 0, texture.mipLevelCount - 1)) fail('range', label, `there is no level ${mipLevel}`);
  const volume = !own && texture.record.desc.dimension === '3d';
  const levelWidth = mipSize(texture.width, mipLevel), levelHeight = mipSize(texture.height, mipLevel);
  const levelDepth = volume ? mipSize(texture.depthOrArrayLayers, mipLevel) : texture.depthOrArrayLayers;
  const [x = 0, y = 0, z = 0] = options.origin ?? [];
  const [width = levelWidth - x, height = levelHeight - y, depth = levelDepth - z] = options.size ?? [];
  if (!whole(x) || !whole(y) || !whole(z) || !whole(width, 1) || !whole(height, 1) || !whole(depth, 1) ||
      x + width > levelWidth || y + height > levelHeight || z + depth > levelDepth) {
    fail('range', label, `${width}x${height}x${depth} at ${x},${y},${z} leaves level ${mipLevel} (${levelWidth}x${levelHeight}x${levelDepth})`);
  }
  // The bytes of one texel as read: a depth texture gives its depth.
  const bytes = !info ? 4 : info.depth ? (texture.format === 'depth16unorm' ? 2 : 4) : info.bytes;
  return { mipLevel, x, y, z, width, height, depth, bytes, aspect: info?.depth ? 'depth-only' : 'all', format: texture.format };
}

export function checkReadBuffer(buffer, offset, size, { isLive }) {
  if (!isLive(buffer, 'buffer')) fail('destroyed', buffer?.label ?? '', 'readBuffer: not a live buffer of this rhi');
  if (!(buffer.usage & BufferUsage.COPY_SRC)) fail('usage', buffer.label, 'was not made to be read (COPY_SRC)');
  if (!whole(offset) || offset % 4 || !whole(size, 4) || size % 4 || offset + size > buffer.size) {
    fail('range', buffer.label, `${size} bytes at ${offset}: multiples of 4 inside ${buffer.size}`);
  }
}
