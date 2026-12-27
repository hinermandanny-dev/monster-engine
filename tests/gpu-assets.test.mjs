// The GPU asset loaders (src/assets/gpu.js) over the registry and a fake device: ready only once written, destroyed when
// released or aborted, and after a lost device the same objects, written again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/assets/registry.js';
import { registerGpuAssets } from '../src/assets/gpu.js';
import { BufferUsage as B } from '../src/rhi/types.js';
import { fakeRhi, shader, KINDS } from './fake/rhi.mjs';

const tasks = async () => { for (let i = 0; i < 6; i++) await new Promise((done) => setTimeout(done, 0)); };

async function setup(kind) {
  const got = await fakeRhi(kind);
  const registry = createRegistry();
  registerGpuAssets(registry, got.rhi);
  // One turn of the game's loop.
  const frame = async () => {
    registry.update();
    if (got.rhi.beginFrame()) got.rhi.endFrame();
    await tasks();
    registry.update();
  };
  const buffer = (key, more = {}) => registry.acquire('gpu-buffer', key, { label: key, usage: B.VERTEX, data: new Uint8Array(64), ...more });
  const texture = (key, more = {}) => registry.acquire('gpu-texture', key, { label: key, size: [4, 4], format: 'rgba8unorm',
    writes: [{ data: new Uint8Array(64), bytesPerRow: 16, size: [4, 4] }], ...more });
  return { ...got, registry, frame, buffer, texture };
}

