// The built page brings its graphics up (plan.md sections 10 and 11): the backend it takes and why, the self-check, the
// screen, the size of the window, a device lost while the game runs, and what a saved report says about all of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BROWSERS, launch, until, settle } from '../tools/browser/launch.mjs';
import { decodePng, encodePng, pixel } from '../tools/png.mjs';
import { builtPage, browser, variant } from './pages.mjs';

const CLEAR = [16, 20, 28];
const UP = 'ME.graphics.graphics !== null';
const SHOWN = `(${UP} && ME.graphics.graphics.rhi.canvas.style.visibility === '')`;
const boot = (page) => page.eval('ME.graphics.graphics.describe().boot');
// A script that runs before the program's own: how a driver that does not do its work is made.
const before = (html, code) => html.replace('<script>', () => `<script>\n${code}\n</script>\n<script>`);
// A page background that is not the game's colour, so that what is seen of that colour was drawn.
const onRed = (html) => html.replace('background: #10141c;', 'background: #c00000;');

async function seen(page, name) {
  const shot = decodePng(await page.screenshot());
  if (name) {
    mkdirSync(fileURLToPath(new URL('../dist/conformance/', import.meta.url)), { recursive: true });
    writeFileSync(fileURLToPath(new URL(`../dist/conformance/${name}.png`, import.meta.url)), encodePng(shot.width, shot.height, shot.data));
  }
  // A corner no text reaches.
  return pixel(shot, shot.width - 40, shot.height - 10).slice(0, 3);
}
const near = (got, want) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= 2), `the screen shows ${got}, not ${want}`);

async function running(t, kind, query = '', change = (html) => html) {
  const built = await builtPage(t), page = await browser(kind);
  await page.goto(`${variant(t, change(built.html))}${query}`);
  // A fault screen ends the wait too: what failed is then said at once.
  await until(page, `${SHOWN} || ME.fault() !== null`, 'the graphics never came up', 30_000);
  assert.equal(await page.eval('ME.fault()'), null);
  return page;
}

const CONFIGURATIONS = [
  { kind: 'chrome', query: '', backend: 'webgpu', label: /^WebGPU \(WebGPU is there\)$/, on: 'webgpu in chrome' },
  { kind: 'chrome', query: '?backend=webgl2', backend: 'webgl2', label: /^WebGL2 \(asked for\)$/, on: 'webgl2 in chrome' },
  { kind: 'firefox', query: '', backend: 'webgl2', label: /^WebGL2 \(WebGPU: this browser has no WebGPU\)$/, on: 'webgl2 in firefox' },
];

async function clean(t, { kind, query, backend, label }) {
  const page = await running(t, kind, query, onRed);
  await settle(page);
  assert.match(await page.eval('ME.panel.get("graphics")'), label);
  assert.match(await page.eval('ME.panel.get("adapter")'), /(swiftshader|llvmpipe).*\(software\)$/i);
  assert.equal(await page.eval('ME.panel.get("graphics state")'), 'ready');
  const { steps, tried } = await boot(page);
  assert.equal(steps.length, 7);
  assert.deepEqual(steps.filter((s) => !s.ok), []);
  assert.deepEqual(tried.map((x) => x.code), kind === 'firefox' ? ['no-webgpu'] : []);
  assert.equal(await page.eval('ME.graphics.graphics.rhi.backend'), backend);
  // Nothing of the check is left behind.
  assert.equal(await page.eval('ME.graphics.graphics.rhi.report().count'), 0);
  near(await seen(page, `screen-page-${kind}-${backend}`), CLEAR);
  assert.equal(await page.eval('ME.fault()'), null);
  assert.deepEqual(page.console, []);
}
test('a clean start passes its self-check, shows the cleared screen and prints nothing on webgpu in chrome', (t) => clean(t, CONFIGURATIONS[0]));
test('a clean start passes its self-check, shows the cleared screen and prints nothing on webgl2 in chrome', (t) => clean(t, CONFIGURATIONS[1]));
test('a clean start passes its self-check, shows the cleared screen and prints nothing on webgl2 in firefox', (t) => clean(t, CONFIGURATIONS[2]));

