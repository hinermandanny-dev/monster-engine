// A thousand resources made and destroyed leave nothing behind, on real drivers (plan.md section 14). The counting is done
// outside the engine, on the browser's own create and delete methods: the fakes' version of this is in rhi.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { browser, variant } from './pages.mjs';

const bundled = await esbuild.build({ entryPoints: [fileURLToPath(new URL('./leak-page.js', import.meta.url))], bundle: true, write: false,
  format: 'iife', globalName: 'CF', charset: 'utf8' });
const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0"><script>${bundled.outputFiles[0].text}</script>`;

// Rounds of every scene and this many turns of the rest, shuffled. The first makes what the rhi keeps for itself.
const ROUNDS = 4, TURNS = 6;
// Heap and array buffers may move by this from the second round to the last: caches of the browser's own. Measured here,
// 0.3 to 0.4 MB; a record kept for each destroy adds more than 1 MB.
const BOUND = 800_000;
// The same over the soak's two later stretches. A backend thrown away and still held adds its command streams each time: with
// every one kept, more than 2 MB.
const SOAK_BOUND = 1_500_000;

async function leaks(t, kind, backend) {
  const page = await browser(kind);
  await page.goto(variant(t, PAGE));
  await page.eval(`CF.start('${backend}')`);
  let settled = null, start = null, made = 0;
  for (let n = 0; n < ROUNDS; n++) {
    const got = await page.eval(`CF.churn(${n}, ${TURNS})`);
    made += got.made;
    t.diagnostic(`round ${n}: ${got.made} made, ${got.count} left, ${got.internal} of the rhi's own, natives ${JSON.stringify(got.natives)}`);
    assert.deepEqual(got.errors, []);
    assert.deepEqual(got.cancelled, ['destroyed']);
    // The lasting module and nothing else.
    assert.equal(got.count, 1);
    if (n === 1) {
      settled = { natives: got.natives, internal: got.internal };
      start = page.memory && await page.memory();
    } else if (n > 1) assert.deepEqual({ natives: got.natives, internal: got.internal }, settled, `round ${n} left more than round 1`);
  }
  assert.ok(made > 1000, `only ${made} resources made`);
  if (start) {
    const end = await page.memory(), grew = end.heap + end.buffers - start.heap - start.buffers;
    t.diagnostic(`heap and buffers grew by ${grew} bytes over ${ROUNDS - 2} rounds`);
    assert.ok(grew < BOUND, `grew from ${JSON.stringify(start)} to ${JSON.stringify(end)}`);
  }
  assert.ok(Object.keys(settled.natives).length >= 1, 'nothing was counted: the wrapping did not take');
  assert.deepEqual(await page.eval('CF.dispose()'), {}, 'left after dispose');
  assert.deepEqual(page.errors, []);
}

test('a thousand resources made and destroyed leave no native object behind in chrome on webgpu', (t) => leaks(t, 'chrome', 'webgpu'));
test('a thousand resources made and destroyed leave no native object behind in chrome on webgl2', (t) => leaks(t, 'chrome', 'webgl2'));
test('a thousand resources made and destroyed leave no native object behind in firefox on webgl2', (t) => leaks(t, 'firefox', 'webgl2'));

// Scenes built and drawn under losses, a few turns to one call of the page, which the harness gives half a minute. The
// first stretch warms; memory is compared over the two after it.
const CALLS = 3, TURNS_A_CALL = 6;

async function soaks(t, kind, backend) {
  const page = await browser(kind);
  await page.goto(variant(t, PAGE));
  await page.eval(`CF.start('${backend}')`);
  let start = null, lost = 0;
  for (let n = 0; n < 3; n++) {
    for (let call = 0; call < CALLS; call++) {
      const got = await page.eval(`CF.soak(${TURNS_A_CALL})`);
      lost += got.lost;
      t.diagnostic(`stretch ${n}: ${got.drawn} drawn, ${got.lost} losses`);
      assert.deepEqual([got.wrong, got.errors], [[], []]);
      assert.deepEqual([got.drawn, got.count], [2 * TURNS_A_CALL, 1]);
    }
    if (n === 0) start = page.memory && await page.memory();
  }
  assert.ok(lost >= 15, `only ${lost} losses`);
  if (start) {
    const end = await page.memory(), grew = end.heap + end.buffers - start.heap - start.buffers;
    t.diagnostic(`heap and buffers grew by ${grew} bytes`);
    assert.ok(grew < SOAK_BOUND, `grew from ${JSON.stringify(start)} to ${JSON.stringify(end)}`);
  }
  if (backend === 'webgpu') {
    // The one in use; every one lost before it has been let go.
    const { made, held } = await page.eval('CF.devicesHeld()');
    assert.ok(made > lost && held === 1, `${held} of ${made} devices are still held`);
  }
  assert.deepEqual(await page.eval('CF.dispose()'), {}, 'left after dispose');
  assert.deepEqual(page.errors, []);
}

test('a long run with the device lost again and again draws right and stays flat in chrome on webgpu', (t) => soaks(t, 'chrome', 'webgpu'));
test('a long run with the device lost again and again draws right and stays flat in chrome on webgl2', (t) => soaks(t, 'chrome', 'webgl2'));
test('a long run with the device lost again and again draws right and stays flat in firefox on webgl2', (t) => soaks(t, 'firefox', 'webgl2'));
