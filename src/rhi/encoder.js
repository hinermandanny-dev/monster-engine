// Command encoders and render passes, in front of both backends (plan.md sections 4 and 7.2). Objects are pooled and a pass is
// re-pointed, so a warmed frame allocates nothing here. An encoder is its own command buffer: finish() returns it, and once
// submitted it may be handed out again by createCommandEncoder().
//
// A backend's encoder is { begin(label), beginPass(desc), beginComputePass(desc)*, dispatchWorkgroups*(x, y, z),
// dispatchWorkgroupsIndirect*(record, offset), drawIndirect*(record, offset), drawIndexedIndirect*(record, offset) (* only where
// its caps say so: the front refuses the calls elsewhere), setPipeline(record), setBindGroup(i, record, offsets, start, count),
// setVertexBuffer(slot, record, offset, size), setIndexBuffer(record, format, offset, size), setViewport, setScissorRect,
// setBlendConstant, setStencilReference, draw, drawIndexed, endPass(), copyBufferToBuffer(source, offset, destination, offset,
// size), copyBufferToTexture(layout, box), copyTextureToBuffer(box, layout), copyTextureToTexture(box, box), finish() }, where
// layout and box are copycheck.js's, and the backend has submit(list, count).
import { LIMITS, RhiError, codeOf } from './types.js';
import { createPassValidator, newTarget, checkColor } from './passcheck.js';
import { createCopyChecks } from './copycheck.js';
import { NO_ENCODER } from './loss.js';
import { createDrops } from './drops.js';

// Without `validate` too, and before the backend sees anything: what each of them does with a destroyed object or a missing
// one differs (one refuses the whole command buffer, one draws with what another material left), so neither is asked.
const gone = (object) => object.record.owners === 0;

// -> what is wrong with a group that was set with `offsets` dynamic offsets, or null.
function groupFault(group, offsets) {
  if (gone(group)) return 'was destroyed';
  const { entries, layout } = group.record.desc, kept = layout.record.desc.entries;
  let dynamic = 0;
  for (let i = 0; i < entries.length; i++) {
    const resource = entries[i].resource, held = resource.buffer ?? resource.texture;
    if (held && gone(held)) return `holds ${held.label}, which was destroyed`;
    if (kept[i].buffer?.hasDynamicOffset) dynamic++;
  }
  return dynamic === offsets ? null : `was given ${offsets} dynamic offsets and has ${dynamic}`;
}

// -> what of the groups the pipeline's layout names is wrong, or null.
function groupsFault(state, desc) {
  const layouts = desc.layout.record.desc.bindGroupLayouts;
  for (let i = 0; i < layouts.length; i++) {
    const group = state.groups[i];
    if (!group) return `bind group ${i} is not set`;
    if (group.record.desc.layout !== layouts[i]) return `bind group ${i} (${group.label}) has another layout`;
    const wrong = groupFault(group, state.offsets[i]);
    if (wrong) return `bind group ${i} (${group.label}) ${wrong}`;
  }
  return null;
}

// -> what keeps a draw from being made, or null. Its pipeline is there.
function drawFault(state, indexed) {
  const desc = state.pipeline.record.desc, slots = desc.vertex.buffers.length;
  const wrong = groupsFault(state, desc);
  if (wrong) return wrong;
  for (let slot = 0; slot < slots; slot++) {
    const buffer = state.vertex[slot];
    if (!buffer) return `vertex buffer ${slot} is not set`;
    if (gone(buffer)) return `vertex buffer ${slot} (${buffer.label}) was destroyed`;
  }
  if (!indexed) return null;
  if (!state.index) return 'no index buffer is set';
  return gone(state.index) ? `the index buffer (${state.index.label}) was destroyed` : null;
}

class RenderPass {
  constructor(encoder) {
    this.encoder = encoder;
    this.label = '';
    // What a draw is checked against, and whether its pipeline can draw yet.
    this.state = { pipeline: null, groups: new Array(LIMITS.bindGroups).fill(null), offsets: new Array(LIMITS.bindGroups).fill(0),
      vertex: new Array(LIMITS.vertexBuffers).fill(null), vertexSize: new Array(LIMITS.vertexBuffers).fill(0), index: null, indexSize: 0, target: newTarget() };
    this.ready = false;
  }

