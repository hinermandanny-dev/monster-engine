// WebGPU's coordinates on WebGL2, part one of the two places that know (plan.md section 7.1; the other is present.js).
// The vertex shader's y is negated, so row 0 of every render target is GL's row 0, as it is WebGPU's. Depth is 0..1 by
// EXT_clip_control where there is one, and by rebuilding z here where there is none.
const MAIN = /\bvoid\s+main\s*\(\s*(?:void\s*)?\)/;

export function withEpilogue(vertex, clipControl) {
  const z = clipControl ? '' : ' gl_Position.z = 2.0 * gl_Position.z - gl_Position.w;';
  return `${vertex.replace(MAIN, 'void me_main()')}
void main() { gl_PointSize = 1.0; me_main(); gl_Position.y = -gl_Position.y;${z} }
`;
}
