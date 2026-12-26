// The GPU asset loaders (src/assets/gpu.js) over the registry and a fake device: ready only once written, destroyed when
// released or aborted, and loaded again when the device is lost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/assets/registry.js';
import { registerGpuAssets } from '../src/assets/gpu.js';
import { BufferUsage as B } from '../src/rhi/types.js';
import { fakeRhi, KINDS } from './fake/rhi.mjs';

const tasks = async () => { for (let i = 0; i < 6; i++) await new Promise((done) => setTimeout(done, 0)); };

async function setup(kind) {
  const got = await fakeRhi(kind);
  const registry = createRegistry();
  const off = registerGpuAssets(registry, got.rhi);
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
  return { ...got, registry, off, frame, buffer, texture };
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

  test(`after a lost device every asset is loaded again, under the same handle, in ${kind}`, async () => {
    const s = await setup(kind);
    let asked = 0;
    const data = () => { asked++; return new Uint8Array(64); };
    s.rhi.uploads.budget = 32;
    const done = s.buffer('done', { data }), half = s.buffer('half', { data });
    for (let i = 0; i < 3; i++) await s.frame();
    assert.deepEqual([s.registry.state(done), s.registry.state(half)], ['ready', 'loading']);
    const before = s.registry.get(done);
    s.rhi.debug.lose();
    await tasks();
    assert.deepEqual([s.registry.state(done), s.registry.state(half)], ['queued', 'queued']);
    for (let i = 0; i < 12; i++) await s.frame();
    assert.equal(s.rhi.state, 'ready');
    assert.deepEqual([s.registry.state(done), s.registry.state(half)], ['ready', 'ready']);
    assert.notEqual(s.registry.get(done), before);
    assert.equal(asked, 4);
    assert.equal(s.rhi.report().count, 2, 'the old buffers are gone');
    assert.equal(s.rhi.diag.errors, 0);
  });

  test(`the listener can be taken away, in ${kind}`, async () => {
    const s = await setup(kind);
    const b = s.buffer('b');
    for (let i = 0; i < 3; i++) await s.frame();
    s.off();
    s.rhi.debug.lose();
    await tasks();
    assert.equal(s.registry.state(b), 'ready');
  });
}
