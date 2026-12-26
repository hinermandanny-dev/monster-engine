// The hardware layer's front (plan.md section 4): one interface shaped like WebGPU. Everything a caller holds is a wrapper
// over a record; checking, naming, sharing, counting and reporting happen here, once, and a backend only talks to its API.
//
// A backend is { name, info, features, limits, caps, create(record), destroy(record), createView(texture, desc),
// compile(record) -> Promise, writeBuffer(record, offset, bytes, from, length), writeTexture(record, region, bytes), checked(),
// dispose(), beginFrame(),
// createEncoder(), submit(encoders, count), readTexture(label, native, region), readBuffer(label, native, offset, size),
// configure(canvas, readable) -> { format, usage }, surfaceTexture() }.
// `record.desc` is the normalised descriptor, whose references are wrappers: `wrapper.record.native` is the native object.
import { RhiError, LIMITS, BufferUsage, codeOf } from './types.js';
import { createEncoding } from './encoder.js';
import { checkReadTexture, checkReadBuffer } from './passcheck.js';
import { formatInfo, formatSupport, textureBytes } from './formats.js';
import { createRecords } from './records.js';
import { createValidator } from './validate.js';
import { createDiag } from './diag.js';
import { cacheKey } from './cache.js';
import { createMipmaps } from './mipmap.js';
import { createRing, UNIFORM_RING } from './ring.js';
import { createUploads } from './uploads.js';
import { createTimings } from './timing.js';
import { openWebGPU } from './webgpu/backend.js';
import { openWebGL2 } from './webgl2/backend.js';

class Resource {
  constructor(owner, record) { this.owner = owner; this.record = record; }
  get id() { return this.record.id; }
  get label() { return this.record.label; }
  destroy() { this.owner.destroy(this); }
}
class Buffer extends Resource {
  get size() { return this.record.desc.size; }
  get usage() { return this.record.desc.usage; }
}
class Texture extends Resource {
  constructor(owner, record) { super(owner, record); this.views = new Map(); }
  get width() { return this.record.desc.width; }
  get height() { return this.record.desc.height; }
  get depthOrArrayLayers() { return this.record.desc.depthOrArrayLayers; }
  get format() { return this.record.desc.format; }
  get mipLevelCount() { return this.record.desc.mipLevelCount; }
  get sampleCount() { return this.record.desc.sampleCount; }
  get usage() { return this.record.desc.usage; }
  createView(desc) { return this.owner.view(this, desc); }
}
class Pipeline extends Resource {
  constructor(owner, record) { super(owner, record); this.state = 'pending'; this.error = null; }
}
const CLASSES = { buffer: Buffer, texture: Texture, sampler: Resource, 'bind-group-layout': Resource, 'bind-group': Resource,
  'pipeline-layout': Resource, 'shader-module': Resource, 'render-pipeline': Pipeline, 'compute-pipeline': Pipeline };

// The driver must offer at least the portable limits; a smaller one stops the boot by name.
function checkLimits(limits) {
  for (const [name, want] of Object.entries(LIMITS)) {
    const got = limits[name];
    if (got === undefined) continue;
    // An alignment is the one limit that must not be larger.
    if (name === 'uniformOffsetAlignment' ? got > want : got < want) throw new RhiError('limit', `the driver's ${name} is ${got}, the game needs ${want}`);
  }
}

async function openBackend({ backend, gpu, canvas, diag, validate, force, readableSurface, timers, stats, timings }) {
  const backends = {
    webgpu: () => openWebGPU({ gpu, diag, validate, timings }),
    webgl2: () => openWebGL2({ canvas, diag, validate, force, timers, stats, timings }),
  };
  // A backend whose driver offers too little is one that could not be opened.
  const open = async (name) => {
    const device = await backends[name]();
    try {
      checkLimits(device.limits);
      // A canvas that will not take this backend's context is a reason to take the other one.
      if (canvas && device.configure) device.screen = device.configure(canvas, readableSurface);
    } catch (e) { device.dispose(); throw e; }
    return device;
  };
  if (backend !== 'auto') {
    if (!backends[backend]) throw new RhiError('backend', `there is no backend "${backend}"`);
    return { device: await open(backend), reason: 'asked for' };
  }
  let why;
  try { return { device: await open('webgpu'), reason: 'WebGPU is there' }; }
  catch (e) { why = e.message; diag.warn('no-webgpu', why); }
  try { return { device: await open('webgl2'), reason: `WebGPU: ${why}` }; }
  catch (e) { throw new RhiError('no-graphics', `WebGPU: ${why}; WebGL2: ${e.message}`); }
}

