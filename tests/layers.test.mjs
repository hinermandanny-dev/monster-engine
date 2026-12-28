import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { checkLayers } from '../tools/layers.mjs';
import { tree } from './fixture.mjs';

const found = (t, files) => checkLayers(tree(t, files)).map((f) => `${f.rule} ${f.file}:${f.line}`).sort();
const leaf = 'export const a = 1;\n';

test('the real source tree obeys the layer rules', () => {
  assert.deepEqual(checkLayers(fileURLToPath(new URL('..', import.meta.url))), []);
});

test('an allowed tree is accepted', (t) => {
  assert.deepEqual(found(t, {
    'src/core/a.js': '// Math.sin and Date in a comment\nexport const a = Math.floor(Math.PI) + Math.sqrt(2);\nconst o = { Math: 1, window: 2, document() {} }; o.Math; o.fetch;\nexport const s = "Math.random() ** 2";\n',
    'src/sim/b.js': "import { a } from '../core/a.js';\nimport { c } from './c.js';\nexport const b = a + c;\n",
    'src/sim/c.js': 'export const c = 1;\n',
    'src/assets/r.js': "export { a } from '../core/a.js';\n",
    'src/world/w.js': "import { a } from '../assets/r.js';\n",
    'src/platform/p.js': 'export const t = Date.now() + Math.random() ** 2;\n',
    'src/rhi/g.js': "export const g = (c) => c.getContext('webgl2') && GPUBufferUsage.COPY_DST;\n",
    'src/app/page.html': '<p></p>',
  }), []);
});

test('an upward import is named, including re-exports', (t) => {
  assert.deepEqual(found(t, {
    'src/render/r.js': leaf,
    'src/rhi/x.js': "import { a } from '../render/r.js';\n",
    'src/platform/y.js': "\nexport * from '../rhi/x.js';\n",
    'src/assets/z.js': "export { a } from '../scene/s.js';\n",
    'src/scene/s.js': leaf,
  }), ['upward-import src/assets/z.js:1', 'upward-import src/platform/y.js:2', 'upward-import src/rhi/x.js:1']);
});

test('a pure layer whose imports reach an impure layer is named', (t) => {
  const faults = checkLayers(tree(t, {
    'src/rhi/g.js': leaf,
    'src/assets/upload.js': "export * from '../rhi/g.js';\n",
    'src/world/w.js': "import '../assets/upload.js';\n",
    'src/game/q.js': "import '../world/w.js';\n",
  }));
  assert.deepEqual(faults.map((f) => `${f.rule} ${f.file}`).sort(), ['impure-closure src/game/q.js', 'impure-closure src/world/w.js']);
  assert.match(faults.find((f) => f.file === 'src/game/q.js').message, /src\/game\/q\.js -> src\/world\/w\.js -> src\/assets\/upload\.js -> src\/rhi\/g\.js/);
});

test('a simulation that reaches the asset registry by any path is named, and nothing else is', (t) => {
  assert.deepEqual(found(t, {
    'src/assets/registry.js': leaf,
    'src/scene/s.js': "import '../assets/registry.js';\n",
    'src/sim/direct.js': "\nimport '../assets/registry.js';\n",
    'src/sim/far.js': "import '../scene/s.js';\n",
    'src/game/g.js': "import '../assets/registry.js';\n",
  }), ['load-state src/sim/direct.js:2', 'load-state src/sim/far.js:1']);
});

test('dynamic, bare and broken imports are named', (t) => {
  assert.deepEqual(found(t, {
    'src/app/a.js': "import('./b.js');\nimport x from 'three';\nimport './missing.js';\nimport '../../tools/build.js';\n",
    'src/app/b.js': leaf,
    'tools/build.js': leaf,
  }), ['bad-import src/app/a.js:3', 'bad-import src/app/a.js:4', 'bare-import src/app/a.js:2', 'dynamic-import src/app/a.js:1']);
});

test('unknown folders, stray file types and unreadable files are named', (t) => {
  assert.deepEqual(found(t, { 'src/loose.js': leaf, 'src/util/a.js': leaf, 'src/core/a.mjs': leaf, 'src/core/b.js': '\nconst = ;\n' }),
    ['file-type src/core/a.mjs:1', 'parse src/core/b.js:2', 'unknown-folder src/loose.js:1', 'unknown-folder src/util/a.js:1']);
});

test('Math beyond the exact functions is named, however it is spelled', (t) => {
  const lines = ['Math.sin(1);', 'Math.random();', "Math['floor'](1);", 'const m = Math;', 'const { cos } = Math;', 'const o = { Math };', '((abs) => Math[abs](1));'];
  for (const layer of ['core', 'sim']) {
    assert.deepEqual(found(t, { [`src/${layer}/a.js`]: lines.join('\n') }), lines.map((_, i) => `math src/${layer}/a.js:${i + 1}`));
  }
});

