// A WebGL2 context that draws nothing. Its constants are a real context's (gl-constants.json), it records calls, counts
// objects, refuses deleted ones with an error as a driver does, and fails where a test says.
import { readFileSync } from 'node:fs';

const REAL = JSON.parse(readFileSync(new URL('./gl-constants.json', import.meta.url), 'utf8'));
const KINDS = ['Buffer', 'Texture', 'Renderbuffer', 'Sampler', 'Shader', 'Program', 'VertexArray', 'Framebuffer'];
const PARAMETERS = { MAX_SAMPLES: 4, MAX_UNIFORM_BLOCK_SIZE: 65536, UNIFORM_BUFFER_OFFSET_ALIGNMENT: 256, MAX_VERTEX_UNIFORM_BLOCKS: 12,
  MAX_FRAGMENT_UNIFORM_BLOCKS: 12, MAX_TEXTURE_IMAGE_UNITS: 16, MAX_VERTEX_TEXTURE_IMAGE_UNITS: 16, MAX_COMBINED_TEXTURE_IMAGE_UNITS: 32,
  MAX_VERTEX_ATTRIBS: 16, MAX_COLOR_ATTACHMENTS: 8, MAX_DRAW_BUFFERS: 8, MAX_VARYING_VECTORS: 15, MAX_TEXTURE_SIZE: 8192,
  MAX_3D_TEXTURE_SIZE: 2048, MAX_ARRAY_TEXTURE_LAYERS: 256, RENDERER: 'fake renderer', VENDOR: 'fake', VERSION: 'WebGL 2.0 (fake)' };
export const ALL_EXTENSIONS = [...Object.keys(REAL.extensions), 'KHR_parallel_shader_compile'];

export function fakeGl({ extensions = ALL_EXTENSIONS, parameters = {}, context = true, blockSizes = {} } = {}) {
  const calls = [], errors = [], failing = new Map(), live = new Set(), bound = new Map();
  let lost = false;
  const gl = { ...REAL.context };
  const names = new Map(Object.entries(REAL.context).map(([name, value]) => [name, value]));
  const values = new Map();
  for (const [name, value] of Object.entries({ ...PARAMETERS, ...parameters })) values.set(names.get(name), value);
  const debug = REAL.extensions.WEBGL_debug_renderer_info;
  values.set(debug.UNMASKED_RENDERER_WEBGL, values.get(names.get('RENDERER')));
  values.set(debug.UNMASKED_VENDOR_WEBGL, values.get(names.get('VENDOR')));

  function call(name, args) {
    calls.push([name, ...args]);
    if (failing.has(name)) { errors.push(failing.get(name)); failing.delete(name); }
    for (const a of args) if (a?.dead) errors.push(gl.INVALID_OPERATION);
  }
  const method = (name, fn = () => {}) => { gl[name] = (...args) => { call(name, args); return fn(...args); }; };

  for (const kind of KINDS) {
    method(`create${kind}`, (type) => {
      if (lost) return null;
      const object = { kind, type, dead: false };
      live.add(object);
      return object;
    });
    method(`delete${kind}`, (object) => { if (object) { object.dead = true; live.delete(object); } });
  }
  gl.deleteBuffer = (object) => { calls.push(['deleteBuffer', object]); if (object) { object.dead = true; live.delete(object); } };
  for (const name of ['deleteTexture', 'deleteRenderbuffer', 'deleteSampler', 'deleteShader', 'deleteProgram', 'deleteVertexArray', 'deleteFramebuffer']) {
    const kind = name.slice(6);
    gl[name] = (object) => { calls.push([`delete${kind}`, object]); if (object) { object.dead = true; live.delete(object); } };
  }
  for (const name of ['activeTexture', 'bindTexture', 'bindRenderbuffer', 'bindVertexArray', 'bufferSubData', 'pixelStorei', 'texStorage2D',
    'texStorage3D', 'renderbufferStorageMultisample', 'texSubImage2D', 'texSubImage3D', 'compressedTexSubImage2D', 'compressedTexSubImage3D',
    'samplerParameteri', 'samplerParameterf', 'compileShader', 'attachShader', 'linkProgram', 'useProgram', 'uniform1i', 'uniformBlockBinding']) method(name);
  method('bindBuffer', (target, buffer) => { bound.set(target, buffer); });
  method('bufferData', (target, data, usage, from, length) => {
    const buffer = bound.get(target);
    if (buffer && typeof data !== 'number') buffer.data = data.slice(from ?? 0, length === undefined ? undefined : from + length);
  });
  method('shaderSource', (shader, source) => { shader.source = source; });
  method('getShaderParameter', (shader) => !shader.source.includes('#error'));
  method('getShaderInfoLog', () => '0:1: the fake compiler found #error');
  method('getProgramParameter', () => !failing.has('link'));
  method('getProgramInfoLog', () => 'the fake linker refuses');
  method('getUniformBlockIndex', (program, name) => (name.startsWith('unused') ? gl.INVALID_INDEX : (program.blocks ??= []).push(name) - 1));
  method('getActiveUniformBlockParameter', (program, index) => blockSizes[program.blocks[index]] ?? 16);
  method('getUniformLocation', (program, name) => (name.startsWith('unused') ? null : { name }));

  gl.getParameter = (value) => values.get(value);
  gl.getError = () => errors.shift() ?? gl.NO_ERROR;
  gl.isContextLost = () => lost;
  gl.getSupportedExtensions = () => [...extensions];
  gl.getExtension = (name) => {
    if (!extensions.includes(name)) return null;
    calls.push(['getExtension', name]);
    const extension = { ...(REAL.extensions[name] ?? {}) };
    if (name === 'EXT_clip_control') extension.clipControlEXT = (...args) => call('clipControlEXT', args);
    return extension;
  };

  const canvas = { getContext(type, attributes) { calls.push(['getContext', type, attributes]); return context && type === 'webgl2' ? gl : null; } };
  return { gl, canvas, calls, errors, live: () => live.size, lose: () => { lost = true; },
    fail: (name, error = gl.INVALID_OPERATION) => failing.set(name, error),
    named: (name) => calls.filter((c) => c[0] === name), clear: () => { calls.length = 0; } };
}
