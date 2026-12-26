// The four copies on WebGL2 (plan.md section 9), run by replay in the order they were recorded. Buffers are copied by GL; a
// texture is filled from a buffer as its pixel unpack buffer, emptied into one through readPixels, and copied into another
// texture by blitting between two framebuffers kept for this.
import { formatInfo } from '../formats.js';

export function createCopies(gl, glc, state, targets, textures) {
  let read = null, draw = null;

  function buffer(source, sourceOffset, destination, destinationOffset, size) {
    if (!source.native || !destination.native) return;
    state.buffer(gl.COPY_READ_BUFFER, source.native);
    state.buffer(gl.COPY_WRITE_BUFFER, destination.native);
    gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, sourceOffset, destinationOffset, size);
    state.buffer(gl.COPY_READ_BUFFER, null);
    state.buffer(gl.COPY_WRITE_BUFFER, null);
  }

  function bufferToTexture(from, to) {
    const native = to.record.native;
    if (!from.record.native || !native) return;
    state.buffer(gl.PIXEL_UNPACK_BUFFER, from.record.native);
    textures.writeFromBuffer(to.record.desc, native, to, from);
    state.buffer(gl.PIXEL_UNPACK_BUFFER, null);
  }

  // Puts one layer of one level on a kept framebuffer, or takes it off again (native null).
  function hold(binding, point, native, level, layer) {
    if (native) targets.attach(binding, point, native, level, layer);
    else gl.framebufferTexture2D(binding, point, gl.TEXTURE_2D, null, 0);
  }

  // The formats that come here are copycheck.js's COPY_OUT: readPixels gives each in its own bytes.
  function textureToBuffer(from, to) {
    const native = from.record.native;
    if (!native?.texture || !to.record.native) return;
    const info = formatInfo(from.record.desc.format);
    const format = info.sample === 'uint' ? gl.RGBA_INTEGER : gl.RGBA;
    // An sRGB texture's bytes are bytes; rgba32uint is read as it is.
    const type = glc(info.gl[2]);
    read ??= gl.createFramebuffer();
    state.readFramebuffer(read);
    state.buffer(gl.PIXEL_PACK_BUFFER, to.record.native);
    gl.pixelStorei(gl.PACK_ROW_LENGTH, to.bytesPerRow / info.bytes);
    for (let k = 0; k < from.depth; k++) {
      hold(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, native, from.mipLevel, from.z + k);
      gl.readPixels(from.x, from.y, from.width, from.height, format, type, to.offset + k * to.bytesPerRow * to.rowsPerImage);
    }
    gl.pixelStorei(gl.PACK_ROW_LENGTH, 0);   // readback.js reads tight rows
    hold(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null);
    state.buffer(gl.PIXEL_PACK_BUFFER, null);
  }

  function textureToTexture(from, to) {
    const source = from.record.native, destination = to.record.native;
    if (!source?.texture || !destination?.texture) return;
    const info = formatInfo(from.record.desc.format);
    const point = !info.depth ? gl.COLOR_ATTACHMENT0 : info.stencil ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT;
    const mask = !info.depth ? gl.COLOR_BUFFER_BIT : info.stencil ? gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT : gl.DEPTH_BUFFER_BIT;
    read ??= gl.createFramebuffer();
    draw ??= gl.createFramebuffer();
    state.readFramebuffer(read);
    state.drawFramebuffer(draw);
    // A blit obeys the scissor, which is off outside a pass (replay.js ends every pass so).
    for (let k = 0; k < from.depth; k++) {
      hold(gl.READ_FRAMEBUFFER, point, source, from.mipLevel, from.z + k);
      hold(gl.DRAW_FRAMEBUFFER, point, destination, to.mipLevel, to.z + k);
      gl.blitFramebuffer(from.x, from.y, from.x + from.width, from.y + from.height, to.x, to.y, to.x + from.width, to.y + from.height, mask, gl.NEAREST);
    }
    hold(gl.READ_FRAMEBUFFER, point, null);
    hold(gl.DRAW_FRAMEBUFFER, point, null);
  }

  return {
    buffer, bufferToTexture, textureToBuffer, textureToTexture,
    dispose() {
      for (const f of [read, draw]) {
        if (!f) continue;
        state.forget(f);
        gl.deleteFramebuffer(f);
      }
      read = draw = null;
    },
  };
}
