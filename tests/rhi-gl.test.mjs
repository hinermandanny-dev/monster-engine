// What the WebGL2 backend asks of GL: storage shapes, upload layouts, samplers, programs. Read from the fake's calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferUsage as B, TextureUsage as T, ShaderStage as S } from '../src/rhi/types.js';
import { formatInfo, formatNames } from '../src/rhi/formats.js';
import { CONTEXT_ATTRIBUTES } from '../src/rhi/webgl2/backend.js';
import { withEpilogue } from '../src/rhi/webgl2/epilogue.js';
import { fakeRhi, shader } from './fake/rhi.mjs';
import { ALL_EXTENSIONS } from './fake/gl.mjs';

const texture = (rhi, more) => rhi.createTexture({ label: 't', size: [8, 8], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST, ...more });
const setup = (options) => fakeRhi('webgl2', options);
const count = (n) => Uint8Array.from({ length: n }, (_, i) => i & 255);

test('the context is asked for without what present does itself, and clip control is set once', async () => {
  const { fake, rhi } = await setup();
  assert.deepEqual(fake.named('getContext'), [['getContext', 'webgl2', CONTEXT_ATTRIBUTES]]);
  assert.ok(['alpha', 'antialias', 'depth', 'stencil', 'preserveDrawingBuffer'].every((k) => CONTEXT_ATTRIBUTES[k] === false));
  const clip = fake.gl.getExtension('EXT_clip_control');
  assert.deepEqual(fake.named('clipControlEXT'), [['clipControlEXT', clip.LOWER_LEFT_EXT, clip.ZERO_TO_ONE_EXT]]);
  assert.equal(rhi.caps.independentBlend, true);
});

test('a missing or forced-away extension is lived without, and the required one is named', async () => {
  const { fake, rhi } = await setup({ force: { noClipControl: true, noDrawBuffersIndexed: true } });
  assert.equal(fake.named('clipControlEXT').length, 0);
  assert.equal(rhi.caps.independentBlend, false);
  assert.ok(!rhi.describe().features.includes('EXT_clip_control'));
  const bare = await setup({ gl: { extensions: ['EXT_color_buffer_float'] } });
  assert.ok(!bare.rhi.formats.has('bc1-rgba-unorm') && !bare.rhi.formats.has('astc-4x4-unorm-srgb') && bare.rhi.formats.has('rgba16float'));
  assert.equal(bare.rhi.formats.get('r32float').filterable, false);
  assert.throws(() => texture(bare.rhi, { format: 'bc7-rgba-unorm' }), (e) => e.code === 'format' && /not supported by this device/.test(e.message));
  await assert.rejects(setup({ gl: { extensions: [] } }), (e) => e.code === 'extension' && /EXT_color_buffer_float/.test(e.message));
  await assert.rejects(setup({ gl: { parameters: { MAX_SAMPLES: 2 } } }), (e) => e.code === 'limit' && /MAX_SAMPLES is 2/.test(e.message));
});

