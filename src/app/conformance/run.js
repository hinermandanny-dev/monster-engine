// The conformance suite (plan.md section 14): small scenes drawn through the rhi, their pictures read back. A scene is
// { name, probes: [[output, x, y, [r, g, b, a], tolerance?]], tolerance?: { output: of the comparison }, build(kit) -> { outputs: { name: texture,
// or { texture, mipLevel } }, render(encoder) } }. An output of several layers is one picture, layer under layer.
// `needs` names capability flags (WebGPU only). Probes hold bytes for 8-bit outputs and values for float ones; they catch what two equally wrong backends would agree on.
import { createKit } from './kit.js';
import clear from './scenes/clear.js';
import orientation from './scenes/orientation.js';
import winding from './scenes/winding.js';
import position from './scenes/position.js';
import depth from './scenes/depth.js';
import depthOnly from './scenes/depth-only.js';
import offsets from './scenes/offsets.js';
import groups from './scenes/groups.js';
import held from './scenes/held.js';
import state from './scenes/state.js';
import msaa from './scenes/msaa.js';
import formats from './scenes/formats.js';
import samplers from './scenes/samplers.js';
import shapes from './scenes/shapes.js';
import updates from './scenes/updates.js';
import compressed from './scenes/compressed.js';
import copies from './scenes/copies.js';
import targets from './scenes/targets.js';
import blending from './scenes/blending.js';
import srgb from './scenes/srgb.js';
import stencil from './scenes/stencil.js';
import bias from './scenes/bias.js';
import coverage from './scenes/coverage.js';
import mips from './scenes/mips.js';
import vertex from './scenes/vertex.js';
import instances from './scenes/instances.js';
import ring from './scenes/ring.js';
import uploads from './scenes/uploads.js';
import compute from './scenes/compute.js';

export const SCENES = [clear, orientation, winding, position, depth, depthOnly, offsets, groups, held, state, msaa, formats, samplers, shapes, updates, compressed, copies,
  targets, blending, srgb, stencil, bias, coverage, mips, vertex, instances, ring, uploads, compute];

const half = (h) => {
  const sign = h & 0x8000 ? -1 : 1, exponent = (h >> 10) & 31, rest = h & 1023;
  return sign * (exponent === 31 ? (rest ? NaN : Infinity) : exponent ? (1024 + rest) * 2 ** (exponent - 25) : rest * 2 ** -24);
};

// A readback as four numbers per texel: bytes for the 8-bit formats (red first), values for the float one.
export function picture({ data, width, height, layers = 1, format }) {
  height *= layers;
  if (format === 'rgba16float') {
    const halves = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2);
    return { width, height, float: true, values: Array.from(halves, half) };
  }
  if (format === 'depth32float') {
    const depths = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
    return { width, height, float: true, values: Array.from(depths, (d) => [d, d, d, 1]).flat() };
  }
  if (format === 'r32float') {
    const floats = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
    return { width, height, float: true, values: Array.from(floats, (r) => [r, 0, 0, 1]).flat() };
  }
  if (format === 'r8unorm') return { width, height, float: false, values: Array.from(data, (r) => [r, 0, 0, 255]).flat() };
  // Integers in 8 bits are shown as the bytes they are.
  if (format !== 'rgba8uint' && !/^(rgba|bgra)8unorm/.test(format)) throw new Error(`conformance: no picture from ${format}`);
  const values = Array.from(data);
  if (format.startsWith('bgra')) for (let i = 0; i < values.length; i += 4) [values[i], values[i + 2]] = [values[i + 2], values[i]];
  return { width, height, float: false, values };
}

export function probe(pictures, probes) {
  const wrong = [];
  for (const [output, x, y, want, tolerance] of probes) {
    const p = pictures[output], limit = tolerance ?? (p?.float ? 1 / 255 : 1);
    const got = p?.values.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 4);
    if (!got || x >= p.width || y >= p.height || !got.every((v, i) => Math.abs(v - want[i]) <= limit)) wrong.push(`${output} ${x},${y}: ${got} not ${want}`);
  }
  return wrong;
}

// The capability flags a scene needs and this device has not: a scene with any is not run there.
export const lacks = (rhi, scene) => (scene.needs ?? []).filter((flag) => !rhi.caps[flag]);

// Draws a built scene once and reads it. A device lost on the way is waited for and the scene is drawn again: what it was
// built of is still there. -> { pictures, wrong }
export async function drawScene(rhi, scene, built) {
  for (;;) {
    await rhi.pipelinesReady();
    await rhi.whenReady();
    try {
      const encoder = rhi.createCommandEncoder(scene.name);
      built.render(encoder);
      rhi.queue.submit([encoder.finish()]);
      const pictures = {};
      for (const [name, output] of Object.entries(built.outputs)) {
        pictures[name] = picture(await rhi.readTexture(output.texture ?? output, { mipLevel: output.mipLevel ?? 0 }));
      }
      return { pictures, wrong: probe(pictures, scene.probes) };
    } catch (e) {
      if (e.code !== 'lost') throw e;
    }
  }
}

// Builds, draws once, reads and frees one scene.
export async function runScene(rhi, scene) {
  const kit = createKit(rhi);
  try {
    await rhi.whenReady();
    return await drawScene(rhi, scene, scene.build(kit));
  } finally { kit.destroy(); }
}
