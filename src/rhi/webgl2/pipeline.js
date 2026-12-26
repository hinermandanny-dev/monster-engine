// A render pipeline as GL takes it: every WebGPU string turned into its number once, when the pipeline is compiled.
const COMPARE = { never: 'NEVER', less: 'LESS', equal: 'EQUAL', 'less-equal': 'LEQUAL', greater: 'GREATER', 'not-equal': 'NOTEQUAL',
  'greater-equal': 'GEQUAL', always: 'ALWAYS' };
const TOPOLOGY = { 'point-list': 'POINTS', 'line-list': 'LINES', 'line-strip': 'LINE_STRIP', 'triangle-list': 'TRIANGLES', 'triangle-strip': 'TRIANGLE_STRIP' };
const FACTOR = { zero: 'ZERO', one: 'ONE', src: 'SRC_COLOR', 'one-minus-src': 'ONE_MINUS_SRC_COLOR', 'src-alpha': 'SRC_ALPHA',
  'one-minus-src-alpha': 'ONE_MINUS_SRC_ALPHA', dst: 'DST_COLOR', 'one-minus-dst': 'ONE_MINUS_DST_COLOR', 'dst-alpha': 'DST_ALPHA',
  'one-minus-dst-alpha': 'ONE_MINUS_DST_ALPHA', 'src-alpha-saturated': 'SRC_ALPHA_SATURATE', constant: 'CONSTANT_COLOR',
  'one-minus-constant': 'ONE_MINUS_CONSTANT_COLOR' };
const OPERATION = { add: 'FUNC_ADD', subtract: 'FUNC_SUBTRACT', 'reverse-subtract': 'FUNC_REVERSE_SUBTRACT', min: 'MIN', max: 'MAX' };
const STENCIL = { keep: 'KEEP', zero: 'ZERO', replace: 'REPLACE', invert: 'INVERT', 'increment-clamp': 'INCR', 'decrement-clamp': 'DECR',
  'increment-wrap': 'INCR_WRAP', 'decrement-wrap': 'DECR_WRAP' };

// linked: the program from programs.js. points: the layout's uniform binding points. vertexLayout: from vertex.js.
export function glPipeline(gl, desc, linked, points, vertexLayout) {
  const { primitive, depthStencil: depth, multisample } = desc;
  const groups = desc.layout.record.desc.bindGroupLayouts.map((layout) => layout.record.desc.entries);

  const face = (f) => ({ func: gl[COMPARE[f.compare]], fail: gl[STENCIL[f.failOp]], zfail: gl[STENCIL[f.depthFailOp]], pass: gl[STENCIL[f.passOp]] });
  const faces = depth ? [face(depth.stencilFront), face(depth.stencilBack)] : null;
  const idle = (f) => f.func === gl.ALWAYS && f.fail === gl.KEEP && f.zfail === gl.KEEP && f.pass === gl.KEEP;

  const targets = (desc.fragment?.targets ?? []).map((t) => {
    const part = t.blend ?? { color: { operation: 'add', srcFactor: 'one', dstFactor: 'zero' }, alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'zero' } };
    return { blend: !!t.blend, colorOp: gl[OPERATION[part.color.operation]], alphaOp: gl[OPERATION[part.alpha.operation]],
      srcColor: gl[FACTOR[part.color.srcFactor]], dstColor: gl[FACTOR[part.color.dstFactor]],
      srcAlpha: gl[FACTOR[part.alpha.srcFactor]], dstAlpha: gl[FACTOR[part.alpha.dstFactor]], mask: t.writeMask };
  });
  const differs = (t) => Object.keys(t).some((k) => t[k] !== targets[0][k]);

  // Where each uniform buffer of each group goes, and which of them move with a dynamic offset (in binding order).
  const uniforms = groups.map((entries, g) => {
    const out = [];
    entries.forEach((e, i) => { if (e.buffer) out.push({ entry: i, point: points.get(`${g},${e.binding}`).point, dynamic: e.buffer.hasDynamicOffset }); });
    return out;
  });
  const at = ([g, binding]) => ({ group: g, entry: groups[g].findIndex((e) => e.binding === binding) });
  const textures = linked.textures.map((pair) => ({ unit: pair.unit, texture: at(pair.texture), sampler: pair.sampler && at(pair.sampler) }));

  return {
    linked, uniforms, textures,
    vertex: vertexLayout,
    mode: gl[TOPOLOGY[primitive.topology]],
    cull: primitive.cullMode === 'none' ? 0 : primitive.cullMode === 'front' ? gl.FRONT : gl.BACK,
    // The vertex shader turns y over (epilogue.js), which turns every winding round.
    front: primitive.frontFace === 'ccw' ? gl.CW : gl.CCW,
    // GL writes depth only while testing it.
    depthTest: !!depth && (depth.depthWriteEnabled || depth.depthCompare !== 'always'),
    depthFunc: depth ? gl[COMPARE[depth.depthCompare]] : gl.ALWAYS,
    depthWrite: !!depth?.depthWriteEnabled,
    bias: depth?.depthBias ?? 0,
    slope: depth?.depthBiasSlopeScale ?? 0,
    stencil: faces && !faces.every(idle) ? faces : null,
    stencilRead: (depth?.stencilReadMask ?? 0) & 0xff,
    stencilWrite: (depth?.stencilWriteMask ?? 0) & 0xff,
    alphaToCoverage: multisample.alphaToCoverageEnabled,
    targets,
    independent: targets.some(differs),
  };
}

// Everything about a draw that the pipeline says, for replay.js and the warm-up alike. reference: the stencil reference.
export function applyPipeline(gl, state, p, reference) {
  state.program(p.linked.program);
  state.enable(gl.CULL_FACE, p.cull !== 0);
  if (p.cull) state.cullFace(p.cull);
  state.frontFace(p.front);
  state.enable(gl.DEPTH_TEST, p.depthTest);
  if (p.depthTest) {
    state.depthFunc(p.depthFunc);
    state.depthMask(p.depthWrite);
  }
  state.enable(gl.POLYGON_OFFSET_FILL, p.bias !== 0 || p.slope !== 0);
  state.polygonOffset(p);
  state.enable(gl.STENCIL_TEST, p.stencil !== null);
  if (p.stencil) {
    for (let face = 0; face < 2; face++) {
      const f = p.stencil[face];
      state.stencilFunc(face, f.func, reference, p.stencilRead);
      state.stencilOp(face, f.fail, f.zfail, f.pass);
      state.stencilMask(face, p.stencilWrite);
    }
  }
  state.enable(gl.SAMPLE_ALPHA_TO_COVERAGE, p.alphaToCoverage);
  // One state for all targets unless they differ, which the front allows only where each can have its own.
  const n = p.independent ? p.targets.length : Math.min(1, p.targets.length);
  for (let i = 0; i < n; i++) {
    const t = p.targets[i], at = p.independent ? i : -1;
    state.blend(at, t.blend, t.colorOp, t.alphaOp, t.srcColor, t.dstColor, t.srcAlpha, t.dstAlpha);
    state.colorMask(at, t.mask);
  }
}
