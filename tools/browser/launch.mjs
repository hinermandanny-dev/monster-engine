// launch(kind) -> { goto, eval, console, errors, requests, close }
import { launchChrome } from './chrome.mjs';
import { launchFirefox } from './firefox.mjs';

export const BROWSERS = ['chrome', 'firefox'];
export const launch = (kind, options) => (kind === 'chrome' ? launchChrome(options) : launchFirefox(options));
// Lets messages that are delivered asynchronously arrive before the records are read.
export const settle = (page, ms = 300) => page.eval(`new Promise((done) => setTimeout(done, ${ms}))`);
