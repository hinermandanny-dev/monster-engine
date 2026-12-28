// A WebGPU that draws nothing: it records calls, counts what holds memory, refuses destroyed objects as a real device does,
// and fails where a test says. It proves our logic; the drivers are proven in the browsers. Each device is its own: a lost
// one is silent, as a real one is, and what was made on it is refused by the next.
const DEFAULT_LIMITS = { maxBindGroups: 4, maxUniformBufferBindingSize: 65536, minUniformBufferOffsetAlignment: 256,
  maxDynamicUniformBuffersPerPipelineLayout: 8, maxUniformBuffersPerShaderStage: 12, maxSampledTexturesPerShaderStage: 16,
  maxSamplersPerShaderStage: 16, maxVertexBuffers: 8, maxVertexAttributes: 16, maxVertexBufferArrayStride: 2048, maxColorAttachments: 8,
  maxColorAttachmentBytesPerSample: 32, maxInterStageShaderVariables: 16, maxTextureDimension2D: 8192, maxTextureDimension3D: 2048,
  maxTextureArrayLayers: 256, maxStorageBuffersPerShaderStage: 8, maxStorageTexturesPerShaderStage: 4,
  maxStorageBufferBindingSize: 134217728, maxComputeWorkgroupsPerDimension: 65535 };
export const ALL_FEATURES = ['texture-compression-bc', 'texture-compression-etc2', 'texture-compression-astc', 'float32-filterable',
  'float32-blendable', 'rg11b10ufloat-renderable', 'depth32float-stencil8', 'timestamp-query', 'indirect-first-instance'];

