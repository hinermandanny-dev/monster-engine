import { probe } from './alloc-probe.js';
import { probeKernels } from './kernel-probe.js';

const run = process.argv[2] === 'kernels' ? probeKernels : probe;
console.log(JSON.stringify(run(() => process.memoryUsage().heapUsed, global.gc)));
