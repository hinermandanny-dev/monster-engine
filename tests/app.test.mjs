import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSERS, settle } from '../tools/browser/launch.mjs';
import { builtPage, browser } from './pages.mjs';

const key = (page, code) => page.eval(`dispatchEvent(new KeyboardEvent("keydown", { code: "${code}" }))`);

for (const kind of BROWSERS) {
  test(`the running page ticks, pauses, steps and changes speed in ${kind}`, async (t) => {
    const built = await builtPage(t), page = await browser(kind);
    await page.goto(built.url);
    await settle(page, 600);
    assert.ok(await page.eval('ME.sim.tick') > 5, 'the simulation does not advance');
    assert.ok(Number(await page.eval('ME.panel.get("tick")')) > 0);
    await key(page, 'KeyP');
    const paused = await page.eval('ME.sim.tick');
    await settle(page);
    assert.equal(await page.eval('ME.sim.tick'), paused);
    assert.match(await page.eval('ME.panel.get("time")'), /^paused/);
    await key(page, 'KeyO');
    await settle(page);
    assert.equal(await page.eval('ME.sim.tick'), paused + 1);
    await key(page, 'BracketRight');
    await key(page, 'KeyP');
    assert.match(await page.eval('ME.panel.get("time")'), /^running, speed 2x/);
    await key(page, 'BracketLeft');
    await key(page, 'BracketLeft');
    assert.equal(await page.eval('ME.clock.scale'), 0.5);
    assert.equal(await page.eval('ME.fault()'), null);
    assert.deepEqual(page.console, []);
  });
}
