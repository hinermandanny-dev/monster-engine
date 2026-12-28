// The WebGL2 twin (plan.md section 7).
import { BufferUsage, TextureUsage, RhiError } from '../types.js';
import { FAMILIES } from '../formats.js';
import { createTextures } from './textures.js';
import { bindingPoints } from './programs.js';
import { createCompiler } from './compile.js';
import { createWarmup } from './warm.js';
import { createState } from './state.js';
import { createTargets, SURFACE_ID } from './targets.js';
import { createVertexArrays } from './vertex.js';
import { createRecorder } from './stream.js';
import { createReplay } from './replay.js';
import { createPresent } from './present.js';
import { createReadback } from './readback.js';
import { createCopies } from './copy.js';
import { createTimer } from './timer.js';
import { createDrops } from '../drops.js';

export const CONTEXT_ATTRIBUTES = { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false,
  powerPreference: 'high-performance' };
export const EXTENSIONS = ['EXT_color_buffer_float', 'OES_texture_float_linear', 'EXT_float_blend', 'OES_draw_buffers_indexed',
  'EXT_clip_control', 'KHR_parallel_shader_compile', 'EXT_texture_filter_anisotropic', 'EXT_disjoint_timer_query_webgl2',
  ...new Set(Object.values(FAMILIES).flatMap(([, linear, srgb]) => (srgb ? [linear, srgb] : [linear])))];
// Without `validate` the driver is asked for its errors every so many frames: a round trip each, so not at every call.
export const DRAIN_FRAMES = 60;
// The limits a saved report lists, all that WebGL2 has a name for.
const DRIVER_LIMITS = ['MAX_3D_TEXTURE_SIZE', 'MAX_ARRAY_TEXTURE_LAYERS', 'MAX_COLOR_ATTACHMENTS', 'MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS',
  'MAX_COMBINED_TEXTURE_IMAGE_UNITS', 'MAX_COMBINED_UNIFORM_BLOCKS', 'MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS', 'MAX_CUBE_MAP_TEXTURE_SIZE',
  'MAX_DRAW_BUFFERS', 'MAX_ELEMENT_INDEX', 'MAX_ELEMENTS_INDICES', 'MAX_ELEMENTS_VERTICES', 'MAX_FRAGMENT_INPUT_COMPONENTS',
  'MAX_FRAGMENT_UNIFORM_BLOCKS', 'MAX_FRAGMENT_UNIFORM_COMPONENTS', 'MAX_FRAGMENT_UNIFORM_VECTORS', 'MAX_PROGRAM_TEXEL_OFFSET',
  'MAX_RENDERBUFFER_SIZE', 'MAX_SAMPLES', 'MAX_SERVER_WAIT_TIMEOUT', 'MAX_TEXTURE_IMAGE_UNITS', 'MAX_TEXTURE_LOD_BIAS', 'MAX_TEXTURE_SIZE',
  'MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS', 'MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS', 'MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS',
  'MAX_UNIFORM_BLOCK_SIZE', 'MAX_UNIFORM_BUFFER_BINDINGS', 'MAX_VARYING_COMPONENTS', 'MAX_VARYING_VECTORS', 'MAX_VERTEX_ATTRIBS',
  'MAX_VERTEX_OUTPUT_COMPONENTS', 'MAX_VERTEX_TEXTURE_IMAGE_UNITS', 'MAX_VERTEX_UNIFORM_BLOCKS', 'MAX_VERTEX_UNIFORM_COMPONENTS',
  'MAX_VERTEX_UNIFORM_VECTORS', 'MAX_VIEWPORT_DIMS', 'MIN_PROGRAM_TEXEL_OFFSET', 'UNIFORM_BUFFER_OFFSET_ALIGNMENT'];
// For tests and diagnosis: behave as a driver without the extension.
const FORCED = { noClipControl: 'EXT_clip_control', noParallelCompile: 'KHR_parallel_shader_compile', noDrawBuffersIndexed: 'OES_draw_buffers_indexed' };

export async function openWebGL2(options) {
  const { canvas, timers, onLost } = options;
  const gl = canvas?.getContext('webgl2', CONTEXT_ATTRIBUTES);
  if (!gl) throw new RhiError('no-webgl2', 'this browser gives no WebGL2 context');

  // The context's own events. A loss that is forced gives the context back only when asked.
  let forced = null, told, device = null;
  const restored = new Promise((done) => { told = done; });
  const lost = (event) => {
    // Without this the context is never handed back.
    event.preventDefault();
    const ext = forced;
    if (ext) timers.setTimeout(() => ext.restoreContext(), 0);
    onLost({ reason: ext ? 'forced' : 'context lost', message: event.statusMessage ?? '' });
  };
  const back = () => told();
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', back);
  function detach() {
    canvas.removeEventListener('webglcontextlost', lost);
    canvas.removeEventListener('webglcontextrestored', back);
  }
  function lose({ restore = true } = {}) {
    const ext = gl.getExtension('WEBGL_lose_context');
    if (!ext) return;
    forced = restore ? ext : null;
    ext.loseContext();
  }

  try { device = openContext(gl, options); }
  catch (e) { detach(); throw e; }
  return Object.assign(device, { restored, lose, detach, isLost: () => gl.isContextLost() });
}

