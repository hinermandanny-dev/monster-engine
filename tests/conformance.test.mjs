// The conformance scenes on real drivers (plan.md section 14). Their pictures go to dist/conformance/ for looking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { SCENES, picture, probe } from '../src/app/conformance/run.js';
import orientation from '../src/app/conformance/scenes/orientation.js';
import { COLOR, DEPTH } from '../src/app/conformance/scenes/formats.js';
import { COMPRESSED } from '../src/app/conformance/scenes/compressed.js';
import { FORMATS } from '../src/app/conformance/scenes/vertex.js';
import { formatNames, VERTEX_FORMATS } from '../src/rhi/formats.js';
import { encodePng, decodePng } from '../tools/png.mjs';
import { browser, variant } from './pages.mjs';

const bundled = await esbuild.build({ entryPoints: [fileURLToPath(new URL('./conformance-page.js', import.meta.url))], bundle: true, write: false,
  format: 'iife', globalName: 'CF', charset: 'utf8' });
const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0"><script>${bundled.outputFiles[0].text}</script>`;

// What each configuration must be able to do is written here: a flag that goes missing fails, it does not skip a scene.
const WEBGL2_LACKS = { compute: ['compute', 'storageBuffers', 'storageTextures', 'indirect', 'indirectFirstInstance'] };
// Three drivers, and the twin once more without EXT_clip_control, as some drivers are.
const CONFIGURATIONS = [
  { name: 'chrome-webgpu', kind: 'chrome', backend: 'webgpu', force: {}, lacks: {}, timestamps: true,
    times: 'a timed pass gives the time it took in chrome on webgpu',
    scenes: 'every scene gives its probed pictures in chrome on webgpu', screen: 'the orientation scene stays on the screen in chrome on webgpu',
    fresh: 'the surface starts a frame empty in chrome on webgpu' },
  { name: 'chrome-webgl2', kind: 'chrome', backend: 'webgl2', force: {}, lacks: WEBGL2_LACKS, timestamps: true,
    times: 'a timed pass gives the time it took in chrome on webgl2',
    scenes: 'every scene gives its probed pictures in chrome on webgl2', screen: 'the orientation scene stays on the screen in chrome on webgl2',
    fresh: 'the surface starts a frame empty in chrome on webgl2' },
  { name: 'firefox-webgl2', kind: 'firefox', backend: 'webgl2', force: {}, lacks: WEBGL2_LACKS, timestamps: false,
    times: 'a timed pass gives no time in firefox on webgl2, which has no timer',
    scenes: 'every scene gives its probed pictures in firefox on webgl2', screen: 'the orientation scene stays on the screen in firefox on webgl2',
    fresh: 'the surface starts a frame empty in firefox on webgl2' },
  { name: 'chrome-webgl2-no-clip-control', kind: 'chrome', backend: 'webgl2', force: { noClipControl: true }, lacks: WEBGL2_LACKS,
    scenes: 'every scene gives its probed pictures in chrome on webgl2 without clip control' },
];

async function opened(t, kind, backend, force = {}) {
  const page = await browser(kind);
  await page.goto(variant(t, PAGE));
  await page.eval(`CF.open('${backend}', ${JSON.stringify(force)})`);
  return page;
}

function save(configuration, name, { width, height, float, values }) {
  const folder = fileURLToPath(new URL(`../dist/conformance/${configuration}/`, import.meta.url));
  mkdirSync(folder, { recursive: true });
  const rgba = Uint8Array.from(values, (v, i) => (i % 4 === 3 ? 255 : Math.max(0, Math.min(255, Math.round(float ? v * 255 : v)))));
  writeFileSync(`${folder}${name}.png`, encodePng(width, height, rgba));
}

test('a picture is read in its own format and a probe that misses is reported', () => {
  const bytes = picture({ data: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8), width: 2, height: 1, format: 'bgra8unorm' });
  assert.deepEqual(bytes.values, [3, 2, 1, 4, 7, 6, 5, 8]);
  // 1, -2, 0.5 and the smallest subnormal as half floats.
  const halves = Uint16Array.of(0x3c00, 0xc000, 0x3800, 0x0001);
  const float = picture({ data: new Uint8Array(halves.buffer), width: 1, height: 1, format: 'rgba16float' });
  assert.deepEqual(float.values, [1, -2, 0.5, 2 ** -24]);
  // One channel is shown red; layers follow one another downwards.
  const red = picture({ data: Uint8Array.of(7, 9), width: 1, height: 1, layers: 2, format: 'r8unorm' });
  assert.deepEqual([red.width, red.height, red.values], [1, 2, [7, 0, 0, 255, 9, 0, 0, 255]]);
  // Bytes of integers are shown as they are; one float channel as a value.
  assert.deepEqual(picture({ data: Uint8Array.of(9, 8, 7, 6), width: 1, height: 1, format: 'rgba8uint' }).values, [9, 8, 7, 6]);
  assert.deepEqual(picture({ data: new Uint8Array(Float32Array.of(1000.5).buffer), width: 1, height: 1, format: 'r32float' }).values, [1000.5, 0, 0, 1]);
  const pictures = { bytes, float };
  assert.deepEqual(probe(pictures, [['bytes', 1, 0, [7, 6, 5, 8]], ['bytes', 0, 0, [4, 2, 0, 4]], ['float', 0, 0, [1, -2, 0.5, 0]]]), []);
  assert.equal(probe(pictures, [['bytes', 0, 0, [5, 2, 1, 4]]]).length, 1, 'two away');
  assert.equal(probe(pictures, [['bytes', 0, 0, [5, 2, 1, 4], 2]]).length, 0);
  assert.equal(probe(pictures, [['float', 0, 0, [1.01, -2, 0.5, 0]]]).length, 1);
  assert.equal(probe(pictures, [['bytes', 2, 0, [3, 2, 1, 4]]]).length, 1, 'outside the picture');
  assert.equal(probe(pictures, [['missing', 0, 0, [0, 0, 0, 0]]]).length, 1);
  assert.throws(() => picture({ data: new Uint8Array(4), width: 1, height: 1, format: 'r32uint' }), /no picture/);
});

