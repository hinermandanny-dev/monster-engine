// An rhi over one of the fakes.
import { createRhi } from '../../src/rhi/rhi.js';
import { fakeGpu } from './gpu.mjs';
import { fakeGl } from './gl.mjs';

export const KINDS = ['webgpu', 'webgl2'];
export async function fakeRhi(kind, { gpu, gl, ...options } = {}) {
  const fake = kind === 'webgpu' ? fakeGpu(gpu) : fakeGl(gl);
  const rhi = await createRhi({ backend: kind, gpu: fake.gpu, canvas: fake.canvas, validate: true, ...options });
  return { rhi, fake };
}

// A shader package in the form of plan.md section 4.
export const shader = (more = {}) => ({
  label: 'shader',
  wgsl: '@vertex fn vs() {} @fragment fn fs() {}',
  glsl: { vertex: '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }\n', fragment: '#version 300 es\nvoid main() {}\n' },
  gl: { blocks: {}, textures: {}, firstInstance: null },
  ...more,
});