for (const kind of KINDS) {
  test(`a buffer and a texture are ready once every byte is written, and destroyed when released, in ${kind}`, async () => {
    const s = await setup(kind);
    s.rhi.uploads.budget = 32;
    const b = s.buffer('b'), t = s.texture('t', { writes: () => Promise.resolve([{ data: new Uint8Array(64), bytesPerRow: 16, size: [4, 4] }]) });
    await s.frame();
    assert.deepEqual([s.registry.state(b), s.registry.state(t)], ['loading', 'loading']);
    for (let i = 0; i < 6; i++) await s.frame();
    assert.deepEqual([s.registry.state(b), s.registry.state(t)], ['ready', 'ready']);
    assert.equal(s.registry.get(b).size, 64);
    assert.equal(s.registry.get(b).usage, B.VERTEX | B.COPY_DST);
    assert.equal(s.registry.get(t).format, 'rgba8unorm');
    s.registry.release(b);
    s.registry.release(t);
    await s.frame();
    assert.equal(s.rhi.report().count, 0);
    assert.equal(s.rhi.diag.errors, 0);
  });

  test(`a load that is released on the way leaves nothing behind, in ${kind}`, async () => {
    const s = await setup(kind);
    s.rhi.uploads.budget = 4;
    const b = s.buffer('b'), t = s.texture('t');
    await s.frame();
    assert.equal(s.rhi.report().count, 2);
    s.registry.release(b);
    s.registry.release(t);
    await s.frame();
    assert.equal(s.rhi.report().count, 0);
    assert.equal(s.rhi.uploads.pending, 0);
    assert.deepEqual(s.registry.report(), { assets: [], abandoned: [] });
  });

  test(`data that does not fit fails the asset by name and leaves nothing behind, in ${kind}`, async () => {
    const s = await setup(kind);
    const t = s.texture('short', { writes: [{ data: new Uint8Array(64), bytesPerRow: 16, size: [4, 4] },
      { data: new Uint8Array(8), bytesPerRow: 16, size: [4, 4] }] });
    for (let i = 0; i < 3; i++) await s.frame();
    assert.equal(s.registry.state(t), 'failed');
    assert.match(s.registry.error(t), /short: needs 64 bytes/);
    assert.equal(s.rhi.report().count, 0);
    assert.equal(s.rhi.uploads.pending, 0);
  });

  test(`a texture with mipmaps has its levels made after its bytes, in ${kind}`, async () => {
    const s = await setup(kind);
    const t = s.texture('m', { mipmaps: true, mipLevelCount: 3, usage: 0x10 });
    for (let i = 0; i < 6; i++) await s.frame();
    assert.equal(s.registry.state(t), 'ready');
    const draws = kind === 'webgpu' ? s.fake.named('draw').length : s.fake.model.draws.length;
    assert.ok(draws >= 2, `${draws} draws for two levels`);
    assert.equal(s.rhi.diag.errors, 0);
  });

  // Bytes written into buffers, and textures written, since the fake was last cleared.
  const written = (s) => (kind === 'webgpu'
    ? [s.fake.named('writeBuffer').length, s.fake.named('writeTexture').length]
    : [s.fake.named('bufferSubData').length, s.fake.named('texSubImage2D').length]);
  const clear = (s) => { if (s.fake.clear) s.fake.clear(); else s.fake.calls.length = 0; };

  test(`after a lost device every asset is the same object, written again before the rhi says restored, in ${kind}`, async () => {
    const s = await setup(kind);
    let asked = 0;
    const data = () => { asked++; return new Uint8Array(64); };
    const writes = () => { asked++; return [{ data: new Uint8Array(64), bytesPerRow: 16, size: [4, 4] }]; };
    const b = s.buffer('b', { data }), t = s.texture('t', { writes }), m = s.texture('m', { writes, mipmaps: true, mipLevelCount: 3 });
    for (let i = 0; i < 6; i++) await s.frame();
    const before = [b, t, m].map((h) => s.registry.get(h));
    let restored = false;
    s.rhi.onRestore(() => { restored = true; });
    s.rhi.uploads.budget = 32;
    clear(s);
    s.rhi.debug.lose();
    await tasks();
    assert.deepEqual([b, t, m].map((h) => s.registry.state(h)), ['ready', 'ready', 'ready']);
    await s.frame();
    assert.equal(restored, false, 'restored with most bytes still to write');
    for (let i = 0; i < 20; i++) await s.frame();
    assert.equal(restored, true);
    assert.equal(asked, 6);
    [b, t, m].forEach((h, i) => assert.equal(s.registry.get(h), before[i]));
    const [buffers, textures] = written(s);
    assert.ok(buffers >= 1 && textures >= 2, `${buffers} buffer and ${textures} texture writes`);
    assert.equal(s.rhi.report().count, 3);
    assert.equal(s.rhi.diag.errors, 0);
  });

  test(`an asset still loading when the device is lost is ready afterwards, in ${kind}`, async () => {
    const s = await setup(kind);
    s.rhi.uploads.budget = 32;
    const t = s.texture('two', { writes: [{ data: new Uint8Array(64), bytesPerRow: 16, size: [4, 4] },
      { data: new Uint8Array(64), bytesPerRow: 16, size: [4, 4] }] });
    for (let i = 0; i < 3; i++) await s.frame();
    assert.equal(s.registry.state(t), 'loading');
    const texture = s.rhi.uploads.pending;
    assert.equal(texture, 1, 'one of the two writes is done');
    s.rhi.debug.lose();
    await tasks();
    clear(s);
    for (let i = 0; i < 30; i++) await s.frame();
    assert.equal(s.registry.state(t), 'ready');
    assert.ok(written(s)[1] >= 4, 'the finished write was not made again');
    assert.equal(s.rhi.diag.errors, 0);
  });

  test(`an asset released while it is being restored is gone without a word, in ${kind}`, async () => {
    const s = await setup(kind);
    let hold = null, lost = false;
    const b = s.buffer('b', { data: () => (lost ? new Promise((done) => { hold = done; }) : new Uint8Array(64)) });
    const t = s.texture('t');
    for (let i = 0; i < 6; i++) await s.frame();
    lost = true;
    s.rhi.uploads.budget = 4;
    s.rhi.debug.lose();
    await tasks();
    await s.frame();
    s.registry.release(b);
    s.registry.release(t);
    s.registry.update();
    hold(new Uint8Array(64));
    for (let i = 0; i < 6; i++) await s.frame();
    assert.equal(s.rhi.state, 'ready');
    assert.equal(s.rhi.report().count, 0);
    assert.equal(s.rhi.uploads.pending, 0);
    assert.equal(s.rhi.diag.errors, 0);
  });

  test(`a buffer of an odd number of uint16 indices loads, padded with zeros, in ${kind}`, async () => {
    const s = await setup(kind);
    const views = [new Uint16Array([7, 0, 1, 2]).subarray(1), new Uint8Array([1, 2, 3]), new Uint8Array([1, 2]).buffer];
    const handles = views.map((data, i) => s.buffer(`odd ${i}`, { data, usage: i ? B.VERTEX : B.INDEX, indexFormat: i ? undefined : 'uint16' }));
    for (let i = 0; i < 4; i++) await s.frame();
    assert.deepEqual(handles.map((h) => s.registry.state(h)), ['ready', 'ready', 'ready']);
    assert.deepEqual(handles.map((h) => s.registry.get(h).size), [8, 4, 4]);
    assert.equal(s.rhi.diag.errors, 0);
  });

  test(`a texture with mipmaps needs no usage said, in ${kind}`, async () => {
    const s = await setup(kind);
    const t = s.texture('m', { mipmaps: true, mipLevelCount: 3 });
    for (let i = 0; i < 6; i++) await s.frame();
    assert.equal(s.registry.state(t), 'ready', s.registry.error(t));
  });
}

