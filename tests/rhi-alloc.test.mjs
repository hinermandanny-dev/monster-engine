// A warmed frame of 2,000 draws with dynamic offsets, ring and stream ranges, an upload pump and registry.update allocates
// nothing, on either backend (plan.md section 14): golden/frame-probe.js, in a child Node, over the fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SLICES, DRAWS } from './golden/frame-probe.js';

// As alloc.test: nothing is collected while counting, and nothing is compiled in the background.
const FLAGS = ['--expose-gc', '--min-semi-space-size=256', '--max-semi-space-size=256', '--no-concurrent-recompilation'];
const NO_INLINING = '--max-inlined-bytecode-size=0';

function check(flags, backend) {
  const got = JSON.parse(execFileSync(process.execPath, [...FLAGS, ...flags, fileURLToPath(new URL('golden/alloc-child.mjs', import.meta.url)),
    `frame:${backend}`], { encoding: 'utf8', maxBuffer: 1 << 24 }));
  assert.deepEqual([got.errors, got.skipped], [0, 0]);
  assert.ok(DRAWS >= 2000 && got.pages >= 3, `${DRAWS} draws, ${got.pages} pages: the ring did not chain`);
  for (const upload of ['texture', 'buffer']) {
    const { baseline, attempts, control, frames, uploading } = got[upload];
    assert.equal(baseline.length, SLICES);
    assert.ok(baseline.every((b) => b === baseline[0]), `the empty loop is not steady: ${baseline}`);
    assert.ok(control.every((c) => c - baseline[0] > 4000), `the control's garbage was not seen: ${control}`);
    assert.ok(frames >= 40 && uploading === 1, `${frames} frames, ${uploading} uploads under way`);
    assert.ok(attempts.some((a) => a.every((v) => v === baseline[0])), `${upload}: frames allocate: baseline ${baseline[0]}, slices ${JSON.stringify(attempts)}`);
  }
}

for (const backend of ['webgl2', 'webgpu']) {
  test(`a frame of 2,000 draws allocates nothing on ${backend}`, () => check([], backend));
  test(`a frame of 2,000 draws allocates nothing on ${backend} with inlining off`, () => check([NO_INLINING], backend));
}
