/**
 * Session flow: race start lights (pre → 5 lights 1 s apart → random hold → lights out), timed-session clock and
 * chequered flag, car finishing (incl. the mandatory-stop penalty), session end (all classified or 3 min after the
 * flag), player-initiated end and retirement.
 */
import type { CarEntry, WorldState } from '../core/types';
import { setCarHeld } from '../physics/index';
import { monacoTyreRule, tyreSetsUsed, uses2025Rules } from '../data/championship2025';
import { clockLeft, runClock } from './raceClock';
import { finishPosition } from './classification';
import { applyTimePenalty, ILLEGAL_PASS_PENALTY } from './legality';
import { emit, isRacing } from './events';
import { radioAll, radioDisqualified, radioFinish } from './radio';

/** Seconds of 'pre' before the first start light. */
export const PRE_LIGHTS = 2;
/** Seconds between start lights. */
export const LIGHT_INTERVAL = 1;
/** Seconds after the chequered flag before unfinished cars are classified where they are. */
export const CHEQUERED_TIMEOUT = 180;
/** Retirement reason of a player who chose to retire (pause menu): final, no flashback. */
export const RETIRE_BY_CHOICE = '車手退賽';

/** Advance start lights (race) or the session clock (practice / qualifying). */
export function stepSessionClock(world: WorldState): void {
  const s = world.session;
  const r = world.race;
  if (s.kind === 'race') {
    const limit = r.sporting;
    if (limit && s.phase === 'running') {
      const mode = s.control.mode;
      runClock(limit.clock, world.time, mode !== 'red');
      if (mode === 'sc' || mode === 'scEnding' || mode === 'vsc' || mode === 'vscEnding') limit.neutralisedLap = s.leaderLap;
      if (world.time + 1e-9 >= limit.deadline || clockLeft(limit.clock, world.time) <= 1e-9) {
        s.totalLaps = Math.min(s.totalLaps, s.leaderLap + 1);
      }
    }
    if (s.phase !== 'pre' && s.phase !== 'lights') return;
    const t = world.time - r.lightsStart;
    if (t < 0) return;
    if (s.phase === 'pre' && !r.formationDone) {
      startFormation(world);
      return;
    }
    if (s.phase === 'pre') s.phase = 'lights';
    const lit = Math.min(5, Math.floor(t / LIGHT_INTERVAL) + 1);
    while (s.lightsOn < lit) {
      s.lightsOn += 1;
      emit(world, { type: 'lightsOn', count: s.lightsOn });
    }
    if (t >= 4 * LIGHT_INTERVAL + r.lightsHold) lightsOut(world);
    return;
  }
  if (s.phase === 'running' && s.timeRemaining !== null) {
    const limit = world.config.timeLimit ?? 0;
    const start = s.startTime ?? 0;
    s.timeRemaining = Math.max(0, limit - (world.time - start));
    if (s.timeRemaining <= 0) chequer(world);
  }
}

/** Formation lap: release the grid; race control queues the field and parks it again (control.ts). */
function startFormation(world: WorldState): void {
  const s = world.session;
  const c = s.control;
  s.phase = 'formation';
  for (const car of world.cars) {
    if (car.status === 'retired') continue;
    setCarHeld(car.phys, false);
    car.race.formationDist = 0;
    car.race.ctlS = car.phys.s;
    car.race.parked = false;
    car.race.parking = false;
  }
  const previous = c.mode;
  c.mode = 'formation';
  c.since = world.time;
  c.reason = '暖胎圈';
  emit(world, { type: 'raceControl', mode: 'formation', previous, reason: c.reason });
  radioAll(world, '暖胎圈開始，保持隊形，不得超車。');
}

