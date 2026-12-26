// launch(kind) -> { goto, eval, console, errors, requests, close }
import { launchChrome, CHROME_GPU } from './chrome.mjs';
import { launchFirefox } from './firefox.mjs';

export const BROWSERS = ['chrome', 'firefox'];
// What the page tests launch with: graphics in software. Without these neither browser here has any.
export const WITH_GPU = { chrome: { flags: CHROME_GPU }, firefox: { display: true } };
export const launch = (kind, options) => (kind === 'chrome' ? launchChrome(options) : launchFirefox(options));
// Waits until the expression holds in the page. For what a loaded machine may be slow to do: a fixed sleep is a flaky test.
export async function until(page, expression, what = expression, ms = 20_000) {
  const end = Date.now() + ms;
  while (!(await page.eval(expression))) {
    if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`);
    await settle(page, 100);
  }
}
// Lets messages that are delivered asynchronously arrive before the records are read.
export const settle = (page, ms = 300) => page.eval(`new Promise((done) => setTimeout(done, ${ms}))`);
