// Linking a shader package into a GL program and giving its blocks and samplers the places the layout says (plan.md 7.4).
// In two halves: startProgram only asks, finishProgram is the first to look, so that a driver with
// KHR_parallel_shader_compile can work on many at once (plan.md section 10).
import { RhiError } from '../types.js';
import { withEpilogue } from './epilogue.js';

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

// -> the linked program, or throws. Either way the shaders are gone, and after a throw the program too.
export function finishProgram(gl, state, module, points, started) {
  const { program, shaders } = started;
  try {
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const stage = shaders.findIndex((s) => !gl.getShaderParameter(s, gl.COMPILE_STATUS));
      if (stage >= 0) throw new RhiError('shader', `${module.label}, ${stage ? 'fragment' : 'vertex'} stage: ${gl.getShaderInfoLog(shaders[stage])}`);
      throw new RhiError('link', `${module.label}: ${gl.getProgramInfoLog(program)}`);
    }
    const attributes = checkInterface(gl, program, module);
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
    return { program, textures, firstInstance, instance: 0, attributes };
  } catch (e) {
    dropProgram(gl, state, started);
    throw e;
  }
}
