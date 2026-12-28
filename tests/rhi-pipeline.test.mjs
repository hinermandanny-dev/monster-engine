// How the WebGL2 twin builds its pipelines (plan.md section 10), on a fake context and a timer stepped by hand: a step at a
// time with and without KHR_parallel_shader_compile, the warm-up draw, what is refused, and what a destroyed or lost one
// leaves. That real drivers take it is shown by the conformance suite and rhi-browser.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createKit, clearPass, floats } from '../src/app/conformance/kit.js';
import { ShaderStage as S } from '../src/rhi/types.js';
import { STEP_MS } from '../src/rhi/webgl2/compile.js';
import { fakeRhi } from './fake/rhi.mjs';
import { ALL_EXTENSIONS } from './fake/gl.mjs';
import { PATIENCE_MS } from '../src/rhi/deadline.js';

const PARALLEL = 'KHR_parallel_shader_compile';
const BODY = { wgsl: 'w', vertex: 'void main() {}', fragment: 'void main() {}' };

// An rhi whose timers wait for step(). cost: what the clock moves on at each look at it, so that by default one pipeline
// fills a step.
async function setup({ parallel = false, gl = {}, cost = STEP_MS, ...options } = {}) {
  let time = 0;
  const queue = [];
  const extensions = ALL_EXTENSIONS.filter((e) => parallel || e !== PARALLEL);
  // The deadlines of a recovery are long timers: these steps are not time, so they are never due here.
  const got = await fakeRhi('webgl2', { now: () => (time += cost), gl: { extensions, ...gl }, ...options,
    timers: { setTimeout: (fn, ms) => { if (!(ms >= PATIENCE_MS)) queue.push(fn); } } });
  const kit = createKit(got.rhi);
  const module = (label, more = {}) => kit.shader(label, { ...BODY, ...more });
  const pipeline = (label, source, more = {}) => kit.pipeline(label, source, { buffers: floats(2), ...more });
  // One turn of the timer, and the promises it settles.
  const step = async () => {
    queue.shift()?.();
    await new Promise(setImmediate);
  };
  // A compiler that never comes to an end fails here, rather than running into the proof's time limit.
  const finish = async () => {
    for (let turns = 0; queue.length; turns++) {
      assert.ok(turns < 200, 'the compiler never ends');
      await step();
    }
  };
  return { ...got, gl: got.fake.gl, kit, module, pipeline, step, finish, queue };
}
const states = (list) => list.map((p) => p.state);
const linkQueries = (s) => s.fake.named('getProgramParameter').filter((c) => c[2] === s.gl.LINK_STATUS).length;

test('without parallel compile, one program is compiled a step, and the progress only goes forward', async () => {
  const s = await setup();
  const list = ['a', 'b', 'c'].map((n) => s.pipeline(n, s.module(n)));
  assert.equal(s.fake.named('compileShader').length, 0, 'nothing is compiled inside the call that asked');
  const progress = [];
  let late = null;
  const ready = s.rhi.pipelinesReady((done, total) => {
    progress.push([done, total]);
    late ??= s.pipeline('late', s.module('late'));
  });
  for (let n = 1; n <= 3; n++) {
    await s.step();
    assert.equal(s.fake.named('linkProgram').length, n);
    assert.deepEqual(states(list), [0, 1, 2].map((i) => (i < n ? 'ready' : 'pending')));
  }
  await s.finish();
  assert.deepEqual(await ready, { ready: 4, failed: 0 });
  assert.deepEqual(progress, [[1, 3], [2, 4], [3, 4], [4, 4]]);
  assert.equal(s.queue.length, 0, 'with nothing left to build no timer runs');
});

test('quick pipelines are finished several to a step, until its time is used up', async () => {
  for (const parallel of [false, true]) {
    // Three looks at the clock are 8 ms and more: the step's beginning and one after each pipeline.
    const s = await setup({ parallel, cost: STEP_MS / 3, gl: { compileQueries: 0 } });
    const list = ['a', 'b', 'c', 'd', 'e'].map((n) => s.pipeline(n, s.module(n)));
    await s.step();
    assert.equal(list.filter((p) => p.state === 'ready').length, 3);
    await s.step();
    assert.equal(list.filter((p) => p.state === 'ready').length, 5);
    assert.equal(s.queue.length, 0);
  }
});

