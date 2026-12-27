// What a pipeline does with a module's fragment stage follows the pipeline, on both backends: without `fragment` there is
// none, and depth is written everywhere; with `fragment`, though it has no target, it runs and what it discards writes no
// depth. The depth prepass of solid things and the shadow of cut-out ones, from one module.
const N = 8;
const probes = [];
// Left: no fragment stage. Right: the stage that discards the left half of its square.
for (const [x, d] of [[1, 0.5], [6, 0.5], [9, 0], [14, 0.5]]) probes.push(['depth', x, 4, [d, d, d, 1], 1e-6]);

export default {
  name: 'depth-only',
  tolerance: { depth: 1e-6 },
  probes,
  build(kit) {
    const depth = kit.target('depth only', 2 * N, N, 'depth32float');
    const module = kit.shader('cut out', {
      wgsl: `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.5, 1.0);
}
@fragment fn fs(@builtin(position) at: vec4f) { if (u32(at.x) % ${N}u < ${N / 2}u) { discard; } }`,
      vertex: 'void main() { gl_Position = vec4(vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0, 0.5, 1.0); }',
      fragment: `void main() { if (uint(gl_FragCoord.x) % ${N}u < ${N / 2}u) discard; }`,
      usesVertexIndex: true,
    });
    const layout = kit.keep(kit.rhi.createPipelineLayout({ label: 'cut out layout', bindGroupLayouts: [] }));
    const pipeline = (label, more) => kit.keep(kit.rhi.createRenderPipeline({ label, layout, vertex: { module, buffers: [] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' }, ...more }));
    // With the stage first: one program kept for both would be the one that discards.
    const cut = pipeline('cut out depth', { fragment: { module, targets: [] } });
    const solid = pipeline('solid depth', {});
    return {
      outputs: { depth: depth.texture },
      render(encoder) {
        const pass = encoder.beginRenderPass({ label: 'depth only', colorAttachments: [],
          depthStencilAttachment: { view: depth.view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 } });
        for (const [x, p] of [[0, solid], [N, cut]]) {
          pass.setViewport(x, 0, N, N);
          pass.setPipeline(p);
          pass.draw(3);
        }
        pass.end();
      },
    };
  },
};
