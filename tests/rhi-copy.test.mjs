// The four copies: what is refused on both backends, and what each backend is told to do. That the bytes arrive is the
// conformance suite's to show, on real drivers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferUsage as B, TextureUsage as T } from '../src/rhi/types.js';
import { fakeRhi } from './fake/rhi.mjs';

const BOTH = T.COPY_SRC | T.COPY_DST;

async function setup(kind) {
  const got = await fakeRhi(kind);
  const { rhi } = got;
  const buffer = (label, usage = B.COPY_SRC | B.COPY_DST, size = 8192) =>
    rhi.createBuffer({ label, size, usage, indexFormat: usage & B.INDEX ? 'uint16' : undefined });
  const texture = (label, format = 'rgba8unorm', size = [16, 16, 1], more = {}) =>
    rhi.createTexture({ label, size, format, usage: BOTH, ...more });
  // Records into one command buffer and submits it.
  const run = (record) => {
    const encoder = rhi.createCommandEncoder('copies');
    record(encoder);
    rhi.queue.submit([encoder.finish()]);
  };
  return { ...got, buffer, texture, run };
}

// Written out, so that the proof can find each by its name.
const PER_BACKEND = [
  ['webgpu', 'every copy the rules forbid is refused by name in webgpu',
    'copies are refused inside a pass, and what they name must live until submit in webgpu'],
  ['webgl2', 'every copy the rules forbid is refused by name in webgl2',
    'copies are refused inside a pass, and what they name must live until submit in webgl2'],
];
for (const [kind, refused, lived] of PER_BACKEND) {
  test(refused, async () => {
    const { rhi, buffer, texture } = await setup(kind);
    const a = buffer('a'), b = buffer('b'), source = buffer('read only', B.COPY_SRC), sink = buffer('write only', B.COPY_DST);
    const indices = buffer('indices', B.INDEX | B.COPY_SRC | B.COPY_DST);
    const t = texture('t'), u = texture('u'), float = texture('float', 'rgba16float'), snorm = texture('snorm', 'rgba8snorm');
    const depth = texture('depth', 'depth32float'), depth2 = texture('depth 2', 'depth32float');
    const bc = texture('bc', 'bc1-rgba-unorm'), astc = texture('astc', 'astc-4x4-unorm');
    const array = texture('array', 'rgba8unorm', [8, 8, 4], { mipLevelCount: 2 });
    const volume = texture('volume', 'rgba8unorm', [8, 8, 4], { dimension: '3d' });
    const sampled = rhi.createTexture({ label: 'sampled only', size: [16, 16], format: 'rgba8unorm', usage: T.TEXTURE_BINDING });
    const msaa = rhi.createTexture({ label: 'msaa', size: [16, 16], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT, sampleCount: 4 });
    const gone = buffer('gone');
    gone.destroy();
    const at = (tex, more = {}) => ({ texture: tex, ...more });
    const rows = (buf, more = {}) => ({ buffer: buf, bytesPerRow: 256, ...more });
    const refusals = [
      ['destroyed', (e) => e.copyBufferToBuffer(gone, 0, b, 0, 16)],
      ['usage', (e) => e.copyBufferToBuffer(sink, 0, b, 0, 16)],
      ['usage', (e) => e.copyBufferToBuffer(a, 0, source, 0, 16)],
      ['copy-self', (e) => e.copyBufferToBuffer(a, 0, a, 4096, 16)],
      ['index-copy', (e) => e.copyBufferToBuffer(a, 0, indices, 0, 16)],
      ['index-copy', (e) => e.copyBufferToBuffer(indices, 0, b, 0, 16)],
      ['range', (e) => e.copyBufferToBuffer(a, 2, b, 0, 16)],
      ['range', (e) => e.copyBufferToBuffer(a, 0, b, 2, 16)],
      ['range', (e) => e.copyBufferToBuffer(a, 0, b, 0, 6)],
      ['range', (e) => e.copyBufferToBuffer(a, 8180, b, 0, 16)],
      ['usage', (e) => e.copyBufferToTexture(rows(sink), at(t), [4, 4])],
      ['descriptor', (e) => e.copyBufferToTexture(rows(a), 5, [4, 4])],
      ['destroyed', (e) => e.copyBufferToTexture(rows(a), at(null), [4, 4])],
      ['index-copy', (e) => e.copyBufferToTexture(rows(indices), at(t), [4, 4])],
      ['usage', (e) => e.copyBufferToTexture(rows(a), at(sampled), [4, 4])],
      ['usage', (e) => e.copyTextureToTexture(at(msaa), at(t), [4, 4])],
      ['unknown-field', (e) => e.copyBufferToTexture(rows(a, { stride: 256 }), at(t), [4, 4])],
      ['range', (e) => e.copyBufferToTexture(rows(a), at(t, { mipLevel: 1 }), [4, 4])],
      ['range', (e) => e.copyBufferToTexture(rows(a), at(t, { origin: [13, 0] }), [4, 4])],
      ['range', (e) => e.copyTextureToTexture(at(array, { origin: [0, 0, 3] }), at(volume), [4, 4, 2])],
      ['range', (e) => e.copyTextureToTexture(at(volume, { origin: [0, 0, 3] }), at(array), [4, 4, 2])],
      ['block-align', (e) => e.copyBufferToTexture(rows(a), at(bc, { origin: [2, 0] }), [4, 4])],
      ['row-bytes', (e) => e.copyBufferToTexture({ buffer: a }, at(t), [4, 2])],
      ['row-bytes', (e) => e.copyBufferToTexture({ buffer: a }, at(array), [4, 1, 2])],
      ['row-bytes', (e) => e.copyBufferToTexture({ buffer: a, bytesPerRow: 128 }, at(t), [4, 4])],
      ['rows-per-image', (e) => e.copyBufferToTexture(rows(a, { rowsPerImage: 3 }), at(array), [4, 4, 2])],
      ['alignment', (e) => e.copyBufferToTexture(rows(a, { offset: 2 }), at(t), [4, 4])],
      ['alignment', (e) => e.copyBufferToTexture(rows(a, { offset: 4 }), at(bc), [4, 4])],
      ['range', (e) => e.copyBufferToTexture(rows(a, { offset: 7424 }), at(t), [4, 4])],
      ['depth-copy', (e) => e.copyBufferToTexture(rows(a), at(depth), [16, 16])],
      ['whole-level', (e) => e.copyBufferToTexture(rows(a), at(astc), [16, 16])],
      ['copy-format', (e) => e.copyTextureToBuffer(at(float), rows(a), [4, 4])],
      ['copy-format', (e) => e.copyTextureToBuffer(at(depth), rows(a), [16, 16])],
      ['usage', (e) => e.copyTextureToBuffer(at(sampled), rows(a), [4, 4])],
      ['copy-format', (e) => e.copyTextureToTexture(at(t), at(float), [4, 4])],
      ['copy-format', (e) => e.copyTextureToTexture(at(bc), at(texture('bc 2', 'bc1-rgba-unorm')), [4, 4])],
      ['copy-format', (e) => e.copyTextureToTexture(at(snorm), at(texture('snorm 2', 'rgba8snorm')), [4, 4])],
      ['depth-copy', (e) => e.copyTextureToTexture(at(depth), at(depth2), [8, 16])],
      ['depth-copy', (e) => e.copyTextureToTexture(at(depth), at(depth2), [16, 8])],
      ['aspect', (e) => e.copyTextureToTexture(at(depth, { aspect: 'depth-only' }), at(depth2), [16, 16])],
      ['copy-self', (e) => e.copyTextureToTexture(at(t), at(t, { origin: [8, 8] }), [4, 4])],
      ['copy-self', (e) => e.copyTextureToTexture(at(array), at(array, { origin: [0, 0, 1] }), [4, 4, 2])],
      ['copy-self', (e) => e.copyTextureToTexture(at(volume), at(volume, { origin: [0, 0, 2] }), [4, 4, 1])],
    ];
    const encoder = rhi.createCommandEncoder('refused');
    refusals.forEach(([code, record], i) => assert.throws(() => record(encoder), { name: 'RhiError', code }, `refusal ${i}`));
    assert.ok(rhi.diag.entries().some((e) => e.code === 'whole-level' && /astc/.test(e.message)), 'kept for the report');
    // What the rules allow: other layers or another level of one texture, and one row without bytesPerRow.
    encoder.copyTextureToTexture(at(array), at(array, { origin: [0, 0, 2] }), [4, 4, 2]);
    encoder.copyTextureToTexture(at(array), at(array, { mipLevel: 1 }), [4, 4, 4]);
    encoder.copyTextureToTexture(at(t), at(u), [16, 16]);
    encoder.copyBufferToTexture({ buffer: a }, at(t), [16, 1]);
    rhi.queue.submit([encoder.finish()]);
  });

  test(lived, async () => {
    const { rhi, buffer, texture } = await setup(kind);
    const a = buffer('a'), b = buffer('b');
    const out = rhi.createTexture({ label: 'out', size: [4, 4], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT });
    const encoder = rhi.createCommandEncoder('frame');
    const pass = encoder.beginRenderPass({ label: 'p', colorAttachments: [{ view: out.createView(), loadOp: 'clear', storeOp: 'store' }] });
    assert.throws(() => encoder.copyBufferToBuffer(a, 0, b, 0, 16), { code: 'encoder-state' });
    pass.end();
    const t = texture('t'), u = texture('u');
    const records = [
      [(e) => e.copyBufferToBuffer(a, 0, b, 0, 16), () => b],
      [(e) => e.copyBufferToTexture({ buffer: buffer('from'), bytesPerRow: 256 }, { texture: t }, [4, 4]), () => t],
      [(e) => e.copyTextureToBuffer({ texture: u }, { buffer: a, bytesPerRow: 256 }, [4, 4]), () => u],
      [(e) => e.copyTextureToTexture({ texture: texture('v') }, { texture: texture('w') }, [4, 4]), () => null],
    ];
    for (const [record, victim] of records.slice(0, 3)) {
      const other = rhi.createCommandEncoder('doomed');
      record(other);
      victim().destroy();
      assert.throws(() => rhi.queue.submit([other.finish()]), { code: 'destroyed' });
    }
  });
}

