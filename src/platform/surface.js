// How many device pixels the canvas covers (plan.md section 11). A change is only noted here; whoever draws takes it at the
// start of a frame and draws in the same task, so that no frame is shown empty.

// max: the largest side there can be a picture of; a larger canvas keeps its shape.
export function createSurfaceSize({ max, win = window } = {}) {
  let element = null, observer = null;
  const size = { width: 0, height: 0 };
  let changed = false, hidden = false;

  function note(width, height) {
    hidden = !(width >= 1 && height >= 1);
    if (hidden) return;
    const scale = Math.min(1, max / width, max / height);
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    if (w === size.width && h === size.height) return;
    size.width = w;
    size.height = h;
    changed = true;
  }
  const css = (width, height) => note(width * win.devicePixelRatio, height * win.devicePixelRatio);

  function seen(entries) {
    const entry = entries[entries.length - 1], device = entry.devicePixelContentBoxSize?.[0];
    if (device) note(device.inlineSize, device.blockSize);
    else css(entry.contentRect.width, entry.contentRect.height);
  }

  return {
    // The canvas to watch: the same one again does nothing. Its size is taken at once, the observer refines it.
    watch(canvas) {
      if (canvas === element) return;
      element = canvas;
      observer?.disconnect();
      observer = new win.ResizeObserver(seen);
      // Not every browser can say device pixels, and one that cannot refuses the question.
      try { observer.observe(canvas, { box: 'device-pixel-content-box' }); }
      catch { observer.observe(canvas); }
      const box = canvas.getBoundingClientRect();
      css(box.width, box.height);
      // Whatever its size, a canvas not looked at before is to be given it.
      changed = !hidden;
    },
    // The new size, once; null where nothing changed. The object is kept and refilled.
    take() {
      if (!changed) return null;
      changed = false;
      return size;
    },
    // No pixels to draw into: a minimised window.
    get hidden() { return hidden; },
    dispose() {
      observer?.disconnect();
      observer = element = null;
    },
  };
}
