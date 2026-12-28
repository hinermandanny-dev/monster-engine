// Linking a shader package into a GL program and giving its blocks and samplers the places the layout says (plan.md 7.4).
// In two halves: startProgram only asks, finishProgram is the first to look, so that a driver with
// KHR_parallel_shader_compile can work on many at once (plan.md section 10).
import { RhiError } from '../types.js';
import { withEpilogue } from './epilogue.js';
import { stripped } from '../declared.js';
import { ShaderStage } from '../types.js';

const SAMPLERS = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[iu]?sampler\w+\s+([^;]+);/g;
const samplerNames = (source) => [...stripped(source).matchAll(SAMPLERS)].flatMap(([, list]) => list.split(',').map((n) => n.replace(/\[.*$/, '').trim()));

// A sampler type of GLSL as a layout would say it: [viewDimension, the sample types it can read].
const FLOAT = ['float', 'unfilterable-float', 'depth'], UINT = ['uint'], COMPARED = ['depth'];
const samplerTypes = (gl) => new Map([
  [gl.SAMPLER_2D, ['2d', FLOAT]], [gl.SAMPLER_2D_ARRAY, ['2d-array', FLOAT]], [gl.SAMPLER_CUBE, ['cube', FLOAT]], [gl.SAMPLER_3D, ['3d', FLOAT]],
  [gl.SAMPLER_2D_SHADOW, ['2d', COMPARED, true]], [gl.SAMPLER_2D_ARRAY_SHADOW, ['2d-array', COMPARED, true]], [gl.SAMPLER_CUBE_SHADOW, ['cube', COMPARED, true]],
  [gl.UNSIGNED_INT_SAMPLER_2D, ['2d', UINT]], [gl.UNSIGNED_INT_SAMPLER_2D_ARRAY, ['2d-array', UINT]], [gl.UNSIGNED_INT_SAMPLER_CUBE, ['cube', UINT]],
  [gl.UNSIGNED_INT_SAMPLER_3D, ['3d', UINT]],
]);

// What the linked program reads at [group, binding], held against one pipeline's layout: the layout has to make it visible to
// each stage that reads it, and say of a texture what the sampler in the shader can take. WebGPU refuses the pipeline for
// any of these; GL would draw, on this machine only, or draw black.
export function checkVisibility(gl, label, uses, groups) {
  const types = samplerTypes(gl);
  for (const { name, what, at: [g, b], stages, type } of uses) {
    const entry = groups[g]?.record.desc.entries.find((e) => e.binding === b);
    const refuse = (why) => { throw new RhiError('layout-mismatch', `${label}: ${name} (group ${g}, binding ${b}) ${why}`); };
    if (!entry?.[what]) refuse(`is a ${what} that the layout does not have`);
    for (const [bit, stage] of [[ShaderStage.VERTEX, 'vertex'], [ShaderStage.FRAGMENT, 'fragment']]) {
      if (stages & bit && !(entry.visibility & bit)) refuse(`is read by the ${stage} stage, which the layout does not make it visible to`);
    }
    if (what === 'buffer') continue;
    const [dimension, samples, compared = false] = types.get(type) ?? [];
    if (!dimension) refuse('is not a sampler of a kind the layer has');
    if (what === 'sampler') {
      if ((entry.sampler.type === 'comparison') !== compared) refuse(`is ${compared ? 'a shadow' : 'a plain'} sampler in GLSL, the layout says ${entry.sampler.type}`);
      continue;
    }
    if (entry.texture.viewDimension !== dimension) refuse(`is a ${dimension} sampler in GLSL, the layout says ${entry.texture.viewDimension}`);
    if (!samples.includes(entry.texture.sampleType)) refuse(`cannot read sampleType ${entry.texture.sampleType} in GLSL`);
  }
}

const NO_FRAGMENT = '#version 300 es\nvoid main() {}\n';

// Uniform binding points follow the layout, group by group, so a group stays bound across programs that share a layout.
export function bindingPoints(groups) {
  const points = new Map();
  groups.forEach((group, g) => {
    for (const e of group.record.desc.entries) if (e.buffer) points.set(`${g},${e.binding}`, { point: points.size, size: e.buffer.minBindingSize });
  });
  return points;
}

// -> what finishProgram takes. Compiles and links are asked for and nothing is read back, so nothing waits.
// fragment: whether the pipeline has a fragment stage. Without one WebGPU runs none, and what the module's would discard or
// write as depth is not to happen here either.
export function startProgram(gl, module, clipControl, fragment) {
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  };
  const shaders = [compile(gl.VERTEX_SHADER, withEpilogue(module.glsl.vertex, clipControl)), compile(gl.FRAGMENT_SHADER, fragment ? module.glsl.fragment : NO_FRAGMENT)];
  const program = gl.createProgram();
  for (const s of shaders) gl.attachShader(program, s);
  gl.linkProgram(program);
  return { program, shaders };
}

