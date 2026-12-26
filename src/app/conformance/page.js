// ?conformance (plan.md section 11): the suite's scenes run on the page's own rhi, each with its pictures and what its probes
// found, so that a machine nobody here has can be judged by looking and by one saved report.
import { SCENES, runScene, lacks } from './run.js';

// A picture as a BMP address: 32 bits a texel, rows from the top (a negative height says so). Float values are clipped.
function bitmap({ width, height, float, values }) {
  const header = 54, bytes = new Uint8Array(header + width * height * 4), view = new DataView(bytes.buffer);
  bytes[0] = 0x42;
  bytes[1] = 0x4d;
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, header, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, -height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 32, true);
  const byte = (v) => Math.max(0, Math.min(255, Math.round(float ? v * 255 : v)));
  for (let i = 0; i < width * height; i++) {
    const at = header + i * 4;
    bytes[at] = byte(values[i * 4 + 2]);
    bytes[at + 1] = byte(values[i * 4 + 1]);
    bytes[at + 2] = byte(values[i * 4]);
    bytes[at + 3] = 255;
  }
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/bmp;base64,${btoa(text)}`;
}

function element(parent, tag, text = '', style = '') {
  const e = parent.appendChild(document.createElement(tag));
  e.textContent = text;
  if (style) e.style.cssText = style;
  return e;
}

// -> { passed, failed: [{ name, wrong }], skipped: [name] }. The summary is also the first line on screen.
export async function showConformance(rhi, root) {
  const box = element(root, 'section');
  box.id = 'conformance';
  const summary = element(box, 'h2', 'Conformance: running', 'font-size:16px');
  const result = { passed: 0, failed: [], skipped: [] };
  for (const scene of SCENES) {
    const row = element(box, 'div', '', 'margin:0 0 12px');
    const title = element(row, 'div', scene.name);
    const missing = lacks(rhi, scene);
    if (missing.length) {
      result.skipped.push(scene.name);
      title.textContent = `${scene.name}: not run here, this backend has no ${missing.join(', ')}`;
      continue;
    }
    const errors = rhi.diag.errors;
    let wrong, pictures = {};
    try { ({ wrong, pictures } = await runScene(rhi, scene)); }
    catch (e) { wrong = [e.message]; }
    if (rhi.diag.errors !== errors) wrong.push(`${rhi.diag.errors - errors} errors in the log`);
    if (wrong.length) result.failed.push({ name: scene.name, wrong });
    else result.passed++;
    title.textContent = wrong.length ? `${scene.name}: WRONG: ${wrong.join('; ')}` : `${scene.name}: right`;
    title.style.color = wrong.length ? '#ff8a80' : '';
    for (const [name, picture] of Object.entries(pictures)) {
      const image = element(row, 'img', '', 'image-rendering:pixelated;margin:4px 8px 0 0;background:#000;vertical-align:top');
      image.alt = `${scene.name} ${name}`;
      image.title = name;
      image.width = picture.width * 2;
      image.height = picture.height * 2;
      image.src = bitmap(picture);
    }
  }
  summary.textContent = `Conformance: ${result.passed} right, ${result.failed.length} wrong, ${result.skipped.length} not run here`;
  return result;
}
