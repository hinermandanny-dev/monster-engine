// What the allocation proof of a frame measures (rhi-alloc.test, in a child process): a warmed frame of 2,000 draws with a
// dynamic offset each from the uniform ring, vertices and indices from streams, an upload moving on, and registry.update, and
// the layer's other calls of a frame: writes to a buffer and a texture, the four copies and views asked for again.
// The rhi runs over a fake whose frame-time methods are then made to do and keep nothing, so that what is counted is ours:
// what WebGPU itself hands out per frame (encoder, pass, command buffer, view) is the same object each time here.
// One thing is left out of the frame: a changing blend constant or depth range. WebGL2 takes them as numbers of JavaScript,
// and a number read from a typed array and handed to a function of the browser's is put on the heap (measured: 16 bytes
// each, whole or not). Every other value a frame can change is here.
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../../src/rhi/types.js';
import { createKit, floats } from '../../src/app/conformance/kit.js';
import { createRegistry } from '../../src/assets/registry.js';
import { fakeRhi } from '../fake/rhi.mjs';

export const SLICES = 8;
export const DRAWS = 2000;
const FRAMES = 5, WARM = 1000, ATTEMPTS = 3;
const nothing = () => {};

function quiet(kind, fake) {
  if (kind === 'webgl2') {
    for (const name of Object.keys(fake.gl)) if (typeof fake.gl[name] === 'function') fake.gl[name] = nothing;
    return;
  }
  const pass = {};
  for (const name of ['setPipeline', 'setBindGroup', 'setVertexBuffer', 'setIndexBuffer', 'setViewport', 'setScissorRect', 'setBlendConstant',
    'setStencilReference', 'draw', 'drawIndexed', 'end']) pass[name] = nothing;
  const commands = {}, encoder = { beginRenderPass: () => pass, finish: () => commands };
  for (const name of ['copyBufferToBuffer', 'copyBufferToTexture', 'copyTextureToBuffer', 'copyTextureToTexture']) encoder[name] = nothing;
  fake.device.createCommandEncoder = () => encoder;
  Object.assign(fake.device.queue, { writeBuffer: nothing, writeTexture: nothing, submit: nothing });
  const view = {}, texture = { createView: () => view };
  fake.canvas.getContext('webgpu').getCurrentTexture = () => texture;
}