  reset() {
    const s = this.state;
    s.pipeline = null;
    s.index = null;
    s.groups.fill(null);
    s.vertex.fill(null);
    this.ready = false;
  }

  open() {
    const e = this.encoder;
    e.enter();
    if (e.state !== 'pass' || e.current !== this) e.shared.refuse('pass-ended', this.label, 'the pass has ended');
    return e.shared;
  }

  setPipeline(pipeline) {
    const shared = this.open();
    if (shared.check) {
      try { shared.check.pipeline(pipeline, this.state.target); } catch (e) { shared.caught(e); }
      this.encoder.use(pipeline);
    }
    this.state.pipeline = pipeline;
    this.ready = !gone(pipeline) && pipeline.state === 'ready';
    if (this.ready) this.encoder.native.setPipeline(pipeline.record);
  }

  setBindGroup(index, group, offsets, start = 0, count = offsets ? offsets.length - start : 0) {
    const shared = this.open();
    // Refused also when nothing is validated: WebGL2 would draw with a plain array and WebGPU would throw.
    if (count && !(offsets instanceof Uint32Array)) shared.refuse('dynamic-offsets', group.label, 'dynamic offsets come in a Uint32Array');
    if (shared.check) {
      try { shared.check.bindGroup(index, group, offsets, start, count, this.label, this.state.target); } catch (e) { shared.caught(e); }
      this.encoder.use(group);
    }
    this.state.groups[index] = group;
    this.state.offsets[index] = count;
    if (groupFault(group, count) === null) this.encoder.native.setBindGroup(index, group.record, offsets, start, count);
  }

  setVertexBuffer(slot, buffer, offset = 0, size = buffer.size - offset) {
    const shared = this.open();
    if (shared.check) {
      try { shared.check.vertexBuffer(slot, buffer, offset, size, this.label); } catch (e) { shared.caught(e); }
      this.encoder.use(buffer);
    }
    this.state.vertex[slot] = buffer;
    this.state.vertexSize[slot] = size;
    if (!gone(buffer)) this.encoder.native.setVertexBuffer(slot, buffer.record, offset, size);
  }

  setIndexBuffer(buffer, format, offset = 0, size = buffer.size - offset) {
    const shared = this.open();
    if (shared.check) {
      try { shared.check.indexBuffer(buffer, format, offset, size, this.label); } catch (e) { shared.caught(e); }
      this.encoder.use(buffer);
    }
    this.state.index = buffer;
    this.state.indexSize = size;
    if (!gone(buffer)) this.encoder.native.setIndexBuffer(buffer.record, format, offset, size);
  }

  setViewport(x, y, width, height, minDepth = 0, maxDepth = 1) {
    const shared = this.open(), t = this.state.target;
    // Whole texels, because WebGL2 takes no others.
    if (shared.check && !(Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(width) && Number.isInteger(height) &&
        x >= 0 && y >= 0 && width >= 0 && height >= 0 && x + width <= t.width && y + height <= t.height &&
        minDepth >= 0 && maxDepth <= 1 && minDepth <= maxDepth)) {
      shared.refuse('viewport', this.label, `viewport ${x},${y} ${width}x${height} depth ${minDepth}..${maxDepth} is not whole texels inside ${t.width}x${t.height} and 0..1`);
    }
    this.encoder.native.setViewport(x, y, width, height, minDepth, maxDepth);
  }

  setScissorRect(x, y, width, height) {
    const shared = this.open(), t = this.state.target;
    if (shared.check && !(Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(width) && Number.isInteger(height) &&
        x >= 0 && y >= 0 && width >= 0 && height >= 0 && x + width <= t.width && y + height <= t.height)) {
      shared.refuse('scissor', this.label, `scissor ${x},${y} ${width}x${height} is not whole texels inside ${t.width}x${t.height}`);
    }
    this.encoder.native.setScissorRect(x, y, width, height);
  }

  setBlendConstant(color) {
    const shared = this.open();
    if (shared.check) try { checkColor(color, this.label, 'the blend constant'); } catch (e) { shared.caught(e); }
    this.encoder.native.setBlendConstant(color);
  }

  setStencilReference(reference) {
    const shared = this.open();
    if (shared.check && !(Number.isInteger(reference) && reference >= 0 && reference <= 255)) {
      shared.refuse('stencil', this.label, `stencil reference ${reference} is not 0 to 255`);
    }
    this.encoder.native.setStencilReference(reference);
  }

