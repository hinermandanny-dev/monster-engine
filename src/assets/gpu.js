// The registry's loaders for GPU buffers and textures (plan.md section 11): an asset is made, filled through the upload queue
// and ready once every byte is written; released or aborted, it is destroyed. A lost device makes every one worthless, so the
// registry loads them all again (section 12): handles, holders and whoever waits stay.
//
//   'gpu-buffer'   { label, usage, data, indexFormat?, priority? }
//   'gpu-texture'  { label, size, format, writes, usage?, dimension?, textureBindingViewDimension?, mipLevelCount?, mipmaps?, priority? }
// data and writes may instead be functions of an AbortSignal that give them, or a promise of them. writes is a list of
// { data, bytesPerRow, rowsPerImage?, size, mipLevel?, origin? }; with mipmaps, level 0 is written and the rest are made.
import { BufferUsage, TextureUsage } from '../rhi/types.js';

const given = (value, signal) => (typeof value === 'function' ? value(signal) : value);

export function registerGpuAssets(registry, rhi) {
  // Waits for the tickets; an abort takes them out of the queue. Whatever goes wrong, what was made is destroyed.
  async function filled(object, signal, write) {
    const tickets = [];
    const cancel = () => { for (const ticket of tickets) ticket.cancel(); };
    signal.addEventListener('abort', cancel);
    try {
      write(tickets);
      await Promise.all(tickets.map((ticket) => ticket.promise));
      signal.throwIfAborted();
      return object;
    } catch (e) {
      object.destroy();
      throw e;
    } finally { signal.removeEventListener('abort', cancel); }
  }

  const dispose = (object) => object.destroy();

  registry.loader('gpu-buffer', {
    async load({ label, usage, data, indexFormat, priority }, { signal }) {
      const bytes = await given(data, signal);
      signal.throwIfAborted();
      const buffer = rhi.createBuffer({ label, size: bytes.byteLength, usage: usage | BufferUsage.COPY_DST, indexFormat });
      return filled(buffer, signal, (tickets) => tickets.push(rhi.uploads.buffer(buffer, 0, bytes, { priority })));
    },
    dispose,
  });

  registry.loader('gpu-texture', {
    async load({ writes, usage = 0, priority, ...desc }, { signal }) {
      const list = await given(writes, signal);
      signal.throwIfAborted();
      const texture = rhi.createTexture({ ...desc, usage: usage | TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST });
      await filled(texture, signal, (tickets) => {
        for (const w of list) {
          tickets.push(rhi.uploads.texture({ texture, mipLevel: w.mipLevel, origin: w.origin }, w.data,
            { bytesPerRow: w.bytesPerRow, rowsPerImage: w.rowsPerImage }, w.size, { priority }));
        }
      });
      if (desc.mipmaps) {
        try {
          await rhi.pipelinesReady();
          signal.throwIfAborted();
          const encoder = rhi.createCommandEncoder(`mipmaps of ${desc.label}`);
          encoder.generateMipmaps(texture);
          rhi.queue.submit([encoder.finish()]);
        } catch (e) {
          texture.destroy();
          throw e;
        }
      }
      return texture;
    },
    dispose,
  });

  // -> takes the listener away again.
  return rhi.onLost(() => registry.rebuild());
}
