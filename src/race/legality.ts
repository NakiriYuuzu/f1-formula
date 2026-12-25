/**
 * Overtaking legality under race control: a pass during the formation lap, under the (virtual) safety car or inside
 * a yellow-flag sector must be undone within GIVE_BACK_SEC (car.flags.giveBack + 'controlWarning'), otherwise the
 * passer gets a time penalty. Behind the safety car the ban is each car's own (CarFlagState.duty): from the order until the
 * car has crossed the Line after the safety car has gone in. Passes of cars in the pit lane, retired / stopped cars or much
 * slower cars are legal, and so is passing a car that has to let us by (letsPass).
 */
import type { BuiltTrack, CarEntry, RaceControlMode, WorldState } from '../core/types';
import { RULEBOOK } from '../data/rulebook';
import { signedDeltaS } from '../track/track';
import { fin, emit } from './events';
import { radioPenalty } from './radio';

/** Seconds to give an illegally gained position back, and the time penalty (s) for not doing it. */
export const { giveBackSec: GIVE_BACK_SEC, seconds: ILLEGAL_PASS_PENALTY } = RULEBOOK.penalties.illegalPass.value;

const NO_PASS_MODES: readonly RaceControlMode[] = ['formation', 'vsc', 'vscEnding', 'red'];
/** A car this far (m) ahead on the road has passed, this far behind has dropped back. */
const PASSED = 4;
/** Below this speed (m/s) a car stands: no place can be given back to it. */
const STANDS = 1;

export function sectorOf(track: BuiltTrack, s: number): number {
  const st = track.sectorStarts;
  return s >= st[2] ? 2 : s >= st[1] ? 1 : 0;
}

/** The car runs behind the safety car or under the virtual one. */
export function isNeutralised(world: WorldState, car: CarEntry): boolean {
  const { mode } = world.session.control;
  return car.flags.duty !== null || mode === 'vsc' || mode === 'vscEnding';
}

/** Overtaking is not allowed for this car right now (neutralisation or yellow flag in its sector). */
export function overtakingBanned(world: WorldState, track: BuiltTrack, car: CarEntry): boolean {
  const c = world.session.control;
  if (car.flags.duty || NO_PASS_MODES.includes(c.mode)) return true;
  return (c.sectorFlags[sectorOf(track, car.phys.s)] ?? 0) > 0;
}

export function applyTimePenalty(world: WorldState, car: CarEntry, seconds: number, reason: string): void {
  car.penalties.timeSec += seconds;
  car.penalties.log.push(`+${seconds} 秒：${reason}`);
  emit(world, { type: 'penalty', carId: car.id, seconds, reason });
  radioPenalty(world, car, seconds, reason);
}

/** `other` may be passed where overtaking is banned: it owes `car` the place, or `car` unlaps itself (55.13). */
export const letsPass = (car: CarEntry, other: CarEntry): boolean =>
  other.flags.giveBack?.carId === car.id || (car.flags.duty === 'unlap' && other.flags.duty !== 'unlap');

/** Much slower than the car behind, pulling over with a failure or spinning: it may be passed. */
const inTrouble = (behind: CarEntry, car: CarEntry): boolean =>
  fin(car.phys.speed) < Math.max(0, fin(behind.phys.speed)) * 0.5 || car.ai.failing || car.ai.crashTimer > 0;

/** Called for every pass: a classification swap (passer moved ahead of passed), or one of a car on another lap. */
export function notePass(world: WorldState, track: BuiltTrack, passer: CarEntry, passed: CarEntry): void {
  if (world.config.kind !== 'race' || passer.flags.giveBack) return;
  if (letsPass(passer, passed)) return;
  // (a car of the line keeps its pace: one on its way past that drops back beside it has not been overtaken)
  if (passed.flags.duty === 'unlap' && passer.flags.duty !== 'unlap') return;
  if (!overtakingBanned(world, track, passer)) return;
  if (passed.pit.phase !== 'none' || passed.status === 'retired' || passed.status === 'finished') return;
  if (inTrouble(passer, passed)) return;
  passer.flags.giveBack = { carId: passed.id, timeLeft: GIVE_BACK_SEC };
  emit(world, { type: 'controlWarning', carId: passer.id, reason: `請讓回位置給 ${passed.abbr}` });
}

