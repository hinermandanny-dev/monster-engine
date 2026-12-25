// The same ten minutes, the same state, in every engine (plan.md section 14, part 9).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { BROWSERS } from '../tools/browser/launch.mjs';
import { variant, browser } from './pages.mjs';
import { proving, drive, PROVING_TICKS, HASH_EVERY, WANDERERS } from '../src/sim/proving/scenario.js';
import { hashState, snapshot, restore } from '../src/sim/state.js';

let reference = null;
function inNode() {
  if (reference) return reference;
  const { sim } = proving();
  reference = [];
  while (sim.tick < PROVING_TICKS) {
    drive(sim, HASH_EVERY);
    reference.push(hashState(sim));
  }
  return reference;
}

for (const kind of BROWSERS) {
  test(`ten simulated minutes give the same ten hashes in node and ${kind}`, async (t) => {
    const bundle = await esbuild.build({ entryPoints: [fileURLToPath(new URL('golden/proving-page.js', import.meta.url))],
      bundle: true, write: false, format: 'iife', target: 'es2022' });
    const page = await browser(kind);
    await page.goto(variant(t, `<!doctype html><meta charset="utf-8"><script>\n${bundle.outputFiles[0].text}</script>`));
    await page.eval('startProving()');
    const expected = inNode();
    assert.equal(expected.length, 10);
    assert.equal(new Set(expected).size, 10, 'the state does not change');
    // One stretch per call, so that no call runs into the driver's time limit; a difference stops at its first hash.
    for (let i = 0; i < expected.length; i++) assert.equal(await page.eval('nextHash()'), expected[i], `after ${(i + 1) * HASH_EVERY} ticks`);
    assert.deepEqual(page.errors, []);
  });
}

test('the proving scenario keeps every part of the simulation busy', () => {
  const { sim, world, resources, queries } = proving({ verify: true });
  let excited = 0;
  for (let i = 0; i < 1500; i++) {
    drive(sim, 1);
    excited = Math.max(excited, queries.excited.count());
  }
  const { born, died, arrived } = resources.tally.data;
  assert.ok(born[0] > 1000 && died[0] > 1000 && arrived[0] > 1000, `born ${born[0]}, died ${died[0]}, arrived ${arrived[0]}`);
  assert.ok(excited > 5, 'nothing changes shape');
  assert.ok(world.ordered.filter((a) => a.count > 0).length >= 4, 'fewer than four archetypes');
  assert.ok(world.live > WANDERERS - 10 && world.live <= WANDERERS, `${world.live} alive`);
  assert.notEqual(resources.wind.data.force[0], 0, 'the input never arrived');
});

test('the proving scenario restored half way goes on to the same state', () => {
  const first = proving(), second = proving();
  drive(first.sim, 900);
  const half = snapshot(first.sim);
  drive(first.sim, 900);
  restore(second.sim, half);
  drive(second.sim, 900);
  assert.equal(hashState(second.sim), hashState(first.sim));
});
