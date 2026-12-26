import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build, assertSize, MAX_BYTES } from '../tools/build.mjs';
import { tree } from './fixture.mjs';
import { proving, drive } from '../src/sim/proving/scenario.js';
import { hashState } from '../src/sim/state.js';

const real = fileURLToPath(new URL('..', import.meta.url));
// A copy of the source somewhere else, so a path that leaks into the page shows as a difference.
const copy = (t) => { const root = tree(t); cpSync(join(real, 'src'), join(root, 'src'), { recursive: true }); return root; };
const page = async (root, options) => { const r = await build({ root, ...options }); return { ...r, html: readFileSync(r.out, 'utf8') }; };
const scriptsOf = (html) => [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)].map((m) => m[1]);
// Runs the page's scripts against a stand-in DOM that only remembers what was put into it; browser behaviour is file.test's job.
function run(html, globals = {}) {
  const element = () => ({ textContent: '', style: {}, hidden: false, appendChild: (c) => c, insertBefore: (c) => c, setAttribute() {}, addEventListener() {} });
  const byId = { status: element(), panel: element() };
  const context = vm.createContext({
    document: { getElementById: (id) => byId[id] ?? null, createElement: element, body: element(), addEventListener() {} },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    navigator: { userAgent: 'none' }, location: { search: '' }, performance: { now: () => 0 }, setTimeout: () => 0, clearTimeout() {}, structuredClone, URLSearchParams, addEventListener() {}, ...globals,
  });
  context.window = context;
  for (const s of scriptsOf(html)) vm.runInContext(s, context);
  return byId.status.textContent;
}

test('two builds from two directories at two times are byte-equal', async (t) => {
  const a = await page(copy(t));
  await new Promise((done) => setTimeout(done, 20));
  const b = await page(copy(t));
  assert.equal(a.html, b.html);
  assert.ok(!a.html.includes('me-fixture-'), 'a build path is in the page');
});

test('the page forbids the network and names no outside address', async (t) => {
  const { html } = await page(copy(t));
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html);
  assert.ok(policy, 'no policy');
  assert.match(policy[1], /(^|; )default-src 'none'(;|$)/);
  assert.doesNotMatch(policy[1], /https?:|\*|'self'|'unsafe-eval'/);
  assert.ok(policy.index < html.indexOf('<style') && policy.index < html.indexOf('<script'), 'the policy must come before what it governs');
  assert.doesNotMatch(html, /https?:\/\/|(src|href)\s*=\s*["'](?!data:)|url\(\s*["']?(?!data:)/);
});

test('the built script runs and shows its build id', async (t) => {
  const r = await page(copy(t));
  assert.match(r.id, /^[0-9a-f]{12}$/);
  assert.equal(run(r.html), `Monster Engine, build ${r.id}`);
});

test('the page carries the hash of the first 600 ticks of the proving scenario', async (t) => {
  const r = await page(copy(t));
  const { sim } = proving();
  drive(sim, 600);
  assert.equal(r.proof, hashState(sim));
  assert.ok(r.html.includes(`"${r.proof}"`), 'the hash is not in the page');
});

test('a big-endian machine is refused in words', async (t) => {
  const { html } = await page(copy(t));
  // A view of two bytes shows them the other way round; every other array is as ever, for modules make their tables with
  // them as they are loaded.
  class Swapped extends Uint8Array {
    constructor(...of) {
      super(...of);
      if (of[0]?.byteLength === 2 && this[0] === 1) this.reverse();
    }
  }
  assert.match(run(html, { Uint8Array: Swapped }), /big-endian/);
});

test('the build id follows the input bytes and the mode, not the line endings', async (t) => {
  const root = copy(t), first = (await page(root)).id;
  assert.notEqual((await page(root, { dev: true })).id, first);
  const template = join(root, 'src/app/page.html');
  writeFileSync(template, readFileSync(template, 'utf8').replace(/\n/g, '\r\n'));
  const crlf = await page(root);
  assert.equal(crlf.id, first);
  assert.ok(!crlf.html.includes('\r'));
  appendFileSync(join(root, 'src/core/endian.js'), '// changed\n');
  assert.notEqual((await page(root)).id, first);
});

test('text that would break out of the inline script fails the build', async (t) => {
  const root = copy(t);
  appendFileSync(join(root, 'src/app/main.js'), "status.title = '<!-- x';\n");
  await assert.rejects(build({ root }), /cannot be inlined/);
});

test('a page over the size limit is refused', () => {
  assert.doesNotThrow(() => assertSize(MAX_BYTES));
  assert.throws(() => assertSize(MAX_BYTES + 1), /over the limit/);
});
