// A WebGL2 context that draws nothing. Its constants are a real context's (gl-constants.json), it records calls, counts
// objects, refuses deleted ones with an error as a driver does, and fails where a test says.
import { readFileSync } from 'node:fs';
import { fakeState } from './gl-state.mjs';

const REAL = JSON.parse(readFileSync(new URL('./gl-constants.json', import.meta.url), 'utf8'));
const KINDS = ['Buffer', 'Texture', 'Renderbuffer', 'Sampler', 'Shader', 'Program', 'VertexArray', 'Framebuffer', 'Query'];
const PARAMETERS = { MAX_SAMPLES: 4, MAX_UNIFORM_BLOCK_SIZE: 65536, UNIFORM_BUFFER_OFFSET_ALIGNMENT: 256, MAX_VERTEX_UNIFORM_BLOCKS: 12,
  MAX_FRAGMENT_UNIFORM_BLOCKS: 12, MAX_TEXTURE_IMAGE_UNITS: 16, MAX_VERTEX_TEXTURE_IMAGE_UNITS: 16, MAX_COMBINED_TEXTURE_IMAGE_UNITS: 32,
  MAX_VERTEX_ATTRIBS: 16, MAX_COLOR_ATTACHMENTS: 8, MAX_DRAW_BUFFERS: 8, MAX_VARYING_VECTORS: 15, MAX_TEXTURE_SIZE: 8192,
  MAX_3D_TEXTURE_SIZE: 2048, MAX_ARRAY_TEXTURE_LAYERS: 256, RENDERER: 'fake renderer', VENDOR: 'fake', VERSION: 'WebGL 2.0 (fake)' };
export const ALL_EXTENSIONS = [...Object.keys(REAL.extensions), 'KHR_parallel_shader_compile'];

// The value of KHR_parallel_shader_compile's COMPLETION_STATUS_KHR, which the harvest lacks: Chrome here has no such extension.
const COMPLETION = 0x91b1;

