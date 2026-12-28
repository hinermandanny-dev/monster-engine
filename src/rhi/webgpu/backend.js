// WebGPU (plan.md section 6): the descriptors are already WebGPU's, so this forwards them with natives in place of wrappers.
import { RhiError, TextureUsage } from '../types.js';
import { createEncoding } from './encode.js';
import { within, ANSWER_MS } from '../deadline.js';

// Asked for only where the adapter lists them, so a request cannot fail on a strange adapter.
const WANTED = ['texture-compression-bc', 'texture-compression-etc2', 'texture-compression-astc', 'float32-filterable',
  'float32-blendable', 'rg11b10ufloat-renderable', 'depth32float-stencil8', 'timestamp-query', 'indirect-first-instance'];

// Portable limit name: the device's name.
const LIMIT_NAMES = {
  bindGroups: 'maxBindGroups', uniformBindingSize: 'maxUniformBufferBindingSize', uniformOffsetAlignment: 'minUniformBufferOffsetAlignment',
  dynamicOffsetsPerLayout: 'maxDynamicUniformBuffersPerPipelineLayout', uniformBuffersPerStage: 'maxUniformBuffersPerShaderStage',
  texturesPerStage: 'maxSampledTexturesPerShaderStage', samplersPerStage: 'maxSamplersPerShaderStage', vertexBuffers: 'maxVertexBuffers',
  vertexAttributes: 'maxVertexAttributes', vertexStride: 'maxVertexBufferArrayStride', colorTargets: 'maxColorAttachments',
  colorBytesPerSample: 'maxColorAttachmentBytesPerSample', interStageVariables: 'maxInterStageShaderVariables',
  textureSize2d: 'maxTextureDimension2D', textureSize3d: 'maxTextureDimension3D', textureLayers: 'maxTextureArrayLayers',
  storageBuffersPerStage: 'maxStorageBuffersPerShaderStage', storageTexturesPerStage: 'maxStorageTexturesPerShaderStage',
  storageBindingSize: 'maxStorageBufferBindingSize', dispatchSize: 'maxComputeWorkgroupsPerDimension',
};