  // Whether the draw goes to the backend. A pipeline that is not ready is never waited for; anything else that is wrong is a
  // mistake of the caller's.
  drawable(indexed) {
    const { shared } = this.encoder, state = this.state, pipeline = state.pipeline;
    if (!pipeline) { shared.drop(this.label, 'no pipeline is set'); return false; }
    if (gone(pipeline)) { shared.drop(pipeline.label, 'the pipeline was destroyed'); return false; }
    if (!this.ready) { shared.stats.skippedDraws++; return false; }
    const wrong = drawFault(state, indexed);
    if (wrong) shared.drop(pipeline.label, wrong);
    return !wrong;
  }

  draw(vertexCount, instanceCount = 1, firstVertex = 0, firstInstance = 0) {
    const shared = this.open();
    if (shared.check) try { shared.check.draw(this.state, vertexCount, instanceCount, firstVertex, 0, firstInstance, false); } catch (e) { shared.caught(e); }
    if (!this.drawable(false)) return;
    this.encoder.native.draw(vertexCount, instanceCount, firstVertex, firstInstance);
  }

  drawIndexed(indexCount, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0) {
    const shared = this.open();
    if (shared.check) try { shared.check.draw(this.state, indexCount, instanceCount, firstIndex, baseVertex, firstInstance, true); } catch (e) { shared.caught(e); }
    if (!this.drawable(true)) return;
    this.encoder.native.drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
  }

  drawIndirect(buffer, offset = 0) { this.indirect(buffer, offset, false); }
  drawIndexedIndirect(buffer, offset = 0) { this.indirect(buffer, offset, true); }

  indirect(buffer, offset, indexed) {
    const shared = this.open();
    shared.need('indirect', this.label, indexed ? 'drawIndexedIndirect' : 'drawIndirect');
    if (shared.check) {
      try { shared.check.drawIndirect(this.state, buffer, offset, indexed); } catch (e) { shared.caught(e); }
      this.encoder.use(buffer);
    }
    if (!this.drawable(indexed)) return;
    if (gone(buffer)) { shared.drop(this.state.pipeline.label, `the indirect buffer (${buffer.label}) was destroyed`); return; }
    if (indexed) this.encoder.native.drawIndexedIndirect(buffer.record, offset);
    else this.encoder.native.drawIndirect(buffer.record, offset);
  }

  end() {
    this.open();
    this.encoder.state = 'recording';
    this.encoder.native.endPass();
  }
}

// WebGPU only: the front refuses to open one where caps.compute is false.
class ComputePass {
  constructor(encoder) {
    this.encoder = encoder;
    this.label = '';
    this.state = { pipeline: null, groups: new Array(LIMITS.bindGroups).fill(null), offsets: new Array(LIMITS.bindGroups).fill(0),
      target: newTarget() };
    this.ready = false;
  }

  reset() {
    this.state.pipeline = null;
    this.state.groups.fill(null);
    this.ready = false;
  }

  setPipeline(pipeline) {
    const shared = this.open();
    if (shared.check) {
      try { shared.check.computePipeline(pipeline, this.label); } catch (e) { shared.caught(e); }
      this.encoder.use(pipeline);
    }
    this.state.pipeline = pipeline;
    this.ready = !gone(pipeline) && pipeline.state === 'ready';
    if (this.ready) this.encoder.native.setPipeline(pipeline.record);
  }

  dispatchable() {
    const { shared } = this.encoder, state = this.state, pipeline = state.pipeline;
    if (!pipeline) { shared.drop(this.label, 'no pipeline is set', 'dispatch'); return false; }
    if (gone(pipeline)) { shared.drop(pipeline.label, 'the pipeline was destroyed', 'dispatch'); return false; }
    if (!this.ready) { shared.stats.skippedDispatches++; return false; }
    const wrong = groupsFault(state, pipeline.record.desc);
    if (wrong) shared.drop(pipeline.label, wrong, 'dispatch');
    return !wrong;
  }

  dispatchWorkgroups(x, y = 1, z = 1) {
    const shared = this.open();
    if (shared.check) try { shared.check.dispatch(this.state, x, y, z); } catch (e) { shared.caught(e); }
    if (!this.dispatchable()) return;
    this.encoder.native.dispatchWorkgroups(x, y, z);
  }