// active: what every program says it has: { blocks: [name], uniforms: [name], attributes: [[name, location]] }.
// compileQueries: how often a program says it is still being built before it says it is done.
export function fakeGl({ extensions = ALL_EXTENSIONS, parameters = {}, context = true, blockSizes = {}, active = {}, compileQueries = 0 } = {}) {
  const calls = [], errors = [], failing = new Map(), live = new Set(), bound = new Map();
  let lost = false, ids = 0, model = null, prevented = false;
  // The canvas's listeners, by event.
  const listening = new Map();
  const dispatch = (type, more = {}) => setImmediate(() => {
    for (const fn of [...(listening.get(type) ?? [])]) fn({ type, statusMessage: '', preventDefault: () => { prevented = true; }, ...more });
  });
  // As a driver: every object is gone, the state is the default again, and the canvas is told in a later task.
  function loseContext() {
    if (lost) return;
    lost = true;
    prevented = false;
    errors.length = 0;
    for (const object of live) { object.dead = true; model.forget(object); }
    live.clear();
    model.reset();
    dispatch('webglcontextlost');
  }
  function restoreContext() {
    // Only a loss that was listened to, with its default prevented, can be undone.
    if (!lost || !prevented) return;
    lost = false;
    dispatch('webglcontextrestored');
  }
  const gl = { ...REAL.context };
  const names = new Map(Object.entries(REAL.context).map(([name, value]) => [name, value]));
  const values = new Map();
  for (const [name, value] of Object.entries({ ...PARAMETERS, ...parameters })) values.set(names.get(name), value);
  const debug = REAL.extensions.WEBGL_debug_renderer_info;
  values.set(debug.UNMASKED_RENDERER_WEBGL, values.get(names.get('RENDERER')));
  values.set(debug.UNMASKED_VENDOR_WEBGL, values.get(names.get('VENDOR')));

  function call(name, args) {
    // A list is copied, as a driver takes what it holds at the call.
    calls.push([name, ...args.map((a) => (Array.isArray(a) ? [...a] : a))]);
    if (failing.has(name)) { errors.push(failing.get(name)); failing.delete(name); }
    // A lost context says nothing about what it is asked.
    if (lost) errors.length = 0;
    else for (const a of args) if (a?.dead) errors.push(gl.INVALID_OPERATION);
  }
  const method = (name, fn = () => {}) => { gl[name] = (...args) => { call(name, args); return fn(...args); }; };

  const track = (object) => { object.id = ++ids; object.dead = false; live.add(object); return object; };
  const untrack = (object) => { if (object) { object.dead = true; live.delete(object); model.forget(object); } };
  for (const kind of KINDS) {
    method(`create${kind}`, (type) => (lost ? null : track({ kind, type })));
    gl[`delete${kind}`] = (object) => { calls.push([`delete${kind}`, object]); untrack(object); };
  }
  for (const name of ['bindRenderbuffer', 'pixelStorei', 'texStorage2D', 'texStorage3D', 'renderbufferStorageMultisample', 'texSubImage2D',
    'texSubImage3D', 'compressedTexSubImage2D', 'compressedTexSubImage3D', 'samplerParameteri', 'samplerParameterf', 'compileShader',
    'uniform1i', 'uniformBlockBinding']) method(name);
  // A timer query: each takes `passTime` nanoseconds, and is answered once the test has set `answered`. Reading the disjoint
  // flag clears it, as a driver does.
  const timing = { passTime: 2_000_000, answered: true, disjoint: false, running: null };
  method('beginQuery', (target, query) => {
    if (timing.running) errors.push(gl.INVALID_OPERATION);
    timing.running = query;
    query.ns = timing.passTime;
  });
  method('endQuery', () => {
    if (!timing.running) errors.push(gl.INVALID_OPERATION);
    timing.running = null;
  });
  method('getQueryParameter', (query, what) => (what === gl.QUERY_RESULT_AVAILABLE ? timing.answered : query.ns));
  method('attachShader', (program, shader) => { (program.shaders ??= []).push(shader); });
  method('linkProgram', (program) => { program.queries = 0; });
  const extended = {};
  model = fakeState(gl, { method, extensions: extended, track, untrack, error: (code) => errors.push(code) });
  method('shaderSource', (shader, source) => { shader.source = source; });
  const compiles = (shader) => !shader.source.includes('#error');
  const { blocks = [], uniforms = [], attributes = [] } = active;
  method('getShaderParameter', compiles);
  method('getShaderInfoLog', () => '0:1: the fake compiler found #error');
  method('getProgramParameter', (program, what) => {
    if (what === gl.LINK_STATUS) return !failing.has('link') && program.shaders.every(compiles);
    if (what === gl.ACTIVE_UNIFORM_BLOCKS) return blocks.length;
    if (what === gl.ACTIVE_UNIFORMS) return uniforms.length;
    if (what === gl.ACTIVE_ATTRIBUTES) return attributes.length;
    if (what === COMPLETION && extensions.includes('KHR_parallel_shader_compile')) return program.queries++ >= compileQueries;
    errors.push(gl.INVALID_ENUM);
    return null;
  });
  method('getActiveUniformBlockName', (program, i) => blocks[i]);
  // A sampler's type is what its declaration says, a plain 2d one where the sources declare none.
  const source = (program, stage) => program.shaders?.[stage]?.source ?? '';
  const typeOf = (program, name) => {
    const found = new RegExp(`uniform\\s+(?:\\w+\\s+)?([iu]?)sampler(\\w+)\\s+${name}\\b`).exec(source(program, 0) + source(program, 1));
    const kind = found ? `${found[1] === 'u' ? 'UNSIGNED_INT_' : ''}SAMPLER_${found[2].replace('Shadow', '_SHADOW').replace('Array', '_ARRAY').toUpperCase()}` : 'SAMPLER_2D';
    return REAL.context[kind];
  };
  method('getActiveUniform', (program, i) => ({ name: uniforms[i].replace('block.', ''), type: typeOf(program, uniforms[i]) }));
  // A uniform written "block.name" is a member of a block.
  method('getActiveUniforms', (program, list) => list.map((i) => (uniforms[i].startsWith('block.') ? 0 : -1)));
  method('getActiveAttrib', (program, i) => ({ name: attributes[i][0] }));
  method('getAttribLocation', (program, name) => attributes.find((a) => a[0] === name)[1]);
  method('getProgramInfoLog', () => 'the fake linker refuses');
  method('getUniformBlockIndex', (program, name) => (name.startsWith('unused') ? gl.INVALID_INDEX : (program.blocks ??= []).push(name) - 1));
  method('getActiveUniformBlockParameter', (program, index, what) => {
    const name = program.blocks[index], declared = (stage) => new RegExp(`uniform\\s+${name}\\b`).test(source(program, stage));
    if (what === gl.UNIFORM_BLOCK_REFERENCED_BY_VERTEX_SHADER) return declared(0);
    if (what === gl.UNIFORM_BLOCK_REFERENCED_BY_FRAGMENT_SHADER) return declared(1);
    return blockSizes[name] ?? 16;
  });
  method('getUniformLocation', (program, name) => (name.startsWith('unused') ? null : { name }));

  const DISJOINT = REAL.extensions.EXT_disjoint_timer_query_webgl2.GPU_DISJOINT_EXT;
  gl.getParameter = (value) => {
    if (value === DISJOINT) {
      const was = timing.disjoint;
      timing.disjoint = false;
      return was;
    }
    return model.answer(value) ? model.answer(value)() : values.get(value);
  };
  gl.isEnabled = model.isEnabled;
  gl.getIndexedParameter = model.indexed;
  gl.getError = () => errors.shift() ?? gl.NO_ERROR;
  gl.isContextLost = () => lost;
  gl.getSupportedExtensions = () => [...extensions];
  gl.getExtension = (name) => {
    if (name === 'WEBGL_lose_context') return { loseContext, restoreContext };
    if (!extensions.includes(name)) return null;
    calls.push(['getExtension', name]);
    const extension = { ...(REAL.extensions[name] ?? {}) };
    if (name === 'KHR_parallel_shader_compile') extension.COMPLETION_STATUS_KHR = COMPLETION;
    if (name === 'EXT_clip_control') extension.clipControlEXT = (...args) => call('clipControlEXT', args);
    for (const [fn, real] of Object.entries(extended[name] ?? {})) extension[fn] = (...args) => { call(fn, args); return real(...args); };
    return extension;
  };

  const canvas = { width: 16, height: 16, getContext(type, attributes) { calls.push(['getContext', type, attributes]); return context && type === 'webgl2' ? gl : null; },
    addEventListener(type, fn) { if (!listening.has(type)) listening.set(type, new Set()); listening.get(type).add(fn); },
    removeEventListener(type, fn) { listening.get(type)?.delete(fn); } };
  // Another canvas element in the first one's place: its context is a new one.
  const freshCanvas = () => {
    lost = false;
    return { ...canvas };
  };
  const listeners = () => [...listening.values()].reduce((n, set) => n + set.size, 0);
  return { gl, canvas, freshCanvas, listeners, loseContext, calls, errors, timing, live: () => live.size, objects: live, model, lose: () => { lost = true; },
    fail: (name, error = gl.INVALID_OPERATION) => failing.set(name, error),
    named: (name) => calls.filter((c) => c[0] === name), clear: () => { calls.length = 0; } };
}
