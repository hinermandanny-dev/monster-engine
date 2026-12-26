// Classic workers from a Blob URL, the only kind that works from file:// in both browsers (plan.md section 1), as job
// transports. A refused worker does not throw: it reports an error later, which the scheduler takes as a failed start.
export function workerSpawner(source) {
  let url = null;
  return () => {
    url ??= URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const worker = new Worker(url);
    return {
      post: (message, transfer) => worker.postMessage(message, transfer),
      listen({ message, error }) {
        worker.onmessage = (e) => message(e.data);
        worker.onmessageerror = () => error('a message could not be read');
        // Handled here, so it must not go on to the page and raise the fault screen.
        worker.onerror = (e) => {
          e.preventDefault?.();
          error(e.message || 'the worker failed');
        };
      },
      terminate: () => worker.terminate(),
    };
  };
}