export function fakeGpu({ features = ALL_FEATURES, limits = {}, adapter = true, messages = [], format = 'bgra8unorm', context = true } = {}) {
  const calls = [], failing = new Map(), devices = [];
  const live = new Set();
  let requested = null, refusing = 0;
  const clock = { now: 5_000_000_000, passTime: 2_000_000 };

  // The device in use.
  const device = () => devices.at(-1);
  // Errors of a lost device are never told.
  function report(message, to = device()) {
    if (to.gone) return;
    const scope = to.scopes.at(-1);
    if (scope) scope.error ??= { message };
    else for (const listener of to.uncaptured) listener({ error: { message } });
  }
  function call(name, ...args) {
    calls.push([name, ...args]);
    if (failing.has(name)) { report(failing.get(name)); failing.delete(name); return false; }
    return true;
  }
  const alive = (object, on = device()) => {
    if (object?.dead) report(`${object.label} is destroyed`, on);
    if (object?.owner && object.owner !== on) report(`${object.label} is of another device`, on);
  };
  // What a buffer the CPU reads holds: a pattern that says which byte was read from where.
  const pattern = (i) => i % 251;
  function mappable(object) {
    object.mapAsync = async (mode) => {
      calls.push(['mapAsync', object.label, mode]);
      if (object.owner.gone) throw Object.assign(new Error('AbortError: the device is lost'), { name: 'AbortError' });
      const message = failing.get('mapAsync');
      failing.delete('mapAsync');
      if (message) throw Object.assign(new Error(message), { name: message.split(':')[0] });
    };
    object.getMappedRange = () => {
      const out = Uint8Array.from({ length: object.desc.size }, (_, i) => pattern(i));
      if (object.bytes) out.set(object.bytes);
      return out.buffer;
    };
    object.unmap = () => calls.push(['unmap', object.label]);
  }
  // As a driver reads a descriptor: at the call, after which the caller may refill it.
  const given = (v) => ({ ...v, ...(v.origin && { origin: [...v.origin] }) });
  // A command encoder remembers what it was given, so that submit can refuse what was destroyed since.
  function commandEncoder(desc, owner) {
    const used = [];
    const use = (...objects) => used.push(...objects.filter(Boolean));
    const record = (name) => (...args) => { call(name, ...args); };
    const bound = (index, group) => { for (const { resource } of group.desc.entries) use(resource.buffer ?? resource.texture); };
    // A timed pass writes the clock at its two ends; each pass takes `passTime` nanoseconds of it.
    const stamp = (writes) => {
      if (!writes) return;
      const { querySet, beginningOfPassWriteIndex: from, endOfPassWriteIndex: to } = writes;
      querySet.times[from] = clock.now;
      clock.now += clock.passTime;
      querySet.times[to] = clock.now;
    };
    return {
      label: desc.label,
      // The descriptor is the caller's to refill, so the fake keeps a copy of what it said.
      beginComputePass(d) {
        call('beginComputePass', { label: d.label, timestampWrites: d.timestampWrites && { ...d.timestampWrites } });
        stamp(d.timestampWrites);
        return {
          setPipeline: record('setPipeline'), end: record('end'), dispatchWorkgroups: record('dispatchWorkgroups'),
          setBindGroup(index, group, ...rest) { call('setBindGroup', index, group, ...rest); bound(index, group); },
          dispatchWorkgroupsIndirect(buffer, offset) { call('dispatchWorkgroupsIndirect', buffer, offset); use(buffer); },
        };
      },
      resolveQuerySet(querySet, first, count, buffer, offset) {
        call('resolveQuerySet', querySet, first, count, buffer, offset);
        buffer.bytes = new Uint8Array(BigUint64Array.from(querySet.times.slice(first, first + count), (t) => BigInt(t ?? 0)).buffer);
        use(buffer);
      },
      beginRenderPass(d) {
        const colors = d.colorAttachments.map((a) => ({ ...a }));
        call('beginRenderPass', { label: d.label, colorAttachments: colors, depthStencilAttachment: d.depthStencilAttachment && { ...d.depthStencilAttachment },
          timestampWrites: d.timestampWrites && { ...d.timestampWrites } });
        stamp(d.timestampWrites);
        for (const a of colors) use(a.view.texture, a.resolveTarget?.texture);
        use(d.depthStencilAttachment?.view.texture);
        return {
          setPipeline: record('setPipeline'), setViewport: record('setViewport'), setScissorRect: record('setScissorRect'),
          setBlendConstant: record('setBlendConstant'), setStencilReference: record('setStencilReference'),
          draw: record('draw'), drawIndexed: record('drawIndexed'), end: record('end'),
          drawIndirect(buffer, offset) { call('drawIndirect', buffer, offset); use(buffer); },
          drawIndexedIndirect(buffer, offset) { call('drawIndexedIndirect', buffer, offset); use(buffer); },
          setBindGroup(index, group, ...rest) { call('setBindGroup', index, group, ...rest); bound(index, group); },
          setVertexBuffer(slot, buffer, offset, size) { call('setVertexBuffer', slot, buffer, offset, size); use(buffer); },
          setIndexBuffer(buffer, format, offset, size) { call('setIndexBuffer', buffer, format, offset, size); use(buffer); },
        };
      },
      copyTextureToBuffer(from, to, size) { call('copyTextureToBuffer', given(from), given(to), [...size]); use(from.texture, to.buffer); },
      copyBufferToBuffer(from, at, to, toAt, size) {
        call('copyBufferToBuffer', from, at, to, toAt, size);
        if (from.bytes) to.bytes = from.bytes.slice(at, at + size);
        use(from, to);
      },
      // The descriptors are the caller's to refill, so copies of what they said are kept.
      copyBufferToTexture(from, to, size) { call('copyBufferToTexture', given(from), given(to), [...size]); use(from.buffer, to.texture); },
      copyTextureToTexture(from, to, size) { call('copyTextureToTexture', given(from), given(to), [...size]); use(from.texture, to.texture); },
      finish() { call('finish', desc.label); return { label: desc.label, used, owner }; },
    };
  }
  let presented = 0;
  const canvasContext = {
    configure: (desc) => call('configure', desc),
    getCurrentTexture() {
      const texture = { type: 'canvas texture', label: `canvas ${++presented}`, dead: false };
      texture.createView = () => ({ type: 'view', label: texture.label, texture });
      return texture;
    },
  };
  const canvas = { width: 300, height: 150, getContext: (type) => (context && type === 'webgpu' ? canvasContext : null) };

  function thing(type, desc, holdsMemory) {
    const object = { type, label: desc.label, desc, dead: false, owner: device() };
    if (holdsMemory) {
      live.add(object);
      object.destroy = () => { calls.push(['destroy', object.label]); object.dead = true; live.delete(object); };
    }
    return object;
  }

  function makeDevice() {
  const uncaptured = [], scopes = [];
  let lost;
  const own = {
    uncaptured, scopes, gone: false,
    limits: { ...DEFAULT_LIMITS, ...limits },
    lost: new Promise((done) => { lost = done; }),
    addEventListener: (type, listener) => { if (type === 'uncapturederror') uncaptured.push(listener); },
    pushErrorScope: () => scopes.push({ error: null }),
    popErrorScope() { const scope = scopes.pop(); return Promise.resolve(own.gone ? null : scope.error); },
    createBuffer(desc) {
      call('createBuffer', desc);
      const buffer = thing('buffer', desc, true);
      mappable(buffer);
      return buffer;
    },
    createCommandEncoder(desc) { calls.push(['createCommandEncoder', desc.label]); return commandEncoder({ label: desc.label }, own); },
    createTexture(desc) {
      call('createTexture', desc);
      const texture = thing('texture', desc, true);
      texture.createView = (view) => { call('createView', view); alive(texture); return { type: 'view', label: view.label, texture, desc: view }; };
      return texture;
    },
    createQuerySet(desc) { call('createQuerySet', desc); return { ...thing('query-set', desc), times: new Array(desc.count) }; },
    createSampler(desc) { call('createSampler', desc); return thing('sampler', desc); },
    createBindGroupLayout(desc) { call('createBindGroupLayout', desc); return thing('bind-group-layout', desc); },
    createPipelineLayout(desc) { call('createPipelineLayout', desc); return thing('pipeline-layout', desc); },
    createBindGroup(desc) {
      call('createBindGroup', desc);
      alive(desc.layout, own);
      for (const { resource } of desc.entries) alive(resource.buffer ?? resource.texture ?? resource, own);
      return thing('bind-group', desc);
    },
    createShaderModule(desc) {
      call('createShaderModule', desc);
      return { ...thing('shader-module', desc), getCompilationInfo: () => Promise.resolve({ messages }) };
    },
    createRenderPipelineAsync(desc) { return compile('createRenderPipelineAsync', desc); },
    createComputePipelineAsync(desc) { return compile('createComputePipelineAsync', desc); },
    queue: {
      async onSubmittedWorkDone() { calls.push(['onSubmittedWorkDone']); },
      writeBuffer(buffer, offset, data, from = 0, length = data.length - from) { call('writeBuffer', buffer, offset, data.slice(from, from + length)); alive(buffer, own); },
      // The descriptors are the caller's to refill, so copies of what they said are kept.
      writeTexture(dst, data, layout, size) { call('writeTexture', { ...dst, origin: [...dst.origin] }, data, { ...layout }, [...size]); alive(dst.texture, own); },
      submit(list) {
        call('submit', list.map((c) => c.label));
        for (const commands of list) {
          alive({ label: commands.label, owner: commands.owner }, own);
          commands.used.forEach((object) => alive(object, own));
        }
      },
    },
    destroy() {
      calls.push(['destroyDevice']);
      lose('destroyed', own);
    },
  };
  own.tell = lost;
  return own;
  }
  // What a driver does, and what destroy() does: the promise resolves and everything made on the device is gone.
  function lose(reason = 'unknown', which = device()) {
    if (which.gone) return;
    which.gone = true;
    for (const object of live) if (object.owner === which) { object.dead = true; live.delete(object); }
    which.tell({ reason, message: `the fake device is ${reason}` });
  }
  devices.push(makeDevice());
  let asked = 0;
  function compile(name, desc) {
    calls.push([name, desc]);
    const message = failing.get(name);
    failing.delete(name);
    // A real compile answers in a later task.
    return new Promise((done, fail) => setImmediate(() => (message ? fail(Object.assign(new Error(message), { code: 0 })) : done(thing('pipeline', desc)))));
  }

  const gpu = {
    getPreferredCanvasFormat: () => format,
    // An adapter gives one device.
    requestAdapter: async () => {
      if (refusing) { refusing--; return null; }
      if (!adapter) return null;
      let spent = false;
      return {
        features: new Set(features), limits: { ...DEFAULT_LIMITS, ...limits }, info: { vendor: 'fake', architecture: 'none', device: '', description: 'a fake adapter' },
        requestDevice: async (desc) => {
          if (spent) throw new Error('the adapter has given its device');
          spent = true;
          requested = desc;
          if (asked++) devices.push(makeDevice());
          return Object.assign(device(), { features: new Set(desc.requiredFeatures) });
        },
      };
    },
  };
  return { gpu, get device() { return device(); }, devices, lose, refuse: (n) => { refusing = n; }, calls, canvas, pattern, clock, live: () => live.size, requested: () => requested,
    fail: (name, message) => failing.set(name, message),
    named: (name) => calls.filter((c) => c[0] === name) };
}