test('webgpu is handed each copy as it takes it, with only what the caller said about rows', async () => {
  const { fake, buffer, texture, run } = await setup('webgpu');
  const a = buffer('a'), b = buffer('b'), t = texture('t', 'rgba8unorm', [16, 16, 3], { mipLevelCount: 2 }), u = texture('u');
  run((e) => {
    e.copyBufferToBuffer(a, 4, b, 8, 12);
    e.copyBufferToTexture({ buffer: a, offset: 8 }, { texture: t, mipLevel: 1, origin: [1, 2, 1] }, [3]);
    e.copyTextureToBuffer({ texture: t, origin: { x: 2 } }, { buffer: b, bytesPerRow: 512, rowsPerImage: 9 }, [4, 5, 2]);
    e.copyTextureToTexture({ texture: t, origin: [1, 1, 2] }, { texture: u, origin: [3, 4] }, [5, 6]);
  });
  const native = (o) => o.record.native;
  assert.deepEqual(fake.named('copyBufferToBuffer')[0].slice(1), [native(a), 4, native(b), 8, 12]);
  const [, from, to, size] = fake.named('copyBufferToTexture')[0];
  assert.deepEqual(from, { buffer: native(a), offset: 8, bytesPerRow: undefined, rowsPerImage: undefined });
  assert.deepEqual([to, size], [{ texture: native(t), mipLevel: 1, origin: [1, 2, 1], aspect: 'all' }, [3, 1, 1]]);
  const [, out, into, extent] = fake.named('copyTextureToBuffer')[0];
  assert.deepEqual([out.origin, extent], [[2, 0, 0], [4, 5, 2]]);
  assert.deepEqual([into.buffer, into.offset, into.bytesPerRow, into.rowsPerImage], [native(b), 0, 512, 9]);
  const [, one, two, three] = fake.named('copyTextureToTexture')[0];
  assert.deepEqual([one.texture, one.origin, two.texture, two.origin, three], [native(t), [1, 1, 2], native(u), [3, 4, 0], [5, 6, 1]]);
});