test('every format has its real constants, and immutable storage of the right shape', async () => {
  const { fake, rhi } = await setup();
  const gl = fake.gl;
  for (const name of formatNames()) {
    const info = formatInfo(name);
    if (info.feature === 'depth32float-stencil8') continue;   // WebGL2 has it always
    assert.ok(rhi.formats.has(name), name);
    texture(rhi, { format: name, usage: T.TEXTURE_BINDING });   // glc() throws for a constant that does not exist
  }
  texture(rhi, { format: 'depth32float-stencil8', usage: T.TEXTURE_BINDING });
  fake.clear();
  texture(rhi, { mipLevelCount: 4 });
  texture(rhi, { size: [8, 8, 3] });
  texture(rhi, { size: [8, 8, 1], textureBindingViewDimension: '2d-array' });
  texture(rhi, { size: [8, 8, 6], textureBindingViewDimension: 'cube' });
  texture(rhi, { size: [8, 8, 4], dimension: '3d', mipLevelCount: 2 });
  assert.deepEqual(fake.calls.filter((c) => c[0].startsWith('texStorage')), [
    ['texStorage2D', gl.TEXTURE_2D, 4, gl.RGBA8, 8, 8],
    ['texStorage3D', gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 8, 8, 3],
    ['texStorage3D', gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 8, 8, 1],
    ['texStorage2D', gl.TEXTURE_CUBE_MAP, 1, gl.RGBA8, 8, 8],
    ['texStorage3D', gl.TEXTURE_3D, 2, gl.RGBA8, 8, 8, 4],
  ]);
  assert.ok(fake.named('activeTexture').every((c) => c[1] === gl.TEXTURE0 + 31), 'textures are made on the unit kept for it');
  fake.clear();
  const live = fake.live(), msaa = texture(rhi, { sampleCount: 4, usage: T.RENDER_ATTACHMENT });
  assert.deepEqual(fake.named('renderbufferStorageMultisample'), [['renderbufferStorageMultisample', gl.RENDERBUFFER, 4, gl.RGBA8, 8, 8]]);
  msaa.destroy();
  assert.equal(fake.live(), live);
});

// The calls of one write, with what was in the staging buffer when each was made.
function written(fake, write) {
  fake.clear();
  let staged = null;
  const real = fake.gl.bufferData;
  fake.gl.bufferData = (target, data, usage, from, length) => { staged = [...data.slice(from, from + length)]; real(target, data, usage, from, length); };
  write();
  fake.gl.bufferData = real;
  const stored = new Map(fake.named('pixelStorei').map((c) => [c[1], c[2]]));
  const calls = fake.calls.filter((c) => /SubImage/.test(c[0]));
  return { staged, calls, row: stored.get(fake.gl.UNPACK_ROW_LENGTH), image: stored.get(fake.gl.UNPACK_IMAGE_HEIGHT), alignment: stored.get(fake.gl.UNPACK_ALIGNMENT) };
}

test('an upload states its row length and image height and stages exactly the bytes it needs', async () => {
  const { fake, rhi } = await setup();
  const gl = fake.gl, flat = texture(rhi), array = texture(rhi, { size: [8, 8, 3] });
  const one = written(fake, () => rhi.queue.writeTexture({ texture: flat, origin: [2, 1] }, count(200), { offset: 8, bytesPerRow: 40 }, [4, 3]));
  assert.deepEqual([one.row, one.image, one.alignment], [10, 3, 1]);
  assert.deepEqual(one.staged, [...count(200).subarray(8, 8 + 2 * 40 + 16)]);
  assert.deepEqual(one.calls, [['texSubImage2D', gl.TEXTURE_2D, 0, 2, 1, 4, 3, gl.RGBA, gl.UNSIGNED_BYTE, 0]]);
  const two = written(fake, () => rhi.queue.writeTexture({ texture: array, origin: [0, 0, 1] }, count(400), { bytesPerRow: 32, rowsPerImage: 5 }, [8, 4, 2]));
  assert.deepEqual([two.row, two.image, two.staged.length], [8, 5, 5 * 32 + 3 * 32 + 32]);
  assert.deepEqual(two.calls, [['texSubImage3D', gl.TEXTURE_2D_ARRAY, 0, 0, 0, 1, 8, 4, 2, gl.RGBA, gl.UNSIGNED_BYTE, 0]]);
  assert.equal(fake.named('bindBuffer').at(-1)[2], null, 'the unpack buffer is let go');
  // A cube's layers are its faces, each found at its own place in the staged bytes.
  const cube = texture(rhi, { size: [4, 4, 6], textureBindingViewDimension: 'cube' });
  const faces = written(fake, () => rhi.queue.writeTexture({ texture: cube, origin: [0, 0, 2] }, count(192), { bytesPerRow: 16, rowsPerImage: 4 }, [4, 4, 3]));
  assert.deepEqual(faces.calls.map((c) => [c[1] - gl.TEXTURE_CUBE_MAP_POSITIVE_X, c.at(-1)]), [[2, 0], [3, 64], [4, 128]]);
});

