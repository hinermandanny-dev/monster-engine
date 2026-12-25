// Bundled into a page by dmath-browser.test.mjs: the same port and the same inputs, inside a browser.
import * as dmath from '../../src/core/dmath.js';
import { run } from './dmath-inputs.js';

window.runDmath = (name, at) => run(dmath, name, at);
