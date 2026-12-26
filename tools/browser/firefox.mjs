// Firefox over WebDriver BiDi, using Node's own WebSocket. Headless, it has no WebGL2: with display it runs in a window, on
// Linux on an X server of its own (so that nothing appears on a desktop, and the driver is Mesa's software one).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findBinary, start, startDisplay, protocol, within, asJson, fromJson } from './common.mjs';

const PREFS = ['datareporting.policy.dataSubmissionEnabled', 'app.update.auto', 'browser.shell.checkDefaultBrowser', 'network.captive-portal-service.enabled']
  .map((name) => `user_pref("${name}", false);`).join('\n');

export async function launchFirefox({ bin = process.env.FIREFOX_BIN, flags = [], display = false } = {}) {
  const path = findBinary(bin, ['firefox']);
  // Elsewhere than Linux, headless: the other drivers give it graphics there or it has none.
  const screen = display && process.platform === 'linux' ? await startDisplay() : null;
  const env = screen ? { ...process.env, DISPLAY: screen.name, WAYLAND_DISPLAY: '', MOZ_ENABLE_WAYLAND: '0', LIBGL_ALWAYS_SOFTWARE: '1' } : process.env;
  const browser = start(path, (profile) => {
    writeFileSync(join(profile, 'user.js'), PREFS);
    return [...(screen ? [] : ['--headless']), '--no-remote', '--profile', profile, '--remote-debugging-port=0', ...flags];
  }, ['ignore', 'ignore', 'pipe'], env);
  const close = async () => { await browser.stop(); await screen?.stop(); };
  const log = { console: [], errors: [], requests: [] };
  try {
    let said = '';
    const address = await within(new Promise((yes, no) => {
      browser.child.stderr.setEncoding('utf8').on('data', (chunk) => {
        said = (said + chunk).slice(-4000);
        const m = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(said);
        if (m) yes(m[1]);
      });
      browser.exited.then(() => no(new Error(`Firefox exited: ${said}`)));
    }), 'Firefox start');
    const socket = new WebSocket(`${address}/session`);
    await within(new Promise((yes, no) => { socket.onopen = yes; socket.onerror = () => no(new Error('could not connect to Firefox')); }), 'connect');
    const rpc = protocol((m) => socket.send(JSON.stringify(m)), (method, p) => {
      if (method === 'network.beforeRequestSent') log.requests.push(p.request.url);
      else if (method === 'log.entryAdded') {
        log.console.push({ level: p.level, text: p.text ?? '' });
        if (p.type === 'javascript' && p.level === 'error') log.errors.push(p.text);
      }
    });
    socket.onmessage = (e) => rpc.receive(e.data);
    socket.onclose = () => rpc.fail('the connection closed');
    await rpc.call('session.new', { capabilities: {} });
    await rpc.call('session.subscribe', { events: ['log.entryAdded', 'network.beforeRequestSent'] });
    const context = (await rpc.call('browsingContext.getTree')).contexts[0].context;
    const evaluate = async (expression) => {
      const r = await rpc.call('script.evaluate', { expression: asJson(expression), target: { context }, awaitPromise: true });
      if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
      return fromJson(r.result.value);
    };
    const navigate = (url) => rpc.call('browsingContext.navigate', { context, url, wait: 'complete' });
    return {
      kind: 'firefox', ...log, eval: evaluate, close,
      screenshot: async () => Buffer.from((await rpc.call('browsingContext.captureScreenshot', { context })).data, 'base64'),
      async goto(url) {
        await navigate('about:blank');
        for (const list of Object.values(log)) list.length = 0;
        await navigate(url);
      },
    };
  } catch (e) { await close(); throw e; }
}
