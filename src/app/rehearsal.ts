import { SIM_DT } from '../core/defaults';
import type { BuiltTrack, CarEntry, SessionConfig } from '../core/types';
import { buildRenderFrame, createWorld, stepWorld } from '../race';
import { nextTask } from './tasks';

/** Steps of driving, one second: half of it already took the jolt away. After the first half cars are thrown at each other and into the wall, at THROWN m/s. */
const STEPS = 1 / SIM_DT, THROWN = 50;
/** Steps in one task: the race view goes on loading in between. */
const AT_ONCE = 2;

/**
 * The start of the session and a crash, on a world of its own that nobody sees. What runs for the first time takes ten times as long: the
 * code that drives a full field when the lights go out, the rules when somebody crashes. And the first contact and the first wreck give
 * the state of a car other kinds of numbers and more fields, for which the engine throws away whatever it has compiled to read one, all
 * in one frame. Here both happen while the race is still loading.
 */
export async function rehearse(config: SessionConfig, track: BuiltTrack): Promise<void> {
  const world = createWorld(config, track), { cars } = world;
  // straight to the moment the lights go out
  world.race.lightsStart = -60;
  for (let step = 0; step < STEPS; step++) {
    if (step % AT_ONCE === 0) await nextTask();
    if (step === STEPS / 2) {
      // the first car against the wall across from the pits, where the others see it lie, and the last two against each other
      const { phys } = cars[0], [one, other] = cars.slice(-2), side = -track.pit.side;
      hurl(cars[0], side * track.rx[phys.trackIndex], side * track.rz[phys.trackIndex]);
      if (other) hurl(one, other.phys.x - one.phys.x, other.phys.z - one.phys.z);
    }
    stepWorld(world, track, [null, null, null, null], SIM_DT);
    buildRenderFrame(world, track);
    world.events.length = 0;
  }
}

function hurl({ phys }: CarEntry, x: number, z: number) {
  const share = THROWN / Math.hypot(x, z);
  phys.vx = share * x;
  phys.vz = share * z;
}
