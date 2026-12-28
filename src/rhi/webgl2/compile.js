// The pipelines of the WebGL2 twin, built a step at a time from a timer, so that the page stays alive and a progress bar
// moves (plan.md section 10). With KHR_parallel_shader_compile every program is asked for at once and each pipeline is
// finished when the driver says its program is done; without it, programs are compiled one after another. Either way a step
// finishes pipelines, warm-up draws included, until STEP_MS have passed, and at least one: a slow one has its step to
// itself, and quick ones do not each cost a turn of the timer (4 ms at the least, a second in a hidden tab).
import { RhiError } from '../types.js';
import { startProgram, finishProgram, dropProgram, checkVisibility } from './programs.js';
import { glPipeline } from './pipeline.js';

export const STEP_MS = 8;

// parallel: the extension or null. warm: warm.js. timers: { setTimeout }. now: milliseconds.
export function createCompiler({ gl, state, parallel, clipControl, vertex, warm, timers, now }) {
  const jobs = [];
  let scheduled = false;

  function schedule() {
    if (scheduled || !jobs.length) return;
    scheduled = true;
    timers.setTimeout(step, 0);
  }

  // One program for a module, the binding points of a layout and whether the fragment stage runs, shared by every pipeline of
  // the three and kept with the module.
  // By what the points are, not by which layout: a layout made again is another object, and a module that lives for ever
  // would keep one program for each.
  function start(job) {
    if (job.entry) return;
    const module = job.desc.vertex.module.record, fragment = !!job.desc.fragment;
    const key = JSON.stringify([fragment, ...job.desc.layout.record.native]);
    let entry = module.native.programs.get(key);
    if (!entry) module.native.programs.set(key, entry = { ...startProgram(gl, module.desc, clipControl, fragment), linked: null, error: null });
    job.entry = entry;
  }

  const done = (entry) => !!entry.linked || !!entry.error || gl.getProgramParameter(entry.program, parallel.COMPLETION_STATUS_KHR);

  function finish({ desc, entry }) {
    const module = desc.vertex.module.record, points = desc.layout.record.native;
    if (entry.error) throw entry.error;
    if (!entry.linked) {
      try { entry.linked = finishProgram(gl, state, module.desc, points, entry, !!desc.fragment); }
      catch (e) { entry.error = e; throw e; }
    }
    // Per pipeline: the program is shared by layouts that differ in nothing but what they make visible.
    checkVisibility(gl, module.label, entry.linked.uses, desc.layout.record.desc.bindGroupLayouts);
    const given = desc.vertex.buffers.flatMap((b) => b.attributes.map((a) => a.shaderLocation));
    const missing = entry.linked.attributes.find((a) => !given.includes(a.location));
    if (missing) throw new RhiError('attribute', `${module.label} reads ${missing.name} at location ${missing.location}, which no vertex buffer gives`);
    const pipeline = glPipeline(gl, desc, entry.linked, points, vertex.layout(desc.vertex.buffers));
    warm.draw(pipeline, desc);
    return pipeline;
  }

  // The job to finish now, taken from the list; null while the driver is still working on all of them.
  function next() {
    if (!parallel) return jobs.shift();
    for (const job of jobs) start(job);
    const at = jobs.findIndex((job) => done(job.entry));
    return at < 0 ? null : jobs.splice(at, 1)[0];
  }

  // Finishes one job, if there is one that can be. -> whether another may be tried
  function one() {
    // A lost context answers nothing, so nothing here would ever end.
    if (gl.isContextLost()) {
      for (const job of jobs.splice(0)) job.reject(new RhiError('lost', 'the context was lost while it was built'));
      return false;
    }
    let job = null;
    try {
      job = next();
      if (!job) return false;
      start(job);
      job.resolve(finish(job));
    } catch (e) { job?.reject(e); }
    return jobs.length > 0;
  }

  function step() {
    scheduled = false;
    const began = now();
    while (one() && now() - began < STEP_MS);
    schedule();
  }

  return {
    // -> a promise of the pipeline as replay.js takes it, or of null where it was cancelled.
    compile({ id, desc }) {
      return new Promise((resolve, reject) => {
        if (!desc.vertex.module.record.native) return reject(new RhiError('destroyed', 'the module is gone'));
        jobs.push({ id, desc, entry: null, resolve, reject });
        schedule();
      });
    },
    // The pipeline was destroyed before it was built. A program already asked for stays with its module.
    cancel(id) {
      const at = jobs.findIndex((job) => job.id === id);
      if (at >= 0) jobs.splice(at, 1)[0].resolve(null);
    },
    // The context is gone: what was waiting is built again on the next one, by another compiler.
    abandon() {
      for (const job of jobs.splice(0)) job.resolve(null);
    },
    // The module is going: its programs, finished or not.
    drop(native) {
      for (const entry of native.programs.values()) dropProgram(gl, state, entry);
      native.programs.clear();
    },
  };
}
