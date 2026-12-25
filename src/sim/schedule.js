// The order systems run in (plan.md section 8). It follows from the phases and from `after` and `before`, never from the order
// of registration. Two systems of a phase whose declarations conflict must be ordered by the declarations of one of them:
// if they are not, the build fails, because the result would otherwise hang on a choice nobody made.
export const PHASES = ['input', 'think', 'act', 'move', 'resolve', 'late'];

// Systems in the order to run them. Each: { name, phase, after, before, structural, reads, writes } where reads and writes
// are { components, resources, channels }.
export function orderSystems(systems) {
  const byName = new Map();
  for (const s of systems) {
    if (byName.has(s.name)) throw new Error(`system ${s.name}: declared twice`);
    if (!PHASES.includes(s.phase)) throw new Error(`system ${s.name}: unknown phase "${s.phase}" (phases are ${PHASES.join(' ')})`);
    byName.set(s.name, s);
  }
  // By character codes, not by the machine's language.
  const names = [...byName.keys()].sort();
  const next = new Map(names.map((n) => [n, new Set()]));
  const order = (first, then, said) => {
    const a = PHASES.indexOf(byName.get(first).phase), b = PHASES.indexOf(byName.get(then).phase);
    if (a > b) throw new Error(`${said}, but ${first} is in the later phase ${PHASES[a]} and ${then} in ${PHASES[b]}`);
    if (a === b) next.get(first).add(then);
  };
  for (const name of names) {
    const s = byName.get(name);
    for (const other of [...s.after, ...s.before]) if (!byName.has(other)) throw new Error(`system ${name}: depends on "${other}", which does not exist`);
    for (const other of s.after) order(other, name, `system ${name} is to run after ${other}`);
    for (const other of s.before) order(name, other, `system ${name} is to run before ${other}`);
  }

  // Everything each system comes before, and the cycle if there is one.
  const reach = new Map(), path = [];
  const reachable = (name) => {
    if (reach.has(name)) return reach.get(name);
    if (path.includes(name)) throw new Error(`systems wait for each other: ${[...path.slice(path.indexOf(name)), name].join(' -> ')}`);
    path.push(name);
    const all = new Set();
    for (const n of [...next.get(name)].sort()) {
      all.add(n);
      for (const m of reachable(n)) all.add(m);
    }
    path.pop();
    reach.set(name, all);
    return all;
  };
  names.forEach(reachable);

  checkConflicts(names.map((n) => byName.get(n)), reach);
  checkEvents(names.map((n) => byName.get(n)), reach);

  const ordered = [];
  for (const phase of PHASES) {
    const left = names.filter((n) => byName.get(n).phase === phase);
    while (left.length) {
      const at = left.findIndex((n) => !left.some((m) => next.get(m).has(n)));
      ordered.push(byName.get(left.splice(at, 1)[0]));
    }
  }
  return ordered;
}

const all = (access) => [...access.components, ...access.resources, ...access.channels];
// What two systems cannot touch in either order with the same result.
function clash(a, b) {
  const written = new Set(all(a.writes));
  const found = [...all(b.writes), ...all(b.reads)].find((thing) => written.has(thing));
  if (found) return found.name;
  const theirs = new Set(all(b.writes));
  const other = all(a.reads).find((thing) => theirs.has(thing));
  if (other) return other.name;
  // Creating, destroying and reshaping entities changes what every loop over components sees.
  const entities = (s) => s.structural || s.reads.components.length > 0 || s.writes.components.length > 0;
  return (a.structural && entities(b)) || (b.structural && entities(a)) ? 'the set of entities' : null;
}

function checkConflicts(systems, reach) {
  const faults = [];
  for (let i = 0; i < systems.length; i++) {
    for (let j = i + 1; j < systems.length; j++) {
      const a = systems[i], b = systems[j];
      if (a.phase !== b.phase || reach.get(a.name).has(b.name) || reach.get(b.name).has(a.name)) continue;
      const thing = clash(a, b);
      if (thing) faults.push(`${a.name} and ${b.name} both use ${thing} in phase ${a.phase}: say which runs first`);
    }
  }
  if (faults.length) throw new Error(faults.join('; '));
}

// An event is seen in the tick it is emitted in, so every emitter runs before every reader.
function checkEvents(systems, reach) {
  for (const reader of systems) {
    for (const channel of reader.reads.channels) {
      const emitters = systems.filter((s) => s.writes.channels.includes(channel));
      if (!emitters.length) throw new Error(`system ${reader.name} reads ${channel.name}, which nothing emits`);
      for (const emitter of emitters) {
        const earlier = PHASES.indexOf(emitter.phase) < PHASES.indexOf(reader.phase) || reach.get(emitter.name).has(reader.name);
        if (!earlier) throw new Error(`system ${reader.name} reads ${channel.name} before ${emitter.name} has emitted it`);
      }
    }
  }
}
