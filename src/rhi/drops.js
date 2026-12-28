// A draw or a dispatch that cannot be made is not made, on either backend, and never silently: each is counted, and what was
// wrong is logged once under the pipeline's label (plan.md section 17).
export function createDrops(diag, stats) {
  const said = new Set();
  return function drop(label, what, kind = 'draw') {
    if (kind === 'draw') stats.droppedDraws++;
    else stats.droppedDispatches++;
    const key = `${kind}\n${label}\n${what}`;
    if (said.has(key)) return;
    said.add(key);
    diag.error('dropped', `${kind} dropped: ${what}`, label);
  };
}