for (const kind of KINDS) {
  test(`an asset's priority decides what is written first, in ${kind}`, async () => {
    const s = await setup(kind);
    s.rhi.uploads.budget = 64;
    const later = s.buffer('later'), sooner = s.buffer('sooner', { priority: 5 }), late = s.texture('late'), soon = s.texture('soon', { priority: 5 });
    const ready = () => [later, sooner, late, soon].map((h) => s.registry.state(h) === 'ready');
    for (let i = 0; i < 3; i++) await s.frame();
    assert.deepEqual(ready(), [false, true, false, true]);
    for (let i = 0; i < 4; i++) await s.frame();
    assert.deepEqual(ready(), [true, true, true, true]);
  });
}

for (const kind of KINDS) {
  // An object that is there and empty would be drawn with as if it were the asset.
  test(`an asset whose bytes cannot be had again after a loss is failed, and can be tried again, in ${kind}`, async () => {
    const s = await setup(kind);
    let calls = 0;
    const h = s.buffer('b', { data: () => { if (++calls === 2) throw new Error('no bytes'); return new Uint8Array(64); } });
    for (let i = 0; i < 3; i++) await s.frame();
    s.rhi.debug.lose();
    for (let i = 0; i < 30 && s.registry.state(h) !== 'failed'; i++) await s.frame();
    assert.equal(s.registry.state(h), 'failed');
    assert.match(s.registry.error(h), /no bytes/);
    assert.equal(s.rhi.report().count, 0);
    assert.equal(s.registry.retry(h), true);
    for (let i = 0; i < 30 && s.registry.state(h) !== 'ready'; i++) await s.frame();
    assert.deepEqual([s.registry.state(h), calls], ['ready', 3]);
  });
}

test('a texture with mipmaps waits for its own pipeline and no other', async () => {
  const s = await setup('webgpu');
  const { device } = s.fake, real = device.createRenderPipelineAsync;
  device.createRenderPipelineAsync = (desc) => (desc.label === 'slow' ? new Promise(() => {}) : real(desc));
  const module = s.rhi.createShaderModule(shader());
  s.rhi.createRenderPipeline({ label: 'slow', layout: s.rhi.createPipelineLayout({ label: 'none', bindGroupLayouts: [] }),
    vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } });
  const t = s.texture('m', { mipmaps: true, mipLevelCount: 3 });
  for (let i = 0; i < 8; i++) await s.frame();
  assert.equal(s.registry.state(t), 'ready');
  assert.equal(s.fake.named('draw').length, 2);
  const plain = s.texture('plain');
  for (let i = 0; i < 4; i++) await s.frame();
  await assert.rejects(s.rhi.mipmapsReady(s.registry.get(plain)), { code: 'mipmaps' });
});
