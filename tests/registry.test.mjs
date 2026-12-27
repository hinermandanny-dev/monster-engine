import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry, MAX_GENERATION, MAX_SLOTS } from '../src/assets/registry.js';

const tick = () => new Promise((yes) => setImmediate(yes));

// Loaders whose loads end when the test says so. A load is handed its description, not its key, so the key is the description.
function rig() {
  const told = [], events = [], pending = new Map(), signals = new Map(), given = new Map(), broke = new Map();
  const registry = createRegistry({ report: (level, code, message) => told.push([level, code, message]) });
  const graph = {};
  const node = (key) => ({ type: 'a', key, desc: key });
  registry.loader('a', {
    deps: (key) => (graph[key] ?? []).map(node),
    load(key, { deps, signal, broke: spoil }) {
      broke.set(key, spoil);
      events.push(`load ${key}`);
      signals.set(key, signal);
      given.set(key, deps);
      return new Promise((yes, no) => pending.set(key, { yes: (v = `${key}!`) => yes(v), no }));
    },
    dispose: (value) => events.push(`dispose ${value}`),
  });
  const acquire = (key) => registry.acquire('a', key, key);
  // Ends the named loads and lets one update see them; a second one starts what they unblocked.
  async function finish(...keys) {
    for (const k of keys) pending.get(k).yes();
    await tick();
    registry.update();
    registry.update();
  }
  const took = (verb) => events.filter((e) => e.startsWith(verb)).map((e) => e.slice(verb.length + 1));
  const empty = () => assert.deepEqual(registry.report(), { assets: [], abandoned: [] });
  return { registry, graph, told, events, pending, signals, given, broke, acquire, finish, took, empty };
}

test('an asset loads after its dependencies and is handed their values in declared order', async () => {
  const r = rig();
  r.graph.model = ['skin', 'bones'];
  r.graph.skin = ['pixels'];
  const h = r.acquire('model');
  assert.equal(r.registry.state(h), 'queued');
  assert.deepEqual(r.events, [], 'nothing runs before update');
  r.registry.update();
  assert.deepEqual(r.took('load'), ['pixels', 'bones']);
  await r.finish('bones');
  assert.deepEqual(r.took('load'), ['pixels', 'bones']);
  await r.finish('pixels');
  assert.deepEqual(r.took('load'), ['pixels', 'bones', 'skin']);
  await r.finish('skin');
  assert.equal(r.registry.state(h), 'loading');
  assert.equal(r.registry.get(h), undefined);
  assert.deepEqual(r.given.get('model'), ['skin!', 'bones!']);
  await r.finish('model');
  assert.equal(r.registry.state(h), 'ready');
  assert.equal(r.registry.get(h), 'model!');
});

test('the same type and key share one handle and one load until every holder has let go', async () => {
  const r = rig();
  const first = r.acquire('x'), second = r.acquire('x');
  assert.equal(first, second);
  r.registry.update();
  await r.finish('x');
  assert.deepEqual(r.took('load'), ['x']);
  r.registry.release(first);
  r.registry.update();
  assert.equal(r.registry.get(second), 'x!');
  r.registry.release(second);
  r.registry.update();
  assert.deepEqual(r.took('dispose'), ['x!']);
  r.empty();
});

test('completions apply only at update, in the order asked for, and a slow one holds back nothing', async () => {
  const r = rig(), order = [];
  const handles = ['slow', 'b', 'c'].map((k) => r.acquire(k));
  for (const [i, h] of handles.entries()) r.registry.whenReady(h).then(() => order.push(i));
  r.registry.update();
  r.pending.get('c').yes();
  r.pending.get('b').yes();
  await tick();
  assert.deepEqual(handles.map((h) => r.registry.state(h)), ['loading', 'loading', 'loading']);
  r.registry.update();
  await tick();
  assert.deepEqual(order, [1, 2]);
  assert.equal(r.registry.state(handles[0]), 'loading');
});

