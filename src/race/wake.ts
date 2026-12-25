/**
 * Aerodynamic wake (races, unless rules.aeroWake is false): a car behind another, in line, runs in its tow (less drag) and,
 * close up, in its dirty air (less downforce, most of it at the front, so it understeers). Both fade with the gap and with
 * the side offset from the line the car ahead took. The tows of a train add up, of the dirty air the strongest counts. A
 * much slower car ahead (being passed, crawling, standing) leaves none. A car close behind another gets some drag of it on top, by a rule of the game. Pure.
 */
import type { AeroWake, BuiltTrack, CarEntry, WorldState } from '../core/types';
import { RULEBOOK } from '../data/rulebook';
import { sampleAt, signedDeltaS } from '../track/track';

export const CLEAN_AIR: Readonly<AeroWake> = Object.freeze({ drag: 1, frontDownforce: 1, rearDownforce: 1, air: 1 });

/**
 * Tow: share of its drag a car loses behind another. The wake widens with the gap as (1 + gap / WAKE_SPREAD) ^ 1/3 and thins
 * out as the square of that, as a wake in still air does, and that is what real cars show: fitted to the telemetry of twelve
 * races of 2023, flat out with the flap shut (9.1 % at 18 m, 6.0 % at 48 m, 4.6 % at 82 m, 3.6 % at 150 m, 2.3 % at 283 m).
 * Gone at WAKE_RANGE.
 */
const TOW_DRAG = 0.136;
const WAKE_SPREAD = 20;
const WAKE_FADES = 400;
/** Reach of the wake behind a car (m, centre to centre). */
export const WAKE_RANGE = 550;
/** What each further car ahead adds, as a share of its own tow, up to TOW_TRAIN of them (measured on the same races). */
export const TOW_FURTHER = 0.42;
const TOW_TRAIN = 3;

/**
 * A rule of the game, not of the air: on top of the measured tow, up to HANDED_FULL (m) behind a car in line, a follower has this
 * share of its drag less, and the car ahead that much more; none from HANDED_GONE. In a pack the car ahead has a tow of its own, and
 * by the measured tow alone nobody gains on it. In the middle of a group the two cancel, and the measured tow is what is left.
 * (All of it on the car ahead made the cars of a group slower in the tow than alone; all of it for the last one brought it to the
 * braking zone too fast.) Not on a road too wet for DRS: in heavy rain the cars it holds together hit each other hard.
 */
export const HANDED = 0.07;
const HANDED_FULL = 80;
const HANDED_GONE = 140;

/** How much wider the wake is `gap` (m) behind a car than at the car. */
const spread = (gap: number): number => Math.cbrt(1 + gap / WAKE_SPREAD);

/** Share of its drag a car loses `gap` (m) behind one other, in line with it, up to WAKE_RANGE. */
export function towGain(gap: number, wide = spread(gap)): number {
  return (TOW_DRAG / wide ** 2) * Math.min(1, (WAKE_RANGE - gap) / (WAKE_RANGE - WAKE_FADES));
}

/**
 * Dirty air: share of its downforce a car loses behind another, in line with it: 14 % at 10 m, 9 % at 20 m, 5 % at 40 m, 2 % at
 * 80 m, the middle of what the corner speeds of the same races say (6 to 19 % at 20 m). 60 % of it goes at the front axle: the
 * follower understeers, and drops back in fast corners. CarSpec.dirtyAir scales it per car.
 */
const DIRTY_LOSS = 0.241;
const DIRTY_FADE = 27;
const DIRTY_FRONT = 0.6;

/** Share of its downforce a car loses `gap` (m) behind another, in line with it (dirtyAir 1). */
export function dirtyLoss(gap: number): number {
  return DIRTY_LOSS / (1 + gap / DIRTY_FADE) ** 1.73;
}
/** Half width of the wake at the car (m), wider by spread() behind it: full within WAKE_CORE of the line the car took, none beyond WAKE_HALF. */
const WAKE_CORE = 1.2;
const WAKE_HALF = 3.15;
/**
 * A car ahead that came past here slower than this fraction of our speed left no wake worth counting. It may have braked since,
 * at BRAKES (m/s²) at most, as it does at the end of a straight that we are still on. One that is slower than half our speed
 * where it is no corner that slows it (CRAWL of the speed a racing car has there) crawls, stands or has just left the pit lane.
 */
const MIN_SPEED_RATIO = 0.85;
const BRAKES = 45;
const CRAWL = 0.5;

/** Of the downforce a car has in `wake`, the share left once it is right behind another one. */
export function tuckedIn(world: WorldState, car: CarEntry, wake: AeroWake): number {
  if (world.config.kind !== 'race' || world.config.rules.aeroWake === false) return 1;
  const { aeroBalance, dirtyAir } = car.spec;
  return Math.min(1, (1 - dirtyLoss(car.spec.length) * dirtyAir) / (aeroBalance * wake.frontDownforce + (1 - aeroBalance) * wake.rearDownforce));
}

