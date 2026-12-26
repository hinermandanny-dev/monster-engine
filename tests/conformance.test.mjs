// The conformance scenes on real drivers (plan.md section 14). Their pictures go to dist/conformance/ for looking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { SCENES, picture, probe } from '../src/app/conformance/run.js';
import orientation from '../src/app/conformance/scenes/orientation.js';
import { encodePng, decodePng } from '../tools/png.mjs';
import { browser, variant } from './pages.mjs';

const bundled = await esbuild.build({ entryPoints: [fileURLToPath(new URL('./conformance-page.js', import.meta.url))], bundle: true, write: false,
  format: 'iife', globalName: 'CF', charset: 'utf8' });
const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0"><script>${bundled.outputFiles[0].text}</script>`;

async function opened(t, kind, backend) {
  const page = await browser(kind);
  await page.goto(variant(t, PAGE));
  await page.eval(`CF.open('${backend}')`);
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
  const pictures = { bytes, float };
  assert.deepEqual(probe(pictures, [['bytes', 1, 0, [7, 6, 5, 8]], ['bytes', 0, 0, [4, 2, 0, 4]], ['float', 0, 0, [1, -2, 0.5, 0]]]), []);
  assert.equal(probe(pictures, [['bytes', 0, 0, [5, 2, 1, 4]]]).length, 1, 'two away');
  assert.equal(probe(pictures, [['bytes', 0, 0, [5, 2, 1, 4], 2]]).length, 0);
  assert.equal(probe(pictures, [['float', 0, 0, [1.01, -2, 0.5, 0]]]).length, 1);
  assert.equal(probe(pictures, [['bytes', 2, 0, [3, 2, 1, 4]]]).length, 1, 'outside the picture');
  assert.equal(probe(pictures, [['missing', 0, 0, [0, 0, 0, 0]]]).length, 1);
  assert.throws(() => picture({ data: new Uint8Array(4), width: 1, height: 1, format: 'r32uint' }), /no picture/);
});

test('every scene gives its probed pictures in chrome on webgpu', async (t) => {
  const page = await opened(t, 'chrome', 'webgpu');
  const names = await page.eval('CF.names()');
  assert.deepEqual(names, SCENES.map((s) => s.name));
  assert.ok(names.length >= 7, `only ${names.length} scenes`);
  const wrong = [];
  for (const name of names) {
    const got = await page.eval(`CF.scene('${name}')`);
    for (const [output, p] of Object.entries(got.pictures)) save('chrome-webgpu', `${name}-${output}`, p);
    if (got.wrong.length || got.errors.length || got.skipped || got.left) wrong.push({ name, ...got, pictures: undefined });
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(page.errors, []);
});

// A canvas can be drawn to well and show nothing: the screen itself is read, after few frames and after many.
test('the orientation scene stays on the screen in chrome on webgpu', async (t) => {
  const page = await opened(t, 'chrome', 'webgpu');
  for (const frames of [3, 30]) {
    const got = await page.eval(`CF.screen(${frames})`);
    assert.deepEqual([got.wrong, got.errors], [[], []], `read from the surface after ${frames} frames`);
    const shot = decodePng(await page.screenshot());
    assert.deepEqual(probe({ out: { width: shot.width, height: shot.height, float: false, values: Array.from(shot.data) } }, orientation.probes), [],
      `on the screen after ${frames} frames`);
  }
  assert.deepEqual(page.errors, []);
});

// Nothing is drawn with them until the WebGL2 backend records commands; a driver must already take them.
for (const kind of ['chrome', 'firefox']) {
  test(`every scene's shaders link in ${kind} on webgl2`, async (t) => {
    const page = await opened(t, kind, 'webgl2');
    const got = await page.eval('CF.links()');
    assert.deepEqual([got.failed, got.errors, got.left], [[], [], 0]);
    assert.ok(got.pipelines >= 16, `only ${got.pipelines} pipelines`);
  });
}
