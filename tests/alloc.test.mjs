// Zero bytes per entity update, with a command of input in every tick, measured (plan.md section 14, part 9), in the two engines that can count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { launch } from '../tools/browser/launch.mjs';
import { variant } from './pages.mjs';
import { isClean, SLICES } from './golden/alloc-probe.js';
import { SCALAR } from './golden/kernel-probe.js';
import { vec2, vec3, vec4 } from '../src/core/vec.js';

// The young generation is made large and never collected while counting. Compiling in the background would put the
// compiler's own objects into whichever slice is running when it finishes.
const FLAGS = ['--expose-gc', '--min-semi-space-size=256', '--max-semi-space-size=256', '--no-concurrent-recompilation'];
const NO_INLINING = '--max-inlined-bytecode-size=0';
const child = (flags, what) => JSON.parse(execFileSync(process.execPath,
  [...FLAGS, ...flags, fileURLToPath(new URL('golden/alloc-child.mjs', import.meta.url)), what], { encoding: 'utf8', maxBuffer: 1 << 24 }));

function check(result) {
  const { baseline, attempts, control, churn, live, seen, wind, recorded } = result;
  assert.ok(recorded > 3000, `the recorder was not recording: ${recorded}`);
  assert.equal(baseline.length, SLICES);
  assert.ok(baseline.every((b) => b === baseline[0]), `the empty loop is not steady: ${baseline}`);
  assert.ok(control.every((c) => c - baseline[0] > 4000), `the control's garbage was not seen: ${control}`);
  assert.ok(churn > 500 && live > 900 && seen && wind, `the scenario was not busy: ${JSON.stringify({ churn, live, seen, wind })}`);
  assert.ok(attempts.some((a) => isClean(a, baseline)), `ticks allocate: baseline ${baseline[0]}, slices ${JSON.stringify(attempts)}`);
}

test('a million entity updates allocate nothing in node', () => check(child([], 'ticks')));
test('a million entity updates allocate nothing in node with inlining off', () => check(child([NO_INLINING], 'ticks')));

test('a million entity updates allocate nothing in chrome', async (t) => {
  const bundle = await esbuild.build({ entryPoints: [fileURLToPath(new URL('golden/alloc-probe.js', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'alloc', target: 'es2022' });
  const page = await launch('chrome', { flags: ['--enable-precise-memory-info', `--js-flags=${FLAGS.join(' ')}`] });
  t.after(() => page.close());
  await page.goto(variant(t, `<!doctype html><meta charset="utf-8"><script>\n${bundle.outputFiles[0].text}</script>`));
  check(await page.eval('alloc.probe(() => performance.memory.usedJSHeapSize, gc)'));
  assert.deepEqual(page.errors, []);
});

test('the per-entity functions of core allocate nothing, also with inlining off', () => {
  for (const flags of [[], [NO_INLINING]]) {
    const grown = child(flags, 'kernels');
    assert.ok(Object.keys(grown).length >= 15);
    for (const [size, vec] of Object.entries({ vec2, vec3, vec4 })) {
      for (const name of Object.keys(vec)) assert.ok(`${size}.${name}` in grown || SCALAR.includes(name) || `${size}.${name}` === 'vec2.cross', `${size}.${name} is not measured`);
    }
    // 20,000 calls: one boxed number per call would be at least 240,000 bytes.
    const bad = Object.entries(grown).filter(([, bytes]) => bytes > 2000);
    assert.deepEqual(bad, [], `${flags.join(' ') || 'with inlining'}: ${JSON.stringify(grown)}`);
  }
});
