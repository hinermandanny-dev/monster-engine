// A WebGPU that draws nothing: it records calls, counts what holds memory, refuses destroyed objects as a real device does,
// and fails where a test says. It proves our logic; the drivers are proven in the browsers.
const DEFAULT_LIMITS = { maxBindGroups: 4, maxUniformBufferBindingSize: 65536, minUniformBufferOffsetAlignment: 256,
  maxDynamicUniformBuffersPerPipelineLayout: 8, maxUniformBuffersPerShaderStage: 12, maxSampledTexturesPerShaderStage: 16,
  maxSamplersPerShaderStage: 16, maxVertexBuffers: 8, maxVertexAttributes: 16, maxVertexBufferArrayStride: 2048, maxColorAttachments: 8,
  maxColorAttachmentBytesPerSample: 32, maxInterStageShaderVariables: 16, maxTextureDimension2D: 8192, maxTextureDimension3D: 2048,
  maxTextureArrayLayers: 256, maxStorageBuffersPerShaderStage: 8, maxStorageTexturesPerShaderStage: 4,
  maxStorageBufferBindingSize: 134217728, maxComputeWorkgroupsPerDimension: 65535 };
export const ALL_FEATURES = ['texture-compression-bc', 'texture-compression-etc2', 'texture-compression-astc', 'float32-filterable',
  'float32-blendable', 'rg11b10ufloat-renderable', 'depth32float-stencil8', 'timestamp-query', 'indirect-first-instance'];

export function fakeGpu({ features = ALL_FEATURES, limits = {}, adapter = true, messages = [], format = 'bgra8unorm', context = true } = {}) {
  const calls = [], uncaptured = [], failing = new Map(), scopes = [];
  const live = new Set();
  let requested = null;
  const clock = { now: 5_000_000_000, passTime: 2_000_000 };

  function report(message) {
    const scope = scopes.at(-1);
    if (scope) scope.error ??= { message };
    else for (const listener of uncaptured) listener({ error: { message } });
  }
  function call(name, ...args) {
    calls.push([name, ...args]);
    if (failing.has(name)) { report(failing.get(name)); failing.delete(name); return false; }
    return true;
  }
  const alive = (object) => { if (object?.dead) report(`${object.label} is destroyed`); };
  // What a buffer the CPU reads holds: a pattern that says which byte was read from where.
  const pattern = (i) => i % 251;
  function mappable(object) {
    object.mapAsync = async (mode) => {
      calls.push(['mapAsync', object.label, mode]);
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
  // A command encoder remembers what it was given, so that submit can refuse what was destroyed since.
  function commandEncoder(desc) {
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
      copyTextureToBuffer(from, to, size) { call('copyTextureToBuffer', from, to, size); use(from.texture, to.buffer); },
      copyBufferToBuffer(from, at, to, toAt, size) {
        call('copyBufferToBuffer', from, at, to, toAt, size);
        if (from.bytes) to.bytes = from.bytes.slice(at, at + size);
        use(from, to);
      },
      // The descriptors are the caller's to refill, so copies of what they said are kept.
      copyBufferToTexture(from, to, size) { call('copyBufferToTexture', { ...from }, { ...to }, [...size]); use(from.buffer, to.texture); },
      copyTextureToTexture(from, to, size) { call('copyTextureToTexture', { ...from }, { ...to }, [...size]); use(from.texture, to.texture); },
      finish() { call('finish', desc.label); return { label: desc.label, used }; },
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
    const object = { type, label: desc.label, desc, dead: false };
    if (holdsMemory) {
      live.add(object);
      object.destroy = () => { calls.push(['destroy', object.label]); object.dead = true; live.delete(object); };
    }
    return object;
  }

  const device = {
    limits: { ...DEFAULT_LIMITS, ...limits },
    addEventListener: (type, listener) => { if (type === 'uncapturederror') uncaptured.push(listener); },
    pushErrorScope: () => scopes.push({ error: null }),
    popErrorScope() { const scope = scopes.pop(); return Promise.resolve(scope.error); },
    createBuffer(desc) {
      call('createBuffer', desc);
      const buffer = thing('buffer', desc, true);
      mappable(buffer);
      return buffer;
    },
    createCommandEncoder(desc) { calls.push(['createCommandEncoder', desc.label]); return commandEncoder({ label: desc.label }); },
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
      for (const { resource } of desc.entries) alive(resource.buffer ?? resource.texture ?? resource);
      return thing('bind-group', desc);
    },
    createShaderModule(desc) {
      call('createShaderModule', desc);
      return { ...thing('shader-module', desc), getCompilationInfo: () => Promise.resolve({ messages }) };
    },
    createRenderPipelineAsync(desc) { return compile('createRenderPipelineAsync', desc); },
    createComputePipelineAsync(desc) { return compile('createComputePipelineAsync', desc); },
    queue: {
      writeBuffer(buffer, offset, data, from = 0, length = data.length - from) { call('writeBuffer', buffer, offset, data.slice(from, from + length)); alive(buffer); },
      // The descriptors are the caller's to refill, so copies of what they said are kept.
      writeTexture(dst, data, layout, size) { call('writeTexture', { ...dst, origin: [...dst.origin] }, data, { ...layout }, [...size]); alive(dst.texture); },
      submit(list) { call('submit', list.map((c) => c.label)); for (const commands of list) commands.used.forEach(alive); },
    },
    destroy: () => calls.push(['destroyDevice']),
  };
  function compile(name, desc) {
    calls.push([name, desc]);
    const message = failing.get(name);
    failing.delete(name);
    // A real compile answers in a later task.
    return new Promise((done, fail) => setImmediate(() => (message ? fail(Object.assign(new Error(message), { code: 0 })) : done(thing('pipeline', desc)))));
  }

  const gpu = {
    getPreferredCanvasFormat: () => format,
    requestAdapter: async () => (adapter ? {
      features: new Set(features), info: { vendor: 'fake', architecture: 'none', device: '', description: 'a fake adapter' },
      requestDevice: async (desc) => { requested = desc; return Object.assign(device, { features: new Set(desc.requiredFeatures) }); },
    } : null),
  };
  return { gpu, device, calls, canvas, pattern, clock, live: () => live.size, requested: () => requested,
    fail: (name, message) => failing.set(name, message),
    named: (name) => calls.filter((c) => c[0] === name) };
}
