// Every rule the hardware layer refuses by is one some test meets (plan.md section 16: "each portable rule refused by name
// on both"). The Node tests of the layer are run under V8's block coverage, and each place that refuses must have been
// reached: a rule that fires in a green test was expected by it, so one that is reached is one that is held, and one that is
// not could be deleted with nothing turning red. A new refusal without a row in a test is named here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SOURCES = ['validate', 'passcheck', 'copycheck', 'encoder', 'rhi', 'ring', 'uploads'].map((name) => `src/rhi/${name}.js`);
// The layer's tests that run in Node alone.
const TESTS = ['rhi', 'rhi-encode', 'rhi-frame', 'rhi-copy', 'rhi-compute', 'rhi-webgl2', 'rhi-pipeline', 'rhi-loss', 'rhi-mips',
  'rhi-boot', 'gpu-assets'].map((name) => `tests/${name}.test.mjs`);
// fail(...) and what is made of it, the encoder's shared.refuse(...), and a bare throw.
const SITE = /(?<![\w.])(?:fail|mismatch)\(|\bshared\.refuse\(|throw new RhiError\(/g;

// The places of a source that refuse: where each starts, and its line.
function sites(source) {
  return [...source.matchAll(SITE)].map((m) => ({ at: m.index, line: source.slice(0, m.index).split('\n').length }))
    .filter(({ line }) => !/^\s*\/\/|^const (fail|refuse) =/.test(source.split('\n')[line - 1]));
}

test('every place the hardware layer refuses at is reached by a test', () => {
  const into = mkdtempSync(join(tmpdir(), 'refusals-'));
  try {
    const env = { ...process.env, NODE_V8_COVERAGE: into };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...TESTS], { cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 28 });
    assert.equal(run.status, 0, run.stdout.split('\n').filter((l) => /not ok/.test(l)).join('\n'));
    const wanted = new Map(SOURCES.map((path) => {
      const source = readFileSync(join(root, path), 'utf8');
      return [pathToFileURL(join(root, path)).href, { path, source, sites: sites(source), reached: new Set() }];
    }));
    for (const file of readdirSync(into)) {
      for (const script of JSON.parse(readFileSync(join(into, file), 'utf8')).result) {
        const source = wanted.get(script.url);
        if (!source) continue;
        const ranges = script.functions.flatMap((f) => f.ranges);
        for (const site of source.sites) {
          // The smallest range around a place says how often it ran in this process.
          let best = null;
          for (const r of ranges) {
            if (r.startOffset <= site.at && site.at < r.endOffset && (!best || r.endOffset - r.startOffset < best.endOffset - best.startOffset)) best = r;
          }
          if (best?.count) source.reached.add(site.at);
        }
      }
    }
    const unmet = [...wanted.values()].flatMap(({ path, source, sites: all, reached }) =>
      all.filter((s) => !reached.has(s.at)).map((s) => `${path}:${s.line}: ${source.split('\n')[s.line - 1].trim()}`));
    const count = [...wanted.values()].reduce((n, s) => n + s.sites.length, 0);
    assert.ok(count >= 260, `only ${count} refusals found: the pattern no longer finds them`);
    assert.deepEqual(unmet, []);
  } finally { rmSync(into, { recursive: true, force: true }); }
});