test('the power operator is named', (t) => {
  assert.deepEqual(found(t, { 'src/world/a.js': 'let x = 2;\nx = x ** 0.5;\nx **= 2;\n' }), ['power src/world/a.js:2', 'power src/world/a.js:3']);
});

test('clocks, browser globals and locale calls are named in core and pure layers', (t) => {
  const globals = ['Date.now();', 'performance.now();', 'window.x;', 'document.title;', 'navigator.gpu;', 'localStorage.x;', 'fetch("a");',
    'setTimeout(1);', 'setInterval(1);', 'requestAnimationFrame(1);', 'Intl.Collator;', 'crypto.randomUUID();', 'globalThis.Math.sin(1);',
    'self.Math;', 'eval("1");', 'Function("return Math")();'];
  const locale = ['(1).toLocaleString();', "'a'.localeCompare('b');", "[]['toLocaleString']();"];
  assert.deepEqual(found(t, { 'src/game/a.js': globals.join('\n') }), globals.map((_, i) => `platform-global src/game/a.js:${i + 1}`).sort());
  assert.deepEqual(found(t, { 'src/scene/a.js': locale.join('\n') }), locale.map((_, i) => `locale src/scene/a.js:${i + 1}`));
});

test('GPU access outside rhi is named', (t) => {
  assert.deepEqual(found(t, { 'src/render/a.js': "c.getContext('2d');\nconst u = GPUTextureUsage.X;\nWebGL2RenderingContext;\nconst { getContext } = c;\n" }),
    [1, 2, 3, 4].map((n) => `gpu src/render/a.js:${n}`));
});

test('columns and direct changes are private to sim/ecs', (t) => {
  const root = tree(t, {
    'src/sim/ecs/inside.js': 'export const f = (world, chunk) => { world.applyDestroy(1); return chunk.cols; };',
    'src/sim/outside.js': 'export const f = (chunk) => chunk.cols[0];\nexport const g = (world) => world.applyAdd(1, 2);\nexport const h = ({ cols: c }) => c;',
  });
  assert.deepEqual(checkLayers(root).map((f) => `${f.file}:${f.line} ${f.rule}`),
    ['src/sim/outside.js:1 private', 'src/sim/outside.js:2 private', 'src/sim/outside.js:3 private']);
});

test('in core and pure layers only the language is allowed: any other global is named, a local name is not', (t) => {
  const names = ['addEventListener', 'location', 'indexedDB', 'XMLHttpRequest', 'WebSocket', 'AudioContext', 'queueMicrotask',
    'postMessage', 'Worker', 'sessionStorage', 'matchMedia', 'Image', 'WeakRef', 'process', 'setImmediate', 'screen',
    'devicePixelRatio', 'structuredClone', 'SomethingNobodyListed'];
  const code = names.map((n) => `${n};`).join('\n');
  const expected = (file) => names.map((_, i) => `platform-global ${file}:${i + 1}`).sort();
  assert.deepEqual(found(t, { 'src/sim/a.js': code }), expected('src/sim/a.js'));
  assert.deepEqual(found(t, { 'src/core/a.js': code }), expected('src/core/a.js'));
  // Names a file declares itself are its own, in the scope that declares them.
  assert.deepEqual(found(t, { 'src/game/a.js': `export function f(screen, { location: process }) { var Image = 1; return [screen, process, Image]; }
for (const Worker of []) Worker;
try {} catch (WeakRef) { WeakRef; }
export const g = () => { const postMessage = 0; return postMessage; };
export class AudioContext {}
new AudioContext();
` }), []);
  assert.deepEqual(found(t, { 'src/game/a.js': 'export function f(screen) { return screen; }\nscreen;\n{ let location; }\nlocation;\n' }),
    ['platform-global src/game/a.js:2', 'platform-global src/game/a.js:4']);
});

// The one-page map is what a later pass reads first.
test('the files and folders the architecture page names in its layer map are there', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const map = /## 1\. Layers and rules\n```\n([\s\S]*?)```/.exec(readFileSync(`${root}docs/ARCHITECTURE.md`, 'utf8'))[1];
  const rows = [...map.matchAll(/^(\w+)\/\s+(.*)$/gm)].filter(([, layer]) => layer !== 'tools');
  const named = rows.flatMap(([, layer, says]) => (says.match(/\b[\w-]+\.js\b|\b\w+\/(?!\w)/g) ?? []).map((name) => `src/${layer}/${name}`));
  assert.ok(named.length >= 3, `only ${named} named`);
  assert.deepEqual(named.filter((path) => !existsSync(root + path)), []);
});
