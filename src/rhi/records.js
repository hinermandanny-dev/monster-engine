// Every GPU object is a record in one map, in creation order (plan.md section 4). Dependencies are made before what depends on
// them, so creation order is also an order in which everything can be made again. An id is never used twice.
//
// A record is kept while its caller owns it or something made from it still needs it (a pipeline needs its module to be
// made again). `owners` counts creations not yet destroyed (equal descriptors give one object), `holds` counts dependents.
export function createRecords(free) {
  const live = new Map();
  let nextId = 1;

  function drop(record) {
    if (record.owners || record.holds || !live.delete(record.id)) return;
    free(record);
    for (const dep of record.deps) { dep.holds--; drop(dep); }
  }

  return {
    // internal: the rhi's own, which no caller destroys. It is counted apart, so that a report of nothing means nothing leaked.
    add(kind, desc, { deps = [], bytes = 0, key = null, internal = false } = {}) {
      const record = { id: nextId++, kind, label: desc.label, desc, deps, bytes, key, internal, restore: desc.restore ?? null,
        native: null, owners: 1, holds: 0, wrapper: null };
      for (const dep of deps) dep.holds++;
      live.set(record.id, record);
      return record;
    },
    // The caller's destroy.
    release(record) { record.owners--; drop(record); },
    isLive: (record) => live.has(record.id),
    values: () => live.values(),
    // What exists now: the leak report and the memory report.
    report() {
      const byKind = {}, resources = [];
      let bytes = 0, count = 0, internal = 0;
      for (const r of live.values()) {
        if (r.internal) { internal++; continue; }
        count++;
        const kind = (byKind[r.kind] ??= { count: 0, bytes: 0 });
        kind.count++;
        kind.bytes += r.bytes;
        bytes += r.bytes;
        resources.push({ id: r.id, kind: r.kind, label: r.label, bytes: r.bytes, owners: r.owners, holds: r.holds });
      }
      return { count, bytes, byKind, resources, internal };
    },
    // Frees everything, dependents first.
    clear() {
      const all = [...live.values()].reverse();
      live.clear();
      for (const record of all) { record.owners = 0; record.holds = 0; free(record); }
    },
  };
}
