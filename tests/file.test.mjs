import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSERS, launch, settle } from '../tools/browser/launch.mjs';
import { builtPage, variant, browser } from './pages.mjs';

const beyondItself = (page, url) => page.requests.filter((u) => u !== url && !/^(data|blob):/.test(u));

for (const kind of BROWSERS) {
  test(`the built file opens from disk in ${kind} with no console message and no request`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(built.url);
    await settle(page);
    assert.deepEqual(page.console, []);
    assert.deepEqual(beyondItself(page, built.url), []);
    assert.equal(await page.eval('ME.fault()'), null);
    assert.equal(await page.eval('document.getElementById("status").textContent'), `Monster Engine, build ${built.id}`);
    assert.equal(await page.eval('ME.panel.get("build")'), built.id);
  });

  // Without this, an empty record above could mean a deaf harness.
  test(`the harness hears a console line, an uncaught error and a request in ${kind}`, async (t) => {
    const url = variant(t, `<!doctype html><script>console.log('said'); setTimeout(() => { throw new Error('thrown') });
      fetch('http://127.0.0.1:4545/').catch(() => {});</script>`);
    const page = await browser(kind);
    await page.goto(url);
    await settle(page, 1000);
    assert.ok(page.console.some((m) => m.text === 'said'), 'the console line is missing');
    assert.ok(page.errors.some((e) => e.includes('thrown')), 'the error is missing');
    assert.ok(beyondItself(page, url).includes('http://127.0.0.1:4545/'), 'the request is missing');
  });

  test(`?log=debug prints the log in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(`${built.url}?log=debug`);
    await settle(page);
    assert.ok(page.console.some((m) => m.text.includes(`info boot/start: build ${built.id}`)), JSON.stringify(page.console));
  });

  test(`the harness takes a picture of the page in ${kind}`, async (t) => {
    const page = await browser(kind);
    const picture = async (color) => {
      await page.goto(variant(t, `<!doctype html><body style="margin:0;background:${color}">`));
      return page.screenshot();
    };
    const red = await picture('#c00'), blue = await picture('#00c');
    assert.equal(red.subarray(1, 4).toString(), 'PNG');
    assert.ok(red.readUInt32BE(16) >= 300 && red.readUInt32BE(20) >= 200, 'the picture is too small to be the window');
    assert.ok(!red.equals(blue), 'two different pages give one picture');
  });

  test(`the backquote key hides and shows the panel in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(built.url);
    const press = '(dispatchEvent(new KeyboardEvent("keydown", { code: "Backquote" })), document.getElementById("panel").offsetHeight > 0)';
    assert.equal(await page.eval('document.getElementById("panel").offsetHeight > 0'), true);
    assert.equal(await page.eval(press), false);
    assert.equal(await page.eval(press), true);
  });
}

test('a browser that is not there is an error, not a skip', async () => {
  for (const kind of BROWSERS) await assert.rejects(launch(kind, { bin: '/nonexistent/browser' }), /no browser found/);
});
