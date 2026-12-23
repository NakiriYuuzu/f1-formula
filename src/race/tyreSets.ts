/**
 * Tyre sets of a race (RULEBOOK.tyres): every car has a limited number of sets per compound. `race.sets` holds the ones in
 * its garage; the set on the car is phys.tire. A set taken off goes back with its wear and laps, so fitting it again gives
 * a used set. In practice, qualifying and time trials the sets are not counted (null).
 */
import type { CarEntry, SessionConfig, TireCompound, WorldState } from '../core/types';
import { COMPOUNDS } from '../core/defaults';
import { RULEBOOK, setLapLimit } from '../data/rulebook';
import { fitTyres } from '../physics/index';

export interface TyreSet {
  compound: TireCompound;
  wear: number;
  laps: number;
  /** what was torn up and blistered of it (TireState) when it came off; absent: nothing */
  graining?: [number, number];
  blistering?: [number, number];
}

/** The sets of a car that starts from `gridPosition` (1-based), used ones last. */
export function raceSets(config: SessionConfig, gridPosition: number): TyreSet[] {
  const { sets, extraSoft, usedSoft, endurance } = RULEBOOK.tyres;
  const times = config.raceFormat?.kind === 'endurance' ? endurance.value : 1;
  const missedTopTen = (config.grid[gridPosition - 1]?.qualified ?? gridPosition) > RULEBOOK.qualifying.topTen.value;
  const out: TyreSet[] = [];
  const add = (count: number, compound: TireCompound, wear = 0, laps = 0): void => {
    for (let i = 0; i < count; i++) out.push({ compound, wear, laps });
  };
  if (missedTopTen) add(extraSoft.value, 'soft');
  for (const c of COMPOUNDS) {
    if (c === 'soft') add(sets.value.soft * times, 'soft', config.rules.tyreWear ? usedSoft.value.wear : 0, usedSoft.value.laps);
    else add(sets.value[c] * times, c);
  }
  return out;
}

/** The least worn set of a compound in the garage. */
export function freshestSet(car: CarEntry, compound: TireCompound): TyreSet | null {
  let best: TyreSet | null = null;
  for (const set of car.race.sets ?? []) {
    if (set.compound === compound && (!best || set.wear < best.wear || (set.wear === best.wear && set.laps < best.laps))) best = set;
  }
  return best;
}

/** Sets of a compound in the garage: never fitted, and used. */
export function setsLeft(car: CarEntry, compound: TireCompound): { fresh: number; used: number } {
  const sets = (car.race.sets ?? []).filter((set) => set.compound === compound);
  const fresh = sets.filter((set) => set.laps === 0 && set.wear === 0).length;
  return { fresh, used: sets.length - fresh };
}

const fit = (car: CarEntry, set: TyreSet): void => {
  car.phys.tire.wear = set.wear;
  car.phys.tire.laps = set.laps;
  car.phys.tire.graining = [...(set.graining ?? [0, 0])];
  car.phys.tire.blistering = [...(set.blistering ?? [0, 0])];
};

/** The set on the car goes to the garage and the least worn one of `compound` on the car, the same one if there is no better. */
export function changeSet(car: CarEntry, compound: TireCompound, repair: boolean): void {
  const { sets } = car.race;
  const { compound: ran, wear, laps, graining, blistering } = car.phys.tire;
  const harmed = (share: [number, number]): boolean => share[0] + share[1] > 0;
  const old: TyreSet = { compound: ran, wear, laps, ...(harmed(graining) && { graining: [...graining] }), ...(harmed(blistering) && { blistering: [...blistering] }) };
  fitTyres(car.phys, compound, repair);
  if (!sets) return;
  sets.push(old);
  const next = freshestSet(car, compound);
  if (!next) return;
  sets.splice(sets.indexOf(next), 1);
  fit(car, next);
}

/** Hand a car its sets at the start of the race; a start on softs takes a used set and keeps the new one. */
export function issueSets(car: CarEntry, config: SessionConfig, gridPosition: number): void {
  const sets = raceSets(config, gridPosition);
  const { compound } = car.phys.tire;
  const first = sets.findLast((set) => set.compound === compound);
  if (first) {
    sets.splice(sets.indexOf(first), 1);
    fit(car, first);
  }
  car.race.sets = sets;
}

/** Laps a set may still run at this circuit after `laps` (Infinity: no limit). */
export function setLapsLeft(config: SessionConfig, laps: number): number {
  return config.kind === 'race' && !config.raceFormat ? setLapLimit(config.layoutId) - laps : Infinity;
}

/** The set on the car reaches the circuit's limit at the end of this lap: the car has to stop on it. */
export function setLapsDue(world: WorldState, car: CarEntry): boolean {
  return setLapsLeft(world.config, car.phys.tire.laps + 1) <= 0 && car.timing.lap < world.session.totalLaps;
}