test('with parallel compile every program is asked for at once, and none is looked at before the driver is done with it', async () => {
  const s = await setup({ parallel: true, gl: { compileQueries: 2 } });
  const list = ['a', 'b', 'c'].map((n) => s.pipeline(n, s.module(n)));
  await s.step();
  assert.equal(s.fake.named('linkProgram').length, 3);
  assert.equal(linkQueries(s), 0);
  assert.equal(s.fake.named('getShaderParameter').length, 0, 'asking a shader whether it compiled would wait for it');
  assert.deepEqual(states(list), ['pending', 'pending', 'pending']);
  let ready = 0;
  while (s.queue.length) {
    await s.step();
    const now = list.filter((p) => p.state === 'ready').length;
    assert.ok(now - ready <= 1, 'a step finishes one pipeline at most');
    ready = now;
  }
  assert.equal(ready, 3);
  assert.equal(linkQueries(s), 3);
  assert.equal(s.rhi.diag.errors, 0);
});

test('two pipelines of one module and layout share a program, also while it is being built', async () => {
  const s = await setup({ parallel: true, gl: { compileQueries: 1 } });
  const module = s.module('m');
  const list = [s.pipeline('a', module), s.pipeline('b', module, { primitive: { cullMode: 'back' } })];
  await s.finish();
  assert.deepEqual(states(list), ['ready', 'ready']);
  assert.equal(s.fake.named('linkProgram').length, 1);
});

test('a new pipeline is warmed with one draw of its own state into targets of its formats', async () => {
  const s = await setup();
  const { gl } = s;
  const layout = s.kit.layout('warm', [{ binding: 0, visibility: S.VERTEX, buffer: { minBindingSize: 32 } },
    { binding: 1, visibility: S.FRAGMENT, texture: { viewDimension: '2d-array' } }, { binding: 2, visibility: S.FRAGMENT, texture: { sampleType: 'depth' } },
    { binding: 3, visibility: S.FRAGMENT, sampler: { type: 'comparison' } }, { binding: 4, visibility: S.FRAGMENT, texture: { viewDimension: 'cube', sampleType: 'uint' } }]);
  const module = s.module('m', { blocks: { U: [0, 0] }, textures: { layers: { texture: [0, 1], sampler: null },
    shadow: { texture: [0, 2], sampler: [0, 3] }, ids: { texture: [0, 4], sampler: null } } });
  const buffers = [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] },
    { arrayStride: 16, stepMode: 'instance', attributes: [{ format: 'uint32x4', offset: 0, shaderLocation: 1 }] }];
  const state = { groups: [layout], buffers, targets: ['rgba16float', 'r8unorm'], primitive: { cullMode: 'front', topology: 'triangle-strip' },
    depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: true, depthCompare: 'greater' }, multisample: { count: 4 } };
  s.pipeline('warm', module, state);
  s.fake.clear();
  await s.finish();
  const [draw, ...more] = s.fake.model.draws;
  assert.equal(more.length, 0);
  assert.deepEqual([draw.name, draw.args], ['drawArraysInstanced', [gl.TRIANGLE_STRIP, 0, 3, 1]]);
  assert.deepEqual([draw.viewport, draw.depthFunc, draw.cullFace], [[0, 0, 4, 4], gl.GREATER, gl.FRONT]);
  assert.ok(draw.caps.includes(gl.DEPTH_TEST) && draw.caps.includes(gl.CULL_FACE) && !draw.caps.includes(gl.SCISSOR_TEST));
  assert.deepEqual(s.fake.named('renderbufferStorageMultisample').map((c) => c.slice(2)),
    [[4, gl.RGBA16F, 4, 4], [4, gl.R8, 4, 4], [4, gl.DEPTH24_STENCIL8, 4, 4]]);
  assert.deepEqual(s.fake.named('drawBuffers')[0][1], [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT0 + 1]);
  assert.deepEqual(s.fake.named('framebufferRenderbuffer').map((c) => c[2]), [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT0 + 1, gl.DEPTH_STENCIL_ATTACHMENT]);
  assert.deepEqual(s.fake.named('texStorage3D').map((c) => [c[1], c[3], c[6]]), [[gl.TEXTURE_2D_ARRAY, gl.RGBA8, 1]]);
  assert.deepEqual(s.fake.named('texStorage2D').map((c) => [c[1], c[3]]), [[gl.TEXTURE_2D, gl.DEPTH_COMPONENT16], [gl.TEXTURE_CUBE_MAP, gl.RGBA8UI]]);
  // Unit 31 is the one textures are filled on.
  assert.deepEqual(draw.textures.map(([at]) => at.split(',')[0]).filter((unit) => unit !== '31'), ['0', '1', '2']);
  const compare = s.fake.named('samplerParameteri').filter((c) => c[2] === gl.TEXTURE_COMPARE_MODE);
  assert.equal(compare.length, 1);
  assert.equal(draw.samplers.find(([unit]) => unit === 1)[1], compare[0][1].id, 'the comparison pair has the comparing sampler');
  assert.notEqual(draw.samplers.find(([unit]) => unit === 0)[1], compare[0][1].id);
  assert.deepEqual(draw.points.map((p) => [p.offset, p.size]), [[0, 16384]]);
  assert.deepEqual(draw.attributes.map((a) => [a.stride, a.divisor, a.integer]), [[8, 0, false], [16, 1, true]]);

  // What it was drawn into goes at once; what stands in for textures and buffers is kept for the next.
  const live = s.fake.live();
  s.pipeline('again', module, { ...state, targets: ['rgba8unorm'], multisample: {} });
  s.fake.clear();
  await s.finish();
  assert.equal(s.fake.live(), live);
  assert.equal(s.fake.named('texStorage2D').length + s.fake.named('createBuffer').length + s.fake.named('createSampler').length, 0);
  assert.equal(s.fake.named('renderbufferStorageMultisample')[0][2], 0, 'one sample is no multisampling');
  assert.equal(s.rhi.diag.errors, 0);
  s.rhi.dispose();
  assert.equal(s.fake.live(), 0);
});