// step(what): told before each question the browser has to answer, for a report made while the answer is awaited.
// found: filled with what is known of the hardware as soon as it is, so that a report has it also where opening then fails.
export async function openWebGPU({ gpu, diag, validate, timings, timers, step, onLost, found = {} }) {
  if (!gpu) throw new RhiError('no-webgpu', 'this browser has no WebGPU');
  const ask = (what, question, late) => {
    step(what);
    return within(timers, ANSWER_MS, what, question, late);
  };
  const adapter = await ask('requestAdapter', gpu.requestAdapter({ powerPreference: 'high-performance' }));
  if (!adapter) throw new RhiError('no-webgpu', 'WebGPU offers no adapter');
  const { vendor = '', architecture = '', device: model = '', description = '' } = adapter.info ?? {};
  found.info = { vendor, architecture, device: model, description, software: /swiftshader|llvmpipe|software/i.test(`${vendor} ${architecture} ${description}`) };
  found.supported = { features: [...adapter.features].sort(), limits: {} };
  // Its limits are properties of the prototype: for..in finds them, Object.keys does not.
  for (const name in adapter.limits) found.supported.limits[name] = adapter.limits[name];
  found.format = gpu.getPreferredCanvasFormat();
  const features = WANTED.filter((f) => adapter.features.has(f));
  const device = await ask('requestDevice', adapter.requestDevice({ label: 'monster-engine', requiredFeatures: features }),
    (tooLate) => tooLate.destroy());
  let lost = false;
  device.lost.then((info) => {
    lost = true;
    onLost({ reason: info.reason, message: info.message });
  });
  const scopes = new Set();
  device.addEventListener('uncapturederror', (e) => diag.error('uncaptured', e.error.message));

  // The driver's own check of one call, so that its message names the object. It answers later: see checked().
  function scoped(label, fn) {
    if (!validate) return fn();
    device.pushErrorScope('validation');
    try { return fn(); }
    finally {
      const scope = device.popErrorScope().then((error) => { if (error) diag.error('driver', error.message, label); }, () => {})
        .finally(() => scopes.delete(scope));
      scopes.add(scope);
    }
  }

  const native = (wrapper) => wrapper.record.native;
  const resource = (r) => (r.buffer ? { buffer: native(r.buffer), offset: r.offset, size: r.size } : r.texture ? r.native : native(r));

  const make = {
    buffer: ({ label, size, usage }) => device.createBuffer({ label, size, usage }),
    texture: (d) => device.createTexture({ label: d.label, size: [d.width, d.height, d.depthOrArrayLayers], format: d.format,
      dimension: d.dimension, mipLevelCount: d.mipLevelCount, sampleCount: d.sampleCount, usage: d.usage }),
    sampler: (d) => device.createSampler(d),
    'bind-group-layout': (d) => device.createBindGroupLayout(d),
    'pipeline-layout': (d) => device.createPipelineLayout({ label: d.label, bindGroupLayouts: d.bindGroupLayouts.map(native) }),
    'bind-group': (d) => device.createBindGroup({ label: d.label, layout: native(d.layout),
      entries: d.entries.map((e) => ({ binding: e.binding, resource: resource(e.resource) })) }),
    'shader-module'(d) {
      const module = device.createShaderModule({ label: d.label, code: d.wgsl });
      const scope = module.getCompilationInfo().then((info) => {
        for (const m of info.messages) diag.add(m.type === 'error' ? 'error' : 'warn', 'shader', `${m.lineNum}:${m.linePos} ${m.message}`, d.label);
      }, () => {}).finally(() => scopes.delete(scope));
      scopes.add(scope);
      return module;
    },
  };

  const caps = { compute: true, storageBuffers: true, storageTextures: true, indirect: true, independentBlend: true, depthBiasClamp: true,
    indirectFirstInstance: features.includes('indirect-first-instance'), timestamps: features.includes('timestamp-query'),
    float32Filter: features.includes('float32-filterable'), float32Blend: features.includes('float32-blendable') };
  const limits = {};
  for (const [name, theirs] of Object.entries(LIMIT_NAMES)) limits[name] = device.limits[theirs];
  Object.assign(found, { features: [...features].sort(), limits: { ...limits }, caps: { ...caps } });

  let context = null;
  const encoding = createEncoding(device, scoped, () => context, validate, timings);
  // What writeTexture is told, kept and refilled.
  const to = { texture: null, mipLevel: 0, origin: [0, 0, 0], aspect: 'all' };
  const layout = { offset: 0, bytesPerRow: 0, rowsPerImage: 0 }, size = [0, 0, 0];
  const checkedWriteBuffer = (record, offset, bytes, from, length) => scoped(record.label, () => device.queue.writeBuffer(record.native, offset, bytes, from, length));
  const checkedWriteTexture = (label, bytes) => scoped(label, () => device.queue.writeTexture(to, bytes, layout, size));

  return {
    ...encoding,
    name: 'webgpu',
    supported: found.supported,
    // Errors come here by themselves, as events: there is nothing to ask for.
    drain() {},
    // Once what was submitted has run, and a task later, the events of it have been delivered.
    async drainErrors() {
      await device.queue.onSubmittedWorkDone();
      await this.checked();
      await new Promise((done) => timers.setTimeout(done, 0));
    },
    // Separate from opening: a canvas that has given a WebGPU context never gives another kind, so it is asked only once this
    // backend is the one. `readable` is for the tests' and the boot probe's canvases.
    configure(canvas, readable) {
      context = canvas.getContext('webgpu');
      if (!context) throw new RhiError('no-webgpu', 'the canvas gives no WebGPU context');
      const format = gpu.getPreferredCanvasFormat();
      const usage = TextureUsage.RENDER_ATTACHMENT | (readable ? TextureUsage.COPY_SRC : 0);
      scoped('surface', () => context.configure({ device, format, usage, alphaMode: 'opaque' }));
      return { format, usage };
    },
    surfaceTexture: () => context.getCurrentTexture(),
    // The canvas's texture is what is shown.
    readCanvas: (label, width, height) => encoding.readTexture(label, context.getCurrentTexture(),
      { mipLevel: 0, x: 0, y: 0, z: 0, width, height, depth: 1, bytes: 4, format: gpu.getPreferredCanvasFormat(), aspect: 'all' }),
    info: found.info,
    features: new Set(features), limits, caps,

    create: (record) => scoped(record.label, () => make[record.kind](record.desc)),
    destroy(record) {
      // Only buffers and textures hold memory that WebGPU lets a caller give back.
      if (record.kind === 'buffer' || record.kind === 'texture') record.native?.destroy();
    },
    createView: (texture, d) => scoped(texture.label, () => texture.native.createView({ label: d.label, dimension: d.dimension,
      baseMipLevel: d.baseMipLevel, mipLevelCount: d.mipLevelCount, baseArrayLayer: d.baseArrayLayer, arrayLayerCount: d.arrayLayerCount, aspect: d.aspect })),
    compile({ kind, label, desc }) {
      if (kind === 'compute-pipeline') {
        return device.createComputePipelineAsync({ label, layout: native(desc.layout), compute: { module: native(desc.compute.module), entryPoint: 'cs' } });
      }
      const { vertex, fragment, primitive, depthStencil, multisample } = desc;
      return device.createRenderPipelineAsync({
        label, layout: native(desc.layout), primitive, depthStencil, multisample,
        vertex: { module: native(vertex.module), entryPoint: 'vs', buffers: vertex.buffers },
        fragment: fragment && { module: native(fragment.module), entryPoint: 'fs', targets: fragment.targets },
      });
    },
    // Uploads and the rings write every frame. The checked forms are apart: a closure in here over what is given would make
    // V8 allocate for it on every call, also on the calls that never reach it.
    writeBuffer(record, offset, bytes, from, length) {
      if (validate) checkedWriteBuffer(record, offset, bytes, from, length);
      else device.queue.writeBuffer(record.native, offset, bytes, from, length);
    },
    writeTexture(record, r, bytes) {
      to.texture = record.native;
      to.mipLevel = r.mipLevel;
      to.origin[0] = r.x;
      to.origin[1] = r.y;
      to.origin[2] = r.z;
      to.aspect = r.aspect;
      layout.offset = r.offset;
      layout.bytesPerRow = r.bytesPerRow;
      layout.rowsPerImage = r.rowsPerImage;
      size[0] = r.width;
      size[1] = r.height;
      size[2] = r.depth;
      if (validate) checkedWriteTexture(record.label, bytes);
      else device.queue.writeTexture(to, bytes, layout, size);
    },
    // A new frame's canvas texture is empty by itself.
    beginFrame() {},
    async checked() { while (scopes.size) await Promise.all(scopes); },
    isLost: () => lost,
    // The browser hands a lost device back to nobody: there is nothing to wait for.
    restored: null,
    lose: () => device.destroy(),
    abandon: () => device.destroy(),
    detach() {},
    // device.destroy() would take them too; they are given back by hand like everything else, so that a count comes to nothing.
    dispose() {
      encoding.disposeTimers();
      device.destroy();
    },
  };
}
