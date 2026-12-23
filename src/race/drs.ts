/**
 * DRS and ERS overtake-mode eligibility (runs after timing recorded this step's crossings):
 * - race: DRS two laps after the start and after a restart (a sprint: one, drsDelay); a car is eligible for a zone if another car crossed the
 *   zone's detection point less than 1.0 s before it; available inside the activation zone.
 * - practice / qualifying / time trial: zones always available.
 * - overtake mode: always available to a car on track, except while the race is neutralised.
 * - everything disabled while track wetness > 0.4. Events (drsAvailable / drsOpen) are emitted for human cars only.
 */
import type { BuiltTrack, CarEntry, SessionConfig, WorldState } from '../core/types';
import { RULEBOOK } from '../data/rulebook';
import { isCarHeld } from '../physics/index';
import { inRangeS } from '../track/track';
import { emit, isHuman } from './events';
import { radioDrsEnabled } from './radio';
import { sectorOf } from './legality';

/** Detection gap (s) for DRS eligibility, wetness above which DRS is disabled. */
export const { gap: DRS_GAP, wetness: DRS_WET_LIMIT } = RULEBOOK.flags.drs.value;

/** Laps after a start or restart before DRS is enabled. */
export function drsDelay(config: Pick<SessionConfig, 'sprint'>): number {
  const { laps, sprintLaps } = RULEBOOK.flags.drs.value;
  return config.sprint ? sprintLaps : laps;
}

const canUseDrs = (car: CarEntry): boolean => car.status === 'running' && car.pit.phase === 'none' && !isCarHeld(car.phys);

/** Did another eligible car pass zone `z`'s detection point less than DRS_GAP before `time`? */
function hadCarWithin(world: WorldState, car: CarEntry, time: number, z: number): boolean {
  for (const o of world.cars) {
    if (o === car || o.status === 'retired' || o.pit.phase !== 'none') continue;
    const t = o.race.drsDetTimes[z] ?? -1e9;
    if (t < time && time - t < DRS_GAP) return true;
  }
  return false;
}

export function updateDrs(world: WorldState, track: BuiltTrack, t0: number): void {
  const s = world.session;
  const race = s.kind === 'race';
  const live = s.phase === 'running' || s.phase === 'chequered';
  const dry = world.weather.wetness <= DRS_WET_LIMIT;
  let enabled: boolean;
  if (!live) enabled = false;
  else if (race) enabled = dry && s.leaderLap > drsDelay(world.config) && s.control.mode === 'green' && s.leaderLap >= s.control.drsLockUntilLap;
  else enabled = dry;
  // race control: no DRS / overtake mode while neutralised
  const neutral = race && s.control.mode !== 'green';
  if (enabled && !s.drsEnabled && live) {
    emit(world, { type: 'drsEnabled' });
    radioDrsEnabled(world);
  }
  s.drsEnabled = enabled;

  const zones = track.drsZones;
  for (const car of world.cars) {
    const p = car.phys;
    const r = car.race;
    const usable = canUseDrs(car);
    p.ers.overtakeAvailable = usable && !neutral;

    // A detection point can be before the line even though activation is on the following lap.
    const canDetect = race && live && dry && !neutral;
    if (!usable || (!enabled && !canDetect) || zones.length === 0) {
      p.drs.open = false;
      p.drs.available = false;
      p.drs.eligible = false;
      r.drsZone = -1;
      trackDrsEvents(world, car);
      continue;
    }
    for (let z = 0; z < zones.length; z++) {
      const det = r.drsDetTimes[z];
      if (det === undefined || det < t0 - 1e-9) continue;
      const eligible = !race || hadCarWithin(world, car, det, z);
      p.drs.eligible = eligible;
      r.drsZone = eligible ? z : -1;
    }
    // eligibility lasts from the detection point to the end of its zone
    if (r.drsZone >= 0) {
      const zone = zones[r.drsZone];
      if (!zone || !inRangeS(track, p.s, zone.detection, zone.end)) {
        r.drsZone = -1;
        p.drs.eligible = false;
      }
    }
    // free use outside races: eligible in every zone
    if (!race) {
      p.drs.eligible = true;
      r.drsZone = -1;
    }
    let available = false;
    for (let z = 0; z < zones.length; z++) {
      const zone = zones[z];
      if (!inRangeS(track, p.s, zone.activation, zone.end)) continue;
      available = !race || (p.drs.eligible && r.drsZone === z);
      break;
    }
    if (!enabled || (race && car.timing.lapsCompleted < r.drsAfterLap) || s.control.sectorFlags[sectorOf(track, p.s)] > 0) available = false;
    if (!available) p.drs.open = false;
    p.drs.available = available;
    trackDrsEvents(world, car);
  }
}

function trackDrsEvents(world: WorldState, car: CarEntry): void {
  const r = car.race;
  const p = car.phys;
  if (isHuman(car)) {
    if (p.drs.available && !r.drsWasAvailable) emit(world, { type: 'drsAvailable', carId: car.id });
    if (p.drs.open && !r.drsWasOpen) emit(world, { type: 'drsOpen', carId: car.id });
  }
  r.drsWasAvailable = p.drs.available;
  r.drsWasOpen = p.drs.open;
}
