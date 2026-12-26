// Headless Chrome over the DevTools protocol on a pipe: no port, no dependency.
import { findBinary, start, protocol, within, asJson, fromJson } from './common.mjs';

// WebGPU and WebGL2, both on SwiftShader. Without --use-vulkan and --use-angle offscreen WebGPU still works, but the first
// use of a canvas loses the device.
export const CHROME_GPU = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-webgpu-adapter=swiftshader',
  '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

export async function launchChrome({ bin = process.env.CHROME_BIN, flags = [] } = {}) {
  const path = findBinary(bin, ['google-chrome', 'chromium', 'chromium-browser']);
  // The sandbox is off because build machines often forbid it; only this repository's own pages are loaded.
  const browser = start(path, (profile) => ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-sandbox',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', ...flags, 'about:blank'],
  ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']);
  const log = { console: [], errors: [], requests: [] };
  let loaded = () => {};
  const rpc = protocol((m) => browser.child.stdio[3].write(`${JSON.stringify(m)}\0`), (method, p) => {
    if (method === 'Page.loadEventFired') loaded();
    else if (method === 'Network.requestWillBeSent') log.requests.push(p.request.url);
    else if (method === 'Runtime.consoleAPICalled') log.console.push({ level: p.type, text: p.args.map((a) => a.value ?? a.description).join(' ') });
    else if (method === 'Log.entryAdded') log.console.push({ level: p.entry.level, text: p.entry.text });
    else if (method === 'Runtime.exceptionThrown') {
      const text = p.exceptionDetails.exception?.description ?? p.exceptionDetails.text;
      log.errors.push(text); log.console.push({ level: 'error', text });
    }
  });
  let buffer = '';
  browser.child.stdio[4].setEncoding('utf8').on('data', (chunk) => {
    const parts = (buffer + chunk).split('\0');
    buffer = parts.pop();
    for (const part of parts) rpc.receive(part);
  });
  for (const s of [browser.child.stdio[3], browser.child.stdio[4]]) s.on('error', () => {});
  browser.exited.then(() => rpc.fail('the browser exited'));
  try {
    const { targetId } = await rpc.call('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await rpc.call('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => rpc.call(method, params, { sessionId });
    for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await call(`${domain}.enable`);
    const evaluate = async (expression) => {
      const r = await call('Runtime.evaluate', { expression: asJson(expression), awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return fromJson(r.result.value);
    };
    // Bytes in use after collecting the garbage: the script heap and the stores behind typed arrays, which are not in it.
    const memory = async () => {
      await call('HeapProfiler.collectGarbage');
      const { usedSize, backingStorageSize } = await call('Runtime.getHeapUsage');
      if (!(backingStorageSize >= 0)) throw new Error('this Chrome does not say what its array buffers hold');
      return { heap: usedSize, buffers: backingStorageSize };
    };
    return {
      kind: 'chrome', ...log, eval: evaluate, memory, close: browser.stop,
      // As a driver crash: every context and device of the page is lost.
      crashGpu: () => rpc.call('Browser.crashGpuProcess'),
      // The visible page as PNG bytes.
      screenshot: async () => Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
      // Each navigation starts with empty records.
      async goto(url) {
        await call('Page.navigate', { url: 'about:blank' });
        await evaluate('new Promise((done) => setTimeout(done, 50))');
        for (const list of Object.values(log)) list.length = 0;
        const load = new Promise((done) => { loaded = done; });
        const r = await call('Page.navigate', { url });
        if (r.errorText) throw new Error(`could not open ${url}: ${r.errorText}`);
        await within(load, `load of ${url}`);
      },
    };
  } catch (e) { await browser.stop(); throw e; }
}
