// What a WGSL module declares at each @group and @binding, and whether a bind group layout says the same. WebGPU holds a
// pipeline to this when it is built; WebGL2 knows nothing of WGSL, so it is asked here, once, for both.
const DECLARATION = /((?:@(?:group|binding)\s*\(\s*\d+\s*\)\s*){2})var(?:\s*<([^>]*)>)?\s+\w+\s*:\s*(\w+)(?:\s*<\s*(\w+))?/g;
export const stripped = (source) => source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ');

// -> Map "group,binding": { kind: 'buffer' | 'sampler' | 'texture' | 'storageTexture', ... }
export function declaredBindings(wgsl) {
  const found = new Map();
  for (const [, at, space, type, of] of stripped(wgsl).matchAll(DECLARATION)) {
    const number = (what) => Number(new RegExp(`@${what}\\s*\\(\\s*(\\d+)`).exec(at)?.[1]);
    let binding;
    if (space !== undefined) {
      const [where, access] = space.split(',').map((s) => s.trim());
      binding = { kind: 'buffer', type: where === 'uniform' ? 'uniform' : access === 'read_write' ? 'storage' : 'read-only-storage' };
    } else if (type === 'sampler' || type === 'sampler_comparison') {
      binding = { kind: 'sampler', comparison: type === 'sampler_comparison' };
    } else if (type.startsWith('texture_')) {
      const [, storage, depth, dimension] = /^texture_(storage_)?(depth_)?(?:multisampled_)?(\w+)$/.exec(type);
      binding = { kind: storage ? 'storageTexture' : 'texture', dimension: dimension.replace('_', '-'), sample: depth ? 'depth' : of };
    } else continue;
    found.set(`${number('group')},${number('binding')}`, binding);
  }
  return found;
}

const SAMPLE_TYPES = { f32: ['float', 'unfilterable-float'], u32: ['uint'], i32: [], depth: ['depth'] };

// -> null, or what the entry should have said.
export function misdeclared(declared, entry) {
  if (!entry[declared.kind]) return `the shader declares a ${declared.kind} there`;
  const said = entry[declared.kind];
  if (declared.kind === 'buffer') return said.type === declared.type ? null : `the shader declares a ${declared.type} buffer, not ${said.type}`;
  if (declared.kind === 'sampler') {
    return (said.type === 'comparison') === declared.comparison ? null : `the shader declares ${declared.comparison ? 'a comparison' : 'a plain'} sampler, not ${said.type}`;
  }
  if (said.viewDimension !== declared.dimension) return `the shader declares a ${declared.dimension} texture, not ${said.viewDimension}`;
  if (declared.kind === 'storageTexture') return said.format === declared.sample ? null : `the shader declares ${declared.sample}, not ${said.format}`;
  return SAMPLE_TYPES[declared.sample]?.includes(said.sampleType) ? null : `the shader declares ${declared.sample === 'depth' ? 'a depth' : `an ${declared.sample}`} texture, not sampleType ${said.sampleType}`;
}
