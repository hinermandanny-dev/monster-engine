// Run inside a browser (bundled by loss.test.mjs): the conformance scenes with the device taken away.
import { SCENES, runScene, drawScene, lacks } from '../src/app/conformance/run.js';
import { createKit } from '../src/app/conformance/kit.js';
import { BufferUsage } from '../src/rhi/types.js';
import { rhi } from './conformance-page.js';

export { open, screen } from './conformance-page.js';

const within = (promise, what, ms = 20_000) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error(what)), ms))]);
// Resolves at the next restore. Asked for before the loss.
function restore() {
  let off;
  const done = new Promise((yes) => { off = rhi.onRestore(yes); }).then(off);
  return () => within(done, 'never restored');
}
// The channels that differ by more than the scene allows between two configurations.
function apart(a, b, tolerance = {}) {
  const wrong = [];
  for (const [name, p] of Object.entries(a)) {
    const limit = tolerance[name] ?? (p.float ? 1 / 255 : 2);
    const count = p.values.filter((v, i) => !(Math.abs(v - b[name].values[i]) <= limit)).length;
    if (count) wrong.push(`${name}: ${count} channels differ`);
  }
  return wrong;
}
// What is wrong after a run that lost the device.
function judge(clean, got, asked, errorsBefore) {
  const bad = [...got.wrong, ...apart(clean.pictures, got.pictures, asked.tolerance)];
  if (rhi.report().count) bad.push(`${rhi.report().count} objects left`);
  if (rhi.diag.errors !== errorsBefore) bad.push(JSON.stringify(rhi.diag.entries().slice(-3)));
  return bad;
}

// Runs a scene cleanly, counting the operations the rhi is given; then once for each of the chosen ones, losing the device
// just before it. spread: at most so many of them, evenly from the first to the last; 0 is every one. Of those, the ones
// from `from` on, `many` at most: a call that goes on for minutes is one the test cannot wait for.
// -> { operations, points, lost, wrong }, or null where the scene does not run here.
export async function losses(name, spread = 0, from = 0, many = Infinity) {
  const asked = SCENES.find((s) => s.name === name);
  if (lacks(rhi, asked).length) return null;
  // Until it has settled: what the rhi and the rings make for themselves on first use is not made again.
  for (let i = 0; i < 3; i++) await runScene(rhi, asked);
  let seen = 0, at = 0;
  rhi.debug.onOp(() => { if (++seen === at) rhi.debug.lose(); });
  const clean = await runScene(rhi, asked), operations = seen;
  const count = spread && spread < operations ? spread : operations;
  const points = Array.from({ length: count }, (_, i) => (count === operations ? i + 1 : 1 + Math.round(i * (operations - 1) / (count - 1))));
  const wrong = [], errors = rhi.diag.errors;
  let lost = 0;
  for (const point of points.slice(from, from + many)) {
    const restored = restore();
    seen = 0;
    at = point;
    try {
      const got = await within(runScene(rhi, asked), 'the scene never ended');
      at = 0;
      if (seen < point) throw new Error(`there was no operation ${point}: the run had ${seen}`);
      await restored();
      await rhi.pipelinesReady();
      lost++;
      const bad = judge(clean, got, asked, errors);
      if (bad.length) wrong.push({ point, bad });
    } catch (e) { wrong.push({ point, bad: [String(e)] }); }
    if (wrong.length > 2) break;
  }
  rhi.debug.onOp(null);
  return { operations, points: points.length, lost, wrong };
}

// The moments that are not before an operation: while pipelines are built, while a read is under way, twice in a row, and
// while a restore is writing contents. -> { [moment]: { lost, wrong } }
export async function moments(name) {
  const asked = SCENES.find((s) => s.name === name);
  const clean = await runScene(rhi, asked), report = {};
  async function moment(label, during) {
    const errors = rhi.diag.errors, before = rhi.describe().losses.length, kit = createKit(rhi);
    try {
      const built = asked.build(kit);
      await within(during(built), `${label}: nothing came of it`);
      const got = await within(drawScene(rhi, asked, built), `${label}: the scene never ended`);
      kit.destroy();
      await rhi.pipelinesReady();
      report[label] = { lost: rhi.describe().losses.slice(before).map((l) => l.during), wrong: judge(clean, got, asked, errors) };
    } catch (e) {
      kit.destroy();
      report[label] = { wrong: [String(e)] };
    }
    rhi.debug.onOp(null);
  }

  await moment('compile', async () => {
    const restored = restore();
    rhi.debug.lose();
    await restored();
  });
  await moment('read', async (built) => {
    await rhi.pipelinesReady();
    const encoder = rhi.createCommandEncoder('read');
    built.render(encoder);
    rhi.queue.submit([encoder.finish()]);
    const output = Object.values(built.outputs)[0];
    const read = rhi.readTexture(output.texture ?? output, { mipLevel: output.mipLevel ?? 0 });
    const restored = restore();
    rhi.debug.lose();
    const code = await read.then(() => 'answered', (e) => e.code);
    if (code !== 'lost') throw new Error(`the read across the loss was ${code}`);
    await restored();
  });
  await moment('twice', async () => {
    for (let i = 0; i < 2; i++) {
      const restored = restore();
      rhi.debug.lose();
      await restored();
    }
  });
  // A restore that takes a while, lost in the middle of it.
  let again = true;
  const slow = rhi.createBuffer({ label: 'slow to restore', size: 4, usage: BufferUsage.COPY_DST, restore: () => {
    if (!again) return undefined;
    again = false;
    rhi.debug.lose();
    return new Promise((done) => setTimeout(done, 200));
  } });
  await moment('restore', async () => {
    const restored = restore();
    rhi.debug.lose();
    await restored();
    slow.destroy();
  });
  return report;
}

// A scene that stays built across what the browser does to the GPU.
let kept = null;
export async function keep(name) {
  const asked = SCENES.find((s) => s.name === name), kit = createKit(rhi);
  const built = asked.build(kit);
  kept = { asked, built, clean: await drawScene(rhi, asked, built), restored: restore(), errors: rhi.diag.errors };
}
export async function afterCrash() {
  await kept.restored();
  const got = await drawScene(rhi, kept.asked, kept.built);
  const losses = rhi.describe().losses.map((l) => l.reason);
  return { losses, state: rhi.state, wrong: [...got.wrong, ...apart(kept.clean.pictures, got.pictures, kept.asked.tolerance)],
    errors: rhi.diag.errors - kept.errors };
}
// The whole suite on the rhi that has been through it. -> the scenes that are wrong.
export async function suite() {
  const wrong = [];
  let ran = 0;
  for (const asked of SCENES) {
    if (lacks(rhi, asked).length) continue;
    const before = rhi.diag.errors, got = await runScene(rhi, asked);
    ran++;
    if (got.wrong.length || rhi.diag.errors !== before) wrong.push({ name: asked.name, wrong: got.wrong, log: rhi.diag.entries().slice(-3) });
  }
  return { ran, wrong };
}
// The orientation scene on the canvas after a loss. The page's own canvas shows it.
export async function screenAfterLoss() {
  const restored = restore();
  rhi.debug.lose();
  await restored();
}
