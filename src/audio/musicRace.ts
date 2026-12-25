/** What the music needs to know of a race: how it stands for one car, from what race control and the timing already say. */
import type { CarEntry, WorldState } from '../core/types';
import type { RaceMood } from './musicScore';

/** the last laps: a fifth of the race, up to three */
const lastLaps = (total: number): number => Math.min(3, Math.ceil(total / 5));
/** A car this close is a fight (s): the field runs in trains, and within a second of another car it is nine tenths of the time. */
const NEAR = 0.5;
/** the fight lasts until the gap is this large (s) */
const APART = 0.75;

const onTrack = (car: CarEntry | undefined): car is CarEntry => car !== undefined && car.status === 'running' && car.pit.phase === 'none';

/** `was` = the last answer for this car. None outside a race. */
export function raceMood(world: Pick<WorldState, 'session' | 'cars'>, carId: number, was?: RaceMood): RaceMood | undefined {
  const s = world.session;
  const car = world.cars[carId];
  if (s.kind !== 'race' || !car) return undefined;
  if (car.status === 'finished' || s.phase === 'finished') return 'finish';
  // before the lights go out, a neutralisation, a stopped race, a car that is out
  const racing = s.phase === 'running' || s.phase === 'chequered';
  if (!racing || s.control.mode !== 'green' || car.status === 'retired') return 'neutral';
  if (s.leaderLap > s.totalLaps - lastLaps(s.totalLaps)) return 'lastLaps';
  const reach = was === 'fight' ? APART : NEAR;
  const close = (chaser: CarEntry, other: CarEntry | undefined): boolean => onTrack(other) && chaser.timing.interval > 0 && chaser.timing.interval < reach;
  const at = (position: number): CarEntry | undefined => world.cars.find((c) => c.timing.position === position);
  const behind = at(car.timing.position + 1);
  return onTrack(car) && (close(car, at(car.timing.position - 1)) || (onTrack(behind) && close(behind, car))) ? 'fight' : 'alone';
}
