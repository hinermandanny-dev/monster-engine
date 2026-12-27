// A device or context lost at any moment, on real drivers (plan.md sections 12 and 14). Every conformance scene is drawn
// with the loss forced before its operations and must give the picture it gives without. A spread of the operations by
// default; ME_LOSS=all takes every one, which is some thousands of losses a configuration and several minutes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { SCENES, probe } from '../src/app/conformance/run.js';
import orientation from '../src/app/conformance/scenes/orientation.js';
import { launch, WITH_GPU } from '../tools/browser/launch.mjs';
import { CHROME_GPU } from '../tools/browser/chrome.mjs';
import { encodePng, decodePng } from '../tools/png.mjs';
import { browser, variant } from './pages.mjs';

const bundled = await esbuild.build({ entryPoints: [fileURLToPath(new URL('./loss-page.js', import.meta.url))], bundle: true, write: false,
  format: 'iife', globalName: 'CF', charset: 'utf8' });
const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0"><script>${bundled.outputFiles[0].text}</script>`;

// Losses of each scene: its first operation, its last and what is evenly between.
const SPREAD = process.env.ME_LOSS === 'all' ? 0 : 8;
// So many losses to one call of the page, which the harness gives half a minute.
const BATCH = 16;
// No number of forced losses is to end in dead.
const MANY = "{ lossLimit: { count: 1e9, window: 1 } }";
// What Chrome needs so that a second crash of its GPU process does not block graphics for the page.
const CRASHABLE = [...CHROME_GPU, '--disable-domain-blocking-for-3d-apis', '--disable-gpu-process-crash-limit'];
// The scenes a configuration has no way to run are WebGPU's alone.
const WEBGL2_SKIPS = ['compute'];

const CONFIGURATIONS = [
  { name: 'chrome on webgpu', kind: 'chrome', backend: 'webgpu', skips: [] },
  { name: 'chrome on webgl2', kind: 'chrome', backend: 'webgl2', skips: WEBGL2_SKIPS },
  { name: 'firefox on webgl2', kind: 'firefox', backend: 'webgl2', skips: WEBGL2_SKIPS },
  // What was asked of the first context is asked of every one after it.
  { name: 'chrome on webgl2 without clip control', kind: 'chrome', backend: 'webgl2', force: { noClipControl: true }, skips: WEBGL2_SKIPS },
];

async function opened(t, page, backend, options = MANY, force = {}) {
  await page.goto(variant(t, PAGE));
  await page.eval(`CF.open('${backend}', ${JSON.stringify(force)}, ${options})`);
  return page;
}