export function dropProgram(gl, state, started) {
  for (const s of started.shaders) gl.deleteShader(s);
  started.shaders = [];
  if (!started.program) return;
  state.forget(started.program);
  gl.deleteProgram(started.program);
  started.program = null;
}

// Every uniform and block of the program has a place in the package: one without would be read from wherever GL's default
// puts it, where WebGPU refuses the pipeline.
function checkInterface(gl, program, module) {
  const count = (what) => gl.getProgramParameter(program, what);
  for (let i = 0; i < count(gl.ACTIVE_UNIFORM_BLOCKS); i++) {
    const name = gl.getActiveUniformBlockName(program, i);
    if (!module.gl.blocks[name]) throw new RhiError('layout-mismatch', `${module.label} has a block ${name} that its package does not place`);
  }
  for (let i = 0; i < count(gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(program, i);
    if (name.startsWith('gl_') || gl.getActiveUniforms(program, [i], gl.UNIFORM_BLOCK_INDEX)[0] !== -1) continue;
    if (!module.gl.textures[name] && name !== module.gl.firstInstance) {
      throw new RhiError('layout-mismatch', `${module.label} has a uniform ${name} that nothing would set`);
    }
  }
  // The locations the vertex shader reads, for each pipeline to hold against its vertex buffers.
  const attributes = [];
  for (let i = 0; i < count(gl.ACTIVE_ATTRIBUTES); i++) {
    const { name } = gl.getActiveAttrib(program, i);
    if (!name.startsWith('gl_')) attributes.push({ name, location: gl.getAttribLocation(program, name) });
  }
  return attributes;
}

// -> what checkVisibility takes. Blocks are asked of GL; which stage a sampler is in, only the sources say.
function usesOf(gl, program, module, fragment) {
  const uses = [];
  for (const [name, at] of Object.entries(module.gl.blocks)) {
    const index = gl.getUniformBlockIndex(program, name);
    if (index === gl.INVALID_INDEX) continue;
    const read = (stage) => gl.getActiveUniformBlockParameter(program, index, stage);
    uses.push({ name, what: 'buffer', at, stages: (read(gl.UNIFORM_BLOCK_REFERENCED_BY_VERTEX_SHADER) ? ShaderStage.VERTEX : 0) |
      (read(gl.UNIFORM_BLOCK_REFERENCED_BY_FRAGMENT_SHADER) ? ShaderStage.FRAGMENT : 0) });
  }
  const sources = [[ShaderStage.VERTEX, samplerNames(module.glsl.vertex)], [ShaderStage.FRAGMENT, fragment ? samplerNames(module.glsl.fragment) : []]];
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const { name, type } = gl.getActiveUniform(program, i), pair = module.gl.textures[name];
    if (!pair) continue;
    const stages = sources.reduce((bits, [bit, names]) => (names.includes(name) ? bits | bit : bits), 0);
    uses.push({ name, what: 'texture', at: pair.texture, stages, type });
    if (pair.sampler) uses.push({ name, what: 'sampler', at: pair.sampler, stages, type });
  }
  return uses;
}

// -> the linked program, or throws. Either way the shaders are gone, and after a throw the program too.
export function finishProgram(gl, state, module, points, started, fragment) {
  const { program, shaders } = started;
  try {
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const stage = shaders.findIndex((s) => !gl.getShaderParameter(s, gl.COMPILE_STATUS));
      if (stage >= 0) throw new RhiError('shader', `${module.label}, ${stage ? 'fragment' : 'vertex'} stage: ${gl.getShaderInfoLog(shaders[stage])}`);
      throw new RhiError('link', `${module.label}: ${gl.getProgramInfoLog(program)}`);
    }
    const attributes = checkInterface(gl, program, module);
    const uses = usesOf(gl, program, module, fragment);
    for (const [name, at] of Object.entries(module.gl.blocks)) {
      const index = gl.getUniformBlockIndex(program, name);
      if (index === gl.INVALID_INDEX) continue;   // the compiler dropped a block nothing reads
      const place = points.get(`${at[0]},${at[1]}`);
      // The shader's block and the layout are written separately: a difference in layout fails here, by name.
      const real = gl.getActiveUniformBlockParameter(program, index, gl.UNIFORM_BLOCK_DATA_SIZE);
      if (real > place.size) throw new RhiError('block-size', `block ${name} of ${module.label} is ${real} bytes, the layout says ${place.size}`);
      gl.uniformBlockBinding(program, index, place.point);
    }
    state.program(program);
    const textures = Object.entries(module.gl.textures).map(([name, pair], unit) => {
      const location = gl.getUniformLocation(program, name);
      if (location) gl.uniform1i(location, unit);
      return { unit, texture: pair.texture, sampler: pair.sampler };
    });
    const firstInstance = module.gl.firstInstance && gl.getUniformLocation(program, module.gl.firstInstance);
    for (const s of shaders) gl.deleteShader(s);
    started.shaders = [];
    // instance: the value the first-instance uniform holds.
    return { program, textures, firstInstance, instance: 0, attributes, uses };
  } catch (e) {
    dropProgram(gl, state, started);
    throw e;
  }
}