// What each configuration must support is what these list: a driver without one fails the scene, it does not skip it.
test('the format scenes name every format of the table', () => {
  assert.deepEqual([...COLOR, ...DEPTH, ...COMPRESSED].sort(), formatNames().sort());
});

test('the vertex scene draws every vertex format of the table', () => {
  assert.deepEqual(FORMATS, Object.keys(VERTEX_FORMATS));
  assert.ok(FORMATS.length >= 31, `only ${FORMATS.length}`);
});

// The pictures of each configuration that has run, for the comparison. A scene is asked for once per configuration.
const taken = new Map();
function pictures(t, { name, kind, backend, force }) {
  if (!taken.has(name)) {
    taken.set(name, (async () => {
      const page = await opened(t, kind, backend, force);
      const names = await page.eval('CF.names()'), scenes = new Map();
      for (const scene of names) {
        const got = await page.eval(`CF.scene('${scene}')`);
        for (const [output, p] of Object.entries(got.pictures ?? {})) save(name, `${scene}-${output}`, p);
        scenes.set(scene, got);
      }
      return { scenes, errors: [...page.errors] };
    })());
  }
  return taken.get(name);
}

for (const configuration of CONFIGURATIONS) {
  test(configuration.scenes, async (t) => {
    const { scenes, errors } = await pictures(t, configuration);
    assert.deepEqual([...scenes.keys()], SCENES.map((s) => s.name));
    assert.ok(scenes.size >= 27, `only ${scenes.size} scenes`);
    assert.deepEqual(Object.fromEntries([...scenes].filter(([, got]) => got.missing).map(([name, got]) => [name, got.missing])), configuration.lacks);
    const wrong = [];
    for (const [name, got] of scenes) if (got.missing) continue;
    else if (got.wrong.length || got.errors.length || got.skipped || got.left) wrong.push({ name, ...got, pictures: undefined });
    assert.deepEqual(wrong, []);
    assert.deepEqual(errors, []);
  });
}

// No channel may differ by more than 2 in 8 bits (by 1/255 in a float picture) unless the scene says otherwise. What differs
// is written out: the difference, made visible.
export function differences(a, b, tolerance) {
  if (a.width !== b.width || a.height !== b.height || a.float !== b.float) return { count: Infinity, worst: Infinity, image: null };
  const limit = tolerance ?? (a.float ? 1 / 255 : 2), image = { width: a.width, height: a.height, float: false, values: [] };
  let count = 0, worst = 0;
  a.values.forEach((v, i) => {
    const d = Math.abs(v - b.values[i]);
    if (!(d <= limit)) count++;
    worst = Math.max(worst, d);
    image.values.push(d <= limit ? 0 : 255);
  });
  return { count, worst, image };
}

test('a difference beyond the tolerance is counted and shown', () => {
  const of = (values, float = false) => ({ width: 1, height: 1, float, values });
  assert.equal(differences(of([1, 2, 3, 4]), of([3, 2, 1, 4])).count, 0);
  const far = differences(of([1, 2, 3, 4]), of([1, 5, 3, 4]));
  assert.deepEqual([far.count, far.worst, far.image.values], [1, 3, [0, 255, 0, 0]]);
  assert.equal(differences(of([1, 0, 0, 0], true), of([1.01, 0, 0, 0], true)).count, 1);
  assert.equal(differences(of([1, 0, 0, 0], true), of([1.01, 0, 0, 0], true), 0.02).count, 0);
  assert.equal(differences(of([1, 0, 0, 0]), of([1, 0, 0, 0], true)).count, Infinity);
  assert.equal(differences(of([NaN, 0, 0, 0], true), of([0, 0, 0, 0], true)).count, 1);
});