test('a failed dependency fails every parent with the chain named and leaves others alone', async () => {
  const r = rig();
  r.graph.model = ['skin'];
  r.graph.skin = ['pixels'];
  const model = r.acquire('model'), other = r.acquire('other');
  const waited = assert.rejects(r.registry.whenReady(model), /a:model: dependency a:skin failed: dependency a:pixels failed: Error: torn/);
  r.registry.update();
  r.pending.get('pixels').no(new Error('torn'));
  await r.finish('other');
  r.registry.update();
  await waited;
  assert.equal(r.registry.state(model), 'failed');
  assert.equal(r.registry.error(model), 'dependency a:skin failed: dependency a:pixels failed: Error: torn');
  assert.equal(r.registry.state(other), 'ready');
  assert.deepEqual(r.took('load'), ['pixels', 'other'], 'a parent of a failure is never loaded');
  assert.ok(r.told.some(([level, code, m]) => level === 'warn' && code === 'asset-failed' && m === 'a:pixels: Error: torn'));
  await assert.rejects(r.registry.whenReady(model), /torn/);
  r.registry.release(model);
  r.registry.release(other);
  r.registry.update();
  r.empty();
});

test('retry starts a failed asset and its failed dependencies again and keeps what was loaded', async () => {
  const r = rig();
  r.graph.model = ['mid', 'good'];
  r.graph.mid = ['bad'];
  const h = r.acquire('model');
  r.registry.update();
  r.pending.get('bad').no(new Error('once'));
  await r.finish('good');
  r.registry.update();
  assert.equal(r.registry.state(h), 'failed');
  assert.equal(r.registry.retry(h), true);
  assert.equal(r.registry.state(h), 'queued');
  assert.equal(r.registry.retry(h), false, 'only a failed asset is retried');
  r.registry.update();
  await r.finish('bad');
  await r.finish('mid');
  await r.finish('model');
  assert.equal(r.registry.state(h), 'ready');
  assert.deepEqual(r.took('load'), ['bad', 'good', 'bad', 'mid', 'model']);
  assert.deepEqual(r.took('dispose'), []);
});

test('a dependency cycle fails at once with its path and holds no reference to itself', () => {
  const r = rig();
  r.graph.top = ['a'];
  r.graph.a = ['b'];
  r.graph.b = ['c'];
  r.graph.c = ['a'];
  r.graph.self = ['self'];
  const top = r.acquire('top'), self = r.acquire('self'), b = r.acquire('b');
  assert.equal(r.registry.error(b), 'dependency cycle a:c -> a:a -> a:b -> a:c');
  assert.equal(r.registry.error(self), 'dependency cycle a:self -> a:self');
  r.registry.update();
  assert.match(r.registry.error(top), /dependency a:a failed: dependency cycle a:c -> a:a/);
  // The member whose edge was refused is retried while the others still point to it.
  for (const h of [top, b]) r.registry.retry(h);
  r.registry.update();
  assert.equal(r.registry.state(b), 'failed');
  assert.match(r.registry.error(b), /^dependency cycle a:\w -> .* -> a:\w$/);
  for (const h of [top, self, b]) r.registry.release(h);
  r.registry.update();
  r.empty();
  assert.deepEqual(r.took('load'), []);
});

test('release while loading aborts the load, disposes the late value and only then lets the dependencies go', async () => {
  const r = rig();
  r.graph.model = ['skin'];
  const h = r.acquire('model');
  const waited = assert.rejects(r.registry.whenReady(h), /a:model was released before it was ready/);
  r.registry.update();
  await r.finish('skin');
  r.registry.release(h);
  await waited;
  assert.equal(r.signals.get('model').aborted, true);
  assert.equal(r.registry.state(h), 'released');
  r.registry.update();
  assert.deepEqual(r.took('dispose'), [], 'the aborted load may still be reading its dependency');
  assert.deepEqual(r.registry.report().abandoned, ['a:model']);
  // The name is free at once: a new request is a new load.
  const again = r.acquire('model');
  assert.notEqual(again, h);
  const old = r.pending.get('model');
  r.registry.update();
  old.yes('late');
  await tick();
  r.registry.update();
  assert.deepEqual(r.took('dispose'), ['late']);
  assert.equal(r.registry.state(again), 'loading');
  await r.finish('model');
  r.registry.release(again);
  r.registry.update();
  assert.deepEqual(r.took('dispose'), ['late', 'model!', 'skin!']);
  r.empty();
});

