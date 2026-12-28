// The hardware layer's front (plan.md section 4): one interface shaped like WebGPU. Everything a caller holds is a wrapper
// over a record; checking, naming, sharing, counting and reporting happen here, once, and a backend only talks to its API.
//
// A backend is { name, info, features, limits, caps, create(record), destroy(record), createView(texture, desc),
// compile(record) -> Promise, writeBuffer(record, offset, bytes, from, length), writeTexture(record, region, bytes), checked(),
// dispose(), beginFrame(),
// createEncoder(), submit(encoders, count), readTexture(label, native, region), readBuffer(label, native, offset, size),
// configure(canvas, readable) -> { format, usage }, surfaceTexture(), readCanvas(label, width, height), isLost(), lose(options), restored (a promise, or null
// where a lost device is never handed back), abandon(), detach() }. Its opener takes onLost(info), and calls it when the
// device goes; loss.js says what happens then.
// `record.desc` is the normalised descriptor, whose references are wrappers: `wrapper.record.native` is the native object.
import { RhiError, LIMITS, BufferUsage, TextureUsage, codeOf } from './types.js';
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
import { createRecovery, LOSS_LIMIT, RESTORE_WAIT_MS } from './loss.js';
import { swapCanvas } from './canvas.js';
import { within, PATIENCE_MS } from './deadline.js';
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
  // Each view ever asked for: a handful, so one is found by looking at them all.
  constructor(owner, record) { super(owner, record); this.views = []; }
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