test('every configuration draws the same pictures as chrome on webgpu', async (t) => {
  const first = await pictures(t, CONFIGURATIONS[0]), wrong = [];
  let compared = 0;
  for (const configuration of CONFIGURATIONS.slice(1)) {
    const other = await pictures(t, configuration);
    for (const scene of SCENES) {
      const a = first.scenes.get(scene.name).pictures, b = other.scenes.get(scene.name).pictures;
      // A scene for WebGPU alone has no twin: its probes are what holds it.
      if (configuration.lacks[scene.name]) continue;
      assert.deepEqual(Object.keys(b), Object.keys(a));
      for (const output of Object.keys(a)) {
        const d = differences(a[output], b[output], scene.tolerance?.[output]);
        compared++;
        if (!d.count) continue;
        wrong.push(`${scene.name} ${output} in ${configuration.name}: ${d.count} channels differ, by up to ${d.worst}`);
        if (d.image) save(configuration.name, `${scene.name}-${output}-difference`, d.image);
      }
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(compared >= 90, `only ${compared} pictures compared`);
});

for (const { kind, backend, fresh } of CONFIGURATIONS.filter((c) => c.fresh)) {
  test(fresh, async (t) => {
    const page = await opened(t, kind, backend);
    assert.deepEqual(await page.eval('CF.fresh()'), { drawn: [255, 255, 255, 255], loaded: [0, 0, 0, 0], errors: [] });
  });
}

// A canvas can be drawn to well and show nothing: the screen itself is read, after few frames and after many.
for (const { kind, backend, screen } of CONFIGURATIONS.filter((c) => c.screen)) {
  test(screen, async (t) => {
    const page = await opened(t, kind, backend);
    for (const frames of [3, 30]) {
      const got = await page.eval(`CF.screen(${frames})`);
      assert.deepEqual([got.wrong, got.errors], [[], []], `read from the surface after ${frames} frames`);
      const shot = decodePng(await page.screenshot());
      writeFileSync(fileURLToPath(new URL(`../dist/conformance/screen-${kind}-${backend}.png`, import.meta.url)), encodePng(shot.width, shot.height, shot.data));
      assert.deepEqual(probe({ out: { width: shot.width, height: shot.height, float: false, values: Array.from(shot.data) } }, orientation.probes), [],
        `on the screen after ${frames} frames`);
    }
    assert.deepEqual(page.errors, []);
  });
}

// Chrome here prefers rgba8unorm; other desktops' WebGPU prefers bgra8unorm, which this one takes when told to.
const RESOLVES = [
  ['chrome', 'webgpu', null, 'rgba8unorm', 'samples are resolved into the screen in chrome on webgpu'],
  ['chrome', 'webgpu', 'bgra8unorm', 'bgra8unorm', 'samples are resolved into a bgra8unorm screen in chrome on webgpu'],
  ['chrome', 'webgl2', null, 'rgba8unorm', 'samples are resolved into the screen in chrome on webgl2'],
  ['firefox', 'webgl2', null, 'rgba8unorm', 'samples are resolved into the screen in firefox on webgl2'],
];
for (const [kind, backend, preferred, format, name] of RESOLVES) {
  test(name, async (t) => {
    const page = await opened(t, kind, backend);
    if (preferred) await page.eval(`CF.open('${backend}', {}, {}, '${preferred}')`);
    // The second canvas lies under the first: only the one drawn into is left to be looked at.
    await page.eval("document.querySelectorAll('canvas').length > 1 && document.querySelector('canvas').remove()");
    const got = await page.eval('CF.resolved()');
    assert.deepEqual([got.format, got.errors, page.errors], [format, [], []]);
    const probes = [['out', 8, 8, [255, 0, 0, 255]], ['out', 48, 48, [0, 0, 255, 255]]];
    assert.deepEqual(probe({ out: got.shown }, probes), [], 'read from the surface');
    const shot = decodePng(await page.screenshot());
    assert.deepEqual(probe({ out: { width: shot.width, height: shot.height, float: false, values: Array.from(shot.data) } }, probes), [], 'on the screen');
  });
}

// Software drivers: the numbers prove the path, not the speed of anything.
for (const { kind, backend, timestamps, times } of CONFIGURATIONS.filter((c) => c.times)) {
  test(times, async (t) => {
    const page = await opened(t, kind, backend);
    const got = await page.eval('CF.timings()');
    assert.deepEqual([got.flag, got.errors, page.errors], [timestamps, [], []]);
    assert.deepEqual(Object.keys(got.timings).sort(), !timestamps ? [] : backend === 'webgpu' ? ['fill', 'spin'] : ['fill']);
    for (const ms of Object.values(got.timings)) assert.ok(ms >= 0 && ms < 60_000, `${ms} ms`);
    // Eighty million steps of a loop take milliseconds, and not minutes: the unit is right.
    if (backend === 'webgpu') assert.ok(got.timings.spin > 1 && got.timings.fill > 0, JSON.stringify(got.timings));
  });
}
