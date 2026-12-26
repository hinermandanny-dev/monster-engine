// What is only counted where it happens (plan.md section 15) is looked at here a few times a second, and a change is logged.
// Looking allocates nothing while nothing changes.
export function createWatch(sim, recorder, log) {
  const sum = (list, of) => () => {
    let n = 0;
    for (let i = 0; i < list.length; i++) n += of(list[i]);
    return n;
  };
  const watched = [
    // [name, level, what it means, read]. Growth is by design, if rare; the others lose or ignore something.
    ['world.grown', 'info', 'the entity table grew', () => sim.world.grown],
    ['commands.grown', 'info', 'the command buffer grew', () => sim.commands.grown],
    ['input.grown', 'info', 'the input queue grew', () => sim.input.grown],
    ['recorder.grown', 'info', 'the recording grew for one very busy tick', () => recorder.grown],
    ['channels.grown', 'info', 'an event channel grew', sum(sim.channels, (c) => c.grown)],
    ['lists.grown', 'info', 'a list resource grew', sum(sim.resources, (r) => r.grown ?? 0)],
    ['events.dropped', 'warn', 'events were lost: nobody drained an outbox', sum(sim.channels, (c) => c.outbox?.dropped ?? 0)],
    ['world.deadOps', 'warn', 'something acted on a dead entity', () => sim.world.deadOps],
    ['world.retired', 'warn', 'entity slots were retired', () => sim.world.retired],
  ];
  const seen = new Float64Array(watched.length);
  return {
    check() {
      for (let i = 0; i < watched.length; i++) {
        const [name, level, message, read] = watched[i], now = read();
        if (now === seen[i]) continue;
        seen[i] = now;
        log[level]('sim', name, message, { total: now });
      }
    },
    counters: () => Object.fromEntries(watched.map(([name, , , read]) => [name, read()])),
  };
}
