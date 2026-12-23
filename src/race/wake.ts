/**
 * Aerodynamic wake (races, unless rules.aeroWake is false): a car close behind another, in line, runs in its tow (less drag) and in its dirty air (less
 * downforce, most of it at the front, so it understeers). Both fade with the gap and with the lateral offset
 * from the car ahead; the strongest wake counts. A much slower car ahead (being passed, crawling) leaves none. Pure.
 */
import type { AeroWake, BuiltTrack, CarEntry, WorldState } from '../core/types';
import { signedDeltaS } from '../track/track';

export const CLEAN_AIR: Readonly<AeroWake> = Object.freeze({ drag: 1, frontDownforce: 1, rearDownforce: 1 });

/**
 * Tow: drag reduction right behind a car, gone at WAKE_RANGE. The tow is what closes a gap, so it
 * decides how often a car gets past another. Tuned before the dirty air below, and measured again with it in headless
 * races (film grid of 22, reversed, difficulty 90, 12 laps, 8 seeds; on-track passes after the first lap, and mean finish of the
 * five fastest cars, which start 18th to 22nd, Monza / Suzuka): 0.15 gives 56 / 33 passes and leaves them at 14.2 / 14.4;
 * 0.22 gives 72 / 38 and 14.2 / 14.7; 0.30 gives 84 / 55 and 14.6 / 14.1, a third of what it adds at Monza being places
 * swapped back. (Before that, a longer range, 110 or 120 m, did not help, and a shorter one, 45 m, cost passes.)
 */
export const TOW_DRAG = 0.22;
/** Reach of the wake behind a car (m, centre to centre). */
const WAKE_RANGE = 80;
/**
 * Dirty air: share of the downforce a car loses to one ahead at a distance (m, centre to centre): 23 % at 10 m, 13 % at
 * 20 m, 5 % at 40 m, none from WAKE_RANGE. (The FIA's flow calculations for the 2025 cars give 35 % and 20 % at 10 and
 * 20 m, falling the same way.) Held at DIRTY_MOST from about 9 m, so that a car on another's gearbox still has the grip to
 * brake with. 60 % of it goes at the front axle: the follower understeers, and drops back in fast corners.
 * CarSpec.dirtyAir scales it per car.
 */
const DIRTY_LOSS = 0.5;
const DIRTY_FADE = 10.7;
const DIRTY_MOST = 0.25;
const DIRTY_FRONT = 0.6;

/** Share of its downforce a car loses `gap` (m) behind another, in line with it, up to WAKE_RANGE (dirtyAir 1). */
export function dirtyLoss(gap: number): number {
  return Math.min(DIRTY_MOST, (DIRTY_LOSS * (1 - gap / WAKE_RANGE)) / (1 + gap / DIRTY_FADE));
}
/** Wake half width (m): full within WAKE_CORE of the car ahead's line, none beyond WAKE_HALF. */
const WAKE_CORE = 1.4;
const WAKE_HALF = 3.6;
/** A car ahead slower than this fraction of our speed leaves no wake worth counting. */
const MIN_SPEED_RATIO = 0.5;

/** Of the downforce a car has in `wake`, the share left once it is right behind another one. */
export function tuckedIn(world: WorldState, car: CarEntry, wake: AeroWake): number {
  if (world.config.kind !== 'race' || world.config.rules.aeroWake === false) return 1;
  const { aeroBalance, dirtyAir } = car.spec;
  return Math.min(1, (1 - DIRTY_MOST * dirtyAir) / (aeroBalance * wake.frontDownforce + (1 - aeroBalance) * wake.rearDownforce));
}

export function aeroWake(world: WorldState, track: BuiltTrack, car: CarEntry): AeroWake {
  if (world.config.kind !== 'race' || world.config.rules.aeroWake === false) return CLEAN_AIR;
  const p = car.phys;
  let tow = 0;
  let dirty = 0;
  for (const o of world.cars) {
    if (o === car || o.status === 'retired' || o.pit.phase !== 'none') continue;
    const ds = signedDeltaS(track, p.s, o.phys.s);
    if (ds < car.spec.length || ds > WAKE_RANGE) continue;
    const off = Math.abs(o.phys.lateral - p.lateral);
    if (off >= WAKE_HALF || o.phys.speed < MIN_SPEED_RATIO * p.speed) continue;
    const inLine = Math.min(1, (WAKE_HALF - off) / (WAKE_HALF - WAKE_CORE));
    tow = Math.max(tow, (1 - ds / WAKE_RANGE) * inLine);
    dirty = Math.max(dirty, dirtyLoss(ds) * inLine);
  }
  if (tow === 0) return CLEAN_AIR;
  const { dirtyAir, aeroBalance } = car.spec;
  dirty *= dirtyAir;
  return {
    drag: 1 - TOW_DRAG * tow,
    frontDownforce: 1 - (DIRTY_FRONT / aeroBalance) * dirty,
    rearDownforce: 1 - ((1 - DIRTY_FRONT) / (1 - aeroBalance)) * dirty,
  };
}