test('compressed data that is not tightly packed is packed, and a small level keeps its own size', async () => {
  const { fake, rhi } = await setup();
  const gl = fake.gl, format = fake.gl.getExtension('WEBGL_compressed_texture_s3tc').COMPRESSED_RGBA_S3TC_DXT1_EXT;
  const bc = texture(rhi, { format: 'bc1-rgba-unorm', mipLevelCount: 4 });
  // Two rows of two blocks of 8 bytes, in rows of 24 bytes from offset 8.
  const loose = written(fake, () => rhi.queue.writeTexture({ texture: bc }, count(100), { offset: 8, bytesPerRow: 24 }, [8, 8]));
  assert.deepEqual(loose.staged, [...count(100).subarray(8, 24), ...count(100).subarray(32, 48)]);
  assert.deepEqual(loose.calls, [['compressedTexSubImage2D', gl.TEXTURE_2D, 0, 0, 0, 8, 8, format, 32, 0]]);
  const tight = written(fake, () => rhi.queue.writeTexture({ texture: bc }, count(100), { offset: 8, bytesPerRow: 16 }, [8, 8]));
  assert.deepEqual(tight.staged, [...count(100).subarray(8, 40)]);
  const small = written(fake, () => rhi.queue.writeTexture({ texture: bc, mipLevel: 2 }, count(8), {}, [4, 4]));
  assert.deepEqual(small.calls, [['compressedTexSubImage2D', gl.TEXTURE_2D, 2, 0, 0, 2, 2, format, 8, 0]]);
  const array = texture(rhi, { format: 'bc1-rgba-unorm', size: [4, 4, 2] });
  const layers = written(fake, () => rhi.queue.writeTexture({ texture: array }, count(64), { bytesPerRow: 16, rowsPerImage: 2 }, [4, 4, 2]));
  assert.deepEqual(layers.staged, [...count(64).subarray(0, 8), ...count(64).subarray(32, 40)]);
  assert.deepEqual(layers.calls, [['compressedTexSubImage3D', gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 4, 4, 2, format, 16, 0]]);
  const cube = texture(rhi, { format: 'bc1-rgba-unorm', size: [4, 4, 6], textureBindingViewDimension: 'cube' });
  const faces = written(fake, () => rhi.queue.writeTexture({ texture: cube, origin: [0, 0, 4] }, count(16), { bytesPerRow: 8, rowsPerImage: 1 }, [4, 4, 2]));
  assert.deepEqual(faces.calls.map((c) => [c[1] - gl.TEXTURE_CUBE_MAP_POSITIVE_X, c.at(-1)]), [[4, 0], [5, 8]]);
});

test('a sampler carries every field of its descriptor', async () => {
  const { fake, rhi } = await setup();
  const gl = fake.gl;
  const set = () => fake.calls.filter((c) => c[0].startsWith('samplerParameter')).map((c) => [c[2], c[3]]);
  fake.clear();
  rhi.createSampler({ label: 's', addressModeU: 'repeat', addressModeV: 'mirror-repeat', magFilter: 'linear', minFilter: 'nearest', mipmapFilter: 'linear', lodMinClamp: 1, lodMaxClamp: 5, compare: 'greater-equal' });
  assert.deepEqual(set(), [[gl.TEXTURE_WRAP_S, gl.REPEAT], [gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR], [gl.TEXTURE_MIN_LOD, 1], [gl.TEXTURE_MAX_LOD, 5],
    [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.GEQUAL]]);
  fake.clear();
  rhi.createSampler({ label: 'a', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 8 });
  assert.deepEqual(set().at(-1), [fake.gl.getExtension('EXT_texture_filter_anisotropic').TEXTURE_MAX_ANISOTROPY_EXT, 8]);
});

