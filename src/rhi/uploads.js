// The upload queue (plan.md section 8): large writes cut into slices and written a budget of bytes per frame, so that loading a
// zone is no hitch. Writes to one target keep their order. Between targets the higher priority goes first, and a target's is
// the highest of what waits on it, so that nothing urgent sits behind a slower write to the same place. Each pump writes at
// least one slice, and a target that has had none for PATIENCE pumps gets one first, so that urgent writes that never stop
// cannot hold the others back for good. A pump allocates nothing until a ticket is done.
import { formatInfo } from './formats.js';
import { RhiError } from './types.js';

export const DEFAULT_BUDGET = 4 * 1024 * 1024;
// About a second of frames.
export const PATIENCE = 60;
const nothing = () => {};

// deps: { writeBuffer(record, offset, bytes, from, length), writeTexture(record, region, bytes), failed(error, label) }.
export function createUploads(deps) {
  // One queue per target that has something waiting, in the order the targets came.
  const queues = [];
  let budget = DEFAULT_BUDGET, serial = 0, pending = 0, pumps = 0;
  // The slice of a texture being written, refilled.
  const region = { mipLevel: 0, x: 0, y: 0, z: 0, width: 0, height: 0, depth: 1, offset: 0, bytesPerRow: 0, rowsPerImage: 0, needed: 0, aspect: 'all' };

  function queueOf(record) {
    for (let i = 0; i < queues.length; i++) if (queues[i].record === record) return queues[i];
    return null;
  }
  function raise(queue) {
    let highest = -Infinity;
    for (let i = 0; i < queue.tickets.length; i++) highest = Math.max(highest, queue.tickets[i].priority);
    queue.priority = highest;
  }
  function remove(queue, index) {
    queue.tickets.splice(index, 1);
    pending--;
    if (queue.tickets.length) raise(queue);
    else queues.splice(queues.indexOf(queue), 1);
  }

  function add(record, ticket, priority) {
    if (!Number.isFinite(priority)) throw new RhiError('priority', `priority ${priority} is not a number`, record.label);
    ticket.record = record;
    ticket.priority = priority;
    ticket.serial = ++serial;
    const promise = new Promise((resolve, reject) => { ticket.resolve = resolve; ticket.reject = reject; });
    // A caller who cancels need not listen: a refusal nobody awaits is no fault.
    promise.catch(nothing);
    let queue = queueOf(record);
    if (!queue) queues.push(queue = { record, tickets: [], priority, served: pumps });
    queue.tickets.push(ticket);
    pending++;
    raise(queue);
    return {
      promise,
      cancel() {
        const q = queueOf(record), index = q ? q.tickets.indexOf(ticket) : -1;
        if (index < 0) return;
        remove(q, index);
        ticket.reject(new RhiError('cancelled', 'the upload was cancelled', record.label));
      },
    };
  }

  // The most urgent target; among equals, the one whose oldest ticket is older.
  function next() {
    let best = null;
    for (let i = 0; i < queues.length; i++) {
      const q = queues[i];
      if (!best || q.priority > best.priority || (q.priority === best.priority && q.tickets[0].serial < best.tickets[0].serial)) best = q;
    }
    return best;
  }

  // The target that has waited longest among those out of patience.
  function starved() {
    let oldest = null;
    for (let i = 0; i < queues.length; i++) {
      const q = queues[i];
      if (pumps - q.served > PATIENCE && (!oldest || q.served < oldest.served)) oldest = q;
    }
    return oldest;
  }

  // Writes one slice of a buffer: as much as the budget leaves, in multiples of 4. -> bytes, or 0 if nothing fits.
  function sliceBuffer(t, left, first) {
    let n = Math.min(t.length - t.cursor, left - (left % 4));
    if (n <= 0) {
      if (!first) return 0;
      n = 4;
    }
    deps.writeBuffer(t.record, t.offset + t.cursor, t.bytes, t.cursor, n);
    t.cursor += n;
    return n;
  }

  // Writes one slice of a texture: rows of blocks of one layer, or for a format that takes whole levels only, a whole layer.
  function sliceTexture(t, left, first) {
    // The layer by a division that comes out whole: a fraction, though cut off at once, is a number on the heap until the
    // function is fully optimised.
    const r = t.region, row = t.rowBytes, from = t.cursor % t.rows, layer = (t.cursor - from) / t.rows;
    let n = Math.min(t.rows - from, (left / row) | 0);
    if (t.whole) {
      if (t.rows * row > left && !first) return 0;
      n = t.rows;
    } else if (n <= 0) {
      if (!first) return 0;
      n = 1;
    }
    region.mipLevel = r.mipLevel;
    region.x = r.x;
    region.y = r.y + from * t.block;
    region.z = r.z + layer;
    region.width = r.width;
    region.height = n * t.block;
    region.offset = r.offset + (layer * r.rowsPerImage + from) * r.bytesPerRow;
    region.bytesPerRow = r.bytesPerRow;
    region.rowsPerImage = n;
    region.needed = (n - 1) * r.bytesPerRow + row;
    region.aspect = r.aspect;
    deps.writeTexture(t.record, region, t.bytes);
    t.cursor += n;
    return n * row;
  }

  // One slice of a target's oldest ticket, within left bytes (the first of a pump is written whatever is left). -> bytes,
  // 0 if nothing fits, or -1 if the write failed and the ticket was refused.
  function step(queue, left, first) {
    const t = queue.tickets[0];
    let wrote;
    try { wrote = t.buffer ? sliceBuffer(t, left, first) : sliceTexture(t, left, first); }
    catch (error) {
      remove(queue, 0);
      deps.failed(error, t.record.label);
      t.reject(error);
      return -1;
    }
    if (!wrote) return 0;
    queue.served = pumps;
    if (t.cursor === (t.buffer ? t.length : t.rows * t.region.depth)) {
      remove(queue, 0);
      t.resolve();
    }
    return wrote;
  }

  return {
    // Bytes a pump may write.
    get budget() { return budget; },
    set budget(bytes) {
      if (!(bytes >= 4)) throw new RhiError('budget', `an upload budget of ${bytes} bytes`);
      budget = bytes;
    },
    get pending() { return pending; },

    // Both were checked by the caller of these (rhi.js). The bytes must not change until the promise resolves.
    addBuffer(record, offset, bytes, priority) {
      return add(record, { buffer: true, offset, bytes, length: bytes.length, cursor: 0 }, priority);
    },
    addTexture(record, box, bytes, priority) {
      const info = formatInfo(record.desc.format), rows = box.height / info.block;
      return add(record, { buffer: false, region: box, bytes, rows, rowBytes: (box.width / info.block) * info.bytes, block: info.block,
        whole: info.wholeLevels, cursor: 0 }, priority);
    },

    pump() {
      pumps++;
      let spent = 0, queue = starved();
      // The starved one gets one slice; what is left of the budget goes by urgency.
      if (queue) spent = Math.max(0, step(queue, budget, true));
      while (queues.length && spent < budget) {
        queue = next();
        const wrote = step(queue, budget - spent, !spent);
        if (!wrote) break;
        if (wrote > 0) spent += wrote;
      }
    },

    // The device was lost, and with it what had been written: every unfinished upload starts again from its first slice.
    rewind() {
      for (const queue of queues) for (const t of queue.tickets) t.cursor = 0;
    },

    // The target is going (or the rhi): what waits on it is refused.
    forget(record, code = 'destroyed') {
      const queue = queueOf(record);
      if (!queue) return;
      queues.splice(queues.indexOf(queue), 1);
      pending -= queue.tickets.length;
      for (const t of queue.tickets) t.reject(new RhiError(code, `the upload's target was ${code}`, record.label));
    },
  };
}
