// The rhi on real drivers: Chrome's WebGPU and WebGL2 on SwiftShader, Firefox's WebGL2 on llvmpipe. The fakes prove our
// logic; this proves that the format table, the upload paths and the descriptors are what a driver accepts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { harvest } from '../tools/gl-constants.mjs';
import { formatNames } from '../src/rhi/formats.js';
import { browser, variant } from './pages.mjs';

const bundled = await esbuild.build({ entryPoints: [fileURLToPath(new URL('./rhi-page.js', import.meta.url))], bundle: true, write: false,
  format: 'iife', globalName: 'RHI', charset: 'utf8' });
const PAGE = `<!doctype html><meta charset="utf-8"><body><script>${bundled.outputFiles[0].text}</script>`;

// Every configuration has every format of the table: a driver that stops having one is a failure, not a skipped case.
const CONFIGURATIONS = [
  ['chrome', 'webgpu', 'every object is made, filled and freed without a driver error in chrome on webgpu'],
  ['chrome', 'webgl2', 'every object is made, filled and freed without a driver error in chrome on webgl2'],
  ['firefox', 'webgl2', 'every object is made, filled and freed without a driver error in firefox on webgl2'],
];
for (const [kind, backend, name] of CONFIGURATIONS) {
  test(name, async (t) => {
    const page = await browser(kind);
    await page.goto(variant(t, PAGE));
    const got = await page.eval(`RHI.run('${backend}')`);
    assert.deepEqual(got.errors, []);
    assert.deepEqual([got.glError, got.glErrorAfter], [0, 0]);
    assert.deepEqual(got.formats.sort(), formatNames().sort());
    assert.equal(got.software, true);
    assert.equal(got.clean, 0);
    assert.deepEqual(got.compiled, { ready: 2, failed: 1 });
    assert.deepEqual([got.good, got.bad], ['ready', 'failed']);
    if (backend === 'webgl2') {
      assert.match(got.badError, /bad: broken, vertex stage.*nonsense/s);
      assert.match(got.misfits.block[1], /block Color_block of misfit block is 32 bytes, the layout says 16/);
      assert.deepEqual([got.misfits.block[0], got.misfits.output[0], got.misfits.attribute[0]], ['block-size', 'draw', 'attribute'], JSON.stringify(got.misfits));
    } else {
      assert.deepEqual(Object.values(got.misfits).map((m) => m[0]), ['pipeline', 'pipeline', 'pipeline'], JSON.stringify(got.misfits));
    }
    assert.ok(got.report > 150, `only ${got.report} objects were made`);
    assert.deepEqual(got.readbacks.wrong, []);
    assert.ok(got.readbacks.count >= 28, `only ${got.readbacks.count} readbacks`);
    assert.equal(got.left, 0);
    assert.deepEqual(page.errors, []);
  });
}

const USES = [
  ['chrome', 'webgpu', 'every use the layer allows of every format is accepted by the driver in chrome on webgpu'],
  ['chrome', 'webgl2', 'every use the layer allows of every format is accepted by the driver in chrome on webgl2'],
  ['firefox', 'webgl2', 'every use the layer allows of every format is accepted by the driver in firefox on webgl2'],
];
for (const [kind, backend, name] of USES) {
  test(name, async (t) => {
    const page = await browser(kind);
    await page.goto(variant(t, PAGE));
    const got = await page.eval(`RHI.everyUse('${backend}')`);
    assert.deepEqual(got.refused, []);
    assert.deepEqual(got.errors, []);
    assert.ok(got.count >= 90, `only ${got.count} uses`);
    assert.equal(got.left, 0);
    assert.deepEqual(page.errors, []);
  });
}

const AGREE = [
  ['chrome', 'webgpu', 'a layout that does not say what the shader reads is refused in chrome on webgpu'],
  ['chrome', 'webgl2', 'a layout that does not say what the shader reads is refused in chrome on webgl2'],
  ['firefox', 'webgl2', 'a layout that does not say what the shader reads is refused in firefox on webgl2'],
];
for (const [kind, backend, name] of AGREE) {
  test(name, async (t) => {
    const page = await browser(kind);
    await page.goto(variant(t, PAGE));
    const got = await page.eval(`RHI.wrongLayouts('${backend}')`);
    const ready = (label) => label.startsWith('right');
    assert.ok(Object.keys(got).length >= 9);
    assert.deepEqual(got, Object.fromEntries(Object.keys(got).map((label) => [label, ready(label) ? 'ready' : 'refused'])));
    assert.deepEqual(page.errors, []);
  });
}

test('the fake context\'s constants are the real ones', async (t) => {
  const page = await browser('chrome');
  await page.goto(variant(t, '<!doctype html><body>'));
  assert.deepEqual(await harvest(page), JSON.parse(readFileSync(new URL('./fake/gl-constants.json', import.meta.url), 'utf8')));
});