const lapsApart = (track: BuiltTrack, a: CarEntry, b: CarEntry): boolean => Math.abs(a.timing.progress - b.timing.progress) > track.length / 2;

/**
 * Behind the safety car and under the virtual one, cars on different laps may not pass each other either, and the order
 * does not show it: `car.race.passing` holds the cars it has drawn level with, until it is past them or behind again.
 */
export function noteLappedPasses(world: WorldState, track: BuiltTrack): void {
  const onTrack = (car: CarEntry): boolean => car.status === 'running' && car.pit.phase === 'none';
  for (const car of world.cars) {
    const r = car.race;
    const watched = onTrack(car) && isNeutralised(world, car);
    r.passing = r.passing.filter((id) => watched && onTrack(world.cars[id]) && signedDeltaS(track, world.cars[id].phys.s, car.phys.s) > -PASSED);
    if (!watched) continue;
    for (const o of world.cars) {
      if (o === car || !onTrack(o) || !lapsApart(track, car, o)) continue;
      const lead = signedDeltaS(track, o.phys.s, car.phys.s);
      if (lead > 0 && lead < track.length / 4 && signedDeltaS(track, o.race.ctlS, r.ctlS) <= 0) {
        // (one that takes its place back does not pass)
        if (o.race.passing.includes(car.id)) o.race.passing = o.race.passing.filter((id) => id !== car.id);
        else r.passing.push(o.id);
      }
      if (lead > PASSED && r.passing.includes(o.id)) {
        r.passing = r.passing.filter((id) => id !== o.id);
        notePass(world, track, car, o);
      }
    }
  }
}

/** Count down / resolve pending give-backs (race running). */
export function stepGiveBack(world: WorldState, track: BuiltTrack, dt: number): void {
  for (const car of world.cars) {
    const gb = car.flags.giveBack;
    if (!gb) continue;
    const other = world.cars[gb.carId];
    const done =
      !other ||
      other.status === 'retired' ||
      other.status === 'finished' ||
      other.pit.phase !== 'none' ||
      other.phys.speed < STANDS ||
      car.status === 'retired' ||
      car.status === 'finished' ||
      // behind again in the classification (its hysteresis), so the pass back is still seen as owed by notePass
      (lapsApart(track, car, other) ? signedDeltaS(track, other.phys.s, car.phys.s) < -PASSED : car.timing.position > other.timing.position);
    if (done) {
      car.flags.giveBack = null;
      continue;
    }
    gb.timeLeft -= dt;
    if (gb.timeLeft <= 0) {
      car.flags.giveBack = null;
      applyTimePenalty(world, car, ILLEGAL_PASS_PENALTY, '安全車／黃旗期間超車');
    }
  }
}

/**
 * Formation lap: progress is frozen, so compare the distance driven with the car ahead on the grid. A car that got
 * ahead must drop back before the give-back time runs out (parking into the grid slot also resolves it). A car passed
 * while in trouble has lost its place.
 */
export function checkFormationOrder(world: WorldState, byGrid: readonly CarEntry[], dt: number): void {
  for (let i = 1; i < byGrid.length; i++) {
    const car = byGrid[i];
    let k = i - 1;
    while (k > 0 && byGrid[k].race.placeLost) k--;
    const ahead = byGrid[k];
    if (ahead.race.placeLost) continue;
    const gb = car.flags.giveBack;
    if (car.race.parking || car.race.parked) {
      car.flags.giveBack = null;
      continue;
    }
    if (gb) {
      if (car.race.formationDist < ahead.race.formationDist - 2) {
        car.flags.giveBack = null;
        continue;
      }
      gb.timeLeft -= dt;
      if (gb.timeLeft <= 0) {
        car.flags.giveBack = null;
        applyTimePenalty(world, car, ILLEGAL_PASS_PENALTY, '暖胎圈超車');
      }
    } else if (car.race.formationDist > ahead.race.formationDist + 6 && !ahead.race.parked && !ahead.race.parking) {
      if (inTrouble(car, ahead)) {
        ahead.race.placeLost = true;
        continue;
      }
      car.flags.giveBack = { carId: ahead.id, timeLeft: GIVE_BACK_SEC };
      emit(world, { type: 'controlWarning', carId: car.id, reason: `暖胎圈不得超車：請讓回位置給 ${ahead.abbr}` });
    }
  }
}