  dispatchWorkgroupsIndirect(buffer, offset = 0) {
    const shared = this.open();
    shared.need('indirect', this.label, 'dispatchWorkgroupsIndirect');
    if (shared.check) {
      try { shared.check.dispatchIndirect(this.state, buffer, offset); } catch (e) { shared.caught(e); }
      this.encoder.use(buffer);
    }
    if (!this.dispatchable()) return;
    if (gone(buffer)) { shared.drop(this.state.pipeline.label, `the indirect buffer (${buffer.label}) was destroyed`, 'dispatch'); return; }
    this.encoder.native.dispatchWorkgroupsIndirect(buffer.record, offset);
  }
}
// What the two kinds of pass share.
for (const name of ['open', 'setBindGroup', 'end']) ComputePass.prototype[name] = RenderPass.prototype[name];

class CommandEncoder {
  constructor(shared, native) {
    this.shared = shared;
    this.native = native;
    this.label = '';
    this.state = 'free';
    // The device it records for: one from before a loss is dropped at submit.
    this.generation = 0;
    this.pass = new RenderPass(this);
    this.computePass = new ComputePass(this);
    // The pass that is open, while state is 'pass'.
    this.current = null;
    // What was referred to, to see at submit that it still exists. Only when validating.
    this.used = [];
    this.uses = 0;
  }

  use(object) { this.used[this.uses++] = object; }

  // At each call on an encoder or its pass. One whose device is gone goes on taking calls, which go nowhere: it finds that
  // out here, so that nothing has to hold every encoder to tell it, and one a caller drops is collected.
  enter() {
    if (this.shared.op) this.shared.op();
    if (this.generation !== this.shared.generation) this.native = NO_ENCODER;
  }

  // Copies go between passes. Their checks always run: they also fill in what the caller left out.
  copy(check, a, b, c, d, e) {
    const shared = this.shared;
    this.enter();
    if (this.state !== 'recording') shared.refuse('encoder-state', this.label, `a copy while ${this.state === 'pass' ? 'a pass is open' : this.state}`);
    try { return shared.copies[check](a, b, c, d, e); } catch (error) { shared.caught(error); }
  }

  // What was copied from and to is looked at again at submit.
  useBoth(a, b) {
    if (!this.shared.check) return;
    this.use(a);
    this.use(b);
  }

  // Every level below the first of a texture made with `mipmaps`, each from the one above it, as passes of this encoder.
  generateMipmaps(texture) {
    this.enter();
    if (this.state !== 'recording') this.shared.refuse('encoder-state', this.label, `generateMipmaps while ${this.state === 'pass' ? 'a pass is open' : this.state}`);
    this.shared.mipmaps(this, texture);
  }

  copyBufferToBuffer(source, sourceOffset, destination, destinationOffset, size) {
    this.copy('bufferToBuffer', source, sourceOffset, destination, destinationOffset, size);
    this.useBoth(source, destination);
    this.native.copyBufferToBuffer(source.record, sourceOffset, destination.record, destinationOffset, size);
  }

  copyBufferToTexture(source, destination, size) {
    const pair = this.copy('bufferToTexture', source, destination, size), from = pair[0], to = pair[1];
    this.useBoth(from.buffer, to.texture);
    this.native.copyBufferToTexture(from, to);
  }

  copyTextureToBuffer(source, destination, size) {
    const pair = this.copy('textureToBuffer', source, destination, size), from = pair[0], to = pair[1];
    this.useBoth(from.texture, to.buffer);
    this.native.copyTextureToBuffer(from, to);
  }

  copyTextureToTexture(source, destination, size) {
    const pair = this.copy('textureToTexture', source, destination, size), from = pair[0], to = pair[1];
    this.useBoth(from.texture, to.texture);
    this.native.copyTextureToTexture(from, to);
  }

  beginRenderPass(desc) {
    const shared = this.shared, pass = this.pass;
    this.enter();
    if (this.state !== 'recording') shared.refuse('encoder-state', this.label, `beginRenderPass while ${this.state}`);
    pass.reset();
    pass.label = desc.label;
    const target = pass.state.target;
    if (shared.check) {
      try { shared.check.renderPass(desc, target); } catch (e) { shared.caught(e); }
      for (let i = 0; i < target.textures.length; i++) this.use(target.textures[i]);
    }
    this.native.beginPass(desc);
    this.state = 'pass';
    this.current = pass;
    return pass;
  }