test('a WebGPU that draws nothing is given up for WebGL2, and the step that failed is named', async (t) => {
  const page = await running(t, 'chrome', '', (html) => onRed(before(html, 'GPURenderPassEncoder.prototype.drawIndexed = function () {};')));
  await settle(page);
  assert.match(await page.eval('ME.panel.get("graphics")'), /^WebGL2 \(WebGPU: the self-check failed at "textured triangle, uniform at a dynamic offset": expected 0,255,0,255, got 0,0,255,255\)$/);
  const { tried, steps } = await boot(page);
  assert.deepEqual(tried.map((x) => [x.backend, x.code]), [['webgpu', 'probe']]);
  assert.deepEqual(tried[0].steps.filter((s) => !s.ok).map((s) => s.name).slice(0, 2), ['textured triangle, uniform at a dynamic offset', 'depth test']);
  assert.ok(steps.every((s) => s.ok));
  assert.ok(page.console.some((m) => m.text.includes('rhi/backend-refused')), JSON.stringify(page.console));
  // The canvas that had been given to WebGPU was replaced, and the new one is the one on screen.
  assert.equal(await page.eval('[document.querySelectorAll("canvas").length, ME.graphics.graphics.rhi.canvas === document.getElementById("screen")].join()'), '1,true');
  near(await seen(page), CLEAR);
});

// The one call of a browser that is left unanswered is the one the report names, while it waits and after.
test('a requestAdapter that never answers is given up for WebGL2, and the report says what was waited for', async (t) => {
  const built = await builtPage(t), page = await browser('chrome');
  await page.goto(variant(t, before(built.html, 'navigator.gpu.requestAdapter = () => new Promise(() => {});')));
  await until(page, 'ME.graphics && ME.report().includes(\'"doing": "webgpu: requestAdapter"\')', 'the report does not say what is waited for');
  await until(page, `${SHOWN} || ME.fault() !== null`, 'the graphics never came up', 30_000);
  assert.equal(await page.eval('ME.fault()'), null);
  assert.equal(await page.eval('ME.panel.get("graphics")'), 'WebGL2 (WebGPU: requestAdapter gave no answer in 10 s)');
  assert.ok(page.console.some((m) => m.text.includes('requestAdapter gave no answer')), JSON.stringify(page.console));
});

async function fatal(t, page, html, query = '') {
  await page.goto(`${variant(t, html)}${query}`);
  // Graphics that come up end the wait too: there will be no fault screen then.
  await until(page, `ME.fault() !== null || ${SHOWN}`, 'no fault screen', 20_000);
  assert.notEqual(await page.eval('ME.fault()'), null, 'the graphics came up: there is no fault screen');
  return { fault: await page.eval('ME.fault()'), report: await page.eval('ME.report()') };
}

test('a WebGL2 whose picture never reaches the canvas ends on the fault screen, with each step in the report', async (t) => {
  const built = await builtPage(t), page = await browser('chrome');
  // Only the draw that shows the surface uses it here: everything drawn offscreen is right.
  const html = before(built.html, `const draw = WebGL2RenderingContext.prototype.drawArrays;
    WebGL2RenderingContext.prototype.drawArrays = function () {};`);
  const { fault, report } = await fatal(t, page, html, '?backend=webgl2');
  assert.equal(fault.kind, 'fatal');
  assert.match(fault.message, /cannot draw here\. WebGL2: the self-check failed at "on the canvas: clear"/);
  assert.match(report, /"name": "on the canvas: depth test"/);
  // The report names the machine it could not draw on.
  assert.match(report, /"renderer": "[^"]+"/);
  assert.match(report, /"textureSize2d": \d{4}/);
  assert.match(report, /"MAX_TEXTURE_SIZE": \d{4}/);
  assert.match(report, /"name": "depth test",\s*"expected": \[\s*255,\s*255,\s*0,\s*255\s*\],\s*"got": \[\s*255,\s*255,\s*0,\s*255\s*\],\s*"ok": true/);
});

