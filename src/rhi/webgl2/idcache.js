// Objects GL wants made for a combination of others (vertex arrays of buffers, framebuffers of textures): found through
// nested maps keyed by numbers, so that finding one allocates nothing, and dropped when anything they were made of goes.
export function createIdCache(free) {
  const root = new Map(), uses = new Map();
  let size = 0;

  function unlink(leaf) {
    const path = [root];
    for (let i = 0; i < leaf.keys.length - 1; i++) path.push(path[i].get(leaf.keys[i]));
    // Emptied maps go too, or every object ever made would leave one behind.
    for (let i = leaf.keys.length - 1; i >= 0; i--) {
      path[i].delete(leaf.keys[i]);
      if (path[i].size) break;
    }
  }

  function visit(node, leaves) {
    for (const next of node.values()) {
      if (next instanceof Map) visit(next, leaves);
      else leaves.push(next);
    }
    return leaves;
  }

  return {
    // Everything goes, also what was made of nothing and so has no id to be dropped by.
    clear() {
      for (const leaf of visit(root, [])) free(leaf.value);
      root.clear();
      uses.clear();
      size = 0;
    },
    get size() { return size; },
    // How many first keys lead anywhere: none once everything is dropped.
    get roots() { return root.size; },
    // keys[0..count) -> what was added under them, or undefined. Keys that share a first number are equally long.
    get(keys, count) {
      let node = root;
      for (let i = 0; i < count && node !== undefined; i++) node = node.get(keys[i]);
      return node?.value;
    },
    // ids: what the value was made of.
    add(keys, count, value, ids) {
      const leaf = { value, keys: keys.slice(0, count), ids };
      let node = root;
      for (let i = 0; i < count - 1; i++) {
        let next = node.get(keys[i]);
        if (!next) node.set(keys[i], next = new Map());
        node = next;
      }
      node.set(keys[count - 1], leaf);
      for (const id of ids) {
        if (!uses.has(id)) uses.set(id, new Set());
        uses.get(id).add(leaf);
      }
      size++;
      return value;
    },
    drop(id) {
      for (const leaf of uses.get(id) ?? []) {
        unlink(leaf);
        for (const other of leaf.ids) {
          if (other === id) continue;
          const set = uses.get(other);
          set?.delete(leaf);
          if (set && !set.size) uses.delete(other);
        }
        free(leaf.value);
        size--;
      }
      uses.delete(id);
    },
  };
}
