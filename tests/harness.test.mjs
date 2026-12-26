// The browsers the tests run in have the graphics the tests take for granted: Chrome WebGPU and WebGL2 on SwiftShader,
// Firefox WebGL2 on llvmpipe. Each picture is read from the screen, since a canvas can draw well and show nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSERS, launch, settle } from '../tools/browser/launch.mjs';
import { deflateSync, crc32 } from 'node:zlib';
import { encodePng, decodePng, pixel } from '../tools/png.mjs';
import { browser, variant } from './pages.mjs';

const PAGE = '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="64" height="64"></canvas>';
const COLOR = [51, 153, 204, 255], CLEAR = '0.2, 0.6, 0.8, 1';

async function shown(page) {
  await settle(page, 500);
  return pixel(decodePng(await page.screenshot()), 32, 32);
}
const near = (got, want) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= 2), `the screen shows ${got}, not ${want}`);

// Draws on every frame for a while, as a game does, then says what drew it.
const WEBGPU = `(async () => {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  let lost = '';
  device.lost.then((info) => { lost = info.message || info.reason; });
  const context = document.querySelector('canvas').getContext('webgpu');
  context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
  for (let i = 0; i < 5; i++) {
    const encoder = device.createCommandEncoder();
    encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [${CLEAR}] }] }).end();
    device.queue.submit([encoder.finish()]);
    await new Promise(requestAnimationFrame);
  }
  const info = adapter.info;
  return { name: [info.vendor, info.architecture, info.device, info.description].join(' '), lost };
})()`;
const WEBGL2 = `(async () => {
  const gl = document.querySelector('canvas').getContext('webgl2');
  if (!gl) return null;
  for (let i = 0; i < 5; i++) {
    gl.clearColor(${CLEAR});
    gl.clear(gl.COLOR_BUFFER_BIT);
    await new Promise(requestAnimationFrame);
  }
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  return { name: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER), lost: gl.isContextLost() };
})()`;

async function draws(t, kind, code, driver) {
  const page = await browser(kind);
  await page.goto(variant(t, PAGE));
  const got = await page.eval(code);
  assert.ok(got, 'no such API');
  assert.match(got.name, driver);
  assert.ok(!got.lost, `the device was lost: ${got.lost}`);
  near(await shown(page), COLOR);
  assert.deepEqual(page.errors, []);
}

test('Chrome has WebGPU on SwiftShader and shows what it draws', (t) => draws(t, 'chrome', WEBGPU, /swiftshader/i));
test('Chrome has WebGL2 on SwiftShader and shows what it draws', (t) => draws(t, 'chrome', WEBGL2, /SwiftShader/));
test('Firefox has WebGL2 on llvmpipe and shows what it draws', (t) => draws(t, 'firefox', WEBGL2, /llvmpipe/));

// The plain headless browser: where the "no graphics" screen is tested.
for (const kind of BROWSERS) {
  test(`no graphics without the settings of the harness in ${kind}`, async (t) => {
    const page = await launch(kind);
    t.after(() => page.close());
    await page.goto(variant(t, PAGE));
    assert.deepEqual(await page.eval(`(async () => [document.createElement('canvas').getContext('webgl2') === null,
      !(await navigator.gpu?.requestAdapter())])()`), [true, true]);
  });
}

test('a picture written as PNG reads back byte for byte, and a damaged one is refused', () => {
  const rgba = Uint8Array.from({ length: 5 * 3 * 4 }, (_, i) => (i * 37) & 255);
  const file = encodePng(5, 3, rgba);
  assert.deepEqual(decodePng(file), { width: 5, height: 3, data: rgba });
  assert.throws(() => encodePng(5, 4, rgba), /needs 80 bytes/);
  assert.throws(() => decodePng(Buffer.from('not a picture at all')), /not a PNG/);
  const damaged = Buffer.from(file);
  damaged[damaged.length - 20] ^= 1;
  assert.throws(() => decodePng(damaged), /damaged/);
});

// A browser's encoder filters its rows in ways ours never does.
test('a screenshot of a gradient decodes to the gradient', async (t) => {
  const page = await browser('chrome');
  await page.goto(variant(t, `<!doctype html><body style="margin:0"><canvas width="256" height="64"></canvas><script>
    const c = document.querySelector('canvas').getContext('2d');
    for (let x = 0; x < 256; x++) for (let y = 0; y < 64; y++) { c.fillStyle = 'rgb(' + x + ',' + 4 * y + ',' + (x ^ y) + ')'; c.fillRect(x, y, 1, 1); }
  </script>`));
  await settle(page, 300);
  const picture = decodePng(await page.screenshot());
  let wrong = 0;
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 256; x++) {
      const [r, g, b] = pixel(picture, x, y);
      if (Math.abs(r - x) > 2 || Math.abs(g - 4 * y) > 2 || Math.abs(b - (x ^ y)) > 2) wrong++;
    }
  }
  assert.equal(wrong, 0);
});

// Our encoder writes rows as they are. Others filter each row against its neighbours, five ways.
test('a PNG with each of the five row filters decodes to the picture', () => {
  const width = 4, height = 5, picture = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 71 + 13 * (i % 5)) & 255);
  const stride = width * 3, raw = [];
  const at = (x, y) => (x < 0 || y < 0 ? 0 : picture[y * stride + x]);
  for (let y = 0; y < height; y++) {
    const filter = y;   // none, left, up, average, Paeth
    raw.push(filter);
    for (let i = 0; i < stride; i++) {
      const a = at(i - 3, y), b = at(i, y - 1), c = at(i - 3, y - 1), p = a + b - c;
      const nearest = [a, b, c].reduce((best, v) => (Math.abs(p - v) < Math.abs(p - best) ? v : best));
      raw.push((at(i, y) - [0, a, b, (a + b) >> 1, nearest][filter]) & 255);
    }
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), data.length + 8);
    return out;
  };
  const header = Buffer.from([0, 0, 0, width, 0, 0, 0, height, 8, 2, 0, 0, 0]);
  const file = Buffer.concat([encodePng(1, 1, new Uint8Array(4)).subarray(0, 8), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(raw))), chunk('IEND', Buffer.alloc(0))]);
  const got = decodePng(file);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) assert.deepEqual(pixel(got, x, y), [...picture.subarray((y * width + x) * 3, (y * width + x) * 3 + 3), 255], `${x}, ${y}`);
});