  beginComputePass(desc) {
    const shared = this.shared, pass = this.computePass;
    this.enter();
    shared.need('compute', desc?.label ?? '', 'beginComputePass');
    if (this.state !== 'recording') shared.refuse('encoder-state', this.label, `beginComputePass while ${this.state}`);
    pass.reset();
    pass.label = desc.label;
    if (shared.check) try { shared.check.computePass(desc, pass.state.target); } catch (e) { shared.caught(e); }
    this.native.beginComputePass(desc);
    this.state = 'pass';
    this.current = pass;
    return pass;
  }

  finish() {
    this.enter();
    if (this.state !== 'recording') this.shared.refuse('encoder-state', this.label, `finish while ${this.state === 'pass' ? 'a pass is open' : this.state}`);
    this.native.finish();
    this.state = 'finished';
    return this;
  }
}

// device(): the backend of the moment. op(): told before each operation. isLive(object, kind). surface(): the surface's view or null. stats: counters shared with the rhi.
export function createEncoding({ device, isLive, surface, validate, diag, stats, mipmaps, op }) {
  // Encoders that are free, kept below `free`: an array that is popped and pushed gives its room back and takes it again.
  const pool = [], natives = [];
  let free = 0;
  const shared = {
    stats,
    // The device the encoders of now record for: one more with each that is lost.
    generation: 0,
    drop: createDrops(diag, stats),
    mipmaps,
    op,
    check: validate ? createPassValidator({ isLive, surface }) : null,
    copies: createCopyChecks({ isLive }),
    caught(e) {
      diag.error(codeOf(e, 'threw'), e.message, '');
      throw e;
    },
    refuse(code, label, message) { shared.caught(new RhiError(code, message, label)); },
    // Asked always, validating or not: a backend without the thing has no method to call.
    need(flag, label, what) {
      const { caps, name } = device();
      if (!caps[flag]) shared.refuse('unsupported', label, `${what} needs caps.${flag}, which ${name} here does not have`);
    },
  };

  // Destroying between recording and submitting leaves the driver with nothing to draw with.
  function alive(encoder) {
    const own = surface()?.texture;
    for (let i = 0; i < encoder.uses; i++) {
      const object = encoder.used[i];
      if (object !== own && !(object.owner && isLive(object, object.record.kind))) {
        shared.refuse('destroyed', object.label, `destroyed before ${encoder.label} was submitted`);
      }
    }
  }

  return {
    // Another device, or none: nothing recorded so far will be run, and the pool's natives are the old one's.
    reset() {
      shared.generation++;
      pool.length = 0;
      free = 0;
    },

    createCommandEncoder(label) {
      if (typeof label !== 'string' || !label) shared.refuse('label', '', 'a command encoder needs a label');
      let encoder;
      if (free) encoder = pool[--free];
      else encoder = new CommandEncoder(shared, device().createEncoder());
      encoder.generation = shared.generation;
      encoder.label = label;
      encoder.state = 'recording';
      encoder.uses = 0;
      encoder.native.begin(label);
      return encoder;
    },

    submit(list) {
      let n = 0, current = 0;
      try {
        for (; n < list.length; n++) {
          const encoder = list[n];
          if (encoder?.shared !== shared || encoder.state !== 'finished') {
            shared.refuse('encoder-state', encoder?.label ?? '', 'submit takes each finished command buffer of this rhi once');
          }
          encoder.state = 'submitting';
          // One from before a loss is dropped: what it refers to may well be gone.
          if (encoder.generation !== shared.generation) continue;
          natives[current++] = encoder.native;
          if (shared.check) alive(encoder);
        }
      } catch (e) {
        // Nothing was submitted: what was finished stays finished.
        for (let i = 0; i <= n; i++) if (list[i]?.state === 'submitting') list[i].state = 'finished';
        throw e;
      }
      stats.submits++;
      stats.droppedSubmits += n - current;
      device().submit(natives, current);
      for (let i = 0; i < n; i++) {
        list[i].state = 'free';
        list[i].used.fill(null);
        if (list[i].generation === shared.generation) pool[free++] = list[i];
      }
    },
  };
}
