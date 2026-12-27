// The registry's loaders for GPU buffers and textures (plan.md section 11): an asset is made, filled through the upload queue
// and ready once every byte is written; released or aborted, it is destroyed. A lost device takes the contents and nothing
// else: the value of an asset is the same object for as long as the asset lives, so that bind groups, views and draws made
// over it once go on working (section 12). Its `restore` asks for the bytes again and writes them, and the rhi is not ready,
// nor told restored, before it has.
//
//   'gpu-buffer'   { label, usage, data, indexFormat?, priority? }
//   'gpu-texture'  { label, size, format, writes, usage?, dimension?, textureBindingViewDimension?, mipLevelCount?, mipmaps?, priority? }
// data and writes may instead be functions of an AbortSignal that give them, or a promise of them. writes is a list of
// { data, bytesPerRow, rowsPerImage?, size, mipLevel?, origin? }; with mipmaps, level 0 is written and the rest are made.
// A function is called again after a loss and has to give the same bytes; what was given outright is kept. One that then
// fails leaves the asset `failed`, not ready and empty.
// A buffer whose bytes are no multiple of 4 long (an odd number of uint16 indices) is that much longer, filled with zeros.
import { BufferUsage, TextureUsage } from '../rhi/types.js';

const given = (value, signal) => (typeof value === 'function' ? value(signal) : value);

// A typed array, DataView or ArrayBuffer as bytes of a length a buffer can be written with.
function padded(data) {
  const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  if (bytes.length % 4 === 0) return bytes;
  const longer = new Uint8Array(bytes.length + 4 - (bytes.length % 4));
  longer.set(bytes);
  return longer;
}

export function registerGpuAssets(registry, rhi) {
  // Aborted when the asset goes, which ends a restore that is under way.
  const lives = new WeakMap();

  // content(signal) -> the bytes; create(bytes, restore) -> the object; write(object, bytes) -> upload tickets;
  // finish(object, signal): what follows the writing. -> the object, filled. Whatever goes wrong, what was made is destroyed.
  async function load({ signal, broke }, { content, create, write, finish }) {
    const first = await content(signal);
    signal.throwIfAborted();
    async function fill(object, bytes, until) {
      const tickets = [];
      const cancel = () => { for (const ticket of tickets) ticket.cancel(); };
      until.addEventListener('abort', cancel);
      try {
        write(object, bytes, tickets);
        await Promise.all(tickets.map((ticket) => ticket.promise));
        until.throwIfAborted();
        await finish?.(object, until);
      } finally { until.removeEventListener('abort', cancel); }
    }
    const life = new AbortController();
    async function restore(object) {
      try {
        const bytes = await content(life.signal);
        life.signal.throwIfAborted();
        await fill(object, bytes, life.signal);
      } catch (e) {
        // Released meanwhile: there is nothing left to restore.
        if (life.signal.aborted) return;
        // An object that is there and empty would pass for the asset.
        broke(e);
        throw e;
      }
    }
    const object = create(first, restore);
    lives.set(object, life);
    try {
      await fill(object, first, signal);
      return object;
    } catch (e) {
      dispose(object);
      throw e;
    }
  }

  function dispose(object) {
    lives.get(object).abort();
    object.destroy();
  }

  registry.loader('gpu-buffer', {
    load({ label, usage, data, indexFormat, priority }, run) {
      return load(run, {
        content: async (until) => padded(await given(data, until)),
        create: (bytes, restore) => rhi.createBuffer({ label, size: bytes.length, usage: usage | BufferUsage.COPY_DST, indexFormat, restore }),
        write: (buffer, bytes, tickets) => tickets.push(rhi.uploads.buffer(buffer, 0, bytes, { priority })),
      });
    },
    dispose,
  });

  registry.loader('gpu-texture', {
    load({ writes, usage = 0, priority, ...desc }, run) {
      // Levels are made by drawing into them.
      const needed = TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST | (desc.mipmaps ? TextureUsage.RENDER_ATTACHMENT : 0);
      return load(run, {
        content: async (until) => given(writes, until),
        create: (list, restore) => rhi.createTexture({ ...desc, usage: usage | needed, restore }),
        write: (texture, list, tickets) => {
          for (const w of list) {
            tickets.push(rhi.uploads.texture({ texture, mipLevel: w.mipLevel, origin: w.origin }, w.data,
              { bytesPerRow: w.bytesPerRow, rowsPerImage: w.rowsPerImage }, w.size, { priority }));
          }
        },
        finish: desc.mipmaps && (async (texture, until) => {
          // Its own pipeline, not every one there is: where others keep being asked for, it would wait with them.
          await rhi.mipmapsReady(texture);
          until.throwIfAborted();
          const encoder = rhi.createCommandEncoder(`mipmaps of ${desc.label}`);
          encoder.generateMipmaps(texture);
          rhi.queue.submit([encoder.finish()]);
        }),
      });
    },
    dispose,
  });
}
