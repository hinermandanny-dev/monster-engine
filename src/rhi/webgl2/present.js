// WebGPU's coordinates on WebGL2, the other place that knows (plan.md section 7.1). Row 0 of every render target is GL's
// row 0, which the screen shows at the bottom: so the surface is a texture of ours, drawn to the canvas upside down. By a
// draw, never a blit: Chrome leaves the canvas black after a blit made in a later task.
const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }`;
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D s;
out vec4 o;
void main() { o = texelFetch(s, ivec2(int(gl_FragCoord.x), textureSize(s, 0).y - 1 - int(gl_FragCoord.y)), 0); }`;

// A program of the backend's own, with no epilogue.
export function ownProgram(gl, vertex, fragment) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  return program;
}

// A state with nothing in the way of a full-screen triangle that replaces what is there.
export function plainState(gl, state, width, height) {
  // One by one: present does this every frame, and a list would be made each time.
  state.enable(gl.SCISSOR_TEST, false);
  state.enable(gl.DEPTH_TEST, false);
  state.enable(gl.STENCIL_TEST, false);
  state.enable(gl.CULL_FACE, false);
  state.enable(gl.POLYGON_OFFSET_FILL, false);
  state.enable(gl.SAMPLE_ALPHA_TO_COVERAGE, false);
  state.blend(-1, false, gl.FUNC_ADD, gl.FUNC_ADD, gl.ONE, gl.ZERO, gl.ONE, gl.ZERO);
  state.colorMask(-1, 15);
  state.viewport(0, 0, width, height);
}

// resized(): told when the surface's texture is another one.
export function createPresent(gl, state, canvas, fallback, resized) {
  let native = null, program = null, vao = null;

  function drop() {
    if (!native) return;
    state.forget(native.texture);
    gl.deleteTexture(native.texture);
    native = null;
    resized();
  }

  // The texture passes draw into, of the canvas's size.
  function surface() {
    if (native && native.width === canvas.width && native.height === canvas.height) return native;
    drop();
    const texture = gl.createTexture();
    state.activate(0);
    state.texture(0, gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, canvas.width, canvas.height);
    native = { texture, renderbuffer: null, target: gl.TEXTURE_2D, width: canvas.width, height: canvas.height };
    return native;
  }

  return {
    surface,
    present() {
      const from = surface();
      if (!program) {
        program = ownProgram(gl, VERTEX, FRAGMENT);
        vao = gl.createVertexArray();
      }
      state.drawFramebuffer(null);
      plainState(gl, state, from.width, from.height);
      state.program(program);
      state.vertexArray(vao);
      state.texture(0, gl.TEXTURE_2D, from.texture);
      state.sampler(0, fallback());
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      drop();
      state.forget(program);
      state.forget(vao);
      if (program) gl.deleteProgram(program);
      if (vao) gl.deleteVertexArray(vao);
      program = vao = null;
    },
  };
}
