// A WebGPU that draws nothing: it records calls, counts what holds memory, refuses destroyed objects as a real device does,
// and fails where a test says. It proves our logic; the drivers are proven in the browsers.
const DEFAULT_LIMITS = { maxBindGroups: 4, maxUniformBufferBindingSize: 65536, minUniformBufferOffsetAlignment: 256,
  maxDynamicUniformBuffersPerPipelineLayout: 8, maxUniformBuffersPerShaderStage: 12, maxSampledTexturesPerShaderStage: 16,
  maxSamplersPerShaderStage: 16, maxVertexBuffers: 8, maxVertexAttributes: 16, maxVertexBufferArrayStride: 2048, maxColorAttachments: 8,
  maxColorAttachmentBytesPerSample: 32, maxInterStageShaderVariables: 16, maxTextureDimension2D: 8192, maxTextureDimension3D: 2048,
  maxTextureArrayLayers: 256 };
export const ALL_FEATURES = ['texture-compression-bc', 'texture-compression-etc2', 'texture-compression-astc', 'float32-filterable',
  'float32-blendable', 'rg11b10ufloat-renderable', 'depth32float-stencil8', 'timestamp-query', 'indirect-first-instance'];

export function fakeGpu({ features = ALL_FEATURES, limits = {}, adapter = true, messages = [] } = {}) {
  const calls = [], uncaptured = [], failing = new Map(), scopes = [];
  const live = new Set();
  let requested = null;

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
    createBuffer(desc) { call('createBuffer', desc); return thing('buffer', desc, true); },
    createTexture(desc) {
      call('createTexture', desc);
      const texture = thing('texture', desc, true);
      texture.createView = (view) => { call('createView', view); alive(texture); return { type: 'view', label: view.label, texture, desc: view }; };
      return texture;
    },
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
      writeBuffer(buffer, offset, data) { call('writeBuffer', buffer, offset, data.slice()); alive(buffer); },
      writeTexture(dst, data, layout, size) { call('writeTexture', dst, data, layout, size); alive(dst.texture); },
    },
    destroy: () => calls.push(['destroyDevice']),
  };
  function compile(name, desc) {
    calls.push([name, desc]);
    const message = failing.get(name);
    failing.delete(name);
    // A real compile answers in a later task.
    return new Promise((done, fail) => setImmediate(() => (message ? fail(new Error(message)) : done(thing('pipeline', desc)))));
  }

  const gpu = {
    requestAdapter: async () => (adapter ? {
      features: new Set(features), info: { vendor: 'fake', architecture: 'none', device: '', description: 'a fake adapter' },
      requestDevice: async (desc) => { requested = desc; return Object.assign(device, { features: new Set(desc.requiredFeatures) }); },
    } : null),
  };
  return { gpu, device, calls, live: () => live.size, requested: () => requested,
    fail: (name, message) => failing.set(name, message),
    named: (name) => calls.filter((c) => c[0] === name) };
}