test('a warm-up draw the driver refuses fails the pipeline, and it is never drawn with', async () => {
  const s = await setup();
  const out = s.kit.target('out', 16, 16);
  const vertices = s.kit.vertices('v', new Array(6).fill(0));
  const live = s.fake.live();
  const bad = s.pipeline('bad', s.module('m'));
  s.fake.fail('drawArraysInstanced');
  await s.finish();
  assert.deepEqual([bad.state, bad.error.code], ['failed', 'draw']);
  assert.match(bad.error.message, /bad: the first draw with it raised GL error 0x502/);
  assert.equal(s.rhi.describe().pipelines.failed[0].label, 'bad');
  bad.destroy();
  // The program stays with the module, the stand-ins with the backend; nothing of the draw stays.
  assert.equal(s.fake.live(), live + 3, 'a program, the dummy uniforms and the dummy vertices');
  const again = s.pipeline('again', s.module('n'));
  s.fake.fail('drawArraysInstanced');
  await s.finish();
  s.fake.model.draws.length = 0;
  const encoder = s.rhi.createCommandEncoder('frame');
  const pass = encoder.beginRenderPass(clearPass('pass', out.view));
  pass.setPipeline(again);
  pass.setVertexBuffer(0, vertices);
  pass.draw(3);
  pass.end();
  s.rhi.queue.submit([encoder.finish()]);
  assert.equal(s.fake.model.draws.length, 0);
  assert.equal(s.rhi.stats.skippedDraws, 1);
});

test('an error left from before a warm-up is kept, and not blamed on the pipeline', async () => {
  const s = await setup({ validate: false });
  s.fake.errors.push(s.gl.INVALID_VALUE);
  const good = s.pipeline('good', s.module('m'));
  await s.finish();
  assert.equal(good.state, 'ready');
  const { level, label, message } = s.rhi.diag.entries().find((e) => e.code === 'driver');
  assert.deepEqual([level, label, message], ['error', 'before a warm-up draw', 'GL error 0x501']);
});

