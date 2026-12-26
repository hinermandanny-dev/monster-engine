import { probe } from './alloc-probe.js';
import { probeKernels } from './kernel-probe.js';
import { probe as probeFrame } from './frame-probe.js';

// 'ticks', 'kernels', or 'frame:webgpu' and 'frame:webgl2'.
const [what, backend] = process.argv[2].split(':');
const used = () => process.memoryUsage().heapUsed;
const result = what === 'frame' ? await probeFrame(backend, used, global.gc) : (what === 'kernels' ? probeKernels : probe)(used, global.gc);
console.log(JSON.stringify(result));