test('an abandoned load that fails still lets its dependencies go', async () => {
  const r = rig();
  r.graph.model = ['skin'];
  const h = r.acquire('model');
  r.registry.update();
  await r.finish('skin');
  r.registry.release(h);
  r.pending.get('model').no(new Error('aborted'));
  await tick();
  r.registry.update();
  assert.deepEqual(r.took('dispose'), ['skin!']);
  r.empty();
});

test('release before loading drops the whole chain without loading it', () => {
  const r = rig();
  r.graph.model = ['skin'];
  r.registry.release(r.acquire('model'));
  r.registry.update();
  assert.deepEqual(r.events, []);
  r.empty();
});

test('disposal waits for update, takes parents before children and keeps a shared child', async () => {
  const r = rig();
  r.graph.one = ['mid'];
  r.graph.mid = ['shared'];
  r.graph.two = ['shared'];
  const shared = r.acquire('shared'), one = r.acquire('one'), two = r.acquire('two');
  r.registry.update();
  await r.finish('shared');
  await r.finish('mid', 'two');
  await r.finish('one');
  r.registry.release(shared);
  r.registry.release(one);
  assert.deepEqual(r.took('dispose'), []);
  r.registry.update();
  assert.deepEqual(r.took('dispose'), ['one!', 'mid!']);
  r.registry.release(two);
  r.registry.update();
  assert.deepEqual(r.took('dispose'), ['one!', 'mid!', 'two!', 'shared!']);
  r.empty();
});

test('an asset asked for again before update keeps its value', async () => {
  const r = rig();
  r.graph.model = ['skin'];
  const h = r.acquire('model');
  r.registry.update();
  await r.finish('skin');
  await r.finish('model');
  r.registry.release(h);
  assert.equal(r.acquire('model'), h);
  r.registry.update();
  assert.equal(r.registry.get(h), 'model!');
  assert.deepEqual(r.took('dispose'), []);
  // A dependency waiting for disposal is taken back by a new parent.
  r.registry.release(h);
  r.registry.update();
  const skin = r.acquire('skin');
  r.registry.update();
  await r.finish('skin');
  r.registry.release(skin);
  r.acquire('model');
  r.registry.update();
  assert.deepEqual(r.took('dispose'), ['model!', 'skin!']);
  assert.deepEqual(r.took('load'), ['skin', 'model', 'skin', 'model']);
});

test('double release, release of a dependency nobody acquired and stale handles are faults', async () => {
  const r = rig();
  r.graph.model = ['skin'];
  const model = r.acquire('model');
  r.registry.update();
  await r.finish('skin');
  const skin = r.acquire('skin');
  r.registry.release(skin);
  assert.throws(() => r.registry.release(skin), /a:skin is released more often than it was acquired/);
  assert.equal(r.registry.get(skin), 'skin!', 'the parent still keeps it');
  await r.finish('model');
  r.registry.release(model);
  assert.throws(() => r.registry.release(model), /stale/);
  assert.throws(() => r.registry.get(model), /stale/);
  r.registry.update();
  // Both freed slots get a new owner, so the old handle now points at a live asset.
  const next = [r.acquire('other'), r.acquire('another')];
  assert.ok(next.some((h) => h % MAX_SLOTS === model % MAX_SLOTS), 'the slot was not reused');
  assert.equal(r.registry.state(model), 'released');
  assert.ok(!next.includes(model));
  for (const use of ['get', 'error', 'release', 'retry', 'whenReady']) assert.throws(() => r.registry[use](model), /stale/, use);
  assert.throws(() => r.registry.get(0), /stale/);
  assert.throws(() => r.registry.acquire('b', 'x'), /no loader for "b"/);
  assert.throws(() => r.registry.loader('a', { load() {} }), /already/);
  assert.throws(() => r.registry.loader('c', {}), /no load/);
});