/** Red-flag restart: lap counters are kept, every car starts a fresh current lap at lights out. */
function restartLightsOut(world: WorldState): void {
  const s = world.session;
  const c = s.control;
  world.race.restart = false;
  s.lightsOn = 0;
  s.phase = 'running';
  for (const car of world.cars) {
    if (car.status === 'retired' || car.status === 'finished') continue;
    if (car.status === 'grid') car.status = 'running';
    setCarHeld(car.phys, false);
    car.race.parked = false;
    const t = car.timing;
    t.lap = t.lapsCompleted + 1;
    car.race.drsAfterLap = t.lap;
    t.lapStart = world.time;
    t.currentLapTime = 0;
    t.sector = 0;
    t.sectors = [null, null, null];
    t.lapValid = true;
    car.race.sectorStart = world.time;
    car.race.pitLap = false;
    // a standing start: not a clean lap
    car.race.neutralLap = true;
    if (t.lap > s.leaderLap) s.leaderLap = t.lap;
  }
  const previous = c.mode;
  c.mode = 'green';
  c.since = world.time;
  c.reason = '';
  c.drsLockUntilLap = s.leaderLap + (uses2025Rules(world.config) ? 1 : 2);
  world.race.greenAt = world.time;
  emit(world, { type: 'lightsOut' });
  emit(world, { type: 'raceControl', mode: 'green', previous, reason: '' });
  radioAll(world, '重新起跑，加油！');
}

function lightsOut(world: WorldState): void {
  if (world.race.restart) {
    restartLightsOut(world);
    return;
  }
  const s = world.session;
  s.lightsOn = 0;
  s.phase = 'running';
  s.startTime = world.time;
  s.leaderLap = 1;
  if (uses2025Rules(world.config) && !world.config.raceFormat) {
    const duration = world.config.sprint ? 3600 : 7200;
    world.race.sporting = {
      clock: { dueAt: world.time + duration, held: null },
      deadline: world.time + 1.5 * duration,
      neutralisedLap: 0, greenLaps: 0,
    };
  }
  // drsEnabled is left to updateDrs (same step), so the 2026 straight-mode opening emits its event + radio call
  for (const car of world.cars) {
    if (car.status === 'retired') continue;
    if (car.status === 'grid') car.status = 'running';
    setCarHeld(car.phys, false);
    car.timing.lap = 1;
    car.timing.lapStart = world.time;
    car.timing.currentLapTime = 0;
    car.race.sectorStart = world.time;
  }
  emit(world, { type: 'lightsOut' });
  emit(world, { type: 'sessionStart' });
  if (s.totalLaps <= 1 && !world.race.finalLapAnnounced) {
    world.race.finalLapAnnounced = true;
    emit(world, { type: 'finalLap' });
  }
}

/** Show the chequered flag (race: leader completed the distance; timed sessions: clock ran out). */
export function chequer(world: WorldState): void {
  const s = world.session;
  if (s.phase === 'chequered' || s.phase === 'finished') return;
  s.phase = 'chequered';
  s.chequeredAt = world.time;
  if (s.timeRemaining !== null) s.timeRemaining = 0;
  emit(world, { type: 'chequered' });
}

/** Classify a car as finished at world time `time`. */
export function finishCar(world: WorldState, car: CarEntry, time: number): void {
  if (car.status === 'finished' || car.status === 'retired') return;
  const s = world.session;
  car.status = 'finished';
  car.timing.finishTime = time;
  car.pit.requested = false;
  if (!s.finishOrder.includes(car.id)) s.finishOrder.push(car.id);
  if (s.kind === 'race') {
    if (uses2025Rules(world.config) && car.flags.giveBack) {
      const other = world.cars[car.flags.giveBack.carId];
      if (other?.status === 'running' && other.pit.phase === 'none' && car.timing.progress > other.timing.progress) {
        applyTimePenalty(world, car, ILLEGAL_PASS_PENALTY, '安全車／黃旗期間超車，未在終點前讓回位置');
      }
      car.flags.giveBack = null;
    }
    applyMandatoryStopRule(world, car);
    car.timing.position = finishPosition(world, car);
  }
  emit(world, { type: 'carFinished', carId: car.id, position: car.timing.position });
  radioFinish(world, car);
}

/**
 * Dry race with the mandatory-stop rule: a finisher that never ran two dry compounds is disqualified (FIA B6.3.6). A
 * race classified by projection (concludeRace) already charged the stop it still owed.
 */