/** Whether `o`, `ds` (m) ahead, came past here fast enough for a car at `speed` to run in its wake. */
function leavesWake(track: BuiltTrack, o: CarEntry, ds: number, speed: number): boolean {
  const v = o.phys.speed;
  if (v ** 2 + 2 * BRAKES * ds < (MIN_SPEED_RATIO * speed) ** 2) return false;
  return v >= CRAWL * speed || v >= CRAWL * sampleAt(track, track.speedProfile, o.phys.s);
}

/** Puts `x` into a list in falling order that keeps the greatest, as many as the tows that count (called for every pair of cars: no sort). */
function keep(greatest: number[], x: number): void {
  let i = Math.min(greatest.length, TOW_TRAIN);
  if (greatest[i] >= x) return;
  for (; i > 0 && greatest[i - 1] < x; i--) greatest[i] = greatest[i - 1];
  greatest[i] = x;
}

/**
 * What the cars around do to the air of `car`: the tow (share of its drag), the car that gives most of it, the dirty air, and the
 * drag handed on: below 0 for a car that follows, above for one that is followed.
 */
function airAround(world: WorldState, track: BuiltTrack, car: CarEntry): { tow: number; by: CarEntry | null; dirty: number; handed: number } {
  let by: CarEntry | null = null, tow = 0, dirty = 0, follows = 0, followed = 0;
  if (world.config.kind !== 'race' || world.config.rules.aeroWake === false) return { tow, by, dirty, handed: 0 };
  const p = car.phys, tows: number[] = [];
  // (the wake lies where the car ahead drove: beside the racing line, not beside the middle of the road, which the line leaves)
  const side = (c: CarEntry): number => c.phys.lateral - sampleAt(track, track.racingLine, c.phys.s);
  const own = side(car), near = world.weather.wetness <= RULEBOOK.flags.drs.value.wetness ? HANDED_GONE : 0;
  let dirtiest = WAKE_RANGE;
  for (const o of world.cars) {
    // (every car asks about every other one in every step: those out of reach go first, before any root or power)
    const apart = Math.abs(o.phys.s - p.s);
    if ((apart >= WAKE_RANGE && apart <= track.length - WAKE_RANGE) || o === car || o.status === 'retired' || o.pit.phase !== 'none') continue;
    const ds = signedDeltaS(track, p.s, o.phys.s), gap = Math.abs(ds), ahead = ds > 0;
    if (gap < car.spec.length || gap >= (ahead ? WAKE_RANGE : near)) continue;
    if (ahead ? !leavesWake(track, o, gap, p.speed) : o.phys.speed < MIN_SPEED_RATIO * p.speed) continue;
    const wide = spread(gap), off = Math.abs(side(o) - own) / wide;
    if (off >= WAKE_HALF) continue;
    const inLine = Math.min(1, (WAKE_HALF - off) / (WAKE_HALF - WAKE_CORE));
    const close = gap < near ? Math.min(1, (HANDED_GONE - gap) / (HANDED_GONE - HANDED_FULL)) * inLine : 0;
    if (!ahead) {
      followed = Math.max(followed, close);
      continue;
    }
    follows = Math.max(follows, close);
    const one = towGain(gap, wide) * inLine;
    if (tows.length === 0 || one > tows[0]) by = o;
    keep(tows, one);
    // (behind a car that is full in line the air of one further ahead is never dirtier)
    if (gap >= dirtiest) continue;
    dirty = Math.max(dirty, dirtyLoss(gap) * inLine);
    if (inLine === 1) dirtiest = gap;
  }
  for (let i = 0; i < tows.length; i++) tow += i === 0 ? tows[i] : TOW_FURTHER * tows[i];
  return { tow, by, dirty, handed: HANDED * (followed - follows) };
}

/** The air `car` runs in; `drag` is over 1 for one that is followed and has nobody ahead. */
export function aeroWake(world: WorldState, track: BuiltTrack, car: CarEntry): AeroWake {
  const { tow, by, dirty, handed } = airAround(world, track, car);
  if (!by && handed === 0) return CLEAN_AIR;
  const { dirtyAir, aeroBalance } = car.spec, lost = dirtyAir * dirty;
  return {
    drag: 1 - tow + handed,
    frontDownforce: 1 - (DIRTY_FRONT / aeroBalance) * lost,
    rearDownforce: 1 - ((1 - DIRTY_FRONT) / (1 - aeroBalance)) * lost,
    // (drag goes with the square of the air's speed; what is handed on is no air)
    air: Math.sqrt(1 - tow),
  };
}

/** How much less drag `car` has than the car whose tow it runs in, as a share of it: what takes it closer to that one on a straight. */
export function towOver(world: WorldState, track: BuiltTrack, car: CarEntry): number {
  const { tow, by, handed } = airAround(world, track, car);
  return by ? aeroWake(world, track, by).drag - (1 - tow + handed) : 0;
}
