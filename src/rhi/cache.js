// Equal descriptors give one object (samplers, layouts, pipelines; plan.md section 10). The key is made from the whole
// normalised descriptor, so a field cannot be forgotten: an object of the rhi stands for its id, anything else for itself.
function text(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'u';
  if (value.record) return `#${value.record.id}`;
  if (Array.isArray(value)) return `[${value.map(text).join(',')}]`;
  let out = '';
  for (const name of Object.keys(value).sort()) {
    // Neither names the object: the first label stays, and samplers and layouts have nothing to restore.
    if (name !== 'label' && name !== 'restore' && value[name] !== undefined) out += `${name}:${text(value[name])},`;
  }
  return `{${out}}`;
}
export const cacheKey = (kind, desc) => `${kind} ${text(desc)}`;