function openContext(gl, { diag, validate, force, timers, now, stats, timings, found = {} }) {
  // First what the hardware says of itself: what follows may refuse it, and the report must still name it.
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  const vendor = String(gl.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : gl.VENDOR));
  found.info = { vendor, renderer, version: String(gl.getParameter(gl.VERSION)), software: /swiftshader|llvmpipe|software/i.test(renderer) };
  const supported = found.supported = { features: [...(gl.getSupportedExtensions() ?? [])].sort(), limits: {} };
  for (const name of DRIVER_LIMITS) {
    const value = gl[name] === undefined ? undefined : gl.getParameter(gl[name]);
    if (value !== undefined && value !== null) supported.limits[name] = ArrayBuffer.isView(value) ? [...value] : value;
  }
  // The surface is a texture of ours.
  found.format = 'rgba8unorm';
  const hidden = new Set(Object.entries(FORCED).filter(([name]) => force[name]).map(([, extension]) => extension));
  const ext = new Map(), constants = new Map();
  for (const name of EXTENSIONS) {
    const got = !hidden.has(name) && gl.getExtension(name);   // asking is what enables it
    if (!got) continue;
    ext.set(name, got);
    for (const key in got) if (typeof got[key] === 'number') constants.set(key, got[key]);
  }
  found.features = [...ext.keys()].sort();
  const caps = found.caps = { compute: false, storageBuffers: false, storageTextures: false, indirect: false, indirectFirstInstance: false,
    timestamps: ext.has('EXT_disjoint_timer_query_webgl2'), float32Filter: ext.has('OES_texture_float_linear'),
    float32Blend: ext.has('EXT_float_blend'), independentBlend: ext.has('OES_draw_buffers_indexed'), depthBiasClamp: false };
  if (!ext.has('EXT_color_buffer_float')) throw new RhiError('extension', 'WebGL2 here lacks EXT_color_buffer_float');
  const glc = (name) => {
    const value = gl[name] ?? constants.get(name);
    if (value === undefined) throw new RhiError('constant', `WebGL2 has no constant ${name}`);
    return value;
  };
  const get = (name) => gl.getParameter(gl[name]);
  const limits = {
    uniformBindingSize: get('MAX_UNIFORM_BLOCK_SIZE'),
    uniformOffsetAlignment: get('UNIFORM_BUFFER_OFFSET_ALIGNMENT'),
    uniformBuffersPerStage: Math.min(get('MAX_VERTEX_UNIFORM_BLOCKS'), get('MAX_FRAGMENT_UNIFORM_BLOCKS')),
    texturesPerStage: Math.min(get('MAX_TEXTURE_IMAGE_UNITS'), get('MAX_VERTEX_TEXTURE_IMAGE_UNITS')),
    texturePairsPerProgram: get('MAX_COMBINED_TEXTURE_IMAGE_UNITS') - 1,
    vertexAttributes: get('MAX_VERTEX_ATTRIBS'),
    colorTargets: Math.min(get('MAX_COLOR_ATTACHMENTS'), get('MAX_DRAW_BUFFERS')),
    interStageVariables: get('MAX_VARYING_VECTORS'),
    textureSize2d: get('MAX_TEXTURE_SIZE'),
    textureSize3d: get('MAX_3D_TEXTURE_SIZE'),
    textureLayers: get('MAX_ARRAY_TEXTURE_LAYERS'),
  };
  found.limits = { ...limits };
  if (get('MAX_SAMPLES') < 4) throw new RhiError('limit', `the driver's MAX_SAMPLES is ${get('MAX_SAMPLES')}, the game needs 4`);
  // Zero to one depth, as WebGPU has it.
  const clip = ext.get('EXT_clip_control');
  if (clip) clip.clipControlEXT(clip.LOWER_LEFT_EXT, clip.ZERO_TO_ONE_EXT);
  const state = createState(gl, ext);
  const textures = createTextures(gl, glc, ext, state);
  // For a texture a shader only fetches from: a pair without a sampler must still be complete.
  let nearest = null;
  const fallback = () => (nearest ??= textures.createSampler({ addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
    addressModeW: 'clamp-to-edge', magFilter: 'nearest', minFilter: 'nearest', mipmapFilter: 'nearest', lodMinClamp: 0, lodMaxClamp: 32, maxAnisotropy: 1 }));
  let present = null;
  const targets = createTargets(gl, state, () => present.surface());
  const vertex = createVertexArrays(gl, state);
  const readback = createReadback(gl, glc, state, targets, fallback, timers);
  // Every error GL holds, into the log under `label`.
  function drain(label) {
    for (let i = 0, error = gl.getError(); i < 64 && error && error !== gl.CONTEXT_LOST_WEBGL; i++, error = gl.getError()) {
      diag.error('driver', `GL error 0x${error.toString(16)}`, label);
    }
  }
  const warm = createWarmup(gl, glc, state, textures, drain);
  const compiler = createCompiler({ gl, state, parallel: ext.get('KHR_parallel_shader_compile') ?? null, clipControl: !!clip, vertex, warm, timers, now });

  // The driver's own check of what was just asked, so that an error names the object.
  function check(label) {
    if (validate) drain(label);
  }

  const copies = createCopies(gl, glc, state, targets, textures);
  // fresh: no pass has touched the surface since beginFrame.
  const frame = { fresh: false };
  const timer = createTimer(gl, ext.get('EXT_disjoint_timer_query_webgl2') ?? null, timings, timers);
  const replay = createReplay({ gl, state, targets, vertex, copies, fallback, check, frame, timer, drop: createDrops(diag, stats) });

  // An index buffer lives on the one target WebGL2 lets it, which is part of the bound vertex array.
  function bindBuffer(usage, buffer) {
    const target = usage & BufferUsage.INDEX ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
    if (target === gl.ELEMENT_ARRAY_BUFFER) state.vertexArray(null);
    state.buffer(target, buffer);
    return target;
  }

  // null from a create call means the context is lost; everything downstream accepts it (plan.md 7.6).
  const make = {
    buffer({ size, usage }) {
      const buffer = gl.createBuffer();
      if (buffer) gl.bufferData(bindBuffer(usage, buffer), size, usage & BufferUsage.COPY_DST ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      return buffer;
    },
    texture: textures.create,
    sampler: textures.createSampler,
    'bind-group-layout': () => null,
    'pipeline-layout': (d) => bindingPoints(d.bindGroupLayouts),
    'bind-group': () => null,
    // Programs are linked per layout when a pipeline first asks, and belong to the module.
    'shader-module': () => ({ programs: new Map() }),
  };
  const free = {
    buffer(native, record) {
      vertex.drop(record.id);
      state.forget(native);
      gl.deleteBuffer(native);
    },
    texture(native, record) {
      targets.drop(record.id);
      textures.destroy(native);
    },
    sampler(native) {
      state.forget(native);
      gl.deleteSampler(native);
    },
    'shader-module': (native) => compiler.drop(native),
  };

  let frames = 0;

  return {
    name: 'webgl2',
    supported,
    drain,
    async drainErrors() { drain('asked for'); },
    gl,
    info: found.info,
    features: new Set(ext.keys()), limits,
    caps,

    create(record) {
      const native = make[record.kind](record.desc);
      check(record.label);
      return native;
    },
    destroy(record) {
      // A pipeline has no native until it is built, and may be in the compiler's list.
      if (record.kind === 'render-pipeline') compiler.cancel(record.id);
      else if (record.native) free[record.kind]?.(record.native, record);
    },
    createView: () => null,   // a GL view is the texture with a level range, set when it is bound
    compile: compiler.compile,
    writeBuffer(record, offset, bytes, from, length) {
      if (!record.native) return;
      gl.bufferSubData(bindBuffer(record.desc.usage, record.native), offset, bytes, from, length);
      check(record.label);
    },
    writeTexture(record, region, bytes) {
      if (!record.native) return;
      textures.write(record.desc, record.native, region, bytes);
      check(record.label);
    },
    // The surface is a texture of ours, which present.js shows.
    configure(canvas, readable) {
      present = createPresent(gl, state, canvas, fallback, () => targets.drop(SURFACE_ID));
      return { format: 'rgba8unorm', usage: TextureUsage.RENDER_ATTACHMENT | (readable ? TextureUsage.COPY_SRC : 0) };
    },
    surfaceTexture: () => present.surface(),
    readCanvas: readback.readCanvas,
    // The surface keeps its picture here; WebGPU's starts each frame empty, so the first pass to load it finds it so.
    beginFrame() {
      frame.fresh = true;
      if (!validate && ++frames >= DRAIN_FRAMES) {
        frames = 0;
        drain('within the last frames');
      }
    },
    createEncoder: () => createRecorder(stats),
    submit(encoders, count) {
      let shown = false;
      for (let i = 0; i < count; i++) {
        if (replay(encoders[i].stream)) shown = true;
        check(encoders[i].label);
        encoders[i].stream.reset();
      }
      if (shown) {
        present.present();
        check('surface');
      }
      if (validate) for (const wrong of state.verify()) diag.error('state-cache', wrong, count ? encoders[0].label : 'submit');
    },
    readTexture: readback.readTexture,
    readBuffer: (label, native, offset, size, usage) => readback.readBuffer(label, native, usage, offset, size),
    async checked() {},
    // The context is gone: what waits for its answer is let go, and nothing of it is touched again.
    abandon() {
      compiler.abandon();
      readback.abandon();
      timer.abandon();
    },
    dispose() {
      warm.dispose();
      present?.dispose();
      readback.dispose();
      copies.dispose();
      vertex.dispose();
      timer.dispose();
      if (nearest) gl.deleteSampler(nearest);
      textures.dispose();
    },
  };
}
