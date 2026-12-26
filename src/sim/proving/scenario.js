// The proving scenario (plan.md section 9): labelled test content, never a game feature. About a thousand wanderers that
// keep the deterministic machinery busy (springs, quaternions, dmath, positional hashes, streams, events, input, and
// entities that are born, die and change shape), so that two engines that differ anywhere end in different state hashes,
// and code that allocates per tick is caught. Written to the hot-path rule of plan.md section 4.
import { Schema } from '../ecs/schema.js';
import { World } from '../ecs/world.js';
import { Sim } from '../sim.js';
import { place as entityPlace } from '../ecs/context.js';
import { springCoefficients, springStep, quatSpringStep, SPRING_SIZE } from '../../core/springs.js';
import { integrate, rotate, fromAxisAngle } from '../../core/quat.js';
import { sinAt, atan2At, hypotAt, powAt, logAt } from '../../core/dmath.js';
import { hash3At } from '../../core/hash.js';
import { TICK } from '../../core/time.js';

export const PUFF = 1;               // the one input type: a = gusts to add, x and z = which way
export const PROVING_TICKS = 36000;  // ten simulated minutes
export const HASH_EVERY = 3600;
export const WANDERERS = 1000;
const BORN_PER_TICK = 3;
const DT = Float64Array.of(TICK);
const UP = Float64Array.of(0, 1, 0);
const FORWARD = Float64Array.of(0, 0, 1);