test('a program that holds or reads what nothing would give is refused by name', async () => {
  const cases = [
    [{ blocks: ['Lost_block'] }, 'layout-mismatch', /block Lost_block that its package does not place/],
    [{ uniforms: ['lost_texture'] }, 'layout-mismatch', /uniform lost_texture that nothing would set/],
    [{ attributes: [['normal', 3]] }, 'attribute', /reads normal at location 3, which no vertex buffer gives/],
  ];
  for (const [active, code, message] of cases) {
    const s = await setup({ gl: { active } });
    const p = s.pipeline('p', s.module('m'));
    await s.finish();
    assert.deepEqual([p.state, p.error.code], ['failed', code]);
    assert.match(p.error.message, message);
    assert.equal(s.fake.model.draws.length, 0);
  }
  // What the package places, block members, GL's own names and the first instance are none of those.
  const s = await setup({ gl: { active: { blocks: ['U'], uniforms: ['block.tint', 'picture', 'first', 'gl_DepthRange.near'], attributes: [['gl_VertexID', -1], ['p', 0]] } } });
  const layout = s.kit.layout('l', [{ binding: 0, visibility: S.VERTEX, buffer: { minBindingSize: 16 } }, { binding: 1, visibility: S.FRAGMENT, texture: {} }]);
  const p = s.pipeline('p', s.module('m', { blocks: { U: [0, 0] }, textures: { picture: { texture: [0, 1], sampler: null } }, firstInstance: 'first' }), { groups: [layout] });
  await s.finish();
  assert.equal(p.state, 'ready', p.error?.message);
});

test('a pipeline destroyed before it is built is not built, and a program under way goes with its module', async () => {
  for (const parallel of [false, true]) {
    const s = await setup({ parallel, gl: { compileQueries: 3 } });
    const live = s.fake.live();
    const module = s.module('m'), gone = s.pipeline('gone', module);
    if (parallel) await s.step();
    const linked = s.fake.named('linkProgram').length;
    assert.equal(linked, parallel ? 1 : 0);
    gone.destroy();
    module.destroy();
    let ready = null;
    s.rhi.pipelinesReady().then((r) => { ready = r; });
    await new Promise(setImmediate);
    assert.deepEqual(ready, { ready: 0, failed: 0 }, 'nothing waits for what is gone');
    await s.finish();
    assert.equal(s.fake.named('linkProgram').length, linked);
    assert.equal(s.fake.live(), live);
    assert.equal(s.rhi.diag.errors, 0);
  }
});

test('dispose during the building frees what was under way', async () => {
  const s = await setup({ parallel: true, gl: { compileQueries: 3 } });
  s.pipeline('a', s.module('m'));
  await s.step();
  s.rhi.dispose();
  await s.finish();
  assert.equal(s.fake.live(), 0);
});

test('a context lost while building leaves no pipeline failed: they are built again on the next one', async () => {
  for (const parallel of [true, false]) {
    const s = await setup({ parallel, gl: { compileQueries: 3 } });
    const list = ['a', 'b'].map((n) => s.pipeline(n, s.module(n)));
    let ready = null;
    s.rhi.pipelinesReady().then((r) => { ready = r; });
    await s.step();
    // Lost, and the compiler's timer runs before the event is delivered.
    s.fake.loseContext();
    s.queue.shift()?.();
    await new Promise((done) => setTimeout(done, 0));
    assert.equal(ready, null, 'what waits for the pipelines waits for the device');
    const later = () => new Promise((done) => setImmediate(done));
    // The context comes back before the timer that would give up on it is stepped.
    await later();
    s.fake.gl.getExtension('WEBGL_lose_context').restoreContext();
    await later();
    for (let i = 0; i < 50 && ready === null; i++) {
      await s.finish();
      await later();
    }
    assert.deepEqual(ready, { ready: 2, failed: 0 });
    assert.deepEqual(states(list), ['ready', 'ready']);
    assert.equal(s.rhi.diag.errors, 0);
    await s.finish();
    assert.equal(s.queue.length, 0, 'no timer of the lost context goes on');
  }
});

