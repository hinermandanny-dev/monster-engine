// WebGPU command encoding, submission and readback (plan.md sections 6 and 9). Wrappers forward; the pass descriptor handed to
// WebGPU is kept and refilled, so that only what the API itself returns is made each frame.
import { RhiError, LIMITS } from '../types.js';
import { TIMED_PASSES } from '../timing.js';

const ZERO = Object.freeze([0, 0, 0, 0]);
const COPY_DST = 0x8, COPY_SRC = 0x4, QUERY_RESOLVE = 0x200, MAP_READ = 0x1, MAP_MODE_READ = 1;
// Two timestamps of eight bytes for each pass.
const TIMES = TIMED_PASSES * 16;
const align = (n, to) => Math.ceil(n / to) * to;

// context(): the canvas context, for the surface's view of this frame.
export function createEncoding(device, scoped, context, validate, timings) {
  const timed = device.features.has('timestamp-query');
  const lists = [];   // one array per count, so that submit makes none
  // The canvas gives a new texture every frame; its view is asked for when a pass uses it.
  const viewOf = (view) => (view.surface ? context().getCurrentTexture().createView() : view.native);

  // copycheck.js's two sides, as WebGPU takes them. Kept and refilled: WebGPU reads a descriptor as it is given.
  const newBox = () => ({ texture: null, mipLevel: 0, origin: [0, 0, 0], aspect: 'all' });
  const sources = newBox(), destinations = newBox(), extent = [0, 0, 0];
  const laid = { buffer: null, offset: 0, bytesPerRow: undefined, rowsPerImage: undefined };
  function box(to, r) {
    to.texture = r.texture.record.native;
    to.mipLevel = r.mipLevel;
    to.origin[0] = r.x;
    to.origin[1] = r.y;
    to.origin[2] = r.z;
    to.aspect = r.aspect;
    return to;
  }
  function rows(l) {
    laid.buffer = l.buffer.record.native;
    laid.offset = l.offset;
    laid.bytesPerRow = l.statedBytesPerRow;
    laid.rowsPerImage = l.statedRowsPerImage;
    return laid;
  }
  function sized(r) {
    extent[0] = r.width;
    extent[1] = r.height;
    extent[2] = r.depth;
    return extent;
  }

  // Apart from what calls them, so that no closure makes a call allocate.
  const checkedFinish = (label, encoder) => scoped(label, () => encoder.finish());
  const checkedSubmit = (label, list) => scoped(label, () => device.queue.submit(list));

  // What one command buffer's timed passes are written into: queries, a buffer they are resolved into, and one to read.
  // Every one made is remembered: at most timing.js's batches.
  const timers = [];
  function timerNative() {
    const made = {
      querySet: device.createQuerySet({ label: 'timers', type: 'timestamp', count: TIMED_PASSES * 2 }),
      resolve: device.createBuffer({ label: 'timers resolved', size: TIMES, usage: QUERY_RESOLVE | COPY_SRC }),
      read: device.createBuffer({ label: 'timers read', size: TIMES, usage: MAP_READ | COPY_DST }),
    };
    timers.push(made);
    return made;
  }

  // A caller may drop an encoder. What it held of the few batches comes back when it is collected: nobody can submit it then.
  const dropped = new FinalizationRegistry((held) => { if (held.batch) timings.give(held.batch); });

  // Answers some frames later; the batch is free again then. Apart from submit, so that its closures cost untimed frames nothing.
  function collect(batch) {
    const { read } = batch.native;
    read.mapAsync(MAP_MODE_READ).then(() => {
      // Read as halves: a 64 bit view would make a BigInt of every number.
      const words = new Uint32Array(read.getMappedRange());
      for (let i = 0; i < batch.count; i++) {
        const at = i * 4;
        batch.ns[i] = (words[at + 3] - words[at + 1]) * 4294967296 + (words[at + 2] - words[at]);
      }
      read.unmap();
      timings.publish(batch);
      timings.give(batch);
    }, () => timings.give(batch));
  }

  class Encoder {
    constructor() {
      this.label = '';
      this.encoder = null;
      this.pass = null;
      this.commands = null;
      this.batch = null;
      // What outlives the encoder, to say which batch it had.
      this.held = { batch: null };
      dropped.register(this, this.held);
      this.writes = { querySet: null, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
      this.descriptor = { label: '' };
      this.colors = [];
      for (let n = 0; n <= LIMITS.colorTargets; n++) {
        this.colors.push(Array.from({ length: n }, () => ({ view: null, depthSlice: undefined, resolveTarget: undefined, clearValue: ZERO, loadOp: 'load', storeOp: 'store' })));
      }
      this.depth = { view: null, depthClearValue: 0, depthLoadOp: undefined, depthStoreOp: undefined, stencilClearValue: 0,
        stencilLoadOp: undefined, stencilStoreOp: undefined };
      this.passDesc = { label: '', colorAttachments: this.colors[0], depthStencilAttachment: undefined, timestampWrites: undefined };
      this.computeDesc = { label: '', timestampWrites: undefined };
    }

    begin(label) {
      this.label = label;
      this.descriptor.label = label;
      this.encoder = device.createCommandEncoder(this.descriptor);
    }

    // -> where this pass writes its two times, or undefined where it is not timed.
    timer(name) {
      if (!name || !timed) return undefined;
      this.batch ??= this.held.batch = timings.take();
      if (!this.batch) return undefined;
      this.batch.native ??= timerNative();
      const slot = timings.add(this.batch, name);
      if (slot < 0) return undefined;
      const writes = this.writes;
      writes.querySet = this.batch.native.querySet;
      writes.beginningOfPassWriteIndex = slot * 2;
      writes.endOfPassWriteIndex = slot * 2 + 1;
      return writes;
    }

    beginComputePass(desc) {
      this.computeDesc.label = desc.label;
      this.computeDesc.timestampWrites = this.timer(desc.timer);
      this.pass = this.encoder.beginComputePass(this.computeDesc);
    }

    beginPass(desc) {
      const out = this.passDesc, from = desc.colorAttachments ?? ZERO, count = desc.colorAttachments?.length ?? 0;
      const colors = this.colors[count];
      for (let i = 0; i < count; i++) {
        const a = from[i], c = colors[i];
        c.view = viewOf(a.view);
        c.depthSlice = a.depthSlice;
        c.resolveTarget = a.resolveTarget && viewOf(a.resolveTarget);
        c.clearValue = a.clearValue ?? ZERO;
        c.loadOp = a.loadOp;
        c.storeOp = a.storeOp;
      }
      out.label = desc.label;
      out.colorAttachments = colors;
      const d = desc.depthStencilAttachment;
      if (d) {
        const to = this.depth;
        to.view = viewOf(d.view);
        to.depthClearValue = d.depthClearValue ?? 0;
        to.depthLoadOp = d.depthLoadOp;
        to.depthStoreOp = d.depthStoreOp;
        to.stencilClearValue = d.stencilClearValue ?? 0;
        to.stencilLoadOp = d.stencilLoadOp;
        to.stencilStoreOp = d.stencilStoreOp;
      }
      out.depthStencilAttachment = d ? this.depth : undefined;
      out.timestampWrites = this.timer(desc.timer);
      this.pass = this.encoder.beginRenderPass(out);
    }

    setPipeline(record) { this.pass.setPipeline(record.native); }
    setBindGroup(index, record, offsets, start, count) {
      if (count) this.pass.setBindGroup(index, record.native, offsets, start, count);
      else this.pass.setBindGroup(index, record.native);
    }
    setVertexBuffer(slot, record, offset, size) { this.pass.setVertexBuffer(slot, record.native, offset, size); }
    setIndexBuffer(record, format, offset, size) { this.pass.setIndexBuffer(record.native, format, offset, size); }
    setViewport(x, y, width, height, minDepth, maxDepth) { this.pass.setViewport(x, y, width, height, minDepth, maxDepth); }
    setScissorRect(x, y, width, height) { this.pass.setScissorRect(x, y, width, height); }
    setBlendConstant(color) { this.pass.setBlendConstant(color); }
    setStencilReference(reference) { this.pass.setStencilReference(reference); }
    draw(vertices, instances, firstVertex, firstInstance) { this.pass.draw(vertices, instances, firstVertex, firstInstance); }
    drawIndexed(indices, instances, firstIndex, baseVertex, firstInstance) { this.pass.drawIndexed(indices, instances, firstIndex, baseVertex, firstInstance); }
    drawIndirect(record, offset) { this.pass.drawIndirect(record.native, offset); }
    drawIndexedIndirect(record, offset) { this.pass.drawIndexedIndirect(record.native, offset); }
    dispatchWorkgroups(x, y, z) { this.pass.dispatchWorkgroups(x, y, z); }
    dispatchWorkgroupsIndirect(record, offset) { this.pass.dispatchWorkgroupsIndirect(record.native, offset); }
    endPass() {
      this.pass.end();
      this.pass = null;
    }
    copyBufferToBuffer(source, sourceOffset, destination, destinationOffset, size) {
      this.encoder.copyBufferToBuffer(source.native, sourceOffset, destination.native, destinationOffset, size);
    }
    copyBufferToTexture(from, to) { this.encoder.copyBufferToTexture(rows(from), box(destinations, to), sized(to)); }
    copyTextureToBuffer(from, to) { this.encoder.copyTextureToBuffer(box(sources, from), rows(to), sized(from)); }
    copyTextureToTexture(from, to) { this.encoder.copyTextureToTexture(box(sources, from), box(destinations, to), sized(from)); }
    // WebGPU reports what was wrong in a pass here.
    finish() {
      const batch = this.batch;
      if (batch?.count) {
        const { querySet, resolve, read } = batch.native;
        this.encoder.resolveQuerySet(querySet, 0, batch.count * 2, resolve, 0);
        this.encoder.copyBufferToBuffer(resolve, 0, read, 0, batch.count * 16);
      }
      this.commands = validate ? checkedFinish(this.label, this.encoder) : this.encoder.finish();
      this.encoder = null;
    }
  }

  // A buffer the CPU can read, filled by `copy` and freed when its bytes are out.
  async function staging(label, size, copy, take) {
    const buffer = device.createBuffer({ label: `read ${label}`, size, usage: MAP_READ | COPY_DST });
    try {
      scoped(label, () => {
        const encoder = device.createCommandEncoder({ label: `read ${label}` });
        copy(encoder, buffer);
        device.queue.submit([encoder.finish()]);
      });
      try { await buffer.mapAsync(MAP_MODE_READ); }
      catch (e) { throw new RhiError(e.name === 'AbortError' ? 'lost' : 'read', `the read failed: ${e.message}`, label); }
      const out = take(new Uint8Array(buffer.getMappedRange()));
      buffer.unmap();
      return out;
    } finally { buffer.destroy(); }
  }

  return {
    createEncoder: () => new Encoder(),

    disposeTimers() {
      for (const { querySet, resolve, read } of timers) for (const object of [querySet, resolve, read]) object.destroy();
      timers.length = 0;
    },

    submit(encoders, count) {
      const list = (lists[count] ??= new Array(count));
      for (let i = 0; i < count; i++) {
        list[i] = encoders[i].commands;
        encoders[i].commands = null;
      }
      if (validate) checkedSubmit(count ? encoders[0].label : 'submit', list);
      else device.queue.submit(list);
      for (let i = 0; i < count; i++) {
        const batch = encoders[i].batch;
        if (!batch) continue;
        encoders[i].batch = encoders[i].held.batch = null;
        if (batch.count) collect(batch);
        else timings.give(batch);
      }
    },

    // region: checkReadTexture's. `native` is the texture to copy from. -> tight rows, row 0 first, layer after layer.
    readTexture(label, native, r) {
      const row = r.width * r.bytes, padded = align(row, 256);
      return staging(label, padded * r.height * r.depth, (encoder, buffer) => {
        encoder.copyTextureToBuffer({ texture: native, mipLevel: r.mipLevel, origin: [r.x, r.y, r.z], aspect: r.aspect },
          { buffer, bytesPerRow: padded, rowsPerImage: r.height }, [r.width, r.height, r.depth]);
      }, (mapped) => {
        const data = new Uint8Array(row * r.height * r.depth);
        for (let y = 0; y < r.height * r.depth; y++) data.set(mapped.subarray(y * padded, y * padded + row), y * row);
        return data;
      });
    },

    readBuffer: (label, native, offset, size) => staging(label, size,
      (encoder, buffer) => encoder.copyBufferToBuffer(native, offset, buffer, 0, size), (mapped) => mapped.slice()),
  };
}
