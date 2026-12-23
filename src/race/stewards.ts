/**
 * The stewards (RULEBOOK.stewards): a contact between two cars is announced and looked at, and a little later the outcome is
 * published. They check whether both cars kept a tyre on the track. Usually it is a racing incident; it never costs time.
 */
import type { BuiltTrack, CarEntry, StewardCase, WorldState } from '../core/types';
import { RULEBOOK } from '../data/rulebook';
import { emit, isRacing } from './events';
import { allTyresOff } from './limits';

/** The outcome in words, given the abbreviations of the cars that had no tyre on the track. */
export function outcomeText(off: readonly string[]): string {
  return off.length === 0 ? '賽道事件，不予處分' : `${off.join('、')} 四輪離開賽道，記錄在案，不罰秒`;
}

/** A contact between two racing cars (contact.ts). */
export function noteContact(world: WorldState, track: BuiltTrack, a: CarEntry, b: CarEntry, impulse: number): void {
  const { from, pairSec } = RULEBOOK.stewards.look.value;
  if (world.config.kind !== 'race' || impulse < from || !isRacing(a) || !isRacing(b)) return;
  const control = world.session.control;
  const cases = (control.stewards ??= []);
  if (cases.some((c) => c.cars.includes(a.id) && c.cars.includes(b.id) && world.time - c.at < pairSec)) return;
  const off = [a, b].filter((car) => allTyresOff(track, car)).map((car) => car.id);
  const entry: StewardCase = { at: world.time, lap: Math.max(1, world.session.leaderLap), cars: [a.id, b.id], off, published: false };
  cases.push(entry);
  emit(world, { type: 'stewards', cars: entry.cars, off, stage: 'open' });
}

/** Publish the outcomes that are due; all of them once the race is over. */
export function stepStewards(world: WorldState): void {
  for (const c of world.session.control.stewards ?? []) {
    if (c.published || (world.time - c.at < RULEBOOK.stewards.look.value.decideSec && world.session.phase !== 'finished')) continue;
    c.published = true;
    emit(world, { type: 'stewards', cars: c.cars, off: c.off, stage: 'closed' });
  }
}