// canvas, gpu (navigator.gpu), log and timers are handed in, so this runs against fakes in Node.
export async function createRhi({ canvas, gpu, backend = 'auto', validate = false, log = null, force = {}, readableSurface = false,
  timers = globalThis } = {}) {
  const diag = createDiag(log);
  const stats = { submits: 0, skippedDraws: 0, skippedDispatches: 0, streamGrowths: 0, ringPages: 0, untimedPasses: 0 };
  const timings = createTimings(stats);
  const { device, reason } = await openBackend({ backend, gpu, canvas, diag, validate, force, readableSurface, timers, stats, timings });
  const support = formatSupport(device.name, device.features);
  const cache = new Map(), pending = new Set();
  // Pipelines ever asked for and ever answered, so that progress only goes forward, also when more are asked for meanwhile.
  let asked = 0, settled = 0;
  // internal: whether what is being created now is the rhi's own.
  let disposed = false, internal = false, mipmaps = null;
  const rings = [];
  let frame = 0, inFrame = false, uploads = null, uniforms = null;
  const records = createRecords((record) => {
    if (record.key) cache.delete(record.key);
    if (record.kind === 'buffer' || record.kind === 'texture') uploads.forget(record, disposed ? 'disposed' : 'destroyed');
    if (record.kind === 'texture' && record.desc.mipmaps && !disposed) mipmaps.forget(record);
    // A pipeline still compiling has nothing to free yet; its arrival is handled below.
    device.destroy(record);
    record.native = null;
  });
  const isLive = (object, kind) => object instanceof Resource && object.owner === rhi && object.record.kind === kind &&
    object.record.owners > 0 && records.isLive(object.record);
  // The canvas as a texture: one object for as long as the rhi lives, though what is behind it changes every frame.
  let surface = null, surfaceView = null;
  if (device.screen) {
    const { format, usage } = device.screen;
    const texture = Object.freeze({ label: 'surface', format, usage, sampleCount: 1, mipLevelCount: 1, depthOrArrayLayers: 1,
      get width() { return canvas.width; }, get height() { return canvas.height; }, createView: () => surfaceView });
    surfaceView = Object.freeze({ surface: true, texture, dimension: '2d', baseMipLevel: 0, mipLevelCount: 1, baseArrayLayer: 0,
      arrayLayerCount: 1, aspect: 'all', sampled: false, native: null });
    surface = Object.freeze({
      format,
      getCurrentTexture: () => texture,
      resize(width, height) {
        guard(() => {
          if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > LIMITS.textureSize2d || height > LIMITS.textureSize2d) {
            throw new RhiError('size', `the surface cannot be ${width}x${height}`, 'surface');
          }
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;
        });
      },
    });
  }
  const check = createValidator({ backend: device.name, caps: device.caps, support, isLive, surfaceFormat: surface?.format });
  const encoding = createEncoding({ device, isLive: (object, kind) => isLive(object, kind), surface: () => surfaceView, validate, diag, stats,
    mipmaps: (encoder, texture) => mipmaps.generate(encoder, texture) });

  // Every mistake is kept for the report before it is thrown where it was made.
  function guard(fn) {
    if (disposed) throw new RhiError('disposed', 'the rhi was disposed');
    try { return fn(); }
    catch (e) { diag.error(codeOf(e, 'threw'), e.message, ''); throw e; }
  }

  function make(kind, desc, { deps, bytes, key } = {}) {
    const record = records.add(kind, desc, { deps, bytes, key, internal });
    const wrapper = new CLASSES[kind](rhi, record);
    record.wrapper = wrapper;
    return wrapper;
  }
  function create(kind, desc, options) {
    const wrapper = make(kind, desc, options);
    try { wrapper.record.native = device.create(wrapper.record); }
    catch (e) { records.release(wrapper.record); throw e; }
    return wrapper;
  }
  // Equal descriptors give one object, owned once more.
  function shared(kind, desc, build) {
    // The rhi's own are never shared with a caller's: a caller's would then be hidden from the leak report.
    const key = `${internal ? 'own ' : ''}${cacheKey(kind, desc)}`, found = cache.get(key);
    if (found) { found.record.owners++; return found; }
    const wrapper = build(key);
    cache.set(key, wrapper);
    return wrapper;
  }

  function pipeline(kind, desc, modules) {
    return shared(kind, desc, (key) => {
      const wrapper = make(kind, desc, { deps: [desc.layout.record, ...modules.map((m) => m.record)], key });
      const record = wrapper.record;
      const done = device.compile(record).then((native) => {
        if (!records.isLive(record)) return;   // destroyed while compiling
        record.native = native;
        wrapper.state = 'ready';
      }, (error) => {
        if (!records.isLive(record)) return;
        wrapper.state = 'failed';
        wrapper.error = new RhiError(codeOf(error, 'pipeline'), error.message, record.label);
        diag.error(wrapper.error.code, error.message, record.label);
      }).finally(() => { pending.delete(done); settled++; });
      pending.add(done);
      asked++;
      return wrapper;
    });
  }

  // A typed array, DataView or ArrayBuffer as bytes. As in WebGPU, dataOffset and size count elements of a typed array.
  function bytesOf(data, dataOffset = 0, size) {
    if (!ArrayBuffer.isView(data)) return new Uint8Array(data, dataOffset, size);
    const unit = data.BYTES_PER_ELEMENT ?? 1, length = size ?? data.byteLength / unit - dataOffset;
    if (data instanceof Uint8Array && dataOffset === 0 && length === data.length) return data;
    return new Uint8Array(data.buffer, data.byteOffset + dataOffset * unit, length * unit);
  }

  // A read is asked for now and copied now, so that it sees what was submitted before it and nothing after.
  async function read(fn) {
    // What the checks refuse, guard() has kept already; what the driver refuses later is kept here.
    const pending = guard(fn);
    try { return await pending; }
    catch (e) { diag.error(codeOf(e, 'threw'), e.message, e.label ?? ''); throw e; }
  }

  const rhi = {
    backend: device.name,
    surface,
    stats,
    // Milliseconds of the GPU's time by the name a pass gave as `timer`, the latest measured, some frames late. Empty, never
    // zero, where caps.timestamps is false.
    timings: timings.values,
    createCommandEncoder(label) {
      if (disposed) throw new RhiError('disposed', 'the rhi was disposed');
      return encoding.createCommandEncoder(label);
    },
    // -> { data, width, height, layers, bytesPerRow, format }: tight rows, row 0 first, in the texture's own bytes.
    async readTexture(texture, options = {}) {
      let region;
      const data = await read(() => {
        region = checkReadTexture(texture, options, { isLive, surface: surfaceView });
        const native = surfaceView && texture === surfaceView.texture ? device.surfaceTexture() : texture.record.native;
        return device.readTexture(texture.label, native, region);
      });
      return { data, width: region.width, height: region.height, layers: region.depth, bytesPerRow: region.width * region.bytes, format: region.format };
    },
    readBuffer(buffer, offset = 0, size = (buffer?.size ?? 0) - offset) {
      return read(() => {
        checkReadBuffer(buffer, offset, size, { isLive });
        return device.readBuffer(buffer.label, buffer.record.native, offset, size, buffer.usage);
      });
    },
    reason,
    caps: Object.freeze({ ...device.caps }),
    info: Object.freeze({ ...device.info }),
    limits: LIMITS,
    formats: support,
    diag,

    createBuffer: (desc) => guard(() => { const d = check.buffer(desc); return create('buffer', d, { bytes: d.size }); }),
    createTexture: (desc) => guard(() => {
      const d = check.texture(desc), texture = create('texture', d, { bytes: textureBytes(formatInfo(d.format), d) });
      // Built ahead: its pipeline is compiled with the others, not when the levels are first asked for.
      if (d.mipmaps) mipmaps.prepare(texture);
      return texture;
    }),
    createSampler: (desc) => guard(() => { const d = check.sampler(desc); return shared('sampler', d, (key) => create('sampler', d, { key })); }),
    createBindGroupLayout: (desc) => guard(() => {
      const d = check.bindGroupLayout(desc);
      return shared('bind-group-layout', d, (key) => create('bind-group-layout', d, { key }));
    }),
    createPipelineLayout: (desc) => guard(() => {
      const d = check.pipelineLayout(desc);
      return shared('pipeline-layout', d, (key) => create('pipeline-layout', d, { deps: d.bindGroupLayouts.map((l) => l.record), key }));
    }),
    // A group does not keep its buffers and textures alive: destroying one frees it at once.
    createBindGroup: (desc) => guard(() => {
      const d = check.bindGroup(desc);
      return create('bind-group', d, { deps: [d.layout.record] });
    }),
    createShaderModule: (desc) => guard(() => create('shader-module', check.shaderModule(desc))),
    createRenderPipeline: (desc) => guard(() => { const d = check.renderPipeline(desc); return pipeline('render-pipeline', d, [d.vertex.module]); }),
    createComputePipeline: (desc) => guard(() => { const d = check.computePipeline(desc); return pipeline('compute-pipeline', d, [d.compute.module]); }),

    view(texture, desc) {
      return guard(() => {
        if (!isLive(texture, 'texture')) throw new RhiError('destroyed', 'the texture was destroyed', texture.label);
        const d = check.view(texture, desc);
        const key = `${d.dimension} ${d.baseMipLevel} ${d.mipLevelCount} ${d.baseArrayLayer} ${d.arrayLayerCount} ${d.aspect}`;
        let view = texture.views.get(key);
        if (!view) texture.views.set(key, view = Object.freeze({ ...d, texture, native: device.createView(texture.record, d) }));
        return view;
      });
    },

    destroy(object) {
      if (disposed) return;
      if (!(object instanceof Resource) || object.owner !== rhi) throw new RhiError('foreign', 'not an object of this rhi', object?.label);
      if (object.record.owners === 0) {
        if (!validate) return;
        guard(() => { throw new RhiError('destroyed', 'destroyed twice', object.label); });
      }
      if (object.record.kind === 'bind-group-layout' && object.record.owners === 1) uniforms.forget(object.record);
      records.release(object.record);
    },

    // Resolves when no pipeline is compiling and every check of the driver asked for so far has answered.
    async pipelinesReady(onProgress) {
      const before = settled;
      while (pending.size) {
        await Promise.race(pending);
        onProgress?.(settled - before, asked - before);
      }
      await device.checked();
      let ready = 0, failed = 0;
      for (const r of records.values()) {
        if (r.wrapper.state === 'ready') ready++;
        else if (r.wrapper.state === 'failed') failed++;
      }
      return { ready, failed };
    },

    queue: {
      submit(list) {
        if (disposed) throw new RhiError('disposed', 'the rhi was disposed');
        // What the commands read from the rings is there before they run.
        for (let i = 0; i < rings.length; i++) rings[i].flush();
        encoding.submit(list);
      },
      writeBuffer(buffer, offset, data, dataOffset, size) {
        guard(() => {
          const bytes = bytesOf(data, dataOffset, size);
          check.writeBuffer(buffer, offset, bytes, validate);
          device.writeBuffer(buffer.record, offset, bytes, 0, bytes.length);
        });
      },
      writeTexture(dst, data, layout, size) {
        guard(() => {
          const bytes = bytesOf(data);
          const region = check.writeTexture(dst, bytes, layout, size);
          device.writeTexture(dst.texture.record, region, bytes);
        });
      },
    },

    // Frames. A frame's ring data is what was taken between these two; the upload queue moves on once a frame.
    // -> false where nothing should be drawn: the canvas has no size.
    beginFrame() {
      if (disposed) throw new RhiError('disposed', 'the rhi was disposed');
      if (inFrame) guard(() => { throw new RhiError('frame', 'beginFrame inside a frame'); });
      if (surface && !(canvas.width && canvas.height)) return false;
      inFrame = true;
      frame++;
      for (let i = 0; i < rings.length; i++) rings[i].frame(frame);
      device.beginFrame();
      uploads.pump();
      return true;
    },
    endFrame() {
      if (!inFrame) guard(() => { throw new RhiError('frame', 'endFrame without beginFrame'); });
      inFrame = false;
    },

    // Vertex or index data made every frame: as rhi.uniforms, over buffers of the caller's own, until destroy().
    stream(usage, { indexFormat, label = 'stream' } = {}) {
      return guard(() => {
        if (usage !== BufferUsage.VERTEX && usage !== BufferUsage.INDEX) throw new RhiError('usage', 'a stream holds vertices or indices', label);
        if ((usage === BufferUsage.INDEX) !== (indexFormat === 'uint16' || indexFormat === 'uint32')) {
          throw new RhiError('index-format', 'a stream of indices, and no other, states uint16 or uint32', label);
        }
        const ring = createRing({ ...ringDeps, createBuffer: (desc) => rhi.createBuffer(desc),
          destroyed: (gone) => rings.splice(rings.indexOf(gone), 1) }, { label, usage, indexFormat, align: 4 });
        rings.push(ring);
        return ring;
      });
    },

    // Writes spread over frames. Both return { promise, cancel() }; what is given must not change until the promise resolves.
    uploads: {
      get budget() { return uploads.budget; },
      set budget(bytes) { guard(() => { uploads.budget = bytes; }); },
      get pending() { return uploads.pending; },
      buffer(target, offset, data, { priority = 0 } = {}) {
        return guard(() => {
          const bytes = bytesOf(data);
          check.writeBuffer(target, offset, bytes, validate);
          return uploads.addBuffer(target.record, offset, bytes, priority);
        });
      },
      texture(dst, data, layout, size, { priority = 0 } = {}) {
        return guard(() => {
          const bytes = bytesOf(data);
          const region = check.writeTexture(dst, bytes, layout, size);
          return uploads.addTexture(dst.texture.record, region, bytes, priority);
        });
      },
    },

    report: () => records.report(),
    // Everything a saved report needs to explain a picture that is wrong or missing.
    describe() {
      const totals = records.report();
      const pipelines = { pending: 0, ready: 0, failed: [] };
      for (const r of records.values()) {
        if (r.wrapper.state === 'failed') pipelines.failed.push({ label: r.label, error: r.wrapper.error.message });
        else if (r.wrapper.state) pipelines[r.wrapper.state]++;
      }
      return { backend: device.name, reason, internalResources: totals.internal, info: { ...device.info }, features: [...device.features].sort(), limits: { ...device.limits },
        caps: { ...device.caps }, formats: [...support.keys()], errorCount: diag.errors, log: diag.entries(), timings: { ...timings.values },
        resources: { count: totals.count, bytes: totals.bytes, byKind: totals.byKind }, pipelines, stats: { ...stats },
        surface: surface && { format: surface.format, width: canvas.width, height: canvas.height } };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      records.clear();
      device.dispose();
    },
  };
  // What is made inside fn is the rhi's own.
  function own(fn) {
    const before = internal;
    internal = true;
    try { return fn(); }
    finally { internal = before; }
  }
  mipmaps = createMipmaps(rhi, own);
  uploads = createUploads({ writeBuffer: device.writeBuffer, writeTexture: device.writeTexture,
    failed: (error, label) => diag.error(codeOf(error, 'threw'), error.message, label) });
  const ringDeps = { stats, write: device.writeBuffer, check: validate ? (b, offset, bytes) => check.writeBuffer(b, offset, bytes, true) : null,
    createGroup: (desc) => own(() => rhi.createBindGroup(desc)), destroy: (object) => rhi.destroy(object),
    isLive: (layout) => isLive(layout, 'bind-group-layout') };
  // The uniform ring is the rhi's own: its pages are counted apart from what callers must free.
  uniforms = createRing({ ...ringDeps, createBuffer: (desc) => own(() => rhi.createBuffer(desc)) }, UNIFORM_RING);
  rings.push(uniforms);
  rhi.uniforms = uniforms;
  return rhi;
}