async function every(t, { kind, backend, force, skips }) {
  const page = await opened(t, await browser(kind), backend, MANY, force);
  const wrong = [], skipped = [];
  let lost = 0;
  for (const { name } of SCENES) {
    for (let from = 0, points = 1; from < points; from += BATCH) {
      const got = await page.eval(`CF.losses('${name}', ${SPREAD}, ${from}, ${BATCH})`);
      if (!got) { skipped.push(name); break; }
      points = got.points;
      lost += got.lost;
      if (got.wrong.length) { wrong.push({ name, ...got }); break; }
    }
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(skipped, skips);
  assert.ok(lost >= (SCENES.length - skips.length) * 8, `only ${lost} losses`);
  assert.deepEqual(page.errors, []);
}

test('every scene ends in its picture with the device lost before its operations in chrome on webgpu', (t) => every(t, CONFIGURATIONS[0]));
test('every scene ends in its picture with the device lost before its operations in chrome on webgl2', (t) => every(t, CONFIGURATIONS[1]));
test('every scene ends in its picture with the device lost before its operations in firefox on webgl2', (t) => every(t, CONFIGURATIONS[2]));
test('every scene ends in its picture with the device lost before its operations in chrome on webgl2 without clip control', (t) => every(t, CONFIGURATIONS[3]));

// Scenes that between them have pipelines of their own, mipmap pipelines, uploads under way, rings and copies.
const HARD = ['mips', 'uploads', 'ring', 'copies'];

async function between(t, { kind, backend }) {
  const page = await opened(t, await browser(kind), backend);
  for (const name of HARD) {
    const got = await page.eval(`CF.moments('${name}')`);
    assert.deepEqual(Object.fromEntries(Object.entries(got).map(([moment, r]) => [moment, r.wrong])),
      { compile: [], read: [], twice: [], restore: [] }, name);
    assert.deepEqual([got.compile.lost, got.read.lost, got.twice.lost, got.restore.lost],
      [['ready'], ['ready'], ['ready', 'ready'], ['ready', 'restoring']], name);
  }
  // And the canvas shows what is drawn into it after a loss.
  await page.eval('CF.screenAfterLoss()');
  const read = await page.eval('CF.screen(3)');
  assert.deepEqual(read.wrong, []);
  const shot = decodePng(await page.screenshot());
  mkdirSync(fileURLToPath(new URL('../dist/conformance/', import.meta.url)), { recursive: true });
  writeFileSync(fileURLToPath(new URL(`../dist/conformance/screen-after-loss-${kind}-${backend}.png`, import.meta.url)), encodePng(shot.width, shot.height, shot.data));
  assert.deepEqual(probe({ out: { width: shot.width, height: shot.height, float: false, values: Array.from(shot.data) } }, orientation.probes), []);
  assert.deepEqual(page.errors, []);
}

test('a loss while pipelines compile, during a read, twice in a row and during a restore ends right in chrome on webgpu', (t) => between(t, CONFIGURATIONS[0]));
test('a loss while pipelines compile, during a read, twice in a row and during a restore ends right in chrome on webgl2', (t) => between(t, CONFIGURATIONS[1]));
test('a loss while pipelines compile, during a read, twice in a row and during a restore ends right in firefox on webgl2', (t) => between(t, CONFIGURATIONS[2]));

// Bind groups and buffers made once over assets draw the same after a loss, also as the shipped page runs (validate off),
// and assets caught half loaded come out as they do without a loss.
async function overAssets(t, { kind, backend, force }) {
  for (const validate of [true, false]) {
    const page = await opened(t, await browser(kind), backend, `{ validate: ${validate}, lossLimit: { count: 1e9, window: 1 } }`, force);
    const kept = await page.eval('CF.assets(false)');
    assert.deepEqual([kept.wrong, kept.same, kept.errors, kept.lost], [0, true, 0, 1], `validate ${validate}`);
    // The four texels on the left, the four of level 1 on the right: in any order the target has all four colours twice.
    const at = (x, y) => kept.picture.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 3).join();
    for (const x of [0, 14]) assert.deepEqual([at(x, 0), at(x + 1, 0), at(x, 1), at(x + 1, 1)], ['255,0,0', '0,255,0', '0,0,255', '255,255,255'], `at ${x}`);
    assert.notEqual(at(8, 9), at(8, 0), 'the indexed triangle was not drawn');
    const caught = await page.eval('CF.assets(true)');
    assert.deepEqual([caught.picture, caught.errors, caught.lost], [kept.picture, 0, 1], `loaded across a loss, validate ${validate}`);
    assert.deepEqual(page.errors, []);
  }
}

test('what was made over assets draws the same after a lost device in chrome on webgpu', (t) => overAssets(t, CONFIGURATIONS[0]));
test('what was made over assets draws the same after a lost device in chrome on webgl2', (t) => overAssets(t, CONFIGURATIONS[1]));
test('what was made over assets draws the same after a lost device in firefox on webgl2', (t) => overAssets(t, CONFIGURATIONS[2]));

// A real crash of the GPU process, twice, with the loss limit the game has.
async function crash(t, backend) {
  const page = await launch('chrome', { ...WITH_GPU.chrome, flags: CRASHABLE });
  t.after(() => page.close());
  await opened(t, page, backend, '{}');
  for (let time = 1; time <= 2; time++) {
    await page.eval("CF.keep('mips')");
    await page.crashGpu();
    const got = await page.eval('CF.afterCrash()');
    assert.deepEqual([got.state, got.losses.length, got.wrong, got.errors], ['ready', time, [], 0], `crash ${time}: ${got.losses}`);
  }
  const all = await page.eval('CF.suite()');
  assert.deepEqual(all.wrong, []);
  assert.equal(all.ran, SCENES.length - (backend === 'webgl2' ? WEBGL2_SKIPS.length : 0));
}

test('a crashed gpu process is recovered from and the whole suite is right after it in chrome on webgpu', (t) => crash(t, 'webgpu'));
test('a crashed gpu process is recovered from and the whole suite is right after it in chrome on webgl2', (t) => crash(t, 'webgl2'));