test('a slot that used every generation is retired, so an old handle never names a new asset', () => {
  const r = rig();
  const first = r.acquire('x');
  r.registry.release(first);
  let last = first;
  for (let i = 1; i < MAX_GENERATION; i++) { last = r.acquire('x'); r.registry.release(last); }
  assert.equal(last % MAX_SLOTS, first % MAX_SLOTS);
  assert.ok(last < 2 ** 30);
  const fresh = r.acquire('x');
  assert.notEqual(fresh % MAX_SLOTS, first % MAX_SLOTS);
  assert.equal(r.registry.state(first), 'released');
});

test('a loader that throws fails or reports its own asset and the others go on', async () => {
  const told = [], registry = createRegistry({ report: (...line) => told.push(line) });
  registry.loader('deps', { deps() { throw new Error('no list'); }, load: () => 1 });
  registry.loader('load', { load() { throw new TypeError('no bytes'); } });
  registry.loader('stray', { deps: () => [{ type: 'nothing', key: 'k' }], load: () => 1 });
  registry.loader('dispose', { load: (desc, { deps }) => deps.length, deps: (d) => d ?? [], dispose() { throw new Error('stuck'); } });
  registry.loader('plain', { load: () => 7, dispose: () => told.push(['disposed']) });
  const a = registry.acquire('deps', 'k'), b = registry.acquire('load', 'k'), c = registry.acquire('stray', 'k');
  const d = registry.acquire('dispose', 'k', [{ type: 'plain', key: 'p' }]);
  for (let i = 0; i < 4; i++) registry.update();
  assert.match(registry.error(a), /could not be listed: Error: no list/);
  assert.equal(registry.error(b), 'TypeError: no bytes');
  assert.match(registry.error(c), /no loader for its dependency nothing:k/);
  assert.equal(registry.get(d), 1);
  for (const h of [a, b, c, d]) registry.release(h);
  registry.update();
  assert.ok(told.some(([level, code]) => level === 'error' && code === 'asset-dispose'));
  assert.deepEqual(told.at(-1), ['disposed'], 'the dependency goes although its parent could not be disposed');
  assert.deepEqual(registry.report().assets, []);
});

test('the report names what is held, by whom and why it failed', async () => {
  const r = rig();
  r.graph.model = ['skin'];
  r.acquire('model');
  r.registry.update();
  await r.finish('skin');
  assert.deepEqual(r.registry.report().assets, [
    { name: 'a:model', state: 'loading', held: 1, used: 0, deps: ['a:skin'], error: '' },
    { name: 'a:skin', state: 'ready', held: 0, used: 1, deps: [], error: '' },
  ]);
});

test('a thousand random acquires and releases with loads ending in any order leave nothing behind', async () => {
  let seed = 12345;
  const below = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
  const registry = createRegistry(), alive = new Set(), pending = [];
  let made = 0, disposed = 0;
  // Asset n depends on up to two assets with larger numbers, so the graph has sharing and no cycle.
  registry.loader('n', {
    deps: (n) => [n * 2 + 1, n + 7].filter((m) => m < 30).map((m) => ({ type: 'n', key: m, desc: m })),
    load(n, { deps }) {
      for (const d of deps) assert.ok(alive.has(d), 'a load was given a disposed dependency');
      return new Promise((yes, no) => pending.push(() => {
        if (below(12) === 0) return no(new Error('bad luck'));
        const value = { n, deps };
        alive.add(value);
        made++;
        return yes(value);
      }));
    },
    dispose(value) {
      assert.ok(alive.delete(value), 'disposed twice');
      for (const other of alive) assert.ok(!other.deps.includes(value), 'disposed under a parent that is still here');
      disposed++;
    },
  });
  const held = [];
  for (let i = 0; i < 2000; i++) {
    if (held.length && (i >= 1000 || below(2))) registry.release(held.splice(below(held.length), 1)[0]);
    else if (i < 1000) { const n = below(20); held.push(registry.acquire('n', n, n)); }
    if (held.length && below(20) === 0) registry.retry(held[below(held.length)]);
    if (below(3) === 0 && pending.length) pending.splice(below(pending.length), 1)[0]();
    if (below(4) === 0) { await tick(); registry.update(); }
  }
  assert.equal(held.length, 0);
  for (let i = 0; i < 100; i++) {
    for (const end of pending.splice(0)) end();
    await tick();
    registry.update();
  }
  assert.deepEqual(registry.report(), { assets: [], abandoned: [] });
  assert.equal(alive.size, 0);
  assert.ok(made > 100 && made === disposed, `${made} values made, ${disposed} disposed`);
});

