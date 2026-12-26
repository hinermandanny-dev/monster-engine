// Every vertex format: one cell each, from an attribute four bytes into a stride wider than it. The shader takes four
// components whatever the format has, so what a format leaves out arrives as (0, 0, 0, 1). Float kinds are shown as
// v / 2 + 1/2, so that a sign is seen. Integers are shown byte by byte, lowest in the leftmost quarter of the cell, so that
// every bit and the sign of a narrow one are seen.
import { VERTEX_FORMATS } from '../../../rhi/formats.js';
import { floats, quad, clearPass } from '../kit.js';

const ACROSS = 8, CELL = 8, STRIDE = 24, AT = 4;
export const FORMATS = Object.keys(VERTEX_FORMATS);
const RAW = { uint8: [3, 200, 131, 255], sint8: [-128, -3, 5, 127], uint16: [3, 0x1234, 0xfedc, 65535], sint16: [-32768, -300, 1000, 32767],
  uint32: [7, 0x12345678, 0xfedcba98, 0xffffffff], sint32: [-2147483648, -5, 100000, 2147483647], float32: [-1, -0.5, 0.25, 1] };
// -1, -0.5, 0.25 and 1 as half floats.
const HALVES = [0xbc00, 0xb800, 0x3400, 0x3c00];
const TEN = [1023, 512, 77, 2];
const WRITE = { UNSIGNED_BYTE: [1, 'setUint8'], BYTE: [1, 'setInt8'], UNSIGNED_SHORT: [2, 'setUint16'], SHORT: [2, 'setInt16'],
  UNSIGNED_INT: [4, 'setUint32'], INT: [4, 'setInt32'], FLOAT: [4, 'setFloat32'], HALF_FLOAT: [2, 'setUint16'] };
const RAWS = { UNSIGNED_BYTE: RAW.uint8, BYTE: RAW.sint8, UNSIGNED_SHORT: RAW.uint16, SHORT: RAW.sint16, UNSIGNED_INT: RAW.uint32,
  INT: RAW.sint32, FLOAT: RAW.float32 };

const classOf = (name) => {
  const [, , type, , integer] = VERTEX_FORMATS[name];
  return !integer ? 'float' : type.startsWith('UNSIGNED') ? 'uint' : 'sint';
};

// The bytes of one value of a format, and what the shader reads from them.
function value(name) {
  const [bytes, components, type, normalized, integer] = VERTEX_FORMATS[name];
  const data = new DataView(new ArrayBuffer(bytes)), read = [0, 0, 0, 1];
  if (type === 'UNSIGNED_INT_2_10_10_10_REV') {
    data.setUint32(0, (TEN[0] | (TEN[1] << 10) | (TEN[2] << 20) | (TEN[3] << 30)) >>> 0, true);
    return { data, read: TEN.map((v, i) => v / (i < 3 ? 1023 : 3)) };
  }
  const [size, set] = WRITE[type];
  for (let i = 0; i < components; i++) {
    const half = type === 'HALF_FLOAT', raw = half ? HALVES[i] : RAWS[type][i];
    data[set](i * size, raw, true);
    if (half) read[i] = RAW.float32[i];
    else if (normalized) read[i] = type.startsWith('UNSIGNED') ? raw / (2 ** (size * 8) - 1) : Math.max(-1, raw / (2 ** (size * 8 - 1) - 1));
    else read[i] = raw;
  }
  return { data, read, integer };
}

// The cell of format number i: its top left, in pixels.
const corner = (i) => [(i % ACROSS) * CELL, Math.floor(i / ACROSS) * CELL];
const HEIGHT = Math.ceil(FORMATS.length / ACROSS) * CELL;

const probes = FORMATS.flatMap((name, i) => {
  const [left, top] = corner(i), { read, integer } = value(name);
  if (!integer) return [['out', left + 4, top + 4, read.map((v) => Math.round((v * 0.5 + 0.5) * 255)), 1]];
  return [0, 1, 2, 3].map((byte) => ['out', left + byte * 2 + 1, top + 4, read.map((v) => (v >> (byte * 8)) & 255), 0]);
});

const SHADERS = {
  float: ['vec4f', 'vec4', 'return v.v * 0.5 + vec4f(0.5);', 'o = v_v * 0.5 + vec4(0.5);'],
  uint: ['vec4u', 'uvec4', 'let k = (u32(v.pos.x) % 8u) / 2u;\n  return vec4f((v.v >> vec4u(8u * k)) & vec4u(255u)) / 255.0;',
    'uint k = (uint(gl_FragCoord.x) % 8u) / 2u;\n  o = vec4((v_v >> (8u * k)) & 255u) / 255.0;'],
  sint: ['vec4i', 'ivec4', 'let k = (u32(v.pos.x) % 8u) / 2u;\n  return vec4f((bitcast<vec4u>(v.v) >> vec4u(8u * k)) & vec4u(255u)) / 255.0;',
    'uint k = (uint(gl_FragCoord.x) % 8u) / 2u;\n  o = vec4((uvec4(v_v) >> (8u * k)) & 255u) / 255.0;'],
};

export default {
  name: 'vertex',
  probes,
  build(kit) {
    const width = ACROSS * CELL, out = kit.target('vertex out', width, HEIGHT);
    const modules = Object.fromEntries(Object.entries(SHADERS).map(([kind, [type, glType, wgsl, glsl]]) => {
      const flat = kind === 'float' ? '' : 'flat ', interpolate = kind === 'float' ? '' : '@interpolate(flat, either) ';
      return [kind, kit.shader(`vertex ${kind}`, {
        wgsl: `
struct V { @builtin(position) pos: vec4f, @location(0) ${interpolate}v: ${type} };
@vertex fn vs(@location(0) p: vec2f, @location(1) v: ${type}) -> V { return V(vec4f(p, 0.0, 1.0), v); }
@fragment fn fs(v: V) -> @location(0) vec4f {
  ${wgsl}
}`,
        vertex: `
layout(location=0) in vec2 p;
layout(location=1) in ${glType} v;
${flat}out ${glType} v_v;
void main() { v_v = v; gl_Position = vec4(p, 0.0, 1.0); }`,
        fragment: `
${flat}in ${glType} v_v;
out vec4 o;
void main() {
  ${glsl}
}`,
      })];
    }));
    const cells = FORMATS.map((name, i) => {
      const [left, top] = corner(i), x = (left / width) * 2 - 1, y = 1 - (top / HEIGHT) * 2;
      const { data } = value(name), bytes = new Uint8Array(STRIDE * 6);
      for (let k = 0; k < 6; k++) bytes.set(new Uint8Array(data.buffer), k * STRIDE + AT);
      const buffers = [...floats(2), { arrayStride: STRIDE, attributes: [{ format: name, offset: AT, shaderLocation: 1 }] }];
      return {
        pipeline: kit.pipeline(`vertex ${name}`, modules[classOf(name)], { buffers }),
        positions: kit.vertices(`vertex ${name} positions`, quad(x, y - (CELL / HEIGHT) * 2, x + (CELL / width) * 2, y)),
        values: kit.buffer(`vertex ${name} values`, 32, bytes),
      };
    });
    return {
      outputs: { out: out.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass(clearPass('vertex', out.view));
        for (const cell of cells) {
          pass.setPipeline(cell.pipeline);
          pass.setVertexBuffer(0, cell.positions);
          pass.setVertexBuffer(1, cell.values);
          pass.draw(6);
        }
        pass.end();
      },
    };
  },
};
