// Writes tests/golden/dmath.json from the original C sources. Needs gcc and the network; running the tests needs neither.
//   node tools/golden/dmath.mjs
// The sources are downloaded into a temporary directory and refused unless they are byte for byte the ones named here.
import { writeFileSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { FUNCTIONS, inputsFor, inputHash, resultHashes } from '../../tests/golden/dmath-inputs.js';

const NETLIB = 'https://netlib.org/fdlibm/';
const FREEBSD = 'https://raw.githubusercontent.com/freebsd/freebsd-src/a668ffe735448312134e56166f48337a1df94da6/lib/msun/src/';
const SOURCES = [
  [NETLIB, 'fdlibm.h', '64113c472c2676499288bc35a821b0867916552930bc52c7445d2c50dddf0e71'],
  [NETLIB, 'e_acos.c', 'bc9fbb24c214030604c0df4c811370f37d511e0c72580767d8c81bd68b0c3a5a'],
  [NETLIB, 'e_asin.c', '4ec96c4c7747df94911404b1577e404e13efc51e104f1934e72b536b61adc911'],
  [NETLIB, 'e_atan2.c', '61dbf9edc927468280ccde872ecfb7cb1ea7cbaf6e1b28e7021c968abe5f7c6e'],
  [NETLIB, 'e_exp.c', '04c96195b7ced914d659b5fd204724c182f091af8631fe42016ad6e27cb302ef'],
  [NETLIB, 'e_hypot.c', '87425adcaeabfebcf9f78ba774f4b29d2a158c1f948e2b3129e74b5d6e9cc2ff'],
  [NETLIB, 'e_log.c', 'a2b1bd1b367026a35f36da53425cd618386c3bf69d23ac224a40791aa9855ac9'],
  [NETLIB, 'e_pow.c', '763b86baa63eb3518b43f7f3e44e5ed10992b62650f4a45c3a2ea6015e6d5122'],
  [NETLIB, 'e_rem_pio2.c', '3a08dd4a38f9f9fc9478a33ca05cb81a6566f1010ab14412e97cae091bede16b'],
  [NETLIB, 'k_cos.c', '841086c75288f3f9fef03bae2a9dc24e99c3cdb2035e170c69452013a7b5befc'],
  [NETLIB, 'k_rem_pio2.c', '5796209ea3fe1af88e22badeaed0f6a6aa923914e097e227c410527cb5815740'],
  [NETLIB, 'k_sin.c', '75d391f3c124806ce14893cd038ae5dd10663e40430ffa174d5fddcb33012167'],
  [NETLIB, 'k_tan.c', '9dfd4c84f7930da3184a6c425ce7901979c84088cf231c33a7edefc3e0f487c0'],
  [NETLIB, 's_atan.c', '8583c253aed6318dee2a48135e3f3b1328d838a390372a69414ac41eb5ce5ce1'],
  [NETLIB, 's_cbrt.c', '7ce1c7299e60b9b998393312b140fa8738d13f11d89b88dd47d5c2df81eadfbb'],
  [NETLIB, 's_cos.c', 'bdcbea3c83b2d4aa521b9a5341f3e58b8cb9c8d326fcc4abb715f3704cf17799'],
  [NETLIB, 's_scalbn.c', '9ad1bb374fc2951ec086474c82373b45bccfdecd34d631974dccf8633f40d99e'],
  [NETLIB, 's_sin.c', '4d5edb75368e4f8e0ac18682d3ae4b6944ba06801637cf0df6f378d6211f4c81'],
  [NETLIB, 's_tan.c', 'f86caed50cf19150e0be229469785ce937d8d9b37046541408bce146180ba685'],
  [FREEBSD, 'e_log2.c', 'd198050a2fe24eb1786afa8a8d2035bb592fd2141ae1f21a80bc49273d01f57d'],
  [FREEBSD, 'k_log.h', 'ebab5a01cf619c34f83773981b8a09d07c3f5775ad0f2ebf798183da3920bc6f'],
];
// No fused multiply-add, no builtins, no aliasing assumptions: the C must do exactly the operations it says.
const FLAGS = ['-O0', '-ffp-contract=off', '-fno-builtin', '-fno-strict-aliasing', '-w', '-D__LITTLE_ENDIAN',
  '-Dsin=fd_sin', '-Dcos=fd_cos', '-Dtan=fd_tan', '-Datan=fd_atan', '-Dcbrt=fd_cbrt', '-Dscalbn=fd_scalbn', '-Dlog2=fd_log2'];

const work = mkdtempSync(join(tmpdir(), 'me-golden-'));
try {
  for (const [from, name, want] of SOURCES) {
    const answer = await fetch(from + name);
    if (!answer.ok) throw new Error(`${from + name}: ${answer.status}`);
    const bytes = Buffer.from(await answer.arrayBuffer());
    const got = createHash('sha256').update(bytes).digest('hex');
    if (got !== want) throw new Error(`${name} is not the file this oracle was written for (sha256 ${got})`);
    writeFileSync(join(work, name), bytes);
  }
  copyFileSync(new URL('dmath.c', import.meta.url), join(work, 'driver.c'));
  copyFileSync(new URL('math_private.h', import.meta.url), join(work, 'math_private.h'));
  writeFileSync(join(work, 'math.h'), '/* e_log2.c asks for it and needs nothing: the system one collides with the renaming */\n');
  const sources = ['driver.c', ...SOURCES.map((s) => s[1]).filter((n) => n.endsWith('.c'))];
  execFileSync('gcc', [...FLAGS, '-I.', ...sources, '-lm', '-o', 'dmath'], { cwd: work, stdio: 'inherit' });

  const golden = {};
  for (const name of Object.keys(FUNCTIONS)) {
    const columns = inputsFor(name), n = columns[0].length, flat = new Float64Array(n * columns.length);
    columns.forEach((c, k) => c.forEach((v, i) => { flat[i * columns.length + k] = v; }));
    const out = execFileSync(join(work, 'dmath'), [name], { input: Buffer.from(flat.buffer), maxBuffer: 1 << 28 });
    if (out.length !== n * 8) throw new Error(`${name}: ${out.length / 8} results for ${n} inputs`);
    const results = new Float64Array(new Uint8Array(out).buffer);
    golden[name] = { count: n, inputs: inputHash(columns), results: resultHashes(results) };
    console.log(name, n);
  }
  writeFileSync(new URL('../../tests/golden/dmath.json', import.meta.url), `${JSON.stringify(golden)}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
