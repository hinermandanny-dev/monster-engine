// Data made anew every frame (plan.md section 8): pages of 256 KiB, in three sets used in turn by frame number, so that a page
// the GPU may still be reading is not written. A caller takes a range, writes it in the page's CPU copy at once (`f32`, `u32`,
// `u16`, `u8` are those of the page `alloc` last answered from), and submit sends what was taken to the page's buffer, once. A
// full page chains another, which is then kept. One class for the uniform ring and for streams of vertices and indices; a
// warmed frame allocates nothing.
import { BufferUsage, LIMITS, RhiError } from './types.js';

export const PAGE_BYTES = 256 * 1024;
const SETS = 3;

// deps: { createBuffer(desc), createGroup(desc), write(record, offset, bytes, from, length), check(buffer, offset, bytes) or
// null, destroy(object), isLive(layout), stats }.
export function createRing(deps, { label, usage, indexFormat, align }) {
  const sets = Array.from({ length: SETS }, () => ({ pages: [], at: 0 }));
  let current = sets[0], destroyed = false;
  const fail = (code, message) => { throw new RhiError(code, message, label); };

  function addPage(set) {
    const bytes = new ArrayBuffer(PAGE_BYTES);
    const buffer = deps.createBuffer({ label: `${label} ${sets.indexOf(set)}.${set.pages.length}`, size: PAGE_BYTES,
      usage: usage | BufferUsage.COPY_DST, indexFormat });
    const page = { buffer, used: 0, written: 0, f32: new Float32Array(bytes), u32: new Uint32Array(bytes), u16: new Uint16Array(bytes),
      u8: new Uint8Array(bytes), groups: new Map() };
    set.pages.push(page);
    deps.stats.ringPages++;
    return page;
  }

  function point(page, at) {
    ring.page = at;
    ring.buffer = page.buffer;
    ring.f32 = page.f32;
    ring.u32 = page.u32;
    ring.u16 = page.u16;
    ring.u8 = page.u8;
  }

  // Apart from bindGroup: a closure there over the page would make V8 allocate for it on every call.
  function makeGroup(page, layout) {
    const { entries, label: name } = layout.record.desc;
    if (!entries.every((e) => e.buffer?.type === 'uniform' && e.buffer.hasDynamicOffset)) {
      fail('ring-layout', `${name} holds more than uniform blocks with dynamic offsets: its group cannot come from the ring`);
    }
    const group = deps.createGroup({ label: `${name} of ${page.buffer.label}`, layout,
      entries: entries.map((e) => ({ binding: e.binding, resource: { buffer: page.buffer, offset: 0, size: e.buffer.minBindingSize } })) });
    page.groups.set(layout.record.id, group);
    return group;
  }

  const ring = {
    // Of the range alloc last gave: its page's number in this frame's set, the page's buffer and CPU copy.
    page: 0, buffer: null, f32: null, u32: null, u16: null, u8: null,

    // -> the byte offset of `size` bytes in `buffer`, a multiple of the alignment.
    alloc(size) {
      if (destroyed) fail('destroyed', 'the stream was destroyed');
      if (!(size > 0 && size <= PAGE_BYTES && size === Math.floor(size))) fail('ring-size', `${size} bytes: from 1 to a page, ${PAGE_BYTES}`);
      let at = current.at, page = current.pages.length ? current.pages[at] : addPage(current);
      if (page.used + size > PAGE_BYTES) {
        current.at = ++at;
        page = at < current.pages.length ? current.pages[at] : addPage(current);
      }
      const offset = page.used;
      page.used = offset + (((size + align - 1) / align) | 0) * align;
      point(page, at);
      return offset;
    },

    // Sends what was taken since the last time.
    flush() {
      for (let i = 0; i <= current.at && i < current.pages.length; i++) {
        const page = current.pages[i], length = page.used - page.written;
        if (!length) continue;
        deps.check?.(page.buffer, page.written, page.u8.subarray(page.written, page.used));
        deps.write(page.buffer.record, page.written, page.u8, page.written, length);
        page.written = page.used;
      }
    },

    // The set of frame n starts empty. What the last frame took and never sent is sent first.
    frame(n) {
      ring.flush();
      current = sets[n % SETS];
      for (let i = 0; i < current.pages.length; i++) current.pages[i].used = current.pages[i].written = 0;
      current.at = 0;
      ring.page = 0;
    },

    // The bind group of `layout` over the current page: one per page and layout, made once. A layout used with the ring holds
    // ring bindings only, each a uniform block with a dynamic offset.
    bindGroup(layout) {
      if (!deps.isLive(layout)) fail('destroyed', 'uniforms.bindGroup: not a live bind group layout of this rhi');
      const page = current.pages.length ? current.pages[current.at] : addPage(current);
      return page.groups.get(layout.record.id) ?? makeGroup(page, layout);
    },

    // The layout is going: its groups go with it.
    forget(record) {
      for (const set of sets) {
        for (const page of set.pages) {
          const group = page.groups.get(record.id);
          if (!group) continue;
          page.groups.delete(record.id);
          deps.destroy(group);
        }
      }
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const set of sets) {
        for (const page of set.pages) deps.destroy(page.buffer);
        set.pages.length = 0;
        set.at = 0;
      }
      ring.buffer = ring.f32 = ring.u32 = ring.u16 = ring.u8 = null;
      deps.destroyed?.(ring);
    },
  };
  return ring;
}

export const UNIFORM_RING = Object.freeze({ label: 'uniform ring', usage: BufferUsage.UNIFORM, align: LIMITS.uniformOffsetAlignment });