function applyMandatoryStopRule(world: WorldState, car: CarEntry): void {
  const r = car.race;
  if (r.mandatoryPenaltyApplied || !mandatoryStopOpen(world, car)) return;
  r.mandatoryPenaltyApplied = true;
  const sets = monacoTyreRule(world.config) && tyreSetsUsed(car) < 3;
  disqualify(world, car, sets ? '摩納哥站未使用至少三套輪胎' : '未使用兩種乾地配方');
}

/**
 * Disqualify a car (black flag, tyre rule): unclassified, no points. A car still racing is taken out of the race (a
 * finisher keeps its finished status and is classified behind everyone).
 */
export function disqualify(world: WorldState, car: CarEntry, reason: string): void {
  const pen = car.penalties;
  if (pen.disqualified) return;
  pen.disqualified = true;
  pen.log.push(`取消資格：${reason}`);
  emit(world, { type: 'disqualified', carId: car.id, reason });
  radioDisqualified(world, car, reason);
  if (isRacing(car)) retire(world, car, `取消資格：${reason}`);
}

/** 2025 Sporting Regulations 30.5(m): a wet tyre waives the dry compounds, not Monaco's three sets. */
export function mandatoryStopsDue(world: WorldState, car: CarEntry): number {
  const cfg = world.config;
  if (cfg.kind !== 'race' || !cfg.rules.mandatoryPitStop || cfg.sprint) return 0;
  const wet = car.race.usedWetTyre || (!uses2025Rules(cfg) && world.race.maxWetness > 0.35);
  const compounds = !wet && car.race.usedCompounds.length < 2 ? 1 : 0;
  return monacoTyreRule(cfg) ? Math.max(compounds, 3 - tyreSetsUsed(car)) : compounds;
}

export function mandatoryStopOpen(world: WorldState, car: CarEntry): boolean {
  return mandatoryStopsDue(world, car) > 0;
}

function finishSession(world: WorldState): void {
  const s = world.session;
  if (s.phase === 'finished') return;
  s.phase = 'finished';
  if (s.chequeredAt === null) s.chequeredAt = world.time;
  emit(world, { type: 'sessionEnd' });
}

/** End-of-session checks after timing: everyone classified, chequered timeout, no cars left racing. */
export function checkSessionEnd(world: WorldState): void {
  const s = world.session;
  if (s.phase === 'finished') return;
  if (world.race.endRequested) {
    finishSession(world);
    return;
  }
  const pending = world.cars.some(isRacing);
  if (s.phase === 'pre' || s.phase === 'formation' || s.phase === 'lights') {
    // everyone retired before the start: nothing left to run
    if (!pending) finishSession(world);
    return;
  }
  if (s.phase === 'chequered') {
    if (!pending || (s.chequeredAt !== null && world.time - s.chequeredAt > CHEQUERED_TIMEOUT)) finishSession(world);
    return;
  }
  // running: every car finished its laps (qualifying) or retired (or there is nobody on track at all)
  if (!pending) {
    chequer(world);
    finishSession(world);
  }
}

/** True once results are final. */
export function sessionOver(world: WorldState): boolean {
  return world.session.phase === 'finished';
}

/** Player ends the session now (practice / time trial / qualifying; also accepted for races). */
export function requestEnd(world: WorldState): void {
  if (world.session.phase === 'finished') return;
  world.race.endRequested = true;
  finishSession(world);
}

/** Retire a car: parked (held, hidden), out of the running order. A car that took the flag stays classified. */
export function retire(world: WorldState, car: CarEntry, reason: string): void {
  if (car.status === 'retired' || car.status === 'finished') return;
  car.status = 'retired';
  car.race.retiredAt = world.time;
  car.pit.requested = false;
  car.pit.phase = 'none';
  car.phys.limiter = false;
  setCarHeld(car.phys, true);
  car.phys.drs.available = false;
  car.phys.drs.eligible = false;
  car.phys.ers.overtakeAvailable = false;
  const text = reason.trim().length > 0 ? reason.trim() : '退出比賽';
  emit(world, { type: 'retired', carId: car.id, reason: text });
  checkSessionEnd(world);
}
