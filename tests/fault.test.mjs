import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSERS, settle } from '../tools/browser/launch.mjs';
import { builtPage, variant, withScript, browser } from './pages.mjs';

const SCREEN = `(() => { const q = (s) => document.querySelector(s);
  return q('#fault') && { title: q('#fault h1').textContent, message: q('#fault h1 + p').textContent, report: q('#fault textarea').value,
    later: q('#fault p:last-child').textContent, images: document.querySelectorAll('img').length }; })()`;

async function open(t, kind, change) {
  const built = await builtPage(t), page = await browser(kind);
  await page.goto(variant(t, change(built.html)));
  await settle(page);
  return { built, page, screen: await page.eval(SCREEN) };
}
const script = (code) => (html) => withScript(html, code);
// Replaces the text of the second script, the program itself.
const mainBecomes = (make) => (html) => {
  let n = 0;
  return html.replace(/<script>\n([\s\S]*?)<\/script>/g, (tag, body) => (++n === 2 ? `<script>\n${make(body)}</script>` : tag));
};

// A report is of the moment it is made, and the program goes on between two turns. So that comparing two reports made in
// different turns fails every time and not now and then, the report here names the turn, and reading a blob takes several.
const MOVING = `let turn = 0; setInterval(() => turn++);
  Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => 'turn ' + turn });
  const read = Blob.prototype.text;
  Blob.prototype.text = async function () { await new Promise((done) => setTimeout(done, 50)); return read.call(this); };`;

for (const kind of BROWSERS) {
  test(`a thrown error is shown with its text in ${kind}`, async (t) => {
    const { built, screen } = await open(t, kind, script('setTimeout(() => { throw new Error("boom-thrown <img src=x>") });'));
    assert.equal(screen.title, 'Something in the program failed.');
    assert.match(screen.message, /boom-thrown <img src=x>/);
    assert.equal(screen.images, 0, 'the message was read as markup');
    assert.ok(screen.report.includes(`build: ${built.id}`), screen.report);
    assert.match(screen.report, kind === 'chrome' ? /browser: .*Chrome/ : /browser: .*Firefox/);
    assert.match(screen.report, /last log lines:\n#0 .* info boot\/start/);
  });

  test(`a rejected promise is shown in ${kind}`, async (t) => {
    const { screen } = await open(t, kind, script('Promise.reject(new Error("boom-rejected"));'));
    assert.equal(screen.title, 'Something the program was waiting for failed.');
    assert.match(screen.message, /boom-rejected/);
  });

  test(`the browser enforces the content policy and the screen says so in ${kind}`, async (t) => {
    const { screen } = await open(t, kind, script('new Image().src = "http://127.0.0.1:4545/x.png";'));
    assert.equal(screen.title, 'The page tried to load something it is not allowed to load.');
    assert.match(screen.message, /img-src refused http:\/\/127\.0\.0\.1:4545/);
  });

  test(`a main script that cannot be parsed still shows a screen in ${kind}`, async (t) => {
    const { screen } = await open(t, kind, mainBecomes((body) => `const = ;\n${body}`));
    assert.equal(screen.title, 'The program did not start.');
    assert.match(screen.message, /SyntaxError/);
  });

  test(`a main script that stops without an error shows a screen in ${kind}`, async (t) => {
    const { screen } = await open(t, kind, mainBecomes(() => 'window.stopped = true;\n'));
    assert.equal(screen.title, 'The program did not start.');
    assert.match(screen.message, /stopped before it finished/);
  });

  test(`a fault stops the running program in ${kind}`, async (t) => {
    const { page } = await open(t, kind, script('setTimeout(() => ME_FAULT.fatal("halt"), 100);'));
    const before = await page.eval('ME.sim.tick');
    await settle(page);
    assert.equal(await page.eval('ME.loop.running'), false);
    assert.equal(await page.eval('ME.sim.tick'), before);
    assert.match(await page.eval('ME.report()'), new RegExp(`\\ntick: ${before}\\n`));
    assert.equal(await page.eval('new Promise((done) => ME_FAULT.onFault(() => done("late listener called")))'), 'late listener called');
  });

  test(`the first fault stays and later ones are counted in ${kind}`, async (t) => {
    const { screen } = await open(t, kind, script('ME_FAULT.fatal(new Error("first")); ME_FAULT.fatal("second"); ME_FAULT.fatal("third");'));
    assert.equal(screen.title, 'The program cannot continue.');
    assert.match(screen.message, /first/);
    assert.equal(screen.later, 'Further faults after this one: 2');
  });

  test(`the report can be saved and copied in ${kind}`, async (t) => {
    const { page } = await open(t, kind, script('ME_FAULT.fatal(new Error("to-save"));'));
    const got = await page.eval(`(async () => {
      ${MOVING}
      let blob, name, copied;
      URL.createObjectURL = (b) => { blob = b; return 'blob:x'; };
      HTMLAnchorElement.prototype.click = function () { name = this.download; };
      document.execCommand = (c) => { const a = document.querySelector('#fault textarea'); copied = c + ' ' + a.value.slice(a.selectionStart, a.selectionEnd); return true; };
      for (const b of document.querySelectorAll('#fault button')) b.click();
      const whole = ME_FAULT.report();   // in the turn of the clicks: before anything is awaited
      return { name, saved: await blob.text(), copied, whole, shown: document.querySelector('#fault textarea').value };
    })()`);
    assert.match(got.name, /^monster-engine-fault-[0-9a-f]{12}\.txt$/);
    assert.match(got.shown, /to-save/);
    // Saved and copied are the whole report; the screen names the replay instead of holding it.
    assert.equal(got.saved, got.whole);
    assert.equal(got.copied, `copy ${got.whole}`);
    assert.match(got.saved, /^replay: \{/m);
    assert.ok(got.shown.length < got.saved.length);
  });
}

for (const kind of BROWSERS) {
  test(`with nothing thrown there is a report, and the panel saves it, in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(built.url);
    await settle(page, 600);
    const got = await page.eval(`(async () => {
      ${MOVING}
      let blob, name;
      URL.createObjectURL = (b) => { blob = b; return 'blob:x'; };
      HTMLAnchorElement.prototype.click = function () { name = this.download; };
      const button = [...document.querySelectorAll('#panel button')].find((b) => b.textContent === 'Save report');
      button.focus();
      button.click();
      const whole = ME_FAULT.report();
      const last = document.getElementById('panel').lastElementChild.contains(button);
      return { name, saved: await blob.text(), whole, focused: document.activeElement.tagName, fault: ME.fault(), last };
    })()`);
    assert.equal(got.fault, null);
    assert.ok(got.last, 'the button sits between the rows');
    assert.ok(got.whole.startsWith(`Report, no fault\n\nbuild: ${built.id}\n`), got.whole);
    assert.match(got.whole, /^state hash: [0-9a-f]{16}$/m);
    assert.match(got.whole, /^replay: \{/m);
    // The program runs, so the two are not the same text; the turn they name is.
    assert.match(got.saved, /^Report, no fault\n/);
    assert.equal(/^browser: .*$/m.exec(got.saved)[0], /^browser: .*$/m.exec(got.whole)[0]);
    assert.equal(got.name, `monster-engine-report-${built.id}.txt`);
    assert.equal(got.focused, 'BODY', 'the button keeps the focus, so a key would press it again');
    assert.deepEqual(page.console, []);
  });
}