test('an index buffer is only ever bound as one, outside any vertex array', async () => {
  const { fake, rhi } = await setup();
  const gl = fake.gl;
  fake.clear();
  const indices = rhi.createBuffer({ label: 'i', size: 64, usage: B.INDEX | B.COPY_DST, indexFormat: 'uint16' });
  rhi.queue.writeBuffer(indices, 8, new Uint16Array([1, 2]));
  const binds = fake.calls.filter((c) => c[0] === 'bindBuffer' || c[0] === 'bindVertexArray');
  assert.deepEqual(binds.map((c) => [c[0], c[1]]), [['bindVertexArray', null], ['bindBuffer', gl.ELEMENT_ARRAY_BUFFER], ['bindVertexArray', null], ['bindBuffer', gl.ELEMENT_ARRAY_BUFFER]]);
  assert.equal(fake.named('bufferSubData')[0][2], 8);
  fake.clear();
  rhi.createBuffer({ label: 'u', size: 64, usage: B.UNIFORM });
  assert.deepEqual(fake.named('bindBuffer').map((c) => c[1]), [gl.ARRAY_BUFFER]);
  assert.equal(fake.named('bufferData')[0][3], gl.STATIC_DRAW);
});

const uniform = (binding, size = 16) => ({ binding, visibility: S.VERTEX | S.FRAGMENT, buffer: { minBindingSize: size } });
function linked(rhi, { blocks = {}, textures = {}, layouts = [], firstInstance = null }) {
  const module = rhi.createShaderModule(shader({ gl: { blocks, textures, firstInstance } }));
  const pipelineLayout = rhi.createPipelineLayout({ label: 'pl', bindGroupLayouts: layouts.map((entries) => rhi.createBindGroupLayout({ label: 'l', entries })) });
  const desc = { label: 'p', layout: pipelineLayout, vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } };
  return { module, desc, pipeline: rhi.createRenderPipeline(desc) };
}

test('binding points follow the layout group by group and texture units follow the pairs', async () => {
  const { fake, rhi } = await setup();
  const texture2 = { binding: 1, visibility: S.FRAGMENT, texture: {} }, sampler2 = { binding: 2, visibility: S.FRAGMENT, sampler: {} };
  linked(rhi, {
    blocks: { B_block: [2, 0], A_block: [0, 3], unused_block: [0, 0] },
    textures: { first: { texture: [2, 1], sampler: [2, 2] }, unused_second: { texture: [2, 1], sampler: null }, third: { texture: [2, 1], sampler: [2, 2] } },
    layouts: [[uniform(3), uniform(0)], [], [uniform(0), texture2, sampler2]], firstInstance: 'first_instance',
  });
  assert.deepEqual(await rhi.pipelinesReady(), { ready: 1, failed: 0 });
  // Points: group 0 binding 0, group 0 binding 3, group 2 binding 0.
  assert.deepEqual(fake.named('uniformBlockBinding').map((c) => c[3]), [2, 1]);
  assert.deepEqual(fake.named('uniform1i').map((c) => [c[1].name, c[2]]), [['first', 0], ['third', 2]]);
  assert.equal(fake.named('getUniformLocation').at(-1)[2], 'first_instance');
});

test('a block larger than its layout says is refused by name', async () => {
  const { rhi } = await setup({ gl: { blockSizes: { A_block: 48 } } });
  const bad = linked(rhi, { blocks: { A_block: [0, 0] }, layouts: [[uniform(0, 32)]] });
  const good = linked(rhi, { blocks: { A_block: [0, 0] }, layouts: [[uniform(0, 48)]] });
  await rhi.pipelinesReady();
  assert.deepEqual([bad.pipeline.state, bad.pipeline.error.code, good.pipeline.state], ['failed', 'block-size', 'ready']);
  assert.match(bad.pipeline.error.message, /A_block of shader is 48 bytes, the layout says 32/);
});

