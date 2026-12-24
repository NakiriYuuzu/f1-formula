/**
 * Fast-forward fallback for a race that cannot be simulated to the flag in time (e.g. the player retired early in
 * a long race): every car still racing is classified where its pace takes it from where it is — the projected
 * leader completes the distance, the others finish on their next line crossing after that — and makes the stops still in
 * its plan, the mandatory one at least. The pace is the best average so far, slower by what the car and its driver are
 * slower over a lap: their own average over a few laps is mostly the start and the queue behind it. Cars without racing
 * pace stay unclassified. An elimination race goes out from the back of its running order instead (elimination.ts). Ends
 * the session.
 */
import type { BuiltTrack, WorldState } from '../core/types';
import { updateClassification } from './classification';
import { isRacing } from './events';
import { isBroken } from '../physics/index';
import { BROKEN_REASON } from './damageRules';
import { chequer, finishCar, mandatoryStopOpen, requestEnd, retire } from './session';
import { concludeElimination } from './elimination';
import { estimatePitLoss } from './pitlane';

/** Slowest average speed (m/s) that still counts as racing pace. */
const MIN_PACE = 5;

export function concludeRace(world: WorldState, track: BuiltTrack): void {
  const s = world.session;
  const start = s.startTime;
  const L = track.length;
  const now = world.time;
  const elapsed = start === null ? 0 : now - start;
  if (s.kind !== 'race' || s.phase === 'finished' || !(elapsed > 0) || !(L > 0)) {
    requestEnd(world);
    return;
  }
  // a car whose suspension broke is withdrawn, not projected to the flag
  for (const car of world.cars) if (isRacing(car) && isBroken(car.phys)) retire(world, car, BROKEN_REASON);
  if (s.elimination) {
    concludeElimination(world);
    updateClassification(world, track);
    requestEnd(world);
    return;
  }
  const racing = world.cars.filter((car) => isRacing(car) && car.timing.progress / elapsed >= MIN_PACE);
  const best = Math.max(...racing.map((car) => car.timing.progress / elapsed));
  const quickest = Math.min(...racing.map((car) => car.ai.paceTime || L / best));
  const runs = racing.map((car) => {
    const { plans, plan } = car.race;
    const stops = Math.max(plans.find((p) => p.id === plan)?.stops.length ?? 0, mandatoryStopOpen(world, car) ? 1 : 0);
    return { car, pace: car.ai.paceTime ? best * quickest / car.ai.paceTime : best, stops, loss: stops * estimatePitLoss(track) };
  });
  type Run = (typeof runs)[number];
  const reachAt = (r: Run, distance: number): number => now + r.loss + Math.max(0, distance - r.car.timing.progress) / r.pace;

  let flag = s.chequeredAt ?? Infinity;
  if (s.chequeredAt === null) for (const r of runs) flag = Math.min(flag, reachAt(r, s.totalLaps * L));
  const finishes = runs
    .map((r) => {
      const atFlag = r.car.timing.progress + r.pace * Math.max(0, flag - now - r.loss);
      const laps = Math.min(s.totalLaps, Math.max(r.car.timing.lapsCompleted + 1, Math.floor(atFlag / L) + 1));
      return { r, laps, time: reachAt(r, laps * L) };
    })
    .sort((a, b) => a.time - b.time || a.r.car.id - b.r.car.id);

  if (finishes.length > 0) {
    chequer(world);
    if (Number.isFinite(flag)) s.chequeredAt = Math.min(s.chequeredAt ?? flag, flag);
    for (const f of finishes) {
      const car = f.r.car;
      // the projected stop is already part of its time
      if (f.r.stops > 0) car.race.mandatoryPenaltyApplied = true;
      car.pit.stops += f.r.stops;
      car.timing.lapsCompleted = f.laps;
      car.timing.lap = f.laps;
      car.timing.progress = Math.max(car.timing.progress, f.laps * L);
      finishCar(world, car, f.time);
    }
    updateClassification(world, track);
  }
  requestEnd(world);
}