for (const kind of BROWSERS) {
  test(`a browser without graphics is told so, with both reasons, in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await launch(kind);
    t.after(() => page.close());
    const { fault, report } = await fatal(t, page, built.html);
    assert.equal(fault.kind, 'fatal');
    assert.match(fault.message, /^RhiError: |cannot draw here\. WebGPU: .+; WebGL2: this browser gives no WebGL2 context$/);
    assert.match(report, /"tried"/);
    assert.match(await page.eval('document.getElementById("fault").textContent'), /The program cannot continue/);
  });
}

async function resized(t, { kind, query }) {
  const page = await running(t, kind, query, onRed);
  // Each change of the canvas's size empties it: a frame must be drawn before the task that made the change ends.
  await page.eval(`(() => {
    const canvas = ME.graphics.graphics.rhi.canvas, width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
    const height = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'height');
    window.sizes = { changes: 0, blank: 0 };
    let drawn = true;
    const rhi = ME.graphics.graphics.rhi, submit = rhi.queue.submit;
    rhi.queue.submit = (list) => { drawn = true; submit(list); };
    Object.defineProperty(canvas, 'height', { get() { return height.get.call(this); }, set(v) {
      height.set.call(this, v);
      sizes.changes++;
      drawn = false;
      // A microtask runs when the callback that resized returns: a timer may be overtaken by the next animation frame, which
      // on a busy machine then draws over the emptied canvas before anybody has asked.
      queueMicrotask(() => { if (!drawn) sizes.blank++; });
    } });
    canvas.style.width = '50%';
    canvas.style.height = '75%';
  })()`);
  await until(page, 'sizes.changes > 0', 'the canvas was never resized');
  await settle(page);
  const [width, height, wantWidth, wantHeight] = await page.eval(`(() => { const c = ME.graphics.graphics.rhi.canvas, box = c.getBoundingClientRect();
    return [c.width, c.height, box.width * devicePixelRatio, box.height * devicePixelRatio]; })()`);
  assert.ok(Math.abs(width - wantWidth) <= 1 && Math.abs(height - wantHeight) <= 1, `${width}x${height}, not ${wantWidth}x${wantHeight}`);
  assert.equal(await page.eval('ME.panel.get("picture")'), `${width}x${height}`);
  assert.equal(await page.eval('sizes.blank'), 0);
  await page.eval("ME.graphics.graphics.rhi.canvas.style.width = ME.graphics.graphics.rhi.canvas.style.height = '100%'");
  await settle(page);
  near(await seen(page), CLEAR);
  assert.equal(await page.eval('ME.fault()'), null);
}
test('a new window size reaches the picture within the frame that draws it on webgpu in chrome', (t) => resized(t, CONFIGURATIONS[0]));
test('a new window size reaches the picture within the frame that draws it on webgl2 in chrome', (t) => resized(t, CONFIGURATIONS[1]));
test('a new window size reaches the picture within the frame that draws it on webgl2 in firefox', (t) => resized(t, CONFIGURATIONS[2]));

async function lost(t, { kind, query }) {
  const page = await running(t, kind, query, onRed);
  await page.eval(`(() => {
    const { rhi, registry } = ME.graphics.graphics;
    window.seen = [];
    window.loads = 0;
    rhi.onLost(() => seen.push(['lost', ME.clock.paused, ME.panel.get('graphics state')]));
    rhi.onRestore(() => seen.push(['restored', ME.clock.paused, ME.panel.get('graphics state')]));
    window.handle = registry.acquire('gpu-buffer', 'numbers', { label: 'numbers', usage: 32, data: () => (loads++, new Float32Array([1, 2, 3, 4])) });
  })()`);
  await until(page, 'ME.graphics.graphics.registry.state(handle) === "ready"', 'the asset never loaded');
  const tick = await page.eval('ME.sim.tick');
  await page.eval('ME.graphics.graphics.rhi.debug.lose()');
  await until(page, 'seen.length === 2 && ME.graphics.graphics.registry.state(handle) === "ready" && loads === 2', 'not brought back', 30_000);
  assert.deepEqual(await page.eval('seen'), [['lost', true, 'lost (' + (await page.eval('ME.graphics.graphics.describe().losses[0].reason')) + '), bringing it back'],
    ['restored', false, 'ready']]);
  await until(page, `ME.sim.tick > ${tick + 10}`, 'the simulation did not go on');
  near(await seen(page), CLEAR);
  // A game the player had paused stays paused.
  await page.eval('(dispatchEvent(new KeyboardEvent("keydown", { code: "KeyP" })), ME.graphics.graphics.rhi.debug.lose())');
  await until(page, 'seen.length === 4', 'not brought back', 30_000);
  assert.equal(await page.eval('ME.clock.paused'), true);
  assert.equal(await page.eval('ME.fault()'), null);
}
test('a device lost in play stops the simulation until it is back, and assets are loaded again on webgpu in chrome', (t) => lost(t, CONFIGURATIONS[0]));
test('a device lost in play stops the simulation until it is back, and assets are loaded again on webgl2 in chrome', (t) => lost(t, CONFIGURATIONS[1]));
test('a device lost in play stops the simulation until it is back, and assets are loaded again on webgl2 in firefox', (t) => lost(t, CONFIGURATIONS[2]));

// The second loss comes while the first is being made good, as an asset is written again: the game was running before the
// first, and has to be running after the last.
test('a device lost again while it is brought back leaves a running game running', async (t) => {
  const page = await running(t, 'chrome', '?backend=webgl2');
  await page.eval(`(() => {
    const { rhi, registry } = ME.graphics.graphics;
    window.loads = 0;
    const numbers = new Float32Array([1, 2, 3, 4]);
    window.handle = registry.acquire('gpu-buffer', 'numbers', { label: 'numbers', usage: 32, data: () => {
      if (++loads !== 2) return numbers;
      // The restore is held until the loss has been heard of, so that it comes in the middle of this one.
      const heard = new Promise((done) => { const off = rhi.onLost(() => { off(); done(numbers); }); });
      rhi.debug.lose();
      return heard;
    } });
  })()`);
  await until(page, 'ME.graphics.graphics.registry.state(handle) === "ready"', 'the asset never loaded');
  await page.eval('ME.graphics.graphics.rhi.debug.lose()');
  await until(page, 'loads === 3 && ME.graphics.graphics.rhi.state === "ready"', 'not brought back', 30_000);
  assert.deepEqual(await page.eval('ME.graphics.graphics.describe().losses.map((l) => l.during)'), ['ready', 'restoring']);
  assert.equal(await page.eval('ME.clock.paused'), false);
});

// A context that does not come back takes its canvas with it: the one in its place is the one whose size is followed.
test('a canvas that had to be replaced is followed when the window changes', async (t) => {
  const page = await running(t, 'chrome', '?backend=webgl2');
  await page.eval('(window.old = ME.graphics.graphics.rhi.canvas, ME.graphics.graphics.rhi.debug.lose({ restore: false }))');
  await until(page, 'ME.graphics.graphics.rhi.canvas !== old && ME.graphics.graphics.rhi.state === "ready"', 'the canvas was not replaced', 30_000);
  await page.eval("ME.graphics.graphics.rhi.canvas.style.width = '50%'");
  const wanted = 'Math.abs(ME.graphics.graphics.rhi.canvas.width - ME.graphics.graphics.rhi.canvas.getBoundingClientRect().width * devicePixelRatio) <= 1';
  await until(page, wanted, 'the new canvas keeps the size it had', 5000);
});

async function dead(t, { kind, query, backend }) {
  const page = await running(t, kind, query);
  for (let i = 0; i < 4; i++) {
    await until(page, 'ME.graphics.graphics.rhi.state === "ready"', 'never ready again', 60_000);
    await page.eval('ME.graphics.graphics.rhi.debug.lose()');
    await until(page, `ME.graphics.graphics.describe().losses.length === ${i + 1}`, 'the loss was not heard of', 60_000);
  }
  await until(page, 'ME.fault() !== null', 'no fault screen');
  assert.match((await page.eval('ME.fault()')).message, /cannot be brought back: lost 4 times/);
  const links = await page.eval('[...document.querySelectorAll("#fault a")].map((a) => [a.textContent, new URL(a.href).search])');
  assert.deepEqual(links, [['Reload the page', query], ...(backend === 'webgpu' ? [['Reload with WebGL2', '?backend=webgl2']] : [])]);
  assert.equal(await page.eval('ME.loop.running'), false);
}
test('graphics that keep being lost end on the fault screen with a way to reload on webgpu in chrome', (t) => dead(t, CONFIGURATIONS[0]));
test('graphics that keep being lost end on the fault screen with a way to reload on webgl2 in chrome', (t) => dead(t, CONFIGURATIONS[1]));
test('graphics that keep being lost end on the fault screen with a way to reload on webgl2 in firefox', (t) => dead(t, CONFIGURATIONS[2]));

// A driver that draws rightly and raises all the same. Without `validate`, as shipped, only the self-check's own question
// finds it.
test('a driver that raises errors while drawing rightly is refused by the self-check in chrome', async (t) => {
  const built = await builtPage(t), page = await browser('chrome');
  const raising = before(built.html, `const real = WebGL2RenderingContext.prototype.drawElementsInstanced, plain = WebGL2RenderingContext.prototype.drawElements;
    for (const [name, draw] of [['drawElementsInstanced', real], ['drawElements', plain]]) {
      WebGL2RenderingContext.prototype[name] = function (...a) { draw.apply(this, a); this.enable(0); };
    }`);
  await page.goto(`${variant(t, raising)}?backend=webgl2`);
  await until(page, 'ME.fault() !== null', 'the raising driver was taken', 30_000);
  const said = await page.eval('ME.report()');
  assert.match(said, /failed at \\?"no error from the driver\\?"/);
  assert.match(said, /GL error 0x500/);
});

async function reported(t, { kind, query, backend }) {
  const page = await running(t, kind, query);
  await page.eval(`(() => { try { ME.graphics.graphics.rhi.createBuffer({ label: 'a buffer of no size', size: -1, usage: 8 }); } catch {} })()`);
  const report = await page.eval('ME.report()');
  assert.match(report, /^Report, no fault\n/);
  const said = JSON.parse(report.slice(report.indexOf('graphics: {') + 10, report.lastIndexOf('\n}') + 2));
  assert.equal(said.backend, backend);
  assert.ok(said.reason && said.info.vendor !== undefined && said.pixelRatio > 0 && said.surface.width > 1 && said.surface.format);
  assert.ok(said.limits.textureSize2d >= 4096 && said.features.length > 0 && said.validating === false);
  assert.equal(said.boot.steps.length, 7);
  // All the driver has, not only what was asked for; every limit WebGL2 names.
  assert.ok(said.features.every((f) => said.supported.features.includes(f)) && said.supported.features.length >= said.features.length);
  assert.ok(Object.keys(said.supported.limits).length >= (backend === 'webgl2' ? 39 : 25), Object.keys(said.supported.limits).join());
  assert.equal(said.errorCount, 1);
  assert.ok(said.log.some((entry) => entry.message.includes('a buffer of no size')), JSON.stringify(said.log));
  assert.deepEqual([said.resources.count, said.pipelines.failed, said.stats.skippedDraws], [0, [], 0]);
}
test('a report with nothing thrown says what the graphics are and what went wrong on webgpu in chrome', (t) => reported(t, CONFIGURATIONS[0]));
test('a report with nothing thrown says what the graphics are and what went wrong on webgl2 in chrome', (t) => reported(t, CONFIGURATIONS[1]));
test('a report with nothing thrown says what the graphics are and what went wrong on webgl2 in firefox', (t) => reported(t, CONFIGURATIONS[2]));

async function suite(t, { kind, query, backend }) {
  const page = await running(t, kind, `${query}${query ? '&' : '?'}conformance&validate`);
  await until(page, "/right/.test(document.querySelector('#conformance h2')?.textContent)", 'the suite never ended', 120_000);
  const skipped = backend === 'webgpu' ? 0 : 1;
  assert.equal(await page.eval("document.querySelector('#conformance h2').textContent"), `Conformance: ${29 - skipped} right, 0 wrong, ${skipped} not run here`);
  assert.equal(await page.eval('ME.graphics.graphics.describe().validating'), true);
  // Every picture is one the browser could read, and the orientation scene's is the right way up.
  await until(page, "[...document.images].every((i) => i.complete)", 'pictures never loaded');
  assert.ok(await page.eval("document.images.length >= 40 && [...document.images].every((i) => i.naturalWidth > 0)"));
  await page.eval("document.querySelector('img[alt^=\"orientation\"]').scrollIntoView()");
  await settle(page);
  const at = await page.eval("(() => { const r = document.querySelector('img[alt^=\"orientation\"]').getBoundingClientRect(); return [r.x, r.y, devicePixelRatio]; })()");
  const shot = decodePng(await page.screenshot());
  const colour = (x, y) => pixel(shot, Math.round((at[0] + x * 2) * at[2]), Math.round((at[1] + y * 2) * at[2])).slice(0, 3);
  near(colour(2, 2), [255, 0, 0]);
  near(colour(8, 40), [0, 255, 0]);
  near(colour(2, 61), [255, 255, 0]);
  assert.equal(await page.eval('ME.fault()'), null);
}
test('?conformance shows every scene with its pictures, all right, on webgpu in chrome', (t) => suite(t, CONFIGURATIONS[0]));
test('?conformance shows every scene with its pictures, all right, on webgl2 in chrome', (t) => suite(t, CONFIGURATIONS[1]));
test('?conformance shows every scene with its pictures, all right, on webgl2 in firefox', (t) => suite(t, CONFIGURATIONS[2]));
