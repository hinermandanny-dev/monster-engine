// The simulation the game runs, as the page and tools/replay.mjs both build it: a replay is only the same run if they do.
import { Schema } from '../sim/ecs/schema.js';
import { World } from '../sim/ecs/world.js';
import { Sim } from '../sim/sim.js';

// The world has nothing in it yet: what later passes add becomes components and systems of this simulation.
export const makeSimulation = (seed, { verify = false } = {}) => new Sim(new World(new Schema()), { seed, verify }).build();