test('a layout that hides from a stage what it reads, or says another kind of texture than GLSL samples, fails the link', async () => {
  const buffer = { buffer: { minBindingSize: 16 } };
  const glsl = (vertex, fragment) => ({ vertex: `${vertex}\nvoid main() {}`, fragment: `${fragment}\nvoid main() {}` });
  const BLOCK = 'uniform U { vec4 v; };', picture = (type) => `uniform highp ${type} picture;`;
  const both = S.VERTEX | S.FRAGMENT;
  const inBlock = (vertex, fragment, visibility) => ({ shader: { ...glsl(vertex, fragment), blocks: { U: [0, 0] } },
    active: { blocks: ['U'] }, entries: [{ binding: 0, visibility, ...buffer }] });
  const sampled = (vertex, fragment, texture, sampler = {}, visibility = [both, both]) => ({
    shader: { ...glsl(vertex, fragment), textures: { picture: { texture: [0, 0], sampler: [0, 1] } } }, active: { uniforms: ['picture'] },
    entries: [{ binding: 0, visibility: visibility[0], texture }, { binding: 1, visibility: visibility[1], sampler }] });
  const cases = [
    [inBlock('', BLOCK, S.FRAGMENT), null],
    [inBlock('', BLOCK, S.VERTEX), /U \(group 0, binding 0\) is read by the fragment stage/],
    [inBlock(BLOCK, '', S.FRAGMENT), /is read by the vertex stage/],
    [sampled('', picture('sampler2D'), {}), null],
    [sampled('', picture('sampler2D'), {}, {}, [S.VERTEX, both]), /picture \(group 0, binding 0\) is read by the fragment stage/],
    [sampled('', picture('sampler2D'), {}, {}, [both, S.VERTEX]), /picture \(group 0, binding 1\) is read by the fragment stage/],
    [sampled(picture('sampler2D'), '', {}, {}, [S.FRAGMENT, both]), /is read by the vertex stage/],
    [sampled('', picture('sampler2DArray'), { viewDimension: '2d' }), /is a 2d-array sampler in GLSL, the layout says 2d/],
    [sampled('', picture('usampler2D'), {}), /cannot read sampleType float/],
    [sampled('', picture('sampler2DShadow'), {}), /cannot read sampleType float/],
    [sampled('', picture('sampler2DShadow'), { sampleType: 'depth' }, { type: 'non-filtering' }), /a shadow sampler in GLSL, the layout says non-filtering/],
    [sampled('', picture('sampler2D'), { sampleType: 'depth' }, { type: 'comparison' }), /a plain sampler in GLSL, the layout says comparison/],
  ];
  for (const [i, [c, message]] of cases.entries()) {
    const s = await setup({ gl: { active: c.active } });
    const layout = s.kit.layout('l', c.entries);
    const p = s.pipeline('p', s.module('m', c.shader), { groups: [layout] });
    await s.finish();
    if (!message) { assert.equal(p.state, 'ready', `${i}: ${p.error?.message}`); continue; }
    assert.deepEqual([p.state, p.error?.code], ['failed', 'layout-mismatch'], `${i}: ${p.error?.message}`);
    assert.match(p.error.message, message, `${i}`);
  }
});

test('one program shared by two layouts is held to each of them', async () => {
  const s = await setup({ gl: { active: { blocks: ['U'] } } });
  const module = s.module('m', { fragment: 'uniform U { vec4 v; };\nvoid main() {}', blocks: { U: [0, 0] } });
  const made = [S.FRAGMENT, S.VERTEX].map((visibility, i) => s.pipeline(`p${i}`, module, { groups: [s.kit.layout(`l${i}`, [{ binding: 0, visibility, buffer: { minBindingSize: 16 } }])] }));
  await s.finish();
  assert.deepEqual(made.map((p) => p.state), ['ready', 'failed']);
  assert.equal(s.fake.named('linkProgram').length, 1);
});
