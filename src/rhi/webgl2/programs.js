// Linking a shader package into a GL program and giving its blocks and samplers the places the layout says (plan.md 7.4).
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

export function linkProgram(gl, state, label, module, points, clipControl) {
  const compile = (type, source, stage) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new RhiError('shader', `${module.label}, ${stage} stage: ${log}`, label);
    }
    return shader;
  };
  const shaders = [compile(gl.VERTEX_SHADER, withEpilogue(module.glsl.vertex, clipControl), 'vertex')];
  const program = gl.createProgram();
  try {
    shaders.push(compile(gl.FRAGMENT_SHADER, module.glsl.fragment ?? NO_FRAGMENT, 'fragment'));
    for (const s of shaders) gl.attachShader(program, s);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new RhiError('link', `${module.label}: ${gl.getProgramInfoLog(program)}`, label);

    for (const [name, at] of Object.entries(module.gl.blocks)) {
      const index = gl.getUniformBlockIndex(program, name);
      if (index === gl.INVALID_INDEX) continue;   // the compiler dropped a block nothing reads
      const { point, size } = points.get(`${at[0]},${at[1]}`);
      // The shader's block and the layout are written separately: a difference in layout fails here, by name.
      const real = gl.getActiveUniformBlockParameter(program, index, gl.UNIFORM_BLOCK_DATA_SIZE);
      if (real > size) throw new RhiError('block-size', `block ${name} of ${module.label} is ${real} bytes, the layout says ${size}`, label);
      gl.uniformBlockBinding(program, index, point);
    }
    state.program(program);
    const textures = Object.entries(module.gl.textures).map(([name, pair], unit) => {
      const location = gl.getUniformLocation(program, name);
      if (location) gl.uniform1i(location, unit);
      return { unit, texture: pair.texture, sampler: pair.sampler };
    });
    const firstInstance = module.gl.firstInstance && gl.getUniformLocation(program, module.gl.firstInstance);
    // instance: the value the first-instance uniform holds.
    return { program, textures, firstInstance, instance: 0 };
  } catch (e) {
    state.forget(program);
    gl.deleteProgram(program);
    throw e;
  } finally {
    for (const s of shaders) gl.deleteShader(s);
  }
}
