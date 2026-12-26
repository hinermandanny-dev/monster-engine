// Asset handles (plan.md section 11): states, dependencies, reference counts and clean release. Pure: the loaders do the work.
//   loader(type, { deps(desc) -> [{type, key, desc}], load(desc, {deps, signal}) -> value | promise, dispose(value) })
//   queued -> loading -> ready | failed, then released     (rebuild() takes ready and loading back to queued)
// Loads start, finish and are disposed only inside update(), never from a stray microtask. An entry lives while somebody holds
// it (acquire, release) or depends on it. A dependency is let go only after its parent is gone: parents are disposed first,
// and an aborted load keeps its dependencies until it has settled, because it may still be reading them.

const SLOT_BITS = 16;
export const MAX_SLOTS = 1 << SLOT_BITS;          // handle = generation << 16 | slot, below 2^30
export const MAX_GENERATION = (1 << 14) - 1;      // a slot that used them all is never used again, so 0 is no handle

const describe = (e) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

export function createRegistry({ report: tell = () => {} } = {}) {
  const loaders = new Map(), byName = new Map();
  const slots = [], generations = [], free = [];
  const waiting = new Set();     // queued, in the order asked
  const unused = new Set();      // ready and referenced by nobody: disposed at the next update
  const abandoned = new Set();   // released while loading, not settled yet
  let arrived = [], applying = [], requests = 0;   // the two arrays change places

  const inOrderAsked = (a, b) => a.e.order - b.e.order;

  const label = (e) => `${e.type}:${e.key}`;
  const refs = (e) => e.held + e.used;

  function create(type, key, desc) {
    const loader = loaders.get(type);
    if (!loader) throw new Error(`there is no loader for "${type}"`);
    let slot = free.pop();
    if (slot === undefined) {
      if (slots.length === MAX_SLOTS) throw new Error(`more than ${MAX_SLOTS} assets at once`);
      slot = slots.push(null) - 1;
      generations.push(1);
    }
    const e = {
      type, key, desc, loader, slot, handle: generations[slot] * MAX_SLOTS + slot, order: requests++,
      state: 'queued', held: 0, used: 0, deps: [], value: undefined, error: '', abort: null, waiters: [], gone: false, loads: 0,
    };
    slots[slot] = e;
    byName.get(type).set(key, e);
    waiting.add(e);
    return e;
  }

  // The way from one entry down to another over dependency edges, or null.
  function path(from, to, seen = new Set()) {
    if (from === to) return [from];
    if (seen.has(from)) return null;
    seen.add(from);
    for (const d of from.deps) {
      const rest = path(d, to, seen);
      if (rest) return [from, ...rest];
    }
    return null;
  }

  function fail(e, message) {
    if (e.state === 'failed') return;
    e.state = 'failed';
    e.error = message;
    waiting.delete(e);
    tell('warn', 'asset-failed', `${label(e)}: ${message}`);
    for (const w of e.waiters.splice(0)) w.no(new Error(`${label(e)}: ${message}`));
  }

  // Takes a reference on each dependency. An edge that would close a circle is not taken, so circles never hold themselves.
  function expand(e) {
    let wanted;
    try { wanted = [...(e.loader.deps?.(e.desc) ?? [])]; }
    catch (x) { fail(e, `its dependencies could not be listed: ${describe(x)}`); return; }
    for (const { type, key, desc } of wanted) {
      let child = byName.get(type)?.get(key);
      const fresh = !child;
      if (fresh) {
        if (!loaders.has(type)) { fail(e, `there is no loader for its dependency ${type}:${key}`); continue; }
        child = create(type, key, desc);
      }
      const circle = path(child, e);
      if (circle) {
        const message = `dependency cycle ${[e, ...circle].map(label).join(' -> ')}`;
        for (const member of circle) fail(member, message);
        continue;
      }
      e.deps.push(child);
      child.used += 1;
      unused.delete(child);
      if (fresh) expand(child);
    }
  }

  function letGo(deps) {
    for (const d of deps) {
      d.used -= 1;
      if (!refs(d)) forsake(d);
    }
  }

  // The handle goes stale and the name is free again.
  function remove(e) {
    e.gone = true;
    byName.get(e.type).delete(e.key);
    waiting.delete(e);
    slots[e.slot] = null;
    if (generations[e.slot] < MAX_GENERATION) {
      generations[e.slot] += 1;
      free.push(e.slot);
    }
    for (const w of e.waiters.splice(0)) w.no(new Error(`${label(e)} was released before it was ready`));
  }

  // Nobody refers to it any more.
  function forsake(e) {
    if (e.state === 'ready') { unused.add(e); return; }
    remove(e);
    if (e.state === 'loading') {
      abandoned.add(e);
      e.abort.abort();
    } else letGo(e.deps.splice(0));
  }

  function disposeValue(e, value) {
    try { e.loader.dispose?.(value); }
    catch (x) { tell('error', 'asset-dispose', `${label(e)}: ${describe(x)}`); }
  }

  function start(e) {
    waiting.delete(e);
    e.state = 'loading';
    e.abort = new AbortController();
    const turn = ++e.loads;
    const done = (ok, value) => arrived.push({ e, ok, value, turn });
    let result;
    try { result = e.loader.load(e.desc, { deps: e.deps.map((d) => d.value), signal: e.abort.signal }); }
    catch (x) { done(false, x); return; }
    if (typeof result?.then === 'function') result.then((v) => done(true, v), (x) => done(false, x));
    else done(true, result);
  }

  // What nobody refers to is disposed. A set is walked in the order added, and a dependency is added only while its parent
  // is disposed, so parents go first.
  function sweep() {
    for (const e of unused) {
      unused.delete(e);
      remove(e);
      disposeValue(e, e.value);
      e.value = undefined;
      letGo(e.deps.splice(0));
    }
  }

  // Every asset here, each one before what it depends on.
  function parentsFirst() {
    const order = [], seen = new Set();
    const visit = (e) => {
      if (seen.has(e)) return;
      seen.add(e);
      e.deps.forEach(visit);
      order.push(e);
    };
    for (const e of slots) if (e) visit(e);
    return order.reverse();
  }

  function startWaiting() {
    for (const e of waiting) {
      const broken = e.deps.find((d) => d.state === 'failed');
      if (broken) fail(e, `dependency ${label(broken)} failed: ${broken.error}`);
      else if (e.deps.every((d) => d.state === 'ready')) start(e);
    }
  }

  function apply({ e, ok, value, turn }) {
    if (turn !== e.loads) {
      // From a load that rebuild() gave up.
      if (ok) disposeValue(e, value);
    } else if (e.gone) {
      // Nobody wants it: a value that still came is disposed, and only now may the dependencies go.
      abandoned.delete(e);
      if (ok) disposeValue(e, value);
      letGo(e.deps.splice(0));
    } else if (ok) {
      e.state = 'ready';
      e.value = value;
      for (const w of e.waiters.splice(0)) w.yes(value);
    } else fail(e, describe(value));
  }

  function retryEntry(e) {
    e.state = 'queued';
    e.error = '';
    e.order = requests++;
    waiting.add(e);
    const old = e.deps.splice(0);
    expand(e);          // first take the new references, then give up the old ones: what both name stays loaded
    letGo(old);
    for (const d of e.deps) if (d.state === 'failed') retryEntry(d);
  }

  function find(h) {
    const e = slots[h % MAX_SLOTS];
    return e && e.handle === h && refs(e) ? e : null;
  }
  function need(h) {
    const e = find(h);
    if (!e) throw new Error(`asset handle ${h} is stale or was never given`);
    return e;
  }

  return {
    loader(type, loader) {
      if (loaders.has(type)) throw new Error(`there is a loader for "${type}" already`);
      if (typeof loader?.load !== 'function') throw new Error(`the loader for "${type}" has no load`);
      loaders.set(type, loader);
      byName.set(type, new Map());
    },
    // The same type and key give the same handle with one more reference; the first description is the one used.
    acquire(type, key, desc) {
      let e = byName.get(type)?.get(key);
      const fresh = !e;
      if (fresh) e = create(type, key, desc);
      e.held += 1;
      unused.delete(e);
      if (fresh) expand(e);
      return e.handle;
    },
    release(h) {
      const e = need(h);
      if (!e.held) throw new Error(`${label(e)} is released more often than it was acquired`);
      e.held -= 1;
      if (!refs(e)) forsake(e);
    },
    state: (h) => find(h)?.state ?? 'released',
    // The value, or undefined while there is none.
    get: (h) => need(h).value,
    error: (h) => need(h).error,
    // A failed asset starts again, and so does whatever it depends on that failed.
    retry(h) {
      const e = need(h);
      if (e.state !== 'failed') return false;
      retryEntry(e);
      return true;
    },
    whenReady(h) {
      const e = need(h);
      if (e.state === 'ready') return Promise.resolve(e.value);
      if (e.state === 'failed') return Promise.reject(new Error(`${label(e)}: ${e.error}`));
      return new Promise((yes, no) => e.waiters.push({ yes, no }));
    },
    // Once a frame: apply what has arrived, in the order it was asked for; start what can start; dispose what nobody uses.
    // A slow load holds back nothing.
    // With nothing to do it allocates nothing.
    update() {
      if (arrived.length) {
        const now = arrived;
        arrived = applying;
        applying = now;
        now.sort(inOrderAsked);
        for (let i = 0; i < now.length; i++) apply(now[i]);
        now.length = 0;
      }
      // Guarded: going over an empty set makes an iterator where V8 does not see that it may leave it out.
      if (waiting.size) startWaiting();
      if (unused.size) sweep();
    },
    // Every value is worthless, as after a lost GPU device: dispose them, parents first, and load them all again. Handles,
    // holders and whoever waits stay. Loads under way are aborted and their results disposed. Failed assets stay failed.
    rebuild() {
      sweep();
      for (const e of parentsFirst()) {
        if (e.gone || (e.state !== 'ready' && e.state !== 'loading')) continue;
        if (e.state === 'ready') disposeValue(e, e.value);
        else {
          e.abort.abort();
          e.loads += 1;          // whatever it still brings is out of date
        }
        e.value = undefined;
        e.state = 'queued';
        waiting.add(e);
      }
    },
    // The leak report: whatever is still here, and why.
    report: () => ({
      assets: slots.filter(Boolean).map((e) => ({
        name: label(e), state: e.state, held: e.held, used: e.used, deps: e.deps.map(label), error: e.error,
      })),
      abandoned: [...abandoned].map(label),
    }),
  };
}
