// What every part of the rhi and everything above it shares (plan.md sections 2 and 4). The values are WebGPU's own.
export const BufferUsage = Object.freeze({ MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64,
  STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 });
export const TextureUsage = Object.freeze({ COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 });
export const ShaderStage = Object.freeze({ VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
export const ColorWrite = Object.freeze({ RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 });
// Bind groups by how often they change.
export const Rate = Object.freeze({ FRAME: 0, VIEW: 1, MATERIAL: 2, OBJECT: 3 });

// The portable limits: enforced on both backends, checked against the driver at boot.
export const LIMITS = Object.freeze({
  bindGroups: 4,
  uniformBindingSize: 16384,
  uniformOffsetAlignment: 256,
  dynamicOffsetsPerLayout: 8,
  uniformBuffersPerStage: 12,
  texturesPerStage: 16,
  samplersPerStage: 16,
  texturePairsPerProgram: 31,   // the 32nd unit is kept for uploads
  vertexBuffers: 8,
  vertexAttributes: 16,
  vertexStride: 2048,
  colorTargets: 4,
  colorBytesPerSample: 32,
  interStageVariables: 15,
  textureSize2d: 4096,
  textureSize3d: 256,
  textureLayers: 256,
  // Compute and storage: WebGPU only (caps), so WebGL2 is asked nothing about them.
  storageBuffersPerStage: 8,
  storageTexturesPerStage: 4,
  storageBindingSize: 134217728,
  dispatchSize: 65535,
});

// code: what a caller can act on. label: the object the mistake is about.
export class RhiError extends Error {
  constructor(code, message, label = '') {
    super(label ? `${label}: ${message}` : message);
    this.name = 'RhiError';
    this.code = code;
    this.label = label;
  }
}

// The code of anything thrown. A DOMException, which is what a browser refuses with, has a numeric `code` of its own that
// says nothing (0 for a GPUPipelineError): only a word is taken.
export const codeOf = (error, fallback) => (typeof error.code === 'string' ? error.code : fallback);