export function proving({ seed = 1, verify = false, wanderers = WANDERERS } = {}) {
  const schema = new Schema();
  const Pos = schema.component('pos', { x: 'f64', y: 'f64', z: 'f64' }, { interpolate: true });
  const Vel = schema.component('vel', { x: 'f64', y: 'f64', z: 'f64' });
  const Turn = schema.component('turn', { x: 'f64', y: 'f64', z: 'f64', w: 'f64' }, { interpolate: true });
  const Spin = schema.component('spin', { x: 'f64', y: 'f64', z: 'f64' });
  const Life = schema.component('life', { left: 'i32', age: 'u32' });
  const Home = schema.component('home', { x: 'f32', z: 'f32' });
  const Excited = schema.component('excited', { until: 'u32' });
  const Heavy = schema.component('heavy', { mass: 'f32' });
  const Friend = schema.component('friend', { who: 'eid' });
  const world = new World(schema, { capacity: 2 * wanderers });
  const sim = new Sim(world, { seed, verify });

  const wind = sim.resource('wind', { force: new Float64Array(3), velocity: new Float64Array(3) });
  const tally = sim.resource('tally', { born: new Uint32Array(1), died: new Uint32Array(1), arrived: new Uint32Array(1), far: new Float64Array(1), newest: new Uint32Array(1) });
  const arrivals = sim.channel('arrivals', { who: 'eid', cell: 'u32' });

  const still = world.query({ all: [Pos, Vel, Turn, Spin, Life, Home] });
  const excitable = world.query({ all: [Life], none: [Excited] });
  const excited = world.query({ all: [Life, Excited] });
  const base = [Pos, Vel, Turn, Spin, Life, Home, Friend];
  const unit = [[Turn.fields.w, 1]];
  const plain = world.prefab(base, unit);
  const heavy = world.prefab([...base, Heavy], [...unit, [Heavy.fields.mass, 2.5]]);

  // Where each system keeps its working numbers. Nothing in them outlives the tick.
  const T = new Float64Array(16);
  const K = new Float64Array(SPRING_SIZE);
  const P = new Float64Array(2);       // a spring: swings per second, damping ratio
  const X = new Float64Array(8), V = new Float64Array(8), G = new Float64Array(8);
  const H = new Uint32Array(1);
  const ROLL = new Uint32Array(1);

  // The wind is a spring towards whatever it was last told, and the input system is the only thing that tells it.
  sim.system({
    name: 'gust', phase: 'input', writes: [wind],
    run(ctx) {
      const { input } = ctx, data = ctx.resourceMut(wind);
      G[0] = 0; G[1] = 0; G[2] = 0;
      for (let i = 0; i < input.count; i++) {
        if (input.type[i] !== PUFF) continue;
        data.velocity[0] += input.x[i] * input.a[i];
        data.velocity[2] += input.z[i] * input.a[i];
      }
      P[0] = 0.25; P[1] = 0.4;
      springCoefficients(K, 0, P, 0, DT, 0);
      springStep(data.force, 0, data.velocity, 0, G, 0, 3, K, 0);
    },
  });

  // Each wanderer leans towards its friend, found by handle. A friend that has died pulls no more.
  const at = entityPlace();
  sim.system({
    name: 'follow', phase: 'think', reads: [Friend, Pos], writes: [Vel],
    run(ctx) {
      for (let c = 0; c < still.chunks.length; c++) {
        const chunk = still.chunks[c];
        const who = ctx.read(chunk, Friend.fields.who), px = ctx.read(chunk, Pos.fields.x), pz = ctx.read(chunk, Pos.fields.z);
        const vx = ctx.write(chunk, Vel.fields.x), vz = ctx.write(chunk, Vel.fields.z);
        for (let i = 0; i < chunk.count; i++) {
          if (!ctx.locate(at, who[i])) continue;
          vx[i] += (ctx.read(at.chunk, Pos.fields.x)[at.row] - px[i]) * 0.002;
          vz[i] += (ctx.read(at.chunk, Pos.fields.z)[at.row] - pz[i]) * 0.002;
        }
      }
    },
  });

  // Each wanderer springs towards a point that moves round its home.
  sim.system({
    name: 'wander', phase: 'move', reads: [Home, Life, wind], writes: [Pos, Vel],
    run(ctx) {
      const force = ctx.resource(wind).force;
      P[0] = 0.4; P[1] = 0.7;
      springCoefficients(K, 0, P, 0, DT, 0);
      for (let c = 0; c < still.chunks.length; c++) {
        const chunk = still.chunks[c];
        const px = ctx.write(chunk, Pos.fields.x), py = ctx.write(chunk, Pos.fields.y), pz = ctx.write(chunk, Pos.fields.z);
        const vx = ctx.write(chunk, Vel.fields.x), vy = ctx.write(chunk, Vel.fields.y), vz = ctx.write(chunk, Vel.fields.z);
        const hx = ctx.read(chunk, Home.fields.x), hz = ctx.read(chunk, Home.fields.z), age = ctx.read(chunk, Life.fields.age);
        for (let i = 0; i < chunk.count; i++) {
          T[0] = age[i] * 0.013 + hx[i];
          sinAt(T, 1, T, 0);
          T[2] = T[0] * 0.7 + hz[i];
          sinAt(T, 3, T, 2);
          G[0] = hx[i] + 6 * T[1] + force[0];
          G[1] = 1 + T[1] * T[3];
          G[2] = hz[i] + 6 * T[3] + force[2];
          X[0] = px[i]; X[1] = py[i]; X[2] = pz[i];
          V[0] = vx[i]; V[1] = vy[i]; V[2] = vz[i];
          springStep(X, 0, V, 0, G, 0, 3, K, 0);
          px[i] = X[0]; py[i] = X[1]; pz[i] = X[2];
          vx[i] = V[0]; vy[i] = V[1]; vz[i] = V[2];
        }
      }
    },
  });

  // Turns to face the way it moves; the excited ones tumble.
  sim.system({
    name: 'face', phase: 'resolve', reads: [Vel, Excited], writes: [Turn, Spin],
    run(ctx) {
      P[0] = 1.5; P[1] = 1;
      springCoefficients(K, 0, P, 0, DT, 0);
      for (let c = 0; c < still.chunks.length; c++) {
        const chunk = still.chunks[c];
        const tumbling = (chunk.archetype.signature[Excited.id >>> 5] & (1 << (Excited.id & 31))) !== 0;
        const qx = ctx.write(chunk, Turn.fields.x), qy = ctx.write(chunk, Turn.fields.y), qz = ctx.write(chunk, Turn.fields.z), qw = ctx.write(chunk, Turn.fields.w);
        const sx = ctx.write(chunk, Spin.fields.x), sy = ctx.write(chunk, Spin.fields.y), sz = ctx.write(chunk, Spin.fields.z);
        const vx = ctx.read(chunk, Vel.fields.x), vz = ctx.read(chunk, Vel.fields.z);
        for (let i = 0; i < chunk.count; i++) {
          X[0] = qx[i]; X[1] = qy[i]; X[2] = qz[i]; X[3] = qw[i];
          V[0] = sx[i]; V[1] = sy[i]; V[2] = sz[i];
          if (tumbling) {
            rotate(T, 0, X, 0, FORWARD, 0);
            V[0] += T[2] * TICK; V[1] += 6 * TICK; V[2] -= T[0] * TICK;
            integrate(X, 0, X, 0, V, 0, DT, 0);
          } else {
            T[3] = vx[i]; T[4] = vz[i];
            atan2At(T, 5, T, 3, T, 4);
            fromAxisAngle(G, 0, UP, 0, T, 5);
            quatSpringStep(X, 0, V, 0, G, 0, K, 0);
          }
          qx[i] = X[0]; qy[i] = X[1]; qz[i] = X[2]; qw[i] = X[3];
          sx[i] = V[0]; sy[i] = V[1]; sz[i] = V[2];
        }
      }
    },
  });

  // Entering a new cell of the ground is an event; which cells matter is decided by a positional hash.
  sim.system({
    name: 'notice', phase: 'resolve', after: ['face'], reads: [Pos, Life], writes: [arrivals, tally],
    run(ctx) {
      const far = ctx.resourceMut(tally).far, out = ctx.emitter(arrivals);
      for (let c = 0; c < still.chunks.length; c++) {
        const chunk = still.chunks[c];
        const px = ctx.read(chunk, Pos.fields.x), pz = ctx.read(chunk, Pos.fields.z), age = ctx.read(chunk, Life.fields.age);
        for (let i = 0; i < chunk.count; i++) {
          hypotAt(T, 0, px, i, pz, i);
          if (T[0] > far[0]) far[0] = T[0];
          if ((age[i] & 31) !== 0) continue;
          hash3At(H, 0, ctx.tick >>> 6, (px[i] * 0.5 + 1024) | 0, (pz[i] * 0.5 + 1024) | 0, 0);
          if ((H[0] & 7) !== 0) continue;
          const n = out.push();
          out.data.who[n] = chunk.entities[i];
          out.data.cell[n] = H[0];
        }
      }
    },
  });

  // Ageing, dying, being born, and changing shape: all the structural work.
  sim.system({
    name: 'live', phase: 'late', structural: true, reads: [arrivals, Heavy], writes: [Life, Excited, Home, Friend, Pos, Spin, tally],
    run(ctx) {
      const { commands, random } = ctx, counts = ctx.resourceMut(tally);
      const events = ctx.events(arrivals);
      for (let n = 0; n < events.count; n++) {
        counts.arrived[0] += 1;
        const who = events.data.who[n];
        // Sometimes what arrived is thrown a little way: a jump, not a glide.
        if ((events.data.cell[n] >>> 3 & 63) === 0) {
          T[6] = (events.data.cell[n] >>> 9 & 255) / 16 - 8;
          commands.setAt(who, Pos.fields.x, T, 6);
          commands.teleport(who);
        }
      }
      let living = 0;
      for (let c = 0; c < excitable.chunks.length; c++) {
        const chunk = excitable.chunks[c];
        const left = ctx.write(chunk, Life.fields.left), age = ctx.write(chunk, Life.fields.age);
        for (let i = 0; i < chunk.count; i++) {
          living += 1;
          age[i] += 1;
          left[i] -= 1;
          if (left[i] <= 0) { commands.destroy(chunk.entities[i]); counts.died[0] += 1; continue; }
          random.u32Into(ROLL, 0);
          if ((ROLL[0] & 1023) === 0) {
            const eid = chunk.entities[i];
            commands.add(eid, Excited);
            T[7] = ctx.tick + 30 + (ROLL[0] >>> 24);
            commands.setAt(eid, Excited.fields.until, T, 7);
          }
        }
      }
      for (let c = 0; c < excited.chunks.length; c++) {
        const chunk = excited.chunks[c];
        const left = ctx.write(chunk, Life.fields.left), age = ctx.write(chunk, Life.fields.age), until = ctx.read(chunk, Excited.fields.until);
        for (let i = 0; i < chunk.count; i++) {
          living += 1;
          age[i] += 1;
          left[i] -= 2;
          if (left[i] <= 0) { commands.destroy(chunk.entities[i]); counts.died[0] += 1; } else if (until[i] <= ctx.tick) commands.remove(chunk.entities[i], Excited);
        }
      }
      for (let k = 0; k < BORN_PER_TICK && living + k < wanderers; k++) {
        random.u32Into(ROLL, 0);
        const eid = commands.spawn((ROLL[0] & 3) === 0 ? heavy : plain);
        counts.born[0] += 1;
        // Its friend is the one born before it.
        T[0] = counts.newest[0];
        commands.setAt(eid, Friend.fields.who, T, 0);
        counts.newest[0] = eid;
        place(random, T);
        commands.setAt(eid, Home.fields.x, T, 8);
        commands.setAt(eid, Home.fields.z, T, 9);
        commands.setAt(eid, Pos.fields.x, T, 8);
        commands.setAt(eid, Pos.fields.z, T, 9);
        commands.setAt(eid, Life.fields.left, T, 10);
      }
    },
  });

  // Where a new wanderer lives and for how long, into t[8..10]. The radius is skewed with pow and log, which every engine
  // computes differently unless the program brings its own.
  function place(random, t) {
    random.unitInto(t, 11);
    random.unitInto(t, 12);
    t[13] = 0.6;
    powAt(t, 14, t, 11, t, 13);
    t[15] = 1 + t[12];
    logAt(t, 15, t, 15);
    t[8] = 40 * t[14] - 20;
    t[9] = 58 * t[15] - 20;
    random.unitInto(t, 12);
    t[10] = 60 + Math.floor(t[12] * 900);
  }

  sim.build();
  const seedStream = sim.random.stream('setup');
  for (let i = 0; i < wanderers; i++) {
    const eid = world.spawn(i % 4 ? plain : heavy);
    place(seedStream, T);
    world.set(eid, Home.fields.x, T[8]);
    world.set(eid, Home.fields.z, T[9]);
    world.set(eid, Pos.fields.x, T[8]);
    world.set(eid, Pos.fields.z, T[9]);
    world.set(eid, Life.fields.left, T[10]);
    world.set(eid, Friend.fields.who, sim.resources[1].data.newest[0]);
    sim.resources[1].data.newest[0] = eid;
  }
  return { sim, world, components: { Pos, Vel, Turn, Spin, Life, Home, Excited, Heavy, Friend }, resources: { wind, tally }, queries: { still, excited } };
}

// What the scenario is told: a puff of wind now and then, a function of the tick alone. Cold code, between ticks.
export function script(sim) {
  const tick = sim.tick;
  if (tick % 97 === 13) sim.input.push(PUFF, 1 + (tick % 3), 0, ((tick % 11) - 5) * 0.21, 0, ((tick % 7) - 3) * 0.33);
}

export function drive(sim, ticks) {
  for (let i = 0; i < ticks; i++) {
    script(sim);
    sim.step();
  }
}
