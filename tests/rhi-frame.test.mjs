// Frames, the rings and the upload queue (plan.md section 8), over both fakes: where ranges lie and what is sent, pages that
// chain and rotate, groups made once, order and budget of uploads, and what a lost target or a mistake does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../src/rhi/types.js';
import { PAGE_BYTES } from '../src/rhi/ring.js';
import { Rng } from '../src/core/rng.js';
import { createUploads, DEFAULT_BUDGET, PATIENCE } from '../src/rhi/uploads.js';
import { createKit, loadPass } from '../src/app/conformance/kit.js';
import { fakeRhi, KINDS } from './fake/rhi.mjs';

const uniform = (binding = 0, size = 64) => ({ binding, visibility: S.VERTEX | S.FRAGMENT, buffer: { minBindingSize: size, hasDynamicOffset: true } });

// What each write to a buffer said: [buffer's label, byte offset, bytes].
function writes(kind, fake, rhi) {
  if (kind === 'webgpu') return fake.named('writeBuffer').map(([, buffer, offset, data]) => [buffer.label, offset, [...data]]);
  return fake.named('bufferSubData').map(([, , offset, data, from, length]) => ['', offset, [...data.slice(from, from + length)]]);
}
const submit = (rhi) => {
  const encoder = rhi.createCommandEncoder('e');
  rhi.queue.submit([encoder.finish()]);
};