test('one program serves every pipeline of a module and layout, and goes with the module', async () => {
  const { fake, rhi } = await setup();
  const first = linked(rhi, {}), other = rhi.createRenderPipeline({ ...first.desc, primitive: { cullMode: 'back' } });
  await rhi.pipelinesReady();
  assert.equal(fake.named('linkProgram').length, 1);
  assert.equal(other.record.native, first.pipeline.record.native);
  assert.equal(fake.named('deleteShader').length, 2, 'the shaders go as soon as the program is linked');
  first.module.destroy();
  first.pipeline.destroy();
  assert.equal(fake.named('deleteProgram').length, 0, 'the other pipeline still draws with it');
  other.destroy();
  assert.equal(fake.named('deleteProgram').length, 1);
});

test('a shader that does not compile or link leaves no object behind', async () => {
  const { fake, rhi } = await setup();
  const layout = rhi.createPipelineLayout({ label: 'pl', bindGroupLayouts: [] });
  const broken = rhi.createShaderModule(shader({ glsl: { vertex: shader().glsl.vertex, fragment: '#error\nvoid main() {}' }, gl: {} }));
  const live = fake.live();
  const make = (module, label) => rhi.createRenderPipeline({ label, layout, vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } });
  const a = make(broken, 'a');
  await rhi.pipelinesReady();
  assert.match(a.error.message, /fragment stage: 0:1/);
  fake.fail('link');
  const b = make(rhi.createShaderModule(shader()), 'b');
  await rhi.pipelinesReady();
  assert.equal(b.error.code, 'link');
  assert.match(b.error.message, /the fake linker refuses/);
  assert.equal(fake.live(), live);
});

test('the vertex shader is wrapped to turn y over, and to remap depth without clip control', async () => {
  const source = '#version 300 es\nvoid helper_main() {}\nvoid main(void) { gl_Position = vec4(1.0); }\n';
  const plain = withEpilogue(source, true), remapped = withEpilogue(source, false);
  assert.match(plain, /^#version 300 es\n/);
  assert.match(plain, /void me_main\(\) \{ gl_Position/);
  assert.match(plain, /void helper_main/);
  assert.match(plain, /void main\(\) \{ gl_PointSize = 1\.0; me_main\(\); gl_Position\.y = -gl_Position\.y; \}\n$/);
  assert.match(remapped, /gl_Position\.y = -gl_Position\.y; gl_Position\.z = 2\.0 \* gl_Position\.z - gl_Position\.w; \}\n$/);
  for (const force of [{}, { noClipControl: true }]) {
    const { fake, rhi } = await setup({ force });
    linked(rhi, {});
    await rhi.pipelinesReady();
    const vertex = fake.named('shaderSource').find((c) => c[1].type === fake.gl.VERTEX_SHADER)[2];
    assert.equal(/gl_Position\.z = /.test(vertex), !!force.noClipControl);
  }
});

test('a driver error names the object, when validating', async () => {
  const { fake, rhi } = await setup();
  fake.fail('texStorage2D', fake.gl.INVALID_VALUE);
  texture(rhi, { label: 'sky' });
  assert.deepEqual(rhi.diag.entries().map((e) => [e.code, e.label, e.message]), [['driver', 'sky', 'GL error 0x501']]);
  const quiet = await setup({ validate: false });
  quiet.fake.fail('texStorage2D', quiet.fake.gl.INVALID_VALUE);
  texture(quiet.rhi);
  assert.equal(quiet.rhi.diag.errors, 0);
});

test('a lost context makes nothing and nothing throws', async () => {
  const { fake, rhi } = await setup();
  const live = fake.live();
  fake.lose();
  const b = rhi.createBuffer({ label: 'b', size: 16, usage: B.VERTEX | B.COPY_DST });
  const t = texture(rhi), m = texture(rhi, { sampleCount: 4, usage: T.RENDER_ATTACHMENT }), s = rhi.createSampler({ label: 's' });
  rhi.queue.writeBuffer(b, 0, new Uint8Array(16));
  rhi.queue.writeTexture({ texture: t }, new Uint8Array(256), { bytesPerRow: 32 }, [8, 8]);
  for (const object of [b, t, m, s]) object.destroy();
  assert.equal(fake.live(), live);
  assert.equal(rhi.report().count, 0);
  assert.ok(ALL_EXTENSIONS.length);
});