test('webgl2 runs copies at submit, in the order recorded, between buffers where they are', async () => {
  const { rhi, fake, buffer } = await setup('webgl2');
  const a = buffer('a', B.COPY_SRC | B.COPY_DST, 32), b = buffer('b', B.COPY_SRC | B.COPY_DST, 32), c = buffer('c', B.COPY_SRC | B.COPY_DST, 32);
  rhi.queue.writeBuffer(a, 0, Uint8Array.from({ length: 32 }, (_, i) => i + 1));
  fake.clear();
  const encoder = rhi.createCommandEncoder('copies');
  encoder.copyBufferToBuffer(a, 8, b, 4, 12);
  encoder.copyBufferToBuffer(b, 0, c, 16, 16);
  assert.equal(fake.named('copyBufferSubData').length, 0, 'nothing before submit');
  rhi.queue.submit([encoder.finish()]);
  assert.deepEqual(Array.from(c.record.native.bytes.subarray(16)), [0, 0, 0, 0, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  const { gl, model } = fake;
  assert.equal(model.state.buffers.get(gl.COPY_READ_BUFFER), null);
  assert.equal(model.state.buffers.get(gl.COPY_WRITE_BUFFER), null);
});

test('webgl2 fills a texture straight from the buffer, with the rows and images the layout says', async () => {
  const { fake, buffer, texture, run } = await setup('webgl2');
  const a = buffer('a'), t = texture('t', 'rg8unorm', [16, 16, 3]), flat = texture('flat', 'r32float');
  const cube = texture('cube', 'rgba8unorm', [8, 8, 6], { textureBindingViewDimension: 'cube' });
  const { gl } = fake;
  fake.clear();
  run((e) => {
    e.copyBufferToTexture({ buffer: a, offset: 8, bytesPerRow: 512, rowsPerImage: 7 }, { texture: t, origin: [1, 2, 1] }, [3, 4, 2]);
    e.copyBufferToTexture({ buffer: a, offset: 4, bytesPerRow: 256 }, { texture: flat }, [2, 2]);
    e.copyBufferToTexture({ buffer: a, bytesPerRow: 256, rowsPerImage: 2 }, { texture: cube, origin: [0, 0, 4] }, [2, 2, 2]);
  });
  const stored = (name) => fake.named('pixelStorei').filter((c) => c[1] === gl[name]).map((c) => c[2]);
  assert.deepEqual(stored('UNPACK_ROW_LENGTH'), [256, 64, 64]);
  assert.deepEqual(stored('UNPACK_IMAGE_HEIGHT'), [7, 2, 2]);
  assert.deepEqual(fake.named('texSubImage3D')[0].slice(1), [gl.TEXTURE_2D_ARRAY, 0, 1, 2, 1, 3, 4, 2, gl.RG, gl.UNSIGNED_BYTE, 8]);
  assert.deepEqual(fake.named('texSubImage2D').map((c) => [c[1], c[9]]),
    [[gl.TEXTURE_2D, 4], [gl.TEXTURE_CUBE_MAP_POSITIVE_X + 4, 0], [gl.TEXTURE_CUBE_MAP_POSITIVE_X + 5, 512]]);
  assert.equal(fake.named('bufferData').length, 0, 'nothing is staged');
  assert.equal(fake.model.state.buffers.get(gl.PIXEL_UNPACK_BUFFER), null);
});

test('webgl2 uploads compressed rows with space between them one row of blocks at a time, and tight ones at once', async () => {
  const { fake, buffer, texture, run } = await setup('webgl2');
  const a = buffer('a'), bc = texture('bc', 'bc1-rgba-unorm', [8, 8, 2], { mipLevelCount: 3 }), wide = texture('wide', 'bc7-rgba-unorm', [64, 8, 1]);
  const { gl } = fake;
  fake.clear();
  run((e) => e.copyBufferToTexture({ buffer: a, offset: 16, bytesPerRow: 256, rowsPerImage: 3 }, { texture: bc }, [8, 8, 2]));
  // level, x, y, layer, width, height, depth, bytes, where from
  assert.deepEqual(fake.named('compressedTexSubImage3D').map((c) => [...c.slice(2, 9), ...c.slice(10)]), [
    [0, 0, 0, 0, 8, 4, 1, 16, 16], [0, 0, 4, 0, 8, 4, 1, 16, 272],
    [0, 0, 0, 1, 8, 4, 1, 16, 784], [0, 0, 4, 1, 8, 4, 1, 16, 1040]]);
  fake.clear();
  // 16 blocks of 16 bytes are one step of 256: the rows are tight.
  run((e) => e.copyBufferToTexture({ buffer: a, bytesPerRow: 256 }, { texture: wide }, [64, 8]));
  assert.deepEqual(fake.named('compressedTexSubImage2D').map((c) => [c[5], c[6], c[8], c[9]]), [[64, 8, 512, 0]]);
  // At a level smaller than the block the level's own size is what GL is told.
  fake.clear();
  run((e) => e.copyBufferToTexture({ buffer: a }, { texture: bc, mipLevel: 2 }, [4, 4]));
  assert.deepEqual(fake.named('compressedTexSubImage3D').map((c) => [c[2], c[6], c[7]]), [[2, 2, 2]]);
  assert.equal(fake.model.state.buffers.get(gl.PIXEL_UNPACK_BUFFER), null);
});

test('webgl2 reads a texture into a buffer layer by layer in the layout asked, and leaves rows tight after', async () => {
  const { fake, buffer, texture, run } = await setup('webgl2');
  const b = buffer('b'), t = texture('t', 'rgba8unorm', [8, 8, 3]), ids = texture('ids', 'rgba32uint', [8, 8, 1]);
  const { gl } = fake;
  fake.clear();
  run((e) => {
    e.copyTextureToBuffer({ texture: t, origin: [1, 2, 1] }, { buffer: b, offset: 256, bytesPerRow: 512, rowsPerImage: 5 }, [3, 4, 2]);
    e.copyTextureToBuffer({ texture: ids }, { buffer: b, offset: 16, bytesPerRow: 256 }, [2, 2]);
  });
  assert.deepEqual(fake.named('readPixels').map((c) => c.slice(1)), [
    [1, 2, 3, 4, gl.RGBA, gl.UNSIGNED_BYTE, 256], [1, 2, 3, 4, gl.RGBA, gl.UNSIGNED_BYTE, 2816],
    [0, 0, 2, 2, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 16]]);
  assert.deepEqual(fake.named('pixelStorei').map((c) => [c[1], c[2]]),
    [[gl.PACK_ROW_LENGTH, 128], [gl.PACK_ROW_LENGTH, 0], [gl.PACK_ROW_LENGTH, 16], [gl.PACK_ROW_LENGTH, 0]]);
  assert.deepEqual(fake.named('framebufferTextureLayer').map((c) => [c[4], c[5]]), [[0, 1], [0, 2]]);
  assert.equal(fake.model.state.buffers.get(gl.PIXEL_PACK_BUFFER), null);
});

test('webgl2 copies between textures by blitting what each has, with no scissor, and lets go of both', async () => {
  const { rhi, fake, texture, run } = await setup('webgl2');
  const array = () => texture('a', 'rgba8unorm', [8, 8, 3]);
  const a = array(), b = array();
  const depth = () => texture('d', 'depth24plus-stencil8'), shallow = () => texture('s', 'depth16unorm');
  const out = rhi.createTexture({ label: 'out', size: [4, 4], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT });
  const { gl, model } = fake;
  const masks = () => fake.named('blitFramebuffer').map((c) => c[9]);
  const scissored = [];
  const blit = gl.blitFramebuffer;
  gl.blitFramebuffer = (...args) => { scissored.push(model.state.caps.has(gl.SCISSOR_TEST)); blit(...args); };
  fake.clear();
  run((e) => {
    const pass = e.beginRenderPass({ label: 'p', colorAttachments: [{ view: out.createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setScissorRect(0, 0, 1, 1);
    pass.end();
    e.copyTextureToTexture({ texture: a, origin: [1, 2, 1] }, { texture: b, origin: [3, 4] }, [5, 3, 2]);
  });
  assert.deepEqual(fake.named('blitFramebuffer').map((c) => c.slice(1, 9)), [[1, 2, 6, 5, 3, 4, 8, 7], [1, 2, 6, 5, 3, 4, 8, 7]]);
  assert.deepEqual(scissored, [false, false]);
  assert.deepEqual(masks(), [gl.COLOR_BUFFER_BIT, gl.COLOR_BUFFER_BIT]);
  // The source's layers 1 and 2, the destination's 0 and 1, then nothing held.
  assert.deepEqual(fake.named('framebufferTextureLayer').map((c) => [c[1], c[3] === a.record.native.texture, c[5]]),
    [[gl.READ_FRAMEBUFFER, true, 1], [gl.DRAW_FRAMEBUFFER, false, 0], [gl.READ_FRAMEBUFFER, true, 2], [gl.DRAW_FRAMEBUFFER, false, 1]]);
  assert.deepEqual(fake.named('framebufferTexture2D').slice(-2).map((c) => [c[1], c[2], c[4]]),
    [[gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null], [gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null]]);
  fake.clear();
  run((e) => {
    e.copyTextureToTexture({ texture: depth() }, { texture: depth() }, [16, 16]);
    e.copyTextureToTexture({ texture: shallow() }, { texture: shallow() }, [16, 16]);
  });
  assert.deepEqual(masks(), [gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT, gl.DEPTH_BUFFER_BIT]);
  assert.deepEqual([...new Set(fake.named('framebufferTexture2D').map((c) => c[2]))], [gl.DEPTH_STENCIL_ATTACHMENT, gl.DEPTH_ATTACHMENT]);
});

test('webgl2 keeps its copy framebuffers from one copy to the next and frees them with the rhi', async () => {
  const { rhi, fake, texture, run } = await setup('webgl2');
  const a = texture('a'), b = texture('b'), c = rhi.createBuffer({ label: 'c', size: 1024, usage: B.COPY_DST });
  const copies = (e) => {
    e.copyTextureToTexture({ texture: a }, { texture: b }, [4, 4]);
    e.copyTextureToBuffer({ texture: a }, { buffer: c, bytesPerRow: 256 }, [4, 4]);
  };
  fake.clear();
  run(copies);
  run(copies);
  assert.equal(fake.named('createFramebuffer').length, 2);
  for (const object of [a, b, c]) object.destroy();
  rhi.dispose();
  assert.equal(fake.live(), 0, [...fake.objects].map((o) => o.kind).join(' '));
});
