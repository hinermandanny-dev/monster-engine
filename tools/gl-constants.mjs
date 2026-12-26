// The numbers the fake WebGL2 context uses, read from a real one, so that the fake cannot invent them (plan.md section 14).
//   node tools/gl-constants.mjs        rewrites tests/fake/gl-constants.json
import { writeFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { launch, WITH_GPU } from './browser/launch.mjs';
import { EXTENSIONS } from '../src/rhi/webgl2/backend.js';

export async function harvest(page) {
  return page.eval(`(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const numbers = (object) => {
      const out = {};
      for (const key in object) if (typeof object[key] === 'number' && /^[A-Z][A-Z0-9_x]*$/.test(key)) out[key] = object[key];
      return Object.fromEntries(Object.entries(out).sort());
    };
    const extensions = {};
    for (const name of ${JSON.stringify([...EXTENSIONS, 'WEBGL_debug_renderer_info'].sort())}) {
      const extension = gl.getExtension(name);
      if (extension) extensions[name] = numbers(extension);
    }
    return { context: numbers(WebGL2RenderingContext), extensions };
  })()`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const page = await launch('chrome', WITH_GPU.chrome);
  try {
    const got = await harvest(page);
    writeFileSync(fileURLToPath(new URL('../tests/fake/gl-constants.json', import.meta.url)), `${JSON.stringify(got)}\n`);
    console.log(`${Object.keys(got.context).length} constants, extensions: ${Object.keys(got.extensions).join(' ')}`);
  } finally { await page.close(); }
}