for (const kind of KINDS) {
  test(`ranges of the ring are aligned and sent once, before the submit that reads them (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    assert.equal(rhi.beginFrame(), true);
    const ring = rhi.uniforms;
    assert.equal(ring.alloc(16), 0);
    ring.u32[0] = 7;
    assert.equal(ring.alloc(300), 256);
    ring.u32[64] = 8;
    assert.equal(ring.alloc(4), 768);
    fake.calls.length = 0;
    submit(rhi);
    let sent = writes(kind, fake, rhi);
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0][1], sent[0][2].length, sent[0][2][0], sent[0][2][256]], [0, 1024, 7, 8]);
    // Sent ranges are not sent again; what is taken afterwards is.
    fake.calls.length = 0;
    submit(rhi);
    assert.equal(writes(kind, fake, rhi).length, 0);
    ring.alloc(16);
    ring.u32[256] = 9;
    submit(rhi);
    sent = writes(kind, fake, rhi);
    assert.deepEqual([sent.length, sent[0][1], sent[0][2].length, sent[0][2][0]], [1, 1024, 256, 9]);
    rhi.endFrame();
    const names = fake.calls.map((c) => c[0]);
    assert.ok(kind !== 'webgpu' || names.lastIndexOf('writeBuffer') < names.lastIndexOf('submit') && names.includes('writeBuffer'), `${names}`);
    rhi.dispose();
  });

  test(`a full page chains another, which is kept, and three sets take turns (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    const ring = rhi.uniforms, buffers = [];
    for (let frame = 0; frame < 6; frame++) {
      rhi.beginFrame();
      const first = ring.alloc(64);
      assert.deepEqual([first, ring.page], [0, 0], `frame ${frame}`);
      buffers.push(ring.buffer);
      // A range of a whole page does not fit what is left of one.
      assert.deepEqual([ring.alloc(PAGE_BYTES), ring.page], [0, 1]);
      ring.u32[0] = frame + 1;
      assert.notEqual(ring.buffer, buffers.at(-1));
      // And the next is on a third.
      assert.deepEqual([ring.alloc(16), ring.page], [0, 2]);
      fake.calls.length = 0;
      submit(rhi);
      const sent = writes(kind, fake, rhi);
      assert.deepEqual(sent.map((w) => w[2].length), [256, PAGE_BYTES, 256]);
      assert.equal(sent[1][2][0], frame + 1);
      rhi.endFrame();
    }
    assert.equal(new Set(buffers.slice(0, 3)).size, 3, 'the sets take turns');
    assert.deepEqual(buffers.slice(3), buffers.slice(0, 3));
    assert.equal(rhi.stats.ringPages, 9, 'pages are made once');
    // The ring is the rhi's own: nothing a caller must free.
    assert.equal(rhi.report().count, 0);
    assert.throws(() => ring.alloc(PAGE_BYTES + 1), { code: 'ring-size' });
    assert.throws(() => ring.alloc(0), { code: 'ring-size' });
    assert.throws(() => ring.alloc(1.5), { code: 'ring-size' });
    rhi.dispose();
  });

  test(`what one frame took and never submitted is sent when the next begins (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    rhi.beginFrame();
    rhi.uniforms.alloc(16);
    rhi.uniforms.u32[0] = 5;
    rhi.endFrame();
    fake.calls.length = 0;
    rhi.beginFrame();
    assert.deepEqual(writes(kind, fake, rhi).map((w) => w[2][0]), [5]);
    rhi.dispose();
  });

  test(`the ring's group is one per page and layout, and goes with its layout (${kind})`, async () => {
    const { rhi } = await fakeRhi(kind);
    const kit = createKit(rhi);
    const one = kit.layout('one', [uniform()]), two = kit.layout('two', [uniform(), uniform(1, 32)]);
    rhi.beginFrame();
    const ring = rhi.uniforms;
    ring.alloc(64);
    const group = ring.bindGroup(one), both = ring.bindGroup(two);
    assert.equal(ring.bindGroup(one), group);
    assert.notEqual(both, group);
    assert.deepEqual(both.record.desc.entries.map((e) => [e.binding, e.resource.buffer, e.resource.offset, e.resource.size]),
      [[0, ring.buffer, 0, 64], [1, ring.buffer, 0, 32]]);
    ring.alloc(PAGE_BYTES);
    const next = ring.bindGroup(one);
    assert.notEqual(next, group);
    assert.equal(next.record.desc.entries[0].resource.buffer, ring.buffer);
    assert.throws(() => ring.bindGroup(kit.layout('sampled', [{ binding: 0, visibility: S.FRAGMENT, texture: {} }])), { code: 'ring-layout' });
    assert.throws(() => ring.bindGroup(kit.layout('fixed', [{ binding: 0, visibility: S.VERTEX, buffer: { minBindingSize: 16 } }])), { code: 'ring-layout' });
    rhi.endFrame();
    // A layout two hold keeps its groups until both let go.
    const again = rhi.createBindGroupLayout({ label: 'one', entries: [uniform()] });
    one.destroy();
    assert.equal(ring.bindGroup(again), next);
    kit.destroy();
    assert.equal(rhi.report().count, 0, JSON.stringify(rhi.report().resources));
    assert.equal(rhi.report().internal, ring.buffer ? rhi.stats.ringPages : 0, 'only the pages are left of the ring');
    // The ring says so itself, before a group would be made over it.
    assert.throws(() => ring.bindGroup(two), { code: 'destroyed', message: /uniforms\.bindGroup/ });
    rhi.dispose();
  });

  test(`a stream holds vertices or indices in buffers its owner frees (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    const vertices = rhi.stream(B.VERTEX, { label: 'v' }), indices = rhi.stream(B.INDEX, { indexFormat: 'uint16', label: 'i' });
    rhi.beginFrame();
    assert.deepEqual([vertices.alloc(6), vertices.alloc(12)], [0, 8], 'aligned to 4');
    assert.equal(indices.alloc(6), 0);
    indices.u16.set([1, 2, 3]);
    assert.ok(vertices.buffer.usage & B.VERTEX && indices.buffer.usage & B.INDEX);
    fake.calls.length = 0;
    submit(rhi);
    assert.deepEqual(writes(kind, fake, rhi).map((w) => w[2].length), [20, 8]);
    assert.equal(rhi.report().count, 2);
    // Indices the driver would read as a restart are refused when they are sent.
    indices.alloc(4);
    indices.u16.set([0xffff, 0], 4);
    assert.throws(() => submit(rhi), { code: 'restart-index' });
    rhi.endFrame();
    indices.destroy();
    vertices.destroy();
    vertices.destroy();
    assert.equal(rhi.report().count, 0);
    assert.throws(() => vertices.alloc(4), { code: 'destroyed' });
    // A destroyed stream is not sent or rotated any more.
    rhi.beginFrame();
    submit(rhi);
    assert.throws(() => rhi.stream(B.UNIFORM), { code: 'usage' });
    assert.throws(() => rhi.stream(B.INDEX), { code: 'index-format' });
    assert.throws(() => rhi.stream(B.VERTEX, { indexFormat: 'uint32' }), { code: 'index-format' });
    rhi.dispose();
  });

  test(`frames do not nest, and a canvas without a size is skipped (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    assert.throws(() => rhi.endFrame(), { code: 'frame' });
    assert.equal(rhi.beginFrame(), true);
    assert.throws(() => rhi.beginFrame(), { code: 'frame' });
    rhi.endFrame();
    assert.throws(() => rhi.endFrame(), { code: 'frame' });
    fake.canvas.width = 0;
    assert.equal(rhi.beginFrame(), false);
    fake.canvas.width = 16;
    fake.canvas.height = 0;
    assert.equal(rhi.beginFrame(), false);
    fake.canvas.height = 16;
    assert.equal(rhi.beginFrame(), true);
    rhi.dispose();
    assert.throws(() => rhi.beginFrame(), { code: 'disposed' });
  });

  test(`a buffer is uploaded a budget at a time, in multiples of four, and resolves when all of it is written (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    assert.equal(rhi.uploads.budget, DEFAULT_BUDGET);
    rhi.uploads.budget = 10;
    const buffer = rhi.createBuffer({ label: 'b', size: 40, usage: B.VERTEX | B.COPY_DST });
    const data = Uint8Array.from({ length: 24 }, (_, i) => i + 1);
    let done = false;
    const ticket = rhi.uploads.buffer(buffer, 8, data);
    ticket.promise.then(() => { done = true; });
    assert.equal(writes(kind, fake, rhi).length, 0, 'nothing is written before a frame');
    const perFrame = [];
    for (let i = 0; i < 4; i++) {
      fake.calls.length = 0;
      rhi.beginFrame();
      perFrame.push(writes(kind, fake, rhi).map((w) => [w[1], w[2]]));
      rhi.endFrame();
      await null;
      assert.equal(done, i >= 2, `after frame ${i + 1}`);
    }
    assert.deepEqual(perFrame, [[[8, [1, 2, 3, 4, 5, 6, 7, 8]]], [[16, [9, 10, 11, 12, 13, 14, 15, 16]]], [[24, [17, 18, 19, 20, 21, 22, 23, 24]]], []]);
    assert.equal(rhi.uploads.pending, 0);
    rhi.dispose();
  });

  test(`a budget smaller than a slice still moves one slice a frame (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    rhi.uploads.budget = 4;
    const texture = rhi.createTexture({ label: 't', size: [8, 2], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST });
    rhi.uploads.texture({ texture }, new Uint8Array(64), { bytesPerRow: 32 }, [8, 2]);
    rhi.beginFrame();
    rhi.endFrame();
    assert.equal(rhi.uploads.pending, 1);
    rhi.beginFrame();
    assert.equal(rhi.uploads.pending, 0);
    assert.throws(() => { rhi.uploads.budget = 2; }, { code: 'budget' });
    rhi.dispose();
  });

  test(`a texture is uploaded by rows of blocks, layer by layer, from where each lies in the data (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    rhi.uploads.budget = 64;
    const texture = rhi.createTexture({ label: 't', size: [8, 12, 2], format: 'bc1-rgba-unorm', textureBindingViewDimension: '2d-array',
      usage: T.TEXTURE_BINDING | T.COPY_DST });
    // Two blocks across (16 bytes a row), three down, rows 24 bytes apart, images four rows apart, starting at byte 8.
    const data = Uint8Array.from({ length: 8 + 24 * 4 * 2 }, (_, i) => i);
    rhi.uploads.texture({ texture, origin: [0, 0, 0] }, data, { offset: 8, bytesPerRow: 24, rowsPerImage: 4 }, [8, 8, 2]);
    rhi.uploads.budget = 16;
    const sent = [];
    while (rhi.uploads.pending) {
      fake.calls.length = 0;
      rhi.beginFrame();
      rhi.endFrame();
      if (kind === 'webgpu') {
        for (const [, to, , layout, size] of fake.named('writeTexture')) sent.push([to.origin[1], to.origin[2], size[1], layout.offset]);
      } else {
        // GL takes compressed data packed: the unpack buffer is filled from the row's place in the data.
        const from = fake.named('bufferData').filter((c) => c[1] === fake.gl.PIXEL_UNPACK_BUFFER).map((c) => c[4]);
        fake.named('compressedTexSubImage3D').forEach((c, i) => sent.push([c[4], c[5], c[7], from[i]]));
      }
      assert.ok(sent.length < 9);
    }
    assert.deepEqual(sent, [[0, 0, 4, 8], [4, 0, 4, 32], [0, 1, 4, 104], [4, 1, 4, 128]]);
    rhi.dispose();
  });

  test(`a format that takes whole levels only is uploaded a layer at a time (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    // Room for one layer and a row of the next.
    rhi.uploads.budget = 64 + 32;
    const texture = rhi.createTexture({ label: 't', size: [8, 8, 2], format: 'astc-4x4-unorm', textureBindingViewDimension: '2d-array',
      usage: T.TEXTURE_BINDING | T.COPY_DST });
    rhi.uploads.texture({ texture }, new Uint8Array(128), { bytesPerRow: 32, rowsPerImage: 2 }, [8, 8, 2]);
    fake.calls.length = 0;
    rhi.beginFrame();
    assert.equal(rhi.uploads.pending, 1, 'the second layer does not fit what is left');
    const heights = kind === 'webgpu' ? fake.named('writeTexture').map((c) => c[4][1]) : fake.named('compressedTexSubImage3D').map((c) => c[7]);
    assert.deepEqual(heights, [8], 'one layer, whole');
    rhi.endFrame();
    rhi.beginFrame();
    assert.equal(rhi.uploads.pending, 0);
    assert.equal(rhi.diag.errors, 0);
    rhi.dispose();
  });

  test(`writes to one target keep their order, and the more urgent target goes first (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    rhi.uploads.budget = 8;
    const make = (label) => rhi.createBuffer({ label, size: 32, usage: B.VERTEX | B.COPY_DST });
    const a = make('a'), b = make('b'), c = make('c');
    const order = [];
    const put = (buffer, mark, priority) => rhi.uploads.buffer(buffer, 0, new Uint8Array(8).fill(mark), { priority }).promise.then(() => order.push(mark));
    put(a, 1, 0);
    put(b, 2, 1);
    put(c, 3, 1);
    // More urgent than all, but behind 1 on the same buffer: 1 goes first, with its urgency.
    put(a, 4, 5);
    const sent = [];
    while (rhi.uploads.pending) {
      fake.calls.length = 0;
      rhi.beginFrame();
      rhi.endFrame();
      sent.push(...writes(kind, fake, rhi).map((w) => w[2][0]));
    }
    await null;
    assert.deepEqual(sent, [1, 4, 2, 3]);
    assert.deepEqual(order, [1, 4, 2, 3]);
    assert.throws(() => rhi.uploads.buffer(a, 0, new Uint8Array(4), { priority: NaN }), { code: 'priority' });
    rhi.dispose();
  });

  test(`urgent writes that never stop do not hold a slower one back for good (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    rhi.uploads.budget = 8;
    const make = (label) => rhi.createBuffer({ label, size: 32, usage: B.VERTEX | B.COPY_DST });
    const urgent = make('urgent'), slow = make('slow');
    rhi.uploads.buffer(slow, 0, new Uint8Array(32).fill(2), { priority: 0 });
    const sent = [];
    for (let frame = 0; frame < 3 * (PATIENCE + 1); frame++) {
      rhi.uploads.buffer(urgent, 0, new Uint8Array(8).fill(1), { priority: 9 });
      fake.calls.length = 0;
      rhi.beginFrame();
      rhi.endFrame();
      sent.push(writes(kind, fake, rhi).map((w) => w[2][0]));
    }
    const served = sent.flatMap((marks, frame) => (marks.includes(2) ? [frame] : []));
    assert.deepEqual(served, [PATIENCE, 2 * PATIENCE + 1, 3 * PATIENCE + 2]);
    // The starved one's slice is out of the same budget: eight bytes of it, and nothing more that pump.
    assert.deepEqual(sent[PATIENCE], [2]);
    rhi.dispose();
  });

  test(`cancelled, destroyed and disposed uploads reject and write no more (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    rhi.uploads.budget = 8;
    const make = (label) => rhi.createBuffer({ label, size: 32, usage: B.VERTEX | B.COPY_DST });
    const a = make('a'), b = make('b'), c = make('c');
    const data = new Uint8Array(32);
    const first = rhi.uploads.buffer(a, 0, data), second = rhi.uploads.buffer(a, 0, data);
    const gone = rhi.uploads.buffer(b, 0, data), last = rhi.uploads.buffer(c, 0, data);
    rhi.beginFrame();
    rhi.endFrame();
    first.cancel();
    first.cancel();
    await assert.rejects(first.promise, { code: 'cancelled' });
    b.destroy();
    await assert.rejects(gone.promise, { code: 'destroyed' });
    assert.equal(rhi.uploads.pending, 2);
    second.cancel();
    fake.calls.length = 0;
    rhi.beginFrame();
    assert.deepEqual(writes(kind, fake, rhi).map((w) => [w[1], w[2].length]), [[0, 8]], 'only c is left');
    rhi.dispose();
    await assert.rejects(last.promise, { code: 'disposed' });
    assert.equal(rhi.uploads.pending, 0);
  });

  test(`an upload is checked when it is asked for (${kind})`, async () => {
    const { rhi } = await fakeRhi(kind);
    const buffer = rhi.createBuffer({ label: 'b', size: 8, usage: B.VERTEX | B.COPY_DST });
    const indices = rhi.createBuffer({ label: 'i', size: 8, usage: B.INDEX | B.COPY_DST, indexFormat: 'uint16' });
    const texture = rhi.createTexture({ label: 't', size: [4, 4], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST });
    assert.throws(() => rhi.uploads.buffer(buffer, 0, new Uint8Array(12)), { code: 'range' });
    assert.throws(() => rhi.uploads.buffer(indices, 0, Uint16Array.of(0, 0xffff)), { code: 'restart-index' });
    assert.throws(() => rhi.uploads.texture({ texture }, new Uint8Array(8), { bytesPerRow: 16 }, [4, 4]), { code: 'data-size' });
    assert.equal(rhi.uploads.pending, 0);
    rhi.dispose();
  });
}

test('the first pass of a frame to load the surface finds it empty on webgl2', async () => {
  const { rhi, fake } = await fakeRhi('webgl2');
  const view = rhi.surface.getCurrentTexture().createView();
  const load = () => {
    const encoder = rhi.createCommandEncoder('e');
    encoder.beginRenderPass(loadPass('p', view)).end();
    rhi.queue.submit([encoder.finish()]);
  };
  const clears = () => fake.model.clears.splice(0).map((c) => [...c.values].slice(0, 4));
  load();
  assert.deepEqual(clears(), [], 'outside a frame nothing is cleared');
  rhi.beginFrame();
  load();
  assert.deepEqual(clears(), [[0, 0, 0, 0]]);
  load();
  assert.deepEqual(clears(), [], 'what the frame drew stays for its later passes');
  rhi.endFrame();
  rhi.beginFrame();
  load();
  assert.deepEqual(clears(), [[0, 0, 0, 0]]);
  rhi.dispose();
});

for (const kind of KINDS) {
  test(`a target is urgent only as long as something urgent waits on it (${kind})`, async () => {
    const { rhi, fake } = await fakeRhi(kind);
    const buffer = (label) => rhi.createBuffer({ label, size: 16, usage: B.VERTEX | B.COPY_DST });
    const first = buffer('first'), second = buffer('second');
    rhi.uploads.budget = 16;
    const tagged = (n) => new Uint8Array(16).fill(n);
    rhi.uploads.buffer(first, 0, tagged(1), { priority: 9 });
    rhi.uploads.buffer(first, 0, tagged(2), { priority: 0 });
    rhi.uploads.buffer(second, 0, tagged(3), { priority: 5 });
    const order = [];
    for (let i = 0; i < 3; i++) {
      fake.calls.length = 0;
      rhi.beginFrame();
      rhi.endFrame();
      order.push(...writes(kind, fake, rhi).map((w) => w[2][0]));
    }
    assert.deepEqual(order, [1, 3, 2]);
    rhi.dispose();
  });
}

// The queue on its own, its writes going nowhere.
const bare = (written = () => {}) => createUploads({ writeBuffer: written, writeTexture: () => {}, failed: () => {} });

// The order rule said again as simply as it can be: look at every target. Random uploads, cancels and lost targets must come
// out of the queue in the order this gives.
test('many targets are served in the order of the rule, whatever comes, is cancelled or goes', () => {
  const rng = new Rng('uploads', 7), got = [];
  const uploads = bare((record, offset) => got.push(`${record.label}@${offset}`));
  uploads.budget = 4;
  const records = Array.from({ length: 150 }, (_, i) => ({ label: `t${i}` }));
  const model = new Map(), tickets = [], want = [];
  let serial = 0, pumps = 0;
  const serve = () => {
    pumps++;
    const all = [...model.values()];
    if (!all.length) return;
    const starved = all.filter((q) => pumps - q.served > PATIENCE).sort((a, b) => a.served - b.served || a.turn - b.turn)[0];
    const top = (q) => Math.max(...q.tickets.map((t) => t.priority));
    const q = starved ?? all.sort((a, b) => top(b) - top(a) || a.tickets[0].serial - b.tickets[0].serial)[0];
    want.push(`${q.record.label}@${q.tickets[0].serial * 4}`);
    q.served = pumps;
    q.turn = ++serial;
    q.tickets.shift();
    if (!q.tickets.length) model.delete(q.record);
  };
  for (let i = 0; i < 4000; i++) {
    const roll = rng.intBelow(10), record = records[rng.intBelow(records.length)];
    if (roll < 5) {
      const ticket = { serial: ++serial, priority: rng.intBelow(4), record };
      if (!model.has(record)) model.set(record, { record, tickets: [], served: pumps, turn: serial });
      model.get(record).tickets.push(ticket);
      // Its place in the buffer says which upload a write is.
      ticket.handle = uploads.addBuffer(record, ticket.serial * 4, new Uint8Array(4), ticket.priority);
      tickets.push(ticket);
    } else if (roll === 5 && tickets.length) {
      const ticket = tickets[rng.intBelow(tickets.length)];
      ticket.handle.cancel();
      const q = model.get(ticket.record), at = q ? q.tickets.indexOf(ticket) : -1;
      if (at >= 0) q.tickets.splice(at, 1);
      if (q && !q.tickets.length) model.delete(ticket.record);
    } else if (roll === 6 && rng.intBelow(4) === 0) {
      uploads.forget(record);
      model.delete(record);
    } else {
      uploads.pump();
      serve();
    }
    assert.deepEqual(got, want, `step ${i}`);
    assert.equal(uploads.pending, [...model.values()].reduce((n, q) => n + q.tickets.length, 0));
  }
  assert.ok(want.length > 1000, `${want.length} writes`);
});

// A zone of small meshes and textures is thousands of targets at once. Neither asking for an upload nor a pump may cost more
// for them. Measured as the best of several tries, against bounds well apart from both sides.
test('the cost of an upload and of a pump does not grow from 100 targets to 20,000', () => {
  const MOST = 20_000, data = new Uint8Array(1024);
  const records = Array.from({ length: MOST }, (_, i) => ({ label: `t${i}` }));
  // MOST uploads in all, `targets` at a time: -> [milliseconds in asking for them, milliseconds in pumping them out]
  function cost(targets) {
    let asking = 0, pumping = 0;
    for (let done = 0; done < MOST; done += targets) {
      const uploads = bare();
      // Four slices a pump: one for who has waited longest, the rest by urgency.
      uploads.budget = 4096;
      const began = performance.now();
      for (let i = 0; i < targets; i++) uploads.addBuffer(records[i], 0, data, i % 3);
      const added = performance.now();
      while (uploads.pending) uploads.pump();
      asking += added - began;
      pumping += performance.now() - added;
    }
    return [asking, pumping];
  }
  cost(100);
  const few = [Infinity, Infinity], many = [Infinity, Infinity];
  for (let i = 0; i < 5; i++) {
    for (const [best, targets] of [[few, 100], [many, MOST]]) cost(targets).forEach((ms, k) => { best[k] = Math.min(best[k], ms); });
  }
  // Measured, healthy and with a look through every target: asking 2 and 27 times, pumping 8 and 180 (the memory of so many
  // targets costs something of itself).
  for (const [k, what, most] of [[0, 'uploads', 8], [1, 'pumps', 30]]) {
    assert.ok(many[k] < few[k] * most, `${what}: ${few[k].toFixed(1)} ms with 100 targets, ${many[k].toFixed(1)} ms with ${MOST}`);
  }
});