async function scene(kind) {
  const { rhi, fake } = await fakeRhi(kind, { validate: false });
  const kit = createKit(rhi);
  const out = kit.target('out', 64, 64), depth = kit.target('depth', 64, 64, 'depth24plus-stencil8');
  const module = kit.shader('m', { wgsl: 'w', vertex: 'void main() {}', fragment: 'void main() {}' });
  const layout = kit.layout('object', [{ binding: 0, visibility: S.VERTEX, buffer: { minBindingSize: 64, hasDynamicOffset: true } }]);
  const stencil = { depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: true, depthCompare: 'greater' } };
  const buffers = [...floats(2), { arrayStride: 8, stepMode: 'instance', attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 1 }] }];
  const pipelines = ['back', 'none'].map((cullMode) => kit.pipeline(cullMode, module, { groups: [layout], buffers, primitive: { cullMode }, ...stencil }));
  const onScreen = kit.pipeline('screen', module, { groups: [layout], buffers, targets: [rhi.surface.format] });
  const vertices = rhi.stream(B.VERTEX), indices = rhi.stream(B.INDEX, { indexFormat: 'uint16' });
  await rhi.pipelinesReady();

  const big = rhi.createBuffer({ label: 'big', size: 4 * 1024 * 1024, usage: B.VERTEX | B.COPY_DST });
  const image = rhi.createTexture({ label: 'image', size: [256, 2048], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST });
  rhi.uploads.budget = 1024;

  // What a frame hands the layer is the caller's to keep, so it is made once here.
  const copyable = (label, format) => rhi.createTexture({ label, size: [64, 64], format, usage: T.COPY_SRC | T.COPY_DST | T.TEXTURE_BINDING });
  const from = copyable('from', 'rgba8unorm'), to = copyable('to', 'rgba8unorm'), bones = copyable('bones', 'rgba32float');
  const staging = rhi.createBuffer({ label: 'staging', size: 16384, usage: B.COPY_SRC | B.COPY_DST });
  const landing = rhi.createBuffer({ label: 'landing', size: 16384, usage: B.COPY_SRC | B.COPY_DST });
  const block = new Float32Array(16), bytes = new Uint8Array(64), matrices = new Float32Array(16 * 16 * 4);
  const boneSide = { texture: bones }, boneRows = { bytesPerRow: 256 }, boneSize = [16, 16];
  const fromSide = { texture: from }, toSide = { texture: to }, rows = { buffer: landing, bytesPerRow: 256 }, size = [64, 64];
  const narrow = { baseMipLevel: 0, mipLevelCount: 1 };
  function other(encoder) {
    rhi.queue.writeBuffer(staging, 0, block);
    rhi.queue.writeBuffer(staging, 64, bytes, 0, 32);
    rhi.queue.writeTexture(boneSide, matrices, boneRows, boneSize);
    encoder.copyBufferToBuffer(staging, 0, landing, 0, 64);
    encoder.copyBufferToTexture(rows, toSide, size);
    encoder.copyTextureToBuffer(fromSide, rows, size);
    encoder.copyTextureToTexture(fromSide, toSide, size);
    from.createView();
    to.createView(narrow);
  }
  const registry = createRegistry();

  const offsets = new Uint32Array(1), list = [null];
  const first = { label: 'main', colorAttachments: [{ view: out.view, loadOp: 'clear', storeOp: 'store', clearValue: [0.1, 0.2, 0.3, 1] }],
    depthStencilAttachment: { view: depth.view, depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 0.5,
      stencilLoadOp: 'clear', stencilStoreOp: 'discard', stencilClearValue: 1 } };
  const last = { label: 'screen', colorAttachments: [{ view: rhi.surface.getCurrentTexture().createView(), loadOp: 'load', storeOp: 'store' }] };
  const kept = new Array(64).fill(null);
  let leak = false;

  function draws(pass, from, to) {
    for (let i = from; i < to; i++) {
      offsets[0] = rhi.uniforms.alloc(64);
      rhi.uniforms.f32[offsets[0] / 4] = i + 0.5;
      pass.setBindGroup(0, rhi.uniforms.bindGroup(layout), offsets);
      const at = vertices.alloc(24);
      vertices.f32[at / 4] = i + 0.25;
      pass.setVertexBuffer(0, vertices.buffer, at);
      pass.setVertexBuffer(1, vertices.buffer, at);
      if (i & 1) {
        const index = indices.alloc(6);
        indices.u16[index / 2] = i & 1023;
        pass.setIndexBuffer(indices.buffer, 'uint16', index);
        pass.drawIndexed(3, 2, 0, i & 2, i & 4);
      } else pass.draw(3, 1, 0, i & 2);
      if (leak) kept[i & 63] = { i };
    }
  }

  function frame() {
    rhi.beginFrame();
    const encoder = rhi.createCommandEncoder('frame');
    other(encoder);
    let pass = encoder.beginRenderPass(first);
    pass.setViewport(0, 0, 64, 64);
    pass.setScissorRect(0, 0, 32, 32);
    pass.setStencilReference(3);
    pass.setPipeline(pipelines[0]);
    draws(pass, 0, DRAWS / 2);
    pass.setPipeline(pipelines[1]);
    draws(pass, DRAWS / 2, DRAWS - 1);
    pass.end();
    pass = encoder.beginRenderPass(last);
    pass.setPipeline(onScreen);
    draws(pass, DRAWS - 1, DRAWS);
    pass.end();
    list[0] = encoder.finish();
    rhi.queue.submit(list);
    rhi.endFrame();
    registry.update();
  }

  // One frame with the fake as it is, so that everything made once is made.
  for (let i = 0; i < 3; i++) frame();
  quiet(kind, fake);
  return { rhi, frame, big, image, leak: (on) => { leak = on; } };
}

function measure(used, gc, body) {
  const grown = new Float64Array(SLICES);
  gc();
  for (let s = 0; s < SLICES; s++) {
    const before = used();
    body();
    grown[s] = used() - before;
  }
  return Array.from(grown);
}

export async function probe(kind, used, gc) {
  const s = await scene(kind);
  const slice = () => { for (let i = 0; i < FRAMES; i++) s.frame(); };
  const out = {};
  // The first round, with a buffer, is warming alone: it takes the functions the frame calls a few times only to where they
  // will stay.
  for (const [round, upload] of ['buffer', 'texture', 'buffer'].entries()) {
    const ticket = upload === 'texture' ? s.rhi.uploads.texture({ texture: s.image }, new Uint8Array(256 * 2048 * 4), { bytesPerRow: 1024 }, [256, 2048])
      : s.rhi.uploads.buffer(s.big, 0, new Uint8Array(4 * 1024 * 1024));
    for (let i = 0; i < WARM; i++) s.frame();
    for (let i = 0; i < 4; i++) for (const body of [nothing, slice]) measure(used, gc, body);
    const submits = s.rhi.stats.submits;
    const result = { baseline: measure(used, gc, nothing), attempts: [] };
    for (let a = 0; a < ATTEMPTS && !result.attempts.some((g) => g.every((v) => v === result.baseline[0])); a++) result.attempts.push(measure(used, gc, slice));
    result.frames = s.rhi.stats.submits - submits;
    result.uploading = s.rhi.uploads.pending;
    s.leak(true);
    result.control = measure(used, gc, slice);
    s.leak(false);
    ticket.cancel();
    if (round) out[upload] = result;
  }
  out.errors = s.rhi.diag.errors;
  out.pages = s.rhi.stats.ringPages;
  out.skipped = s.rhi.stats.skippedDraws;
  return out;
}