test('what has been applied is not applied again when the arrays change back', () => {
  const registry = createRegistry(), disposed = [];
  registry.loader('n', { load: (n) => n, dispose: (n) => disposed.push(n) });
  const frames = () => { registry.update(); registry.update(); };
  const a = registry.acquire('n', 'a', 1);
  frames();
  registry.acquire('n', 'b', 2);
  frames();
  registry.release(a);
  frames();
  registry.acquire('n', 'c', 3);
  frames();
  registry.acquire('n', 'd', 4);
  frames();
  assert.deepEqual(disposed, [1]);
});

// What a restore that fails does: the value is there and is no longer the asset.
test('a value that breaks is disposed and its asset failed, with what was made over it, until it is tried again', async () => {
  const r = rig();
  r.graph.model = ['skin'];
  r.graph.skin = ['pixels'];
  const h = r.acquire('model'), other = r.acquire('bones');
  r.registry.update();
  await r.finish('pixels', 'bones');
  await r.finish('skin');
  await r.finish('model');
  r.broke.get('pixels')(new Error('no bytes'));
  assert.equal(r.registry.state(h), 'ready', 'only update changes anything');
  r.registry.update();
  assert.deepEqual(r.took('dispose'), ['pixels!', 'skin!', 'model!']);
  assert.equal(r.registry.state(h), 'failed');
  assert.match(r.registry.error(h), /dependency a:skin failed: dependency a:pixels failed: Error: no bytes/);
  assert.equal(r.registry.get(h), undefined);
  assert.equal(r.registry.state(other), 'ready');
  const early = r.broke.get('pixels');
  assert.equal(r.registry.retry(h), true);
  r.registry.update();
  await r.finish('pixels');
  await r.finish('skin');
  await r.finish('model');
  assert.equal(r.registry.state(h), 'ready');
  // What the value that is gone still has to say is about nothing.
  early(new Error('late'));
  r.registry.update();
  assert.equal(r.registry.state(h), 'ready');
  r.registry.release(h);
  r.registry.release(other);
  r.registry.update();
  r.empty();
});

test('what breaks while something is being made over it fails that too, and what is on its way out is only disposed', async () => {
  const r = rig();
  r.graph.model = ['skin'];
  const h = r.acquire('model');
  r.registry.update();
  await r.finish('skin');
  r.broke.get('skin')(new Error('gone'));
  r.registry.update();
  r.pending.get('model').yes();
  await tick();
  r.registry.update();
  assert.equal(r.registry.state(h), 'failed');
  assert.deepEqual(r.took('dispose'), ['skin!', 'model!']);
  r.registry.release(h);
  const bones = r.acquire('bones');
  r.registry.update();
  await r.finish('bones');
  r.registry.release(bones);
  r.broke.get('bones')(new Error('gone'));
  r.registry.update();
  assert.deepEqual(r.took('dispose'), ['skin!', 'model!', 'bones!']);
  assert.deepEqual(r.told.filter((t) => t[2].includes('bones')), []);
  r.empty();
});
