/**
 * Overtaking legality under race control: a pass during the formation lap, under the (virtual) safety car or inside
 * a yellow-flag sector must be undone within GIVE_BACK_SEC (car.flags.giveBack + 'controlWarning'), otherwise the
 * passer gets a time penalty. Passes of cars in the pit lane, retired / stopped cars or much slower cars are legal, and
 * so is taking back a place from a car that still owes it.
 */
import type { BuiltTrack, CarEntry, RaceControlMode, WorldState } from '../core/types';
import { RULEBOOK } from '../data/rulebook';
import { fin, emit } from './events';
import { radioPenalty } from './radio';

/** Seconds to give an illegally gained position back, and the time penalty (s) for not doing it. */
export const { giveBackSec: GIVE_BACK_SEC, seconds: ILLEGAL_PASS_PENALTY } = RULEBOOK.penalties.illegalPass.value;

const NO_PASS_MODES: readonly RaceControlMode[] = ['formation', 'sc', 'scEnding', 'vsc', 'vscEnding', 'red'];

export function sectorOf(track: BuiltTrack, s: number): number {
  const st = track.sectorStarts;
  return s >= st[2] ? 2 : s >= st[1] ? 1 : 0;
}

/** Overtaking is not allowed for this car right now (neutralisation or yellow flag in its sector). */
export function overtakingBanned(world: WorldState, track: BuiltTrack, car: CarEntry): boolean {
  const c = world.session.control;
  if (NO_PASS_MODES.includes(c.mode)) return true;
  return (c.sectorFlags[sectorOf(track, car.phys.s)] ?? 0) > 0;
}

export function applyTimePenalty(world: WorldState, car: CarEntry, seconds: number, reason: string): void {
  car.penalties.timeSec += seconds;
  car.penalties.log.push(`+${seconds} 秒：${reason}`);
  emit(world, { type: 'penalty', carId: car.id, seconds, reason });
  radioPenalty(world, car, seconds, reason);
}

/** Called for every classification swap (passer moved ahead of passed). */
/** Much slower than the car behind, pulling over with a failure or spinning: it may be passed. */
const inTrouble = (behind: CarEntry, car: CarEntry): boolean =>
  fin(car.phys.speed) < Math.max(0, fin(behind.phys.speed)) * 0.5 || car.ai.failing || car.ai.crashTimer > 0;

export function notePass(world: WorldState, track: BuiltTrack, passer: CarEntry, passed: CarEntry): void {
  if (world.config.kind !== 'race' || passer.flags.giveBack) return;
  // taking back a place the other car owes us (it passed illegally) restores the order
  if (passed.flags.giveBack?.carId === passer.id) return;
  if (!overtakingBanned(world, track, passer)) return;
  if (passed.pit.phase !== 'none' || passed.status === 'retired' || passed.status === 'finished') return;
  if (inTrouble(passer, passed)) return;
  passer.flags.giveBack = { carId: passed.id, timeLeft: GIVE_BACK_SEC };
  emit(world, { type: 'controlWarning', carId: passer.id, reason: `請讓回位置給 ${passed.abbr}` });
}

/** Count down / resolve pending give-backs (race running). */
export function stepGiveBack(world: WorldState, dt: number): void {
  for (const car of world.cars) {
    const gb = car.flags.giveBack;
    if (!gb) continue;
    const other = world.cars[gb.carId];
    const done =
      !other ||
      other.status === 'retired' ||
      other.status === 'finished' ||
      other.pit.phase !== 'none' ||
      car.status === 'retired' ||
      car.status === 'finished' ||
      // behind again in the classification (its hysteresis), so the pass back is still seen as owed by notePass
      car.timing.position > other.timing.position;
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
