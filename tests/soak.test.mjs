// A long run stays flat (plan.md section 14, part 12): ten simulated minutes of the churning scenario under the game's loop,
// and ten of the built page, counted in Chrome after collecting the garbage. Firefox offers no count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { settle } from '../tools/browser/launch.mjs';
import { builtPage, browser, variant } from './pages.mjs';

const MINUTE = 3600;
// Growth allowed from the end of the second minute to the end of the tenth, heap and array buffers together. The recording
// is bounded (two keyframes and their input, both there by the end of the second minute); a leak of 40 bytes a tick is past
// this.
const BOUND = 1_000_000;
const total = (m) => m.heap + m.buffers;

test('ten simulated minutes of churn under the game loop leave the memory flat', async (t) => {
  const bundle = await esbuild.build({ entryPoints: [fileURLToPath(new URL('golden/soak-probe.js', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'probe', target: 'es2022' });
  const page = await browser('chrome');
  await page.goto(variant(t, `<!doctype html><meta charset="utf-8"><script>\n${bundle.outputFiles[0].text}\nwindow.run = probe.soak();</script>`));
  await page.eval(`run.until(${2 * MINUTE})`);
  const start = await page.memory();
  let end = start, said;
  for (let minute = 3; minute <= 10; minute++) {
    said = await page.eval(`run.until(${minute * MINUTE})`);
    end = await page.memory();
    t.diagnostic(`minute ${minute}: heap ${end.heap}, buffers ${end.buffers}, ${JSON.stringify(said)}`);
  }
  assert.equal(said.tick, 10 * MINUTE);
  assert.ok(said.live > 900 && said.keyframe >= 8 * MINUTE && said.inputs > MINUTE, `the run was not busy: ${JSON.stringify(said)}`);
  assert.ok(total(end) - total(start) < BOUND, `grew from ${JSON.stringify(start)} to ${JSON.stringify(end)}`);
  assert.deepEqual(page.errors, []);
});

test('ten simulated minutes of the built page leave the memory flat', async (t) => {
  const built = await builtPage(t), page = await browser('chrome');
  await page.goto(built.url);
  // Eight times the speed: ten minutes of ticks in 75 s of looking on.
  for (let i = 0; i < 3; i++) await page.eval('dispatchEvent(new KeyboardEvent("keydown", { code: "BracketRight" }))');
  assert.equal(await page.eval('ME.clock.scale'), 8);
  const reach = async (tick) => {
    for (let i = 0; i < 600 && await page.eval('ME.sim.tick') < tick; i++) await settle(page, 500);
    assert.ok(await page.eval('ME.sim.tick') >= tick, `the page did not get to tick ${tick}`);
  };
  await reach(2 * MINUTE);
  assert.equal(await page.eval('ME.panel.get("determinism")'), 'match');
  assert.match(await page.eval('ME.panel.get("workers")'), /^\d in use$/);
  const start = await page.memory();
  await reach(10 * MINUTE);
  const end = await page.memory();
  t.diagnostic(`heap ${start.heap} -> ${end.heap}, buffers ${start.buffers} -> ${end.buffers}`);
  assert.ok(total(end) - total(start) < BOUND, `grew from ${JSON.stringify(start)} to ${JSON.stringify(end)}`);
  assert.equal(await page.eval('ME.fault()'), null);
  assert.deepEqual(page.console, []);
});
