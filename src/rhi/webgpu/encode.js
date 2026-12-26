// WebGPU command encoding, submission and readback (plan.md sections 6 and 9). Wrappers forward; the pass descriptor handed to
// WebGPU is kept and refilled, so that only what the API itself returns is made each frame.
import { RhiError, LIMITS } from '../types.js';

const ZERO = Object.freeze([0, 0, 0, 0]);
const COPY_DST = 0x8, MAP_READ = 0x1, MAP_MODE_READ = 1;
const align = (n, to) => Math.ceil(n / to) * to;

// context(): the canvas context, for the surface's view of this frame.
export function createEncoding(device, scoped, context, validate) {
  const lists = [];   // one array per count, so that submit makes none
  // The canvas gives a new texture every frame; its view is asked for when a pass uses it.
  const viewOf = (view) => (view.surface ? context().getCurrentTexture().createView() : view.native);

  // copycheck.js's two sides, as WebGPU takes them.
  const box = (r) => ({ texture: r.texture.record.native, mipLevel: r.mipLevel, origin: [r.x, r.y, r.z], aspect: r.aspect });
  const rows = (l) => ({ buffer: l.buffer.record.native, offset: l.offset, bytesPerRow: l.statedBytesPerRow, rowsPerImage: l.statedRowsPerImage });

  // Apart from what calls them, so that no closure makes a call allocate.
  const checkedFinish = (label, encoder) => scoped(label, () => encoder.finish());
  const checkedSubmit = (label, list) => scoped(label, () => device.queue.submit(list));

  class Encoder {
    constructor() {
      this.label = '';
      this.encoder = null;
      this.pass = null;
      this.commands = null;
      this.descriptor = { label: '' };
      this.colors = [];
      for (let n = 0; n <= LIMITS.colorTargets; n++) {
        this.colors.push(Array.from({ length: n }, () => ({ view: null, depthSlice: undefined, resolveTarget: undefined, clearValue: ZERO, loadOp: 'load', storeOp: 'store' })));
      }
      this.depth = { view: null, depthClearValue: 0, depthLoadOp: undefined, depthStoreOp: undefined, stencilClearValue: 0,
        stencilLoadOp: undefined, stencilStoreOp: undefined };
      this.passDesc = { label: '', colorAttachments: this.colors[0], depthStencilAttachment: undefined };
    }

    begin(label) {
      this.label = label;
      this.descriptor.label = label;
      this.encoder = device.createCommandEncoder(this.descriptor);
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
    endPass() {
      this.pass.end();
      this.pass = null;
    }
    copyBufferToBuffer(source, sourceOffset, destination, destinationOffset, size) {
      this.encoder.copyBufferToBuffer(source.native, sourceOffset, destination.native, destinationOffset, size);
    }
    copyBufferToTexture(from, to) { this.encoder.copyBufferToTexture(rows(from), box(to), [to.width, to.height, to.depth]); }
    copyTextureToBuffer(from, to) { this.encoder.copyTextureToBuffer(box(from), rows(to), [from.width, from.height, from.depth]); }
    copyTextureToTexture(from, to) { this.encoder.copyTextureToTexture(box(from), box(to), [from.width, from.height, from.depth]); }
    // WebGPU reports what was wrong in a pass here.
    finish() {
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

    submit(encoders, count) {
      const list = (lists[count] ??= new Array(count));
      for (let i = 0; i < count; i++) {
        list[i] = encoders[i].commands;
        encoders[i].commands = null;
      }
      if (validate) checkedSubmit(count ? encoders[0].label : 'submit', list);
      else device.queue.submit(list);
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
