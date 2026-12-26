// A small simulation that uses every kind of state: typed fields of every type, a tag, a cosmetic component, resources,
// streams and a fork, input, events, and entities that come, go and change shape.
import { Schema } from '../src/sim/ecs/schema.js';
import { World } from '../src/sim/ecs/world.js';
import { Sim } from '../src/sim/sim.js';

export function scene({ seed = 5, capacity, verify = false, start = 700 } = {}) {
  const schema = new Schema();
  const Pos = schema.component('pos', { x: 'f64', y: 'f32' }, { interpolate: true });
  const Kit = schema.component('kit', { a: 'i32', b: 'u32', c: 'i16', d: 'u16', e: 'i8', f: 'u8', g: 'eid' });
  const Mark = schema.component('mark');
  const Gloss = schema.component('gloss', { shine: 'f32' }, { hash: false });
  const world = new World(schema, { capacity });
  const sim = new Sim(world, { seed, verify });
  const wind = sim.resource('wind', { force: new Float64Array(2), turns: new Uint8Array(3) });
  const bumps = sim.channel('bumps', { n: 'i32' });
  const movers = world.query({ all: [Pos, Kit] });
  const prefab = world.prefab([Pos, Kit], [[Pos.fields.x, 1], [Kit.fields.e, -1]]);
  const glossy = world.prefab([Pos, Kit, Gloss]);
  const unit = new Float64Array(1);
  sim.system({
    name: 'live', phase: 'move', structural: true, writes: [Pos, Kit, Gloss, wind, bumps],
    run(ctx) {
      const { commands, input } = ctx, force = ctx.resourceMut(wind).force, turns = ctx.resourceMut(wind).turns;
      for (let i = 0; i < input.count; i++) force[0] += input.x[i] + input.a[i];
      ctx.random.unitInto(unit, 0);
      force[1] += unit[0];
      turns[ctx.tick % 3] += 1;
      const crowd = ctx.random.fork('crowd');
      for (const chunk of movers.chunks) {
        for (let i = 0; i < chunk.count; i++) {
          const eid = chunk.entities[i], roll = crowd.intBelow(1000);
          ctx.write(chunk, Pos.fields.x)[i] += 0.001 * roll + force[0];
          ctx.write(chunk, Pos.fields.y)[i] = ctx.read(chunk, Pos.fields.x)[i] * 0.5;
          ctx.write(chunk, Kit.fields.a)[i] -= roll;
          if (roll < 8) commands.destroy(eid);
          else if (roll < 11) commands.add(eid, Mark);
          else if (roll < 14) commands.remove(eid, Mark);
          else if (roll === 14) { const e = ctx.emitter(bumps); const k = e.push(); e.data.n[k] = i; }
        }
      }
      for (let i = 0; i < 4; i++) {
        const born = commands.spawn(i ? prefab : glossy);
        commands.set(born, Kit.fields.g, born);
      }
    },
  });
  sim.build();
  for (let i = 0; i < start; i++) world.spawn(i % 5 ? prefab : glossy);
  return { sim, world, schema, Pos, Kit, Mark, Gloss, wind, movers, prefab, glossy };
}

// Steps, telling it something now and then.
export function run(sim, ticks) {
  for (let i = 0; i < ticks; i++) {
    if (sim.tick % 7 === 3) sim.input.push(2, 1, 0, 0.001 * (sim.tick % 11));
    sim.step();
  }
}
