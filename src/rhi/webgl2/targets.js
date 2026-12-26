// Framebuffers, one per set of attachments (plan.md section 7.5).
import { createIdCache } from './idcache.js';

// The id the surface's texture goes by: no record has it.
export const SURFACE_ID = -1;
// Colour 0 to 3 and depth.
const SLOTS = 5;

// surface(): the native texture behind the surface.
export function createTargets(gl, state, surface) {
  const cache = createIdCache((framebuffer) => { state.forget(framebuffer); gl.deleteFramebuffer(framebuffer); });
  const views = new Array(SLOTS).fill(null), keys = new Array(SLOTS).fill(0);

  const idOf = (view) => (view.surface ? SURFACE_ID : view.texture.record.id);
  // A 3d view is drawn into one slice, any other into its one layer.
  const layerOf = (view, slice) => (view.dimension === '3d' ? slice : view.baseArrayLayer);
  const keyOf = (view, slice) => (view.surface ? SURFACE_ID : view.texture.record.id * 4096 + view.baseMipLevel * 256 + layerOf(view, slice));

  // One layer of one level of a native texture, on an attachment point of the framebuffer bound as `binding`.
  function attach(binding, point, native, level, layer) {
    if (native.renderbuffer) gl.framebufferRenderbuffer(binding, point, gl.RENDERBUFFER, native.renderbuffer);
    else if (native.target === gl.TEXTURE_2D_ARRAY || native.target === gl.TEXTURE_3D) gl.framebufferTextureLayer(binding, point, native.texture, level, layer);
    else {
      const face = native.target === gl.TEXTURE_CUBE_MAP ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + layer : gl.TEXTURE_2D;
      gl.framebufferTexture2D(binding, point, face, native.texture, level);
    }
  }

  return {
    attach,
    nativeOf: (view) => (view.surface ? surface() : view.texture.record.native),
    // colors: views, the first `count` of them. depth: a view or null. slices: the depthSlice of each colour view.
    // -> the framebuffer, left bound for drawing.
    get(colors, count, depth, depthPoint, slices) {
      for (let i = 0; i < SLOTS - 1; i++) {
        views[i] = i < count ? colors[i] : null;
        keys[i] = views[i] ? keyOf(views[i], slices[i]) : 0;
      }
      views[SLOTS - 1] = depth;
      keys[SLOTS - 1] = depth ? keyOf(depth, 0) : 0;
      // Asked first: a resized surface drops the framebuffers of the old one here.
      if (count && colors[0].surface) surface();
      const found = cache.get(keys, SLOTS);
      if (found) {
        state.drawFramebuffer(found);
        return found;
      }
      const framebuffer = gl.createFramebuffer();
      state.drawFramebuffer(framebuffer);
      const ids = [];
      for (let i = 0; i < SLOTS; i++) {
        const view = views[i];
        if (!view) continue;
        const native = this.nativeOf(view);
        const point = i === SLOTS - 1 ? depthPoint : gl.COLOR_ATTACHMENT0 + i;
        if (native) attach(gl.DRAW_FRAMEBUFFER, point, native, view.baseMipLevel, layerOf(view, slices[i]));
        ids.push(idOf(view));
      }
      const buffers = [];
      for (let i = 0; i < count; i++) buffers.push(gl.COLOR_ATTACHMENT0 + i);
      gl.drawBuffers(count ? buffers : [gl.NONE]);
      return cache.add(keys, SLOTS, framebuffer, ids);
    },
    drop: (id) => cache.drop(id),
    get size() { return cache.size; },
  };
}
