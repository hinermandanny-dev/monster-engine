// A canvas element like this one, in its place; null where there is no document to do that in. For a canvas whose context is
// spent: one that was given another kind of context, or one that did not come back from a loss.
export function swapCanvas(old) {
  if (!old?.cloneNode || !old.replaceWith) return null;
  const next = old.cloneNode(false);
  old.replaceWith(next);
  return next;
}