async function openBackend({ backend, gpu, canvas, diag, validate, force, readableSurface, timers, now, stats, timings, step, listener, found }) {
  const backends = {
    webgpu: () => openWebGPU({ gpu, diag, validate, timings, timers, step: (what) => step(`webgpu: ${what}`), onLost: listener(), found }),
    webgl2: () => openWebGL2({ canvas, diag, validate, force, timers, now, stats, timings, onLost: listener(), found }),
  };
  // A backend whose driver offers too little is one that could not be opened.
  const open = async (name) => {
    step(`${name}: opening`);
    const device = await backends[name]();
    try {
      checkLimits(device.limits);
      // A canvas that will not take this backend's context is a reason to take the other one.
      if (canvas && device.configure) device.screen = device.configure(canvas, readableSurface);
    } catch (e) { device.detach(); device.dispose(); throw e; }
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
// reason and boot: what boot.js says about the choice of backend, for the report.
// lossLimit, restoreWait and replaceCanvas(old) -> canvas are loss.js's, given by tests and by whoever owns the canvas.
export async function createRhi({ canvas, gpu, backend = 'auto', validate = false, log = null, force = {}, readableSurface = false,
  timers = globalThis, now = () => performance.now(), lossLimit = LOSS_LIMIT, restoreWait = RESTORE_WAIT_MS, replaceCanvas = swapCanvas,
  reason = null, boot = null, onStep = null, found = {} } = {}) {
  // What is being waited for from the browser, or null: for a report made while there is no answer.
  let doing = null;
  const step = (what) => {
    doing = what;
    if (what) onStep?.(what);
  };
  const diag = createDiag(log);
  const stats = { submits: 0, skippedDraws: 0, skippedDispatches: 0, droppedDraws: 0, droppedDispatches: 0, droppedSubmits: 0, streamGrowths: 0, ringPages: 0, untimedPasses: 0 };
  const timings = createTimings(stats);
  // The backend: replaced by a stand-in when its device is lost, and by a new one after. Nothing keeps a method of it.
  let device = null, disposed = false;
  // The test's hook, told before each operation.
  let hook = null;
  const listeners = { lost: new Set(), restored: new Set(), dead: new Set() };
  function tell(kind, what) {
    for (const fn of [...listeners[kind]]) {
      try { fn(what, rhi); }
      catch (e) { diag.error('listener', `on${kind}: ${e.message}`, ''); }
    }
  }
  const recovery = createRecovery({
    timers, now, diag, limit: lossLimit, restoreWait,
    // Before the first device is in place, what was tried and thrown away has nothing to say.
    disposed: () => disposed || !device,
    current: () => device,
    open: async (listener) => (await openBackend({ backend: rhi.backend, gpu, canvas, diag, validate, force, readableSurface, timers, now,
      stats, timings, step, listener: () => listener })).device,
    dropped, adopt, remake, refill, lacks, discard,
    replaceCanvas() {
      const next = replaceCanvas(canvas);
      if (next) canvas = next;
      return !!next;
    },
    ready: () => tell('restored'),
    lost: (info) => tell('lost', info),
    dead: (why) => tell('dead', why),
  });
  const opened = await openBackend({ backend, gpu, canvas, diag, validate, force, readableSurface, timers, now, stats, timings, step, listener: recovery.listener, found });
  step(null);
  device = opened.device;
  const support = formatSupport(device.name, device.features);
  const cache = new Map(), pending = new Set();
  // Pipelines ever asked for and ever answered, so that progress only goes forward, also when more are asked for meanwhile.
  let asked = 0, settled = 0;
  // internal: whether what is being created now is the rhi's own.
  let internal = false, mipmaps = null;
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
  const encoding = createEncoding({ device: () => device, isLive: (object, kind) => isLive(object, kind), surface: () => surfaceView, validate, diag, stats,
    mipmaps: (encoder, texture) => mipmaps.generate(encoder, texture), op: () => hook?.() });

  // Every mistake is kept for the report before it is thrown where it was made.
  function enter() {
    if (disposed) throw new RhiError('disposed', 'the rhi was disposed');
    if (hook) hook();
  }
  function failed(e) {
    diag.error(codeOf(e, 'threw'), e.message, '');
    throw e;
  }
  // Not for what a frame calls: the function handed in is made at every call. Those say enter() and catch by themselves.
  function guard(fn) {
    enter();
    try { return fn(); }
    catch (e) { return failed(e); }
  }
  // Any data as a Uint8Array over all of it, one for each object, so that writing the same array every frame makes nothing.
  const bytesKept = new WeakMap();
  function asBytes(data) {
    if (data instanceof Uint8Array) return data;
    let bytes = bytesKept.get(data);
    if (!bytes || bytes.byteLength !== data.byteLength) {
      bytesKept.set(data, bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
    }
    return bytes;
  }
  // Filled by each call that needs one.
  const wanted = {}, written = {};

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
      // While there is no device it waits, and is built with the others.
      if (device.compile) build(wrapper);
      return wrapper;
    });
  }

  function build(wrapper) {
    const record = wrapper.record, mine = recovery.generation;
    // What a lost device answers, or does not, says nothing about the pipeline.
    const current = () => mine === recovery.generation && records.isLive(record);   // or destroyed while compiling
    const done = device.compile(record).then((native) => {
      if (!current()) return;
      record.native = native;
      wrapper.state = 'ready';
    }, (error) => {
      if (!current() || device.isLost()) return;
      wrapper.state = 'failed';
      wrapper.error = new RhiError(codeOf(error, 'pipeline'), error.message, record.label);
      diag.error(wrapper.error.code, error.message, record.label);
    }).finally(() => {
      if (pending.delete(done)) settled++;
      if (record.built === done) record.built = null;
    });
    record.built = done;
    pending.add(done);
    asked++;
  }

  const report = (record) => (e) => diag.error(codeOf(e, 'restore'), `not restored: ${e?.message ?? e}`, record.label);
  function views(record) {
    for (const view of record.wrapper.views) view.native = device.createView(record, view);
  }

  // What rhi.caps and rhi.formats said at the start is what callers built on, and they are not asked again: a device that
  // offers less, as another adapter may after a loss, is no recovery. -> the names of what it lacks.
  function lacks(next) {
    const missing = Object.keys(rhi.caps).filter((flag) => rhi.caps[flag] && !next.caps[flag]).map((flag) => `caps.${flag}`);
    const now = formatSupport(next.name, next.features);
    for (const [name, can] of support) if (Object.keys(can).some((use) => can[use] && !now.get(name)?.[use])) missing.push(name);
    return missing;
  }

  // The device is gone, and with it everything made on it (plan.md section 12).
  function dropped(standIn) {
    device = standIn;
    step(null);   // what was waited for was the old device's
    for (const record of records.values()) {
      record.native = null;
      if (record.wrapper.state) {
        record.wrapper.state = 'pending';
        record.wrapper.error = null;
      }
      if (record.kind === 'texture') for (const view of record.wrapper.views) view.native = null;
    }
    settled += pending.size;
    pending.clear();
    encoding.reset();
    uploads.rewind();
    timings.reset();
  }

  function adopt(next) {
    device = next;
    // What was recorded into the stand-in is not for this device.
    encoding.reset();
  }

  // Gives back what was made on a device that is being given up in the middle of its recovery.
  function discard() {
    for (const record of records.values()) if (record.native) device.destroy(record);
  }

  // A group of a destroyed buffer or texture can never be drawn with again, and cannot be made: it stays without a native.
  const spent = (record) => record.kind === 'bind-group' &&
    record.desc.entries.some(({ resource: r }) => { const of = r.buffer ?? r.texture; return of && !records.isLive(of.record); });

  // Every record again, in creation order, which is an order that has what each needs before it. Contents are empty.
  async function remake() {
    for (const record of records.values()) {
      try {
        if (record.wrapper.state !== undefined) build(record.wrapper);
        else if (!spent(record)) {
          record.native = device.create(record);
          if (record.kind === 'texture') views(record);
        }
      } catch (e) { report(record)(e); }
    }
    await answered();
  }

  // Then the contents, from whoever has them, in the same order.
  async function refill() {
    const owed = [...records.values()].filter((record) => record.restore), waits = [];
    // What has not come back yet. A callback is our own code, so it is not given up; but a report made meanwhile names it,
    // and after a while the log does, for a game that stays paused says nothing of itself.
    const mine = recovery.generation, waiting = new Set();
    const current = () => !disposed && mine === recovery.generation;
    const named = () => {
      const labels = [...waiting].map((record) => record.label);
      return `the restore of ${labels.slice(0, 5).join(', ')}${labels.length > 5 ? ` and ${labels.length - 5} more` : ''}`;
    };
    const came = (record) => () => {
      waiting.delete(record);
      if (current()) step(waiting.size ? named() : null);
    };
    for (const record of owed) {
      if (!records.isLive(record)) continue;
      try {
        const answer = record.restore(record.wrapper, rhi);
        if (typeof answer?.then !== 'function') continue;
        waiting.add(record);
        waits.push(Promise.resolve(answer).catch(report(record)).finally(came(record)));
      } catch (e) { report(record)(e); }
    }
    if (waiting.size) step(named());
    const late = timers.setTimeout(() => {
      if (current() && waiting.size) diag.warn('restore', `after ${PATIENCE_MS / 1000} s still waiting for ${named()}`);
    }, PATIENCE_MS);
    await Promise.all(waits);
    timers.clearTimeout?.(late);
    await answered();
  }

  // Until nothing is compiling and the driver's checks have answered, or the state changes. A device that stops answering
  // is no recovery.
  async function answered() {
    const mine = recovery.generation;
    while (pending.size && mine === recovery.generation) {
      step('a pipeline of the new device');
      await within(timers, PATIENCE_MS, 'a pipeline of the new device', Promise.race(pending));
    }
    if (mine !== recovery.generation) return;
    step('the checks of the new device');
    await within(timers, PATIENCE_MS, 'the checks of the new device', device.checked());
    step(null);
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
    const mine = recovery.generation;
    // What the checks refuse, guard() has kept already; what the driver refuses later is kept here.
    const pending = guard(fn);
    try {
      const data = await pending;
      if (mine === recovery.generation) return data;
      throw new RhiError('lost', 'the read failed: the graphics device was lost');
    } catch (e) {
      // A read that fails may be the first sign of a loss that has not been told yet.
      if (mine === recovery.generation && recovery.state === 'ready') {
        await Promise.race([recovery.changed, new Promise((done) => timers.setTimeout(done, device.isLost() ? 1000 : 50))]);
      }
      if (mine !== recovery.generation || (e.code === 'lost' && recovery.state !== 'ready')) {
        throw new RhiError('lost', 'the read failed: the graphics device was lost', e.label);
      }
      diag.error(codeOf(e, 'threw'), e.message, e.label ?? '');
      throw e;
    }
  }

  const rhi = {
    backend: device.name,
    surface,
    // 'ready' | 'lost' | 'restoring' | 'dead'.
    get state() { return recovery.state; },
    // The one in use: another after a WebGL2 context that did not come back.
    get canvas() { return canvas; },
    // Resolves when the rhi is ready, at once if it is; rejects if the graphics are given up.
    async whenReady() {
      for (;;) {
        if (disposed) throw new RhiError('disposed', 'the rhi was disposed');
        if (recovery.state === 'dead') throw new RhiError('dead', 'the graphics are given up: load the page again');
        if (recovery.state === 'ready') return;
        await recovery.changed;
      }
    },
    // Each returns a function that takes the listener away. onLost: nothing made on the device is left, and frames do
    // nothing. onRestore: everything is made and filled again. onDead: there will be no restore.
    onLost: (fn) => { listeners.lost.add(fn); return () => listeners.lost.delete(fn); },
    onRestore: (fn) => { listeners.restored.add(fn); return () => listeners.restored.delete(fn); },
    onDead: (fn) => { listeners.dead.add(fn); return () => listeners.dead.delete(fn); },
    debug: {
      // Loses the device as a driver would: told of it in a later task. restore: false leaves a WebGL2 context lost.
      lose(options) { device.lose(options); },
      onOp(fn) { hook = fn; },
    },
    stats,
    // Milliseconds of the GPU's time by the name a pass gave as `timer`, the latest measured, some frames late. Empty, never
    // zero, where caps.timestamps is false.
    timings: timings.values,
    createCommandEncoder(label) {
      if (disposed) throw new RhiError('disposed', 'the rhi was disposed');
      if (hook) hook();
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
    // What the screen is given of the surface: asked for in the task that drew it, as readTexture of the surface is, but read
    // from the canvas, after whatever a backend does to show it. -> as readTexture, the whole canvas.
    async readCanvas() {
      const width = canvas?.width, height = canvas?.height;
      const data = await read(() => {
        if (!surface) throw new RhiError('usage', 'there is no canvas to read', 'surface');
        if (!(surfaceView.texture.usage & TextureUsage.COPY_SRC)) throw new RhiError('usage', 'the surface was not made to be read', 'surface');
        return device.readCanvas('canvas', width, height);
      });
      return { data, width, height, layers: 1, bytesPerRow: width * 4, format: surface.format };
    },
    readBuffer(buffer, offset = 0, size = (buffer?.size ?? 0) - offset) {
      return read(() => {
        checkReadBuffer(buffer, offset, size, { isLive });
        return device.readBuffer(buffer.label, buffer.record.native, offset, size, buffer.usage);
      });
    },
    reason: reason ?? opened.reason,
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
    // A group does not keep its buffers and textures alive: destroying one frees it at once. A sampler holds no memory to give
    // back and is shared by whoever asks for the same, so a group keeps it, as WebGPU's own groups do: it lives, and is made
    // again after a loss, for as long as the group.
    createBindGroup: (desc) => guard(() => {
      const d = check.bindGroup(desc), kept = d.layout.record.desc.entries;
      const samplers = d.entries.filter((entry, i) => kept[i].sampler).map((entry) => entry.resource.record);
      return create('bind-group', d, { deps: [d.layout.record, ...samplers] });
    }),
    createShaderModule: (desc) => guard(() => create('shader-module', check.shaderModule(desc))),
    createRenderPipeline: (desc) => guard(() => { const d = check.renderPipeline(desc); return pipeline('render-pipeline', d, [d.vertex.module]); }),
    createComputePipeline: (desc) => guard(() => { const d = check.computePipeline(desc); return pipeline('compute-pipeline', d, [d.compute.module]); }),

    // Asked for every frame by a pass: a view that was made before is found without making anything.
    view(texture, desc) {
      enter();
      try {
        if (!isLive(texture, 'texture')) throw new RhiError('destroyed', 'the texture was destroyed', texture.label);
        const d = check.view(texture, desc, wanted), views = texture.views;
        for (let i = 0; i < views.length; i++) {
          const view = views[i];
          if (view.dimension === d.dimension && view.baseMipLevel === d.baseMipLevel && view.mipLevelCount === d.mipLevelCount &&
              view.baseArrayLayer === d.baseArrayLayer && view.arrayLayerCount === d.arrayLayerCount && view.aspect === d.aspect) return view;
        }
        // Sealed, not frozen: a restore gives it another native.
        const view = Object.seal({ ...d, texture, native: null });
        view.native = device.createView(texture.record, view);
        views.push(view);
        return view;
      } catch (e) { return failed(e); }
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

    // Resolves when no pipeline is compiling and every check of the driver asked for so far has answered. A lost device is
    // waited for.
    async pipelinesReady(onProgress) {
      const before = settled;
      while (!disposed) {
        const state = recovery.state;
        if (state === 'dead') throw new RhiError('dead', 'the graphics are given up: load the page again');
        if (pending.size) {
          await Promise.race([...pending, recovery.changed]);
          onProgress?.(settled - before, asked - before);
        } else if (state === 'lost' || (state === 'restoring' && !recovery.refilling) || device.isLost()) {
          await recovery.changed;
        } else {
          await device.checked();
          if (!pending.size && !device.isLost()) break;
        }
      }
      let ready = 0, failed = 0;
      for (const r of records.values()) {
        if (r.wrapper.state === 'ready') ready++;
        else if (r.wrapper.state === 'failed') failed++;
      }
      return { ready, failed };
    },

    // Resolves when generateMipmaps of this texture can run, whatever else is still compiling.
    async mipmapsReady(texture) {
      const pipeline = guard(() => {
        const found = mipmaps.pipelineFor(texture);
        if (!found) throw new RhiError('mipmaps', 'mipmapsReady takes a live texture of this rhi made with mipmaps: true', texture?.label);
        return found;
      });
      while (pipeline.state === 'pending') {
        if (disposed) throw new RhiError('disposed', 'the rhi was disposed');
        if (recovery.state === 'dead') throw new RhiError('dead', 'the graphics are given up: load the page again');
        const { built } = pipeline.record;
        await (built ? Promise.race([built, recovery.changed]) : recovery.changed);
      }
    },

    queue: {
      submit(list) {
        if (disposed) throw new RhiError('disposed', 'the rhi was disposed');
        if (hook) hook();
        // What the commands read from the rings is there before they run.
        for (let i = 0; i < rings.length; i++) rings[i].flush();
        encoding.submit(list);
      },
      // As in WebGPU, dataOffset and size count elements of a typed array.
      writeBuffer(buffer, offset, data, dataOffset = 0, size) {
        enter();
        try {
          const bytes = asBytes(data), unit = data.BYTES_PER_ELEMENT ?? 1;
          const from = dataOffset * unit, length = size === undefined ? bytes.length - from : size * unit;
          check.writeBuffer(buffer, offset, bytes, from, length, validate);
          device.writeBuffer(buffer.record, offset, bytes, from, length);
        } catch (e) { failed(e); }
      },
      writeTexture(dst, data, layout, size) {
        enter();
        try {
          const bytes = asBytes(data);
          const region = check.writeTexture(dst, bytes, layout, size, written);
          device.writeTexture(dst.texture.record, region, bytes);
        } catch (e) { failed(e); }
      },
    },

    // Frames. A frame's ring data is what was taken between these two; the upload queue moves on once a frame.
    // -> false where nothing should be drawn: the canvas has no size, or there is no device. While contents are being
    // restored the upload queue moves all the same, for a restore callback may wait for it.
    beginFrame() {
      if (disposed) throw new RhiError('disposed', 'the rhi was disposed');
      if (inFrame) guard(() => { throw new RhiError('frame', 'beginFrame inside a frame'); });
      // A loss that has not been told yet is not looked for: the frame's calls go nowhere, as any do until it is.
      if (recovery.state !== 'ready') {
        if (recovery.refilling) uploads.pump();
        return false;
      }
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
          check.writeBuffer(target, offset, bytes, 0, bytes.length, validate);
          return uploads.addBuffer(target.record, offset, bytes, priority);
        });
      },
      texture(dst, data, layout, size, { priority = 0 } = {}) {
        return guard(() => {
          const bytes = bytesOf(data);
          // Its own region: the queue keeps it until the last slice is written.
          const region = check.writeTexture(dst, bytes, layout, size, {});
          return uploads.addTexture(dst.texture.record, region, bytes, priority);
        });
      },
    },

    report: () => records.report(),
    // Waits until the driver has said what it has to say of the work submitted so far; it is in diag then.
    drainErrors: () => device.drainErrors(),

    // Everything a saved report needs to explain a picture that is wrong or missing.
    describe() {
      device.drain('before the report');
      const totals = records.report();
      const pipelines = { pending: 0, ready: 0, failed: [] };
      for (const r of records.values()) {
        if (r.wrapper.state === 'failed') pipelines.failed.push({ label: r.label, error: r.wrapper.error.message });
        else if (r.wrapper.state) pipelines[r.wrapper.state]++;
      }
      return { backend: device.name, state: recovery.state, doing, losses: recovery.losses, reason: rhi.reason, boot, validating: validate, internalResources: totals.internal, info: { ...device.info }, features: [...device.features].sort(), limits: { ...device.limits }, supported: device.supported,
        caps: { ...device.caps }, formats: [...support.keys()], errorCount: diag.errors, log: diag.entries(), timings: { ...timings.values },
        resources: { count: totals.count, bytes: totals.bytes, byKind: totals.byKind }, pipelines, stats: { ...stats },
        surface: surface && { format: surface.format, width: canvas.width, height: canvas.height } };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      recovery.stop();
      records.clear();
      device.detach();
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
  const writeBuffer = (record, offset, bytes, from, length) => device.writeBuffer(record, offset, bytes, from, length);
  uploads = createUploads({ writeBuffer, writeTexture: (record, region, bytes) => device.writeTexture(record, region, bytes),
    failed: (error, label) => diag.error(codeOf(error, 'threw'), error.message, label) });
  const ringDeps = { stats, write: writeBuffer, check: validate ? (b, offset, bytes) => check.writeBuffer(b, offset, bytes, 0, bytes.length, true) : null,
    createGroup: (desc) => own(() => rhi.createBindGroup(desc)), destroy: (object) => rhi.destroy(object),
    isLive: (layout) => isLive(layout, 'bind-group-layout') };
  // The uniform ring is the rhi's own: its pages are counted apart from what callers must free.
  uniforms = createRing({ ...ringDeps, createBuffer: (desc) => own(() => rhi.createBuffer(desc)) }, UNIFORM_RING);
  rings.push(uniforms);
  rhi.uniforms = uniforms;
  // Lost while it was being opened: what it said then had nobody to hear it.
  if (device.isLost()) recovery.lose({ reason: 'lost at the start' });
  return rhi;
}
