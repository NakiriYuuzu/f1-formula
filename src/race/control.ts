/**
 * Race control (races only). Incidents — random AI crashes / mechanical failures / debris drawn from an incident budget
 * set by rules.safetyCar, plus any car stopped on track (a long stop on the racing surface becomes a VSC) and a human car
 * hitting a barrier / another car hard (debris by severity if it drives on, else judged as an AI crash) and any car whose
 * suspension broke (withdrawn where it stops, never repaired by a red flag — FIA B1.8.9; a human's single-car wreck with
 * full damage brings out the red flag) — raise local
 * yellow flags and, by severity, a virtual safety car (per-car delta), the safety car (a kinematic vehicle out of the pit
 * lane that waves the cars before the leader past, picks the leader up and leads the queue, passing slower cars / hazards;
 * the leader may not pass it; "in this lap" with most of a lap's notice, restart at the line) or a red flag (back to the pit
 * lane, repairs, a lap behind the safety car, standing restart from the grid or a rolling one in the wet). Also drives the formation lap (queue, auto-parking, then lights),
 * blue flags and illegal-overtake give-backs, and publishes car.flags for the HUD.
 */
import type {
  BuiltTrack,
  CarEntry,
  CarFlag,
  CarFlagState,
  RaceControlMode,
  RaceControlState,
  SafetyCarSetting,
  WorldState,
} from '../core/types';
import { clamp, damp, lerp, moveToward, nextRandom, randRange, rightX, rightZ, smoothstep, wrapAngle } from '../core/math';
import { isBroken, isCarHeld } from '../physics/index';
import { RULEBOOK, type DebrisRow } from '../data/rulebook';
import { forwardDistance, pitLaneOffsetAt, poseAt, sampleAt, signedDeltaS, wrapS } from '../track/track';
import { drsDelay } from './drs';
import { emit, isHuman, isRacing } from './events';
import { parkOnSlot, startParking, wantsToPark } from './gridPark';
import { GIVE_BACK_SEC, ILLEGAL_PASS_PENALTY, applyTimePenalty, checkFormationOrder, overtakingBanned, sectorOf, stepGiveBack } from './legality';
import { SC_MAX_SPEED, SC_SPEED_FACTOR, pacedSpeedAhead, vscRefSpeed } from './neutralPace';
import { breakMarkers } from './markers';
import { QUEUE_SC_GAP, placeInQueue } from './pitlane';
import { canRestart, endUnderRed, formQueue, inPits, onItsWay, rebase, refit, restartCompound, rollingStart, startOrder } from './redFlag';
import { radioAll, radioPitStart } from './radio';
import { BROKEN_REASON, brokenSettled } from './damageRules';
import { mandatoryStopOpen, retire } from './session';
import { stepStewards } from './stewards';
import { setLapsDue } from './tyreSets';
import type { Incident, IncidentKind, IncidentResponse } from './types';

/** Expected random incidents per race (any length) per setting; per-lap draw rate cap. */
const INCIDENT_BUDGET = RULEBOOK.safetyCar.budget.value;
const MAX_LAP_RATE = 0.35;
/** Chance that a safety-car-worthy crash is red-flagged instead (rules.redFlags). */
const RED_CHANCE = RULEBOOK.redFlag.chance.value;
/** Below this speed (m/s) a car counts as stopped; a stop longer than NATURAL_STOP_SEC is an incident. */
const STOP_SPEED = 2;
const NATURAL_STOP_SEC = 4;
/** A stopped (not retired) car that reaches this speed (m/s) has driven away. */
const MOVING_SPEED = 6;
/** Crash: seconds stopped before the outcome is judged; give up waiting after CRASH_TIMEOUT. */
const CRASH_SETTLE_SEC = 1.5;
const CRASH_TIMEOUT = 12;
const FAILURE_TIMEOUT = 30;
/** Spin impulse of a random crash: yaw kick (rad) and yaw rate (rad/s). */
const CRASH_YAW_KICK = 0.55;
const CRASH_YAW_RATE = 2.4;
/** Crash: path veer toward the nearer edge (rad), chance of a damaging impact, seconds the driver brakes. */
const CRASH_VEER = 0.22;
const CRASH_DAMAGE_CHANCE = 0.75;
const CRASH_BRAKE_SEC = 5;
/** Recovery time ranges (s) per response. */
const RECOVER_SEC: Record<IncidentResponse, [number, number]> = { yellow: [20, 30], vsc: [30, 45], sc: [35, 55], red: [0, 0] };
/** Lateral distance (m) beyond the road edge that still counts as on / near the racing surface. */
const SURFACE_MARGIN = 0.5;
const NEAR_MARGIN = 4;
/** Reference speed (m/s) above which a section counts as fast. */
const FAST_SECTION = 55;
/** VSC delta: start value and cap (s). */
const VSC_START_DELTA = 1.2;
const VSC_MAX_DELTA = 2.5;
const WARN_COOLDOWN = 3;
/** Safety car: distance (m) driven down the pit lane before it rejoins at pit.exit, wait-for-field gap (m), accel / decel
 * (m/s²), wheel radius. */
const SC_EXIT_RUN = 200;
const SC_WAIT_GAP = 160;
/** Red-flag restart: the safety car leads for this share of the lap, then runs this much faster than its pace. */
const SC_LEAD_SHARE = 1 / 3;
const SC_PULL_AWAY = 1.15;
/** Release from the pit lane: the leader is this many seconds (more than the SC needs to the exit) from pit.exit; the
 * safety car goes anyway after waiting this many reference laps. */
const SC_RELEASE_LEAD: [number, number] = [1, 6];
const SC_HOLD_MAX_LAPS = 1.2;
const SC_ACCEL = 7;
const SC_DECEL = 10;
const SC_WHEEL_RADIUS = 0.34;
/** Short races recover incidents faster: recovery times scale with laps / this, clamped to [0.5, 1]. */
const RECOVERY_FULL_LAPS = 15;
/** Safety car pit-in: distance (m) driven down the pit lane before it leaves the scene, lateral blend length (m). */
const SC_PIT_RUN = 260;
const SC_PIT_BLEND = 140;
/** Leader must be within this distance (m) of the SC before it may come in (and to be picked up by it). */
const SC_QUEUE_FORMED = 250;
/** Before it has the leader, a car (not the leader) within this distance (m) behind is waved past: the SC keeps aside. */
const SC_WAVE_RANGE = 120;
/** Margin (m) from the road edge when the SC keeps aside; lateral clearance (m) when passing a slower car / hazard; it
 * follows one that is closer than SC_FOLLOW_GAP (m) without that room. Slower cars count within SC_AVOID_RANGE (m). */
const SC_ASIDE_MARGIN = 2.2;
const SC_AVOID_CLEAR = 3.2;
const SC_FOLLOW_GAP = 25;
const SC_AVOID_RANGE = 80;
/** "In this lap" is only announced with at least this fraction of a lap left before the pit entry. */
const SC_IN_NOTICE = 0.4;
/** A leader that does not close up (or passed the SC) delays the restart by at most this many reference laps. */
const SC_FORM_GRACE_LAPS = 1;
/** The race leader this far (m) ahead of the SC counts as having passed it. */
const SC_PASSED_MARGIN = 5;
/** A car stopped on the racing surface this long (s) turns its yellow flag into a virtual safety car. */
const STRANDED_SEC = 12;
/** Contact impulse (N·s) from which a hit on another car / a barrier may leave debris (the table's first two rows). */
const [CAR_IMPACT, HEAVY_IMPACT] = RULEBOOK.incidents.debris.value.map((row) => row.from) as [number, number];
export { HEAVY_IMPACT };
/** Seconds after which a car that has not come to rest after such a hit counts as having driven on. */
const IMPACT_JUDGE_SEC = 6;
/** Contact with another car this many seconds before the hit makes a human crash one with another car involved (a
 * wreck from a single-car crash red-flags the race with full damage; the wreck itself is withdrawn either way). */
const CONTACT_LOOKBACK_SEC = 3;
/** Markers broken within this distance (m) of debris already reported belong to it. */
const SAME_DEBRIS = 80;
/** Red flag: seconds until a wreck is out of the race at the latest, and until a race that is not restarted ends. */
const RED_WITHDRAW_SEC = 8;
const RED_OVER_SEC = 8;
/** Seconds the green flag stays shown after a neutralisation / sector clear. */
const GREEN_SHOW_SEC = 3;
/** Blue flag: lapping car within this distance (m) behind (or close enough for the posts to count); cleared after
 * BLUE_CLEAR_SEC without it. */
const BLUE_RANGE = 70;
const BLUE_CLEAR_SEC = 2;
/** Formation lap: an idle human is driven by the autopilot; safety timeout in reference laps. */
const FORMATION_IDLE_SEC = 8;
const FORMATION_TIMEOUT_LAPS = 4;
/** A car is sent to the pit lane only while it still has this far (m) to go to the entry. */
const PIT_ENTRY_NOTICE = 100;
/** The pit exit opens for the cars starting there once the field is this far (m) past it, or after this long (s). */
const FIELD_PAST = 10;
const PIT_EXIT_OPENS_SEC = 40;

export function createControlState(): RaceControlState {
  return {
    mode: 'green',
    since: 0,
    sectorFlags: [0, 0, 0],
    reason: '',
    drsLockUntilLap: 0,
    counts: { sc: 0, vsc: 0, red: 0 },
    safetyCar: { onTrack: false, lightsOn: false, s: 0, lateral: 0, x: 0, y: 0, z: 0, yaw: 0, speed: 0, wheelSpin: 0 },
  };
}

export function createCarFlags(): CarFlagState {
  return { shown: 'none', delta: null, giveBack: null, queuing: false, blackOrange: null, mandatoryStop: false };
}

const settingOf = (world: WorldState): SafetyCarSetting => world.config.rules.safetyCar ?? 'off';

const raceLengthScale = (world: WorldState): number => clamp(world.session.totalLaps / RECOVERY_FULL_LAPS, 0.5, 1);

function setMode(world: WorldState, mode: RaceControlMode, reason: string): void {
  const c = world.session.control;
  if (c.mode === mode) return;
  const previous = c.mode;
  c.mode = mode;
  c.since = world.time;
  c.reason = reason;
  if (mode === 'green') world.race.greenAt = world.time;
  emit(world, { type: 'raceControl', mode, previous, reason });
}

/** First car still racing in classification order. */
function raceLeader(world: WorldState): CarEntry | null {
  for (const id of world.race.order) {
    const car = world.cars[id];
    if (car && (car.status === 'running' || car.status === 'pitting')) return car;
  }
  return null;
}

/** '第 7 彎' when s is in / near a corner, else '第 2 計時段'. */
function placeLabel(track: BuiltTrack, s: number): string {
  for (const k of track.corners) {
    if (signedDeltaS(track, k.startS - 60, s) >= 0 && signedDeltaS(track, s, k.endS + 60) >= 0) return `第 ${k.number} 彎`;
  }
  return `第 ${sectorOf(track, s) + 1} 計時段`;
}

function incidentText(track: BuiltTrack, inc: Incident): string {
  const where = placeLabel(track, inc.s);
  switch (inc.kind) {
    case 'crash':
      return `${where}有車輛撞車`;
    case 'failure':
      return `${where}有車輛故障停車`;
    case 'debris':
      return `${where}賽道上有碎片`;
    default:
      return inc.onSurface ? `${where}有車輛停在賽道上` : `${where}賽道邊有車輛停下`;
  }
}

function onSurface(track: BuiltTrack, s: number, lateral: number): boolean {
  return Math.abs(lateral) < sampleAt(track, track.halfWidth, s) + SURFACE_MARGIN;
}

function createIncident(
  world: WorldState,
  track: BuiltTrack,
  kind: IncidentKind,
  car: CarEntry | null,
  s: number,
  lateral: number,
  forced: IncidentResponse | null,
): Incident {
  const r = world.race;
  r.incidentSeq += 1;
  const inc: Incident = {
    id: r.incidentSeq,
    kind,
    carId: car ? car.id : -1,
    s: wrapS(track, s),
    lateral,
    onSurface: onSurface(track, s, lateral),
    flagS: wrapS(track, s),
    response: null,
    forced,
    startedAt: world.time,
    recoverAt: null,
    resolved: false,
    impact: 0,
    otherCar: false,
    blame: -1,
  };
  r.incidents.push(inc);
  emit(world, { type: 'incident', carId: inc.carId, reason: incidentText(track, inc) });
  return inc;
}

/** Who a hit of this car is put down to: whoever ran into it, or it into another car, a moment ago, else the car itself. */
function blameFor(world: WorldState, car: CarEntry): number {
  const { carContactAt, contactBlame } = car.race;
  return carContactAt !== null && carContactAt >= world.time - CONTACT_LOOKBACK_SEC ? contactBlame : car.id;
}

const hasIncident = (world: WorldState, carId: number): boolean =>
  world.race.incidents.some((i) => !i.resolved && i.carId === carId);

const redFlagPossible = (world: WorldState): boolean =>
  world.config.rules.redFlags === true && world.session.leaderLap < world.session.totalLaps;

/** Retire a car where it stopped and keep it visible as a hazard until the marshals recover it. */
function retireAsHazard(world: WorldState, car: CarEntry, reason: string): void {
  // a car that took the flag stays classified
  if (car.status === 'finished') return;
  car.ai.failing = false;
  car.ai.crashTimer = 0;
  retire(world, car, reason);
  car.race.hazard = true;
}

/** Reason for an AI car pulling over: a mechanical failure, or the suspension it broke (it pulls over the same way). */
const failReason = (car: CarEntry): string => (isBroken(car.phys) ? BROKEN_REASON : '機械故障退賽');

// ───────────────────────────── responses ─────────────────────────────

function deployVsc(world: WorldState, reason: string): void {
  setMode(world, 'vsc', reason);
  world.session.control.counts.vsc += 1;
  for (const car of world.cars) {
    car.flags.delta = car.status === 'running' || car.status === 'pitting' ? VSC_START_DELTA : null;
    car.race.vscPenalised = false;
    car.race.ctlS = car.phys.s;
  }
  radioAll(world, '虛擬安全車，注意差值，不得超車。');
}

function placeSafetyCar(world: WorldState, track: BuiltTrack, s: number, lateral: number): void {
  const sc = world.session.control.safetyCar;
  sc.s = wrapS(track, s);
  sc.lateral = lateral;
  const pose = poseAt(track, sc.s, sc.lateral);
  sc.x = pose.x;
  sc.y = pose.y;
  sc.z = pose.z;
  sc.yaw = pose.yaw;
}

function deploySafetyCar(world: WorldState, track: BuiltTrack, reason: string): void {
  const c = world.session.control;
  const sc = c.safetyCar;
  const r = world.race;
  const leader = raceLeader(world);
  setMode(world, 'sc', reason);
  c.counts.sc += 1;
  sc.lightsOn = true;
  // it waits in the pit lane (one that came in a moment ago finishes its run there first) and is released in front of the
  // leader; cars that still get between them are waved past
  if (!sc.onTrack || r.scPitDist >= 0) r.scHeld = true;
  r.scPickedUp = false;
  r.scDueSince = null;
  r.scDeployLaps = leader ? leader.timing.lapsCompleted : 0;
  r.scGoneLaps = -1;
  for (const car of world.cars) car.flags.delta = null;
  radioAll(world, '安全車出動，保持差距，不得超車。');
}

function deployRedFlag(world: WorldState, track: BuiltTrack, reason: string): void {
  const c = world.session.control;
  setMode(world, 'red', reason);
  c.counts.red += 1;
  c.safetyCar.onTrack = false;
  c.safetyCar.lightsOn = false;
  world.race.scPitDist = -1;
  world.race.scHeld = false;
  world.race.scExitDist = -1;
  world.race.scPickedUp = false;
  world.race.incidentDueAt = null;
  world.race.redPlayersIn = null;
  const on = canRestart(world, raceLeader(world));
  c.red = {
    stage: on ? 'return' : 'over',
    until: world.time + (on ? RULEBOOK.redFlag.return.value.laps * track.referenceLapTime : RED_OVER_SEC),
    rolling: false,
  };
  for (const car of world.cars) {
    car.flags.delta = null;
    car.flags.giveBack = null;
    car.race.formationIdle = 0;
    if (on && isHuman(car) && !car.pit.requested) car.pit.nextCompound = restartCompound(world, track, car);
  }
  radioAll(world, on ? '紅旗！比賽中止，減速開回維修道，不得超車。' : '紅旗！剩餘圈數不足，比賽到此結束。');
}

/** The contact table (RULEBOOK.incidents.debris) at an impulse, in a straight line between its rows. */
function debrisOdds(impulse: number): DebrisRow {
  const rows = RULEBOOK.incidents.debris.value;
  const next = rows.findIndex((row) => row.from > impulse);
  if (next === 0) return { from: impulse, debris: 0, vsc: 0, sc: 0 };
  if (next < 0) return rows[rows.length - 1]!;
  const a = rows[next - 1]!;
  const b = rows[next]!;
  const f = (impulse - a.from) / (b.from - a.from);
  return { from: impulse, debris: lerp(a.debris, b.debris, f), vsc: lerp(a.vsc, b.vsc, f), sc: lerp(a.sc, b.sc, f) };
}

/** What race control does about debris: a neutralisation only so often a race. */
function debrisResponse(world: WorldState, odds: { vsc: number; sc: number }): IncidentResponse {
  const r = world.race;
  const roll = nextRandom(world.rng);
  if (roll >= odds.sc + odds.vsc || r.debrisNeutral >= RULEBOOK.incidents.cap.value[settingOf(world)]) return 'yellow';
  if (world.session.control.mode === 'green') r.debrisNeutral += 1;
  return roll < odds.sc ? 'sc' : 'vsc';
}

/** Decide (and apply) the response to an incident whose car has come to rest (or that has no car). */
function decideResponse(world: WorldState, track: BuiltTrack, inc: Incident): void {
  const s = world.session;
  const c = s.control;
  const rng = world.rng;
  const car = inc.carId >= 0 ? world.cars[inc.carId] : null;
  let resp: IncidentResponse;
  if (inc.forced) resp = inc.forced;
  // the leader is on its last lap: the race ends as it is (RULEBOOK.flags.lastLap)
  else if (s.leaderLap >= s.totalLaps) resp = RULEBOOK.flags.lastLap.value;
  else if (car && car.status !== 'retired' && inc.impact === 0) resp = 'yellow';
  // a car that drove on after a hard hit, or ran through a marker: the pieces on the road
  else if (inc.odds || (!car && inc.impact > 0)) resp = debrisResponse(world, inc.odds ?? debrisOdds(inc.impact));
  else if (inc.kind === 'debris') resp = nextRandom(rng) < 0.4 ? 'vsc' : 'yellow';
  else {
    const off = Math.abs(inc.lateral) - sampleAt(track, track.halfWidth, inc.s);
    const fast = sampleAt(track, track.speedProfile, inc.s) > FAST_SECTION;
    const roll = nextRandom(rng);
    // a wrecked car at a barrier leaves debris and needs a crane: usually the safety car
    if (inc.kind === 'crash') resp = fast || roll < 0.6 ? 'sc' : 'vsc';
    else if (off < SURFACE_MARGIN) resp = fast || roll < 0.4 ? 'sc' : 'vsc';
    else if (off < NEAR_MARGIN) resp = roll < 0.55 ? 'vsc' : 'sc';
    else resp = roll < 0.35 ? 'vsc' : 'yellow';
    const wrecked = car !== null && car.status === 'retired' && isBroken(car.phys);
    const heavy = inc.kind === 'crash' && car !== null && (car.phys.damage.frontWing >= 0.5 || wrecked);
    // a human's single-car crash that wrecked the car (full damage; also when the last hit only finished off a damaged
    // car): the red flag — the wreck itself stays withdrawn
    const humanWreck = wrecked && car !== null && isHuman(car) && !inc.otherCar && world.config.rules.damage === 'full';
    if (humanWreck && redFlagPossible(world)) resp = 'red';
    else if (inc.impact === 0 && resp === 'sc' && heavy && world.config.rules.redFlags === true && c.counts.red === 0 && canRestart(world, raceLeader(world))) {
      if (nextRandom(rng) < RED_CHANCE[settingOf(world)]) resp = 'red';
    }
  }
  inc.response = resp;
  inc.flagS = inc.s;
  // the debris of a hard hit is cleared by the marshals even when the car drives off
  const alive = car !== null && car.status !== 'retired' && inc.forced === null && inc.impact === 0;
  const range = RECOVER_SEC[resp];
  const scale = raceLengthScale(world);
  inc.recoverAt = alive || resp === 'red' ? null : world.time + randRange(rng, range[0], range[1]) * scale;

  const reason = incidentText(track, inc);
  const mode = c.mode;
  const stopped = c.counts.sc + c.counts.red;
  if (resp === 'red') {
    if (mode !== 'red') deployRedFlag(world, track, reason);
  } else if (resp === 'sc') {
    if (mode === 'green' || mode === 'vsc' || mode === 'vscEnding') deploySafetyCar(world, track, reason);
    else if (mode === 'scEnding') resumeSafetyCar(world, track, reason);
  } else if (resp === 'vsc') {
    if (mode === 'green') deployVsc(world, reason);
    else if (mode === 'vscEnding') setMode(world, 'vsc', reason);
    else if (mode === 'scEnding') resumeSafetyCar(world, track, reason);
  }
  if (inc.blame >= 0 && c.counts.sc + c.counts.red > stopped) world.race.blamed.push(inc.blame);
}

function resumeSafetyCar(world: WorldState, track: BuiltTrack, reason: string): void {
  const sc = world.session.control.safetyCar;
  if (!sc.onTrack || world.race.scPitDist >= 0) {
    // already gone or heading down the pit lane: out again at the pit exit
    deploySafetyCar(world, track, reason);
    return;
  }
  sc.lightsOn = true;
  setMode(world, 'sc', reason);
}

// ───────────────────────────── incidents ─────────────────────────────

function pickIncidentCar(world: WorldState, middle: boolean): CarEntry | null {
  const candidates = world.race.order
    .map((id) => world.cars[id])
    .filter(
      (c): c is CarEntry =>
        !!c &&
        c.playerIndex === -1 &&
        c.status === 'running' &&
        c.pit.phase === 'none' &&
        !isCarHeld(c.phys) &&
        c.phys.speed > 25 &&
        !c.ai.failing &&
        c.timing.lap >= 1,
    );
  if (candidates.length === 0) return null;
  const i = middle ? Math.floor(candidates.length / 2) : Math.floor(nextRandom(world.rng) * candidates.length);
  return candidates[Math.min(candidates.length - 1, i)] ?? null;
}

/**
 * Random crash: the car snaps sideways, its path veers toward the nearer edge and the driver stands on the brakes.
 * Most of the time it hits something (front-wing damage → retirement); sometimes it only spins and rejoins.
 */
function startSpin(world: WorldState, car: CarEntry): void {
  const p = car.phys;
  const rng = world.rng;
  const spin = nextRandom(rng) < 0.5 ? -1 : 1;
  const toward = p.lateral >= 0 ? 1 : -1;
  p.yaw = wrapAngle(p.yaw + spin * CRASH_YAW_KICK);
  p.yawRate = spin * CRASH_YAW_RATE;
  const v = Math.hypot(p.vx, p.vz);
  const rx = rightX(p.yaw);
  const rz = rightZ(p.yaw);
  p.vx = p.vx * Math.cos(CRASH_VEER) + rx * v * Math.sin(CRASH_VEER) * toward;
  p.vz = p.vz * Math.cos(CRASH_VEER) + rz * v * Math.sin(CRASH_VEER) * toward;
  if (nextRandom(rng) < CRASH_DAMAGE_CHANCE) p.damage.frontWing = Math.max(p.damage.frontWing, randRange(rng, 0.5, 0.95));
  car.ai.crashTimer = CRASH_BRAKE_SEC;
}

function startFailure(car: CarEntry): void {
  car.ai.failing = true;
  car.ai.failSide = car.phys.lateral >= 0 ? 1 : -1;
}

/** Create an incident (random draw or forced) — returns false when nothing suitable could be created. */
function triggerIncident(world: WorldState, track: BuiltTrack, forced: IncidentResponse | null): boolean {
  const roll = nextRandom(world.rng);
  let kind: IncidentKind = forced === 'red' ? 'crash' : forced ? 'failure' : roll < 0.45 ? 'crash' : roll < 0.85 ? 'failure' : 'debris';
  const car = kind === 'debris' ? null : pickIncidentCar(world, forced !== null);
  if (!car) kind = 'debris';
  if (kind === 'debris' || !car) {
    const human = world.cars.find((c) => isHuman(c) && c.status === 'running');
    const base = human ? human.phys.s + 500 : nextRandom(world.rng) * track.length;
    const s = wrapS(track, base);
    const inc = createIncident(world, track, 'debris', null, s, sampleAt(track, track.racingLine, s) * 0.5, forced);
    decideResponse(world, track, inc);
    return true;
  }
  if (kind === 'crash') startSpin(world, car);
  else startFailure(car);
  const inc = createIncident(world, track, kind, car, car.phys.s, car.phys.lateral, forced);
  if (forced) decideResponse(world, track, inc);
  return true;
}

function scheduleRandomIncident(world: WorldState, track: BuiltTrack): void {
  const r = world.race;
  const s = world.session;
  const budget = INCIDENT_BUDGET[settingOf(world)];
  if (!(budget > 0)) return;
  if (s.leaderLap > r.incidentDrawLap) {
    r.incidentDrawLap = s.leaderLap;
    if (s.leaderLap < s.totalLaps) {
      const p = Math.min(MAX_LAP_RATE, budget / Math.max(1, s.totalLaps - 1));
      if (nextRandom(world.rng) < p) {
        r.incidentDueAt = world.time + randRange(world.rng, 6, Math.max(8, track.referenceLapTime * 0.8));
      }
    }
  }
  if (r.incidentDueAt !== null && world.time >= r.incidentDueAt) {
    r.incidentDueAt = null;
    const quiet = s.control.mode === 'green' && r.incidents.every((i) => i.resolved);
    if (quiet && s.leaderLap < s.totalLaps) triggerIncident(world, track, null);
  }
}

/** Seconds each racing car has been (nearly) stationary on track. */
function updateStopTimes(world: WorldState, dt: number): void {
  for (const car of world.cars) {
    const r = car.race;
    const watch = car.status === 'running' && car.pit.phase === 'none' && !isCarHeld(car.phys) && !r.parking;
    r.stopTime = watch && car.phys.speed < STOP_SPEED ? r.stopTime + dt : 0;
  }
}

/** Any car (human or AI) stopped on / beside the track for a few seconds while racing. */
function detectStoppedCars(world: WorldState, track: BuiltTrack): void {
  for (const car of world.cars) {
    const r = car.race;
    const p = car.phys;
    if (r.stopTime < NATURAL_STOP_SEC || hasIncident(world, car.id)) continue;
    const inc = createIncident(world, track, 'stopped', car, p.s, p.lateral, null);
    decideResponse(world, track, inc);
  }
}

/** A car, human or AI, that hit a barrier or another car hard enough to leave debris. One incident for both cars of a contact. */
function detectHeavyImpacts(world: WorldState, track: BuiltTrack): void {
  const seen: number[] = [];
  for (const car of world.cars) {
    const { impactPeak: peak, impactCar } = car.race;
    const other = impactCar === null ? null : (world.cars[impactCar] ?? null);
    if (car.status !== 'running' || car.pit.phase !== 'none' || peak < (other ? CAR_IMPACT : HEAVY_IMPACT) || seen.includes(car.id)) continue;
    // of the two, the human: its car is the one whose outcome matters most
    const mine = other && isHuman(other) && !isHuman(car) && other.status === 'running' ? other : car;
    seen.push(car.id, impactCar ?? -1);
    const open = world.race.incidents.find((i) => !i.resolved && i.carId === mine.id);
    if (open) {
      // a second hit before the outcome is judged makes it worse
      if (open.response === null && open.impact > 0) open.impact = Math.max(open.impact, peak);
      continue;
    }
    if (nextRandom(world.rng) >= debrisOdds(peak).debris) continue;
    const inc = createIncident(world, track, 'crash', mine, mine.phys.s, mine.phys.lateral, null);
    inc.impact = peak;
    inc.blame = blameFor(world, mine);
    const contact = mine.race.carContactAt;
    inc.otherCar = contact !== null && contact >= world.time - CONTACT_LOOKBACK_SEC;
  }
}

/** Foam markers a car ran through: pieces on the road at the corner exit. */
function detectBrokenMarkers(world: WorldState, track: BuiltTrack): void {
  const [marker] = breakMarkers(world, track);
  if (!marker || settingOf(world) === 'off' || world.session.phase !== 'running') return;
  if (world.race.incidents.some((i) => !i.resolved && i.kind === 'debris' && Math.abs(signedDeltaS(track, i.s, marker.s)) < SAME_DEBRIS)) return;
  const edge = Math.sign(marker.lateral) * sampleAt(track, track.halfWidth, marker.s);
  const inc = createIncident(world, track, 'debris', null, marker.s, edge, null);
  inc.odds = RULEBOOK.incidents.markers.value;
  inc.blame = marker.carId;
  decideResponse(world, track, inc);
}

/**
 * A car whose suspension broke (an AI car in a heavy contact, a human from a hit below HEAVY_IMPACT after earlier
 * ones) gets a crash incident unless one is being judged already; its crash branch withdraws it once it stops. An
 * older incident of the car that clears when it drives away is superseded.
 */
function detectBrokenCars(world: WorldState, track: BuiltTrack): void {
  for (const car of world.cars) {
    if (car.status !== 'running' || car.pit.phase !== 'none' || !isBroken(car.phys) || car.race.netGuess) continue;
    const mine = world.race.incidents.filter((i) => !i.resolved && i.carId === car.id);
    if (mine.some((i) => i.response === null)) continue;
    for (const i of mine) if (i.recoverAt === null) i.resolved = true;
    const inc = createIncident(world, track, 'crash', car, car.phys.s, car.phys.lateral, null);
    inc.blame = blameFor(world, car);
    const contact = car.race.carContactAt;
    inc.otherCar = contact !== null && contact >= world.time - CONTACT_LOOKBACK_SEC;
  }
}

function progressIncident(world: WorldState, track: BuiltTrack, inc: Incident): void {
  const car = inc.carId >= 0 ? (world.cars[inc.carId] ?? null) : null;
  const now = world.time;
  if (car && car.status !== 'retired' && (inc.response === null || inc.impact === 0)) {
    // the hazard moves with the car until it comes to rest (the debris of a hard hit stays once judged)
    inc.s = car.phys.s;
    inc.lateral = car.phys.lateral;
    inc.onSurface = onSurface(track, inc.s, inc.lateral);
  }
  if (inc.response === null) {
    if (!car) {
      decideResponse(world, track, inc);
      return;
    }
    const age = now - inc.startedAt;
    const stopped = car.phys.speed < STOP_SPEED && car.race.stopTime >= CRASH_SETTLE_SEC;
    if (inc.kind === 'failure') {
      if (car.status === 'retired' || stopped || age > FAILURE_TIMEOUT) {
        if (car.status !== 'retired') retireAsHazard(world, car, '機械故障退賽');
        decideResponse(world, track, inc);
      }
    } else if (inc.kind === 'crash') {
      const broken = isBroken(car.phys);
      if (broken ? stopped || brokenSettled(world, car) : stopped) {
        // a broken car is withdrawn where it stopped, also when a red flag follows (FIA B1.8.9); a random AI crash
        // that hit something retires; a human that only came to rest keeps the car
        if (broken) retireAsHazard(world, car, BROKEN_REASON);
        else if (inc.impact === 0 && car.phys.damage.frontWing > 0.45) retireAsHazard(world, car, '撞車退賽');
        else car.ai.crashTimer = 0;
        decideResponse(world, track, inc);
      } else if (broken) {
        // no drive: it rolls to a stop (brokenSettled)
      } else if (inc.impact > 0 && age > IMPACT_JUDGE_SEC) {
        // drove on: debris on the road where it hit
        inc.carId = -1;
        inc.s = inc.flagS;
        inc.lateral = sampleAt(track, track.racingLine, inc.s) * 0.5;
        inc.onSurface = onSurface(track, inc.s, inc.lateral);
        decideResponse(world, track, inc);
      } else if (age > CRASH_TIMEOUT) {
        // spun but kept going: a short yellow only
        inc.response = 'yellow';
        inc.recoverAt = now + 6;
      }
    } else {
      decideResponse(world, track, inc);
    }
    return;
  }
  if (car && car.status !== 'retired') {
    // a car still pulling over after a forced response stops for good here
    if (car.ai.failing && car.phys.speed < STOP_SPEED && car.race.stopTime >= 1) retireAsHazard(world, car, failReason(car));
    else if (inc.recoverAt === null && (inc.response === 'yellow' || inc.response === 'vsc') && inc.forced === null && car.phys.speed >= MOVING_SPEED) {
      inc.resolved = true;
    } else if (
      inc.response === 'yellow' &&
      inc.forced === null &&
      inc.onSurface &&
      car.race.stopTime >= STRANDED_SEC &&
      world.session.phase === 'running' &&
      world.session.control.mode === 'green' &&
      !world.session.elimination
    ) {
      // stranded on the racing surface: a virtual safety car until it gets going again (not in an elimination race:
      // its countdown waits for the green flag, and it is the countdown that takes a standing car out)
      inc.response = 'vsc';
      deployVsc(world, incidentText(track, inc));
    }
    if (inc.resolved || inc.recoverAt === null) return;
  }
  // a car that stood on the road and has left the race there (retired from the menu, eliminated) is no longer in the way
  if (car && car.status === 'retired' && !car.race.hazard && inc.recoverAt === null && inc.forced === null && (inc.response === 'yellow' || inc.response === 'vsc')) {
    inc.resolved = true;
    return;
  }
  if (inc.recoverAt !== null && now >= inc.recoverAt) {
    if (car && car.status !== 'retired' && car.ai.failing) retireAsHazard(world, car, failReason(car));
    if (car) car.race.hazard = false;
    inc.resolved = true;
  }
}

function updateSectorFlags(world: WorldState, track: BuiltTrack): void {
  const c = world.session.control;
  const want = [0, 0, 0];
  for (const inc of world.race.incidents) {
    if (inc.resolved) continue;
    const i = sectorOf(track, inc.flagS);
    // double yellow only for a hazard at rest on the racing surface (a car still moving gets a single yellow)
    const atRest = inc.carId < 0 || inc.response !== null;
    want[i] = Math.max(want[i], inc.onSurface && atRest ? 2 : 1);
  }
  let newYellow = false;
  for (let i = 0; i < 3; i++) {
    const was = c.sectorFlags[i] ?? 0;
    if (want[i] === was) continue;
    c.sectorFlags[i] = want[i];
    emit(world, { type: 'sectorFlag', sector: i, flag: want[i] === 0 ? 'clear' : want[i] === 2 ? 'doubleYellow' : 'yellow' });
    if (want[i] === 0) world.race.sectorClearedAt[i] = world.time;
    else if (was === 0) newYellow = true;
  }
  if (newYellow && c.mode === 'green') radioAll(world, '前方黃旗，小心，不得超車。');
}

// ───────────────────────────── neutralisations ─────────────────────────────

/**
 * The minimum time under the VSC: every car's delta (s) to the reference pace. It must not be negative where a marshal
 * sector ends, nor when the green flag comes.
 */
function stepVscDeltas(world: WorldState, track: BuiltTrack, dt: number): void {
  const c = world.session.control;
  const atGreen = c.mode === 'vscEnding' && world.time - c.since >= world.race.vscEndingSeconds;
  for (const car of world.cars) {
    const r = car.race;
    const p = car.phys;
    const f = car.flags;
    if (car.status !== 'running' && car.status !== 'pitting') {
      f.delta = null;
      continue;
    }
    const ds = Math.max(0, signedDeltaS(track, r.ctlS, p.s));
    r.ctlS = p.s;
    if (f.delta === null) f.delta = VSC_START_DELTA;
    if (car.pit.phase !== 'none') {
      f.delta = Math.max(f.delta, 0.5);
      continue;
    }
    f.delta = clamp(f.delta + dt - ds / vscRefSpeed(track, p.s), -10, VSC_MAX_DELTA);
    r.warnCooldown = Math.max(0, r.warnCooldown - dt);
    if (f.delta < 0 && r.warnCooldown <= 0 && isHuman(car)) {
      r.warnCooldown = WARN_COOLDOWN;
      emit(world, { type: 'controlWarning', carId: car.id, reason: '超過虛擬安全車限速' });
    }
    if (f.delta < 0 && (r.atPost || atGreen) && !r.vscPenalised) {
      r.vscPenalised = true;
      applyTimePenalty(world, car, RULEBOOK.vsc.minimumTime.value.seconds, '低於虛擬安全車最短時間');
    }
  }
}

/**
 * Where the safety car drives on the road and how fast it may go: keeps aside while waving a car past (before it has the
 * leader), passes slower cars / hazards ahead on the other side and follows one it has no room to pass.
 */
function safetyCarLane(world: WorldState, track: BuiltTrack, leader: CarEntry | null): { lateral: number; speedCap: number } {
  const sc = world.session.control.safetyCar;
  const hw = sampleAt(track, track.halfWidth, sc.s);
  const aside = Math.max(0.5, hw - SC_ASIDE_MARGIN);
  let lateral = sampleAt(track, track.racingLine, sc.s) * 0.5;
  let blocker: CarEntry | null = null;
  let blockGap = Infinity;
  let waving = false;
  for (const o of world.cars) {
    if (o.pit.phase !== 'none' || o.status === 'finished' || (o.status === 'retired' && !o.race.hazard)) continue;
    const ahead = forwardDistance(track, sc.s, o.phys.s);
    const onRoad = Math.abs(o.phys.lateral) < sampleAt(track, track.halfWidth, o.phys.s) + 1;
    if (onRoad && ahead < SC_AVOID_RANGE && ahead < blockGap && o.phys.speed < sc.speed) {
      blocker = o;
      blockGap = ahead;
    }
    if (!world.race.scPickedUp && o !== leader && o.status === 'running' && forwardDistance(track, o.phys.s, sc.s) < SC_WAVE_RANGE) {
      waving = true;
    }
  }
  // keep to our side of the racing line (the cars going past take the line; crossing it would cut them off)
  if (waving) lateral = (sc.lateral >= sampleAt(track, track.racingLine, sc.s) ? 1 : -1) * aside;
  let speedCap = Infinity;
  if (blocker) {
    const bl = blocker.phys.lateral;
    if (Math.abs(bl - lateral) < SC_AVOID_CLEAR) lateral = clamp(bl >= 0 ? bl - SC_AVOID_CLEAR : bl + SC_AVOID_CLEAR, -aside, aside);
    if (blockGap < SC_FOLLOW_GAP && Math.abs(bl - sc.lateral) < SC_AVOID_CLEAR * 0.8) speedCap = Math.max(0, blocker.phys.speed);
  }
  return { lateral, speedCap };
}

/** Out of the pit lane when the leader is a few seconds from pit.exit (or after a long wait): it rejoins in front of it. */
function releaseSafetyCar(world: WorldState, track: BuiltTrack, leader: CarEntry | null): void {
  const c = world.session.control;
  const r = world.race;
  const toExit = SC_EXIT_RUN / track.pit.speedLimit;
  let go = world.time - c.since > track.referenceLapTime * SC_HOLD_MAX_LAPS;
  if (!go && leader && leader.pit.phase === 'none') {
    const t = forwardDistance(track, leader.phys.s, track.pit.exit) / Math.max(20, leader.phys.speed);
    go = t > toExit + SC_RELEASE_LEAD[0] && t < toExit + SC_RELEASE_LEAD[1];
  }
  if (!go) return;
  const sc = c.safetyCar;
  r.scHeld = false;
  sc.onTrack = true;
  sc.speed = track.pit.speedLimit;
  const s0 = track.pit.exit - SC_EXIT_RUN;
  placeSafetyCar(world, track, s0, pitLaneOffsetAt(track, s0) ?? track.pit.laneOffset);
  r.scExitDist = SC_EXIT_RUN;
}

function stepSafetyCar(world: WorldState, track: BuiltTrack, dt: number): void {
  const c = world.session.control;
  // (red flag: it waits at the pit exit)
  if (c.mode === 'red') return;
  const sc = c.safetyCar;
  const r = world.race;
  const leader = raceLeader(world);
  if (r.scHeld && !sc.onTrack && c.mode === 'sc') releaseSafetyCar(world, track, leader);
  if (!sc.onTrack) return;
  let pace = pacedSpeedAhead(track, sc.s, SC_SPEED_FACTOR, SC_MAX_SPEED);
  // red-flag restart: with its lights off it pulls away from the leader, to be in the pit lane when the cars reach the grid
  const pullsAway = world.session.phase === 'formation' && !sc.lightsOn;
  if (pullsAway) pace *= SC_PULL_AWAY;
  else if (c.mode !== 'scEnding' && leader) {
    const gap = forwardDistance(track, leader.phys.s, sc.s);
    // wait for the leader: until it has been picked up, then whenever it drops back
    if (!r.scPickedUp || (gap > SC_WAIT_GAP && gap < track.length / 2)) pace *= 0.75;
  }
  const onRoad = r.scExitDist < 0 && r.scPitDist < 0;
  const lane = onRoad ? safetyCarLane(world, track, leader) : null;
  if (lane) pace = Math.min(pace, lane.speedCap);
  if (r.scExitDist >= 0) pace = track.pit.speedLimit;
  if (r.scPitDist >= 0) pace = Math.max(track.pit.speedLimit, pace * (1 - r.scPitDist / SC_PIT_RUN));
  sc.speed = moveToward(sc.speed, pace, (pace > sc.speed ? SC_ACCEL : SC_DECEL) * dt);
  const step = sc.speed * dt;
  if ((c.mode === 'scEnding' || pullsAway) && onRoad && forwardDistance(track, sc.s, track.pit.entry) <= step + 0.5) {
    // into the pit lane: the leader now sets the pace
    r.scPitDist = 0;
    r.scGoneLaps = leader ? leader.timing.lapsCompleted : 0;
  }
  if (r.scPitDist >= 0) {
    r.scPitDist += step;
    if (r.scPitDist >= SC_PIT_RUN) {
      sc.onTrack = false;
      r.scPitDist = -1;
      return;
    }
  }
  if (r.scExitDist >= 0) {
    r.scExitDist -= step;
    if (r.scExitDist <= 0) r.scExitDist = -1;
  }
  sc.s = wrapS(track, sc.s + step);
  if (r.scPitDist >= 0) sc.lateral = track.pit.laneOffset * smoothstep(0, SC_PIT_BLEND, r.scPitDist);
  else if (r.scExitDist >= 0) sc.lateral = pitLaneOffsetAt(track, sc.s) ?? sc.lateral;
  else sc.lateral = damp(sc.lateral, lane ? lane.lateral : sampleAt(track, track.racingLine, sc.s) * 0.5, 1.5, dt);
  const pose = poseAt(track, sc.s, sc.lateral);
  sc.x = pose.x;
  sc.y = pose.y;
  sc.z = pose.z;
  sc.yaw = pose.yaw;
  sc.wheelSpin = (sc.wheelSpin + (sc.speed / SC_WHEEL_RADIUS) * dt) % (Math.PI * 2);
  // picked up: the leader is the first car behind it, close enough
  if (!r.scPickedUp && r.scExitDist < 0 && r.scPitDist < 0 && leader && leader.pit.phase === 'none') {
    const gap = forwardDistance(track, leader.phys.s, sc.s);
    const between = world.cars.some(
      (o) => o !== leader && o.status === 'running' && o.pit.phase === 'none' && forwardDistance(track, o.phys.s, sc.s) < gap,
    );
    if (gap < SC_QUEUE_FORMED && !between) r.scPickedUp = true;
  }
}

/**
 * Once the safety car has the race leader, the leader must stay behind it: one that gets ahead is warned and penalised if
 * it has not dropped back within GIVE_BACK_SEC.
 */
function stepSafetyCarPass(world: WorldState, track: BuiltTrack, dt: number): void {
  const c = world.session.control;
  const r = world.race;
  const sc = c.safetyCar;
  const active = (c.mode === 'sc' || c.mode === 'scEnding' || world.session.phase === 'formation') && sc.onTrack && r.scPickedUp && r.scExitDist < 0 && r.scPitDist < 0;
  const leader = active ? raceLeader(world) : null;
  for (const car of world.cars) {
    const cr = car.race;
    const d = car === leader && car.pit.phase === 'none' ? forwardDistance(track, sc.s, car.phys.s) : Infinity;
    if (!(d > SC_PASSED_MARGIN && d < track.length / 2)) {
      cr.scAheadTime = 0;
      continue;
    }
    if (cr.scAheadTime === 0) emit(world, { type: 'controlWarning', carId: car.id, reason: '不得超越安全車：請退回安全車後方' });
    const before = cr.scAheadTime;
    cr.scAheadTime += dt;
    if (before < GIVE_BACK_SEC && cr.scAheadTime >= GIVE_BACK_SEC) applyTimePenalty(world, car, ILLEGAL_PASS_PENALTY, '超越安全車');
  }
}

function goGreen(world: WorldState): void {
  const s = world.session;
  const leader = raceLeader(world);
  const delay = drsDelay(world.config);
  s.control.drsLockUntilLap = s.leaderLap + delay;
  for (const car of world.cars) {
    car.flags.delta = null;
    // The leader just crossed the restart line. Followers still have to reach it before their first green lap.
    car.race.drsAfterLap = car.timing.lapsCompleted + delay + (car === leader ? 0 : 1);
  }
  setMode(world, 'green', '');
  radioAll(world, '綠旗、綠旗！');
}

function stepModes(world: WorldState, track: BuiltTrack, dt: number): void {
  const s = world.session;
  const c = s.control;
  const r = world.race;
  const now = world.time;
  const blocking = r.incidents.some((i) => !i.resolved && (i.response === 'vsc' || i.response === 'sc' || i.response === 'red'));
  // the safety car keeps driving (down the pit lane) after the restart until it leaves the scene
  stepSafetyCar(world, track, dt);
  switch (c.mode) {
    case 'vsc':
      stepVscDeltas(world, track, dt);
      if (!blocking && now - c.since >= RULEBOOK.vsc.duration.value.minSec) {
        r.vscEndingSeconds = randRange(world.rng, ...RULEBOOK.vsc.duration.value.endingSec);
        setMode(world, 'vscEnding', c.reason);
        radioAll(world, '虛擬安全車即將結束，準備加速。');
      }
      break;
    case 'vscEnding':
      stepVscDeltas(world, track, dt);
      if (now - c.since >= r.vscEndingSeconds) {
        for (const car of world.cars) car.flags.delta = null;
        setMode(world, 'green', '');
        radioAll(world, '綠旗、綠旗！');
      }
      break;
    case 'sc': {
      const leader = raceLeader(world);
      if (!leader) break;
      const sc = c.safetyCar;
      const formed = r.scPickedUp && sc.onTrack && forwardDistance(track, leader.phys.s, sc.s) < SC_QUEUE_FORMED;
      // long races: the leader runs a number of laps behind the safety car; short races: a minimum time instead
      const { leaderLaps, longRace, shortSec } = RULEBOOK.safetyCar.laps.value;
      const longEnough =
        s.totalLaps >= longRace ? leader.timing.lapsCompleted >= r.scDeployLaps + leaderLaps : now - c.since >= shortSec;
      // a leader that does not close up (or has passed the safety car) holds the restart up for a lap at most
      const due = !blocking && longEnough;
      if (!due || formed) r.scDueSince = null;
      else if (r.scDueSince === null) r.scDueSince = now;
      const ready = due && (formed || (r.scDueSince !== null && now - r.scDueSince >= track.referenceLapTime * SC_FORM_GRACE_LAPS));
      // "in this lap" with most of the lap still to go, otherwise from the next one
      const notice = sc.onTrack && r.scExitDist < 0 && forwardDistance(track, sc.s, track.pit.entry) >= track.length * SC_IN_NOTICE;
      if ((ready && notice) || s.leaderLap >= s.totalLaps) {
        if (r.scHeld) {
          // never got out: the restart is at the line as if it had just come in
          r.scHeld = false;
          r.scGoneLaps = leader.timing.lapsCompleted;
        }
        c.safetyCar.lightsOn = false;
        const finish = s.leaderLap >= s.totalLaps;
        setMode(world, 'scEnding', finish ? '最後一圈，維持順位至方格旗，不得超車。' : c.reason);
        radioAll(world, finish ? '安全車本圈進站，保持順位通過終點，不得超車。' : '安全車本圈進站，準備重新起跑。');
      }
      break;
    }
    case 'scEnding': {
      if (s.phase === 'chequered') break;
      const leader = raceLeader(world);
      const inPits = !c.safetyCar.onTrack || r.scPitDist >= 0;
      if (inPits && r.scGoneLaps >= 0 && (!leader || leader.timing.lapsCompleted > r.scGoneLaps)) goGreen(world);
      break;
    }
    case 'red':
      stepRedFlag(world, track, dt);
      break;
    default:
      break;
  }
}

/**
 * A car that caused the stoppage or broke its suspension is out: it stays where it comes to rest until the clock starts,
 * and does not get back on the road in front of the others. Any other wreck is judged first (RED_WITHDRAW_SEC).
 */
function withdrawWrecks(world: WorldState): void {
  const judged = world.time - world.session.control.since >= RED_WITHDRAW_SEC;
  for (const car of world.cars) {
    if (car.status === 'retired' || car.status === 'finished' || car.pit.phase !== 'none' || (!judged && car.phys.speed >= STOP_SPEED)) continue;
    const wrecked =
      !isHuman(car) &&
      world.race.incidents.some((i) => i.carId === car.id && (i.kind === 'crash' || i.kind === 'failure') && (judged || i.response === 'red'));
    if (isBroken(car.phys)) retireAsHazard(world, car, BROKEN_REASON);
    else if (wrecked) retireAsHazard(world, car, '撞車退賽');
  }
}

/** Red flag, stage by stage (RedFlagState). */
function stepRedFlag(world: WorldState, track: BuiltTrack, dt: number): void {
  const red = world.session.control.red;
  const r = world.race;
  const now = world.time;
  if (!red || red.stage === 'lap') return;
  withdrawWrecks(world);
  if (red.stage === 'over') {
    if (now >= red.until) endUnderRed(world);
    return;
  }
  if (red.stage === 'work') {
    if (now >= red.until) leavePits(world, track);
    return;
  }
  const racing = world.cars.filter(isRacing);
  for (const car of racing) {
    const cr = car.race;
    if (cr.laneQueue || inPits(car)) continue;
    // everybody comes in; an idle driver's car is driven back
    if (car.pit.phase === 'none') car.pit.requested = true;
    cr.formationIdle = car.phys.speed < 1 ? cr.formationIdle + dt : 0;
    if (isHuman(car) && cr.formationIdle > FORMATION_IDLE_SEC) cr.formationAuto = true;
  }
  const players = racing.filter(isHuman);
  if (players.length === 0 || players.some((car) => onItsWay(world, car))) r.redPlayersIn = null;
  else r.redPlayersIn ??= now;
  const waited = r.redPlayersIn !== null && now - r.redPlayersIn >= RULEBOOK.redFlag.return.value.waitSec;
  if (!waited && now < red.until && racing.some((car) => onItsWay(world, car))) return;
  formQueue(world, track);
  const { seconds, rate } = RULEBOOK.redFlag.clock.value;
  red.stage = 'work';
  red.until = now + seconds / rate;
  const sc = world.session.control.safetyCar;
  const head = raceLeader(world);
  if (head) {
    const at = head.phys.s + QUEUE_SC_GAP;
    placeSafetyCar(world, track, at, pitLaneOffsetAt(track, at) ?? track.pit.laneOffset);
    sc.onTrack = true;
    sc.lightsOn = true;
    sc.speed = 0;
  }
  radioAll(world, '十分鐘計時開始，車隊修車、換胎，選好下一套輪胎。');
}

/** The clock has run out: the circuit is clear, the cars are ready and follow the safety car round to the restart. */
function leavePits(world: WorldState, track: BuiltTrack): void {
  const s = world.session;
  const r = world.race;
  const c = s.control;
  r.incidents = [];
  for (let i = 0; i < 3; i++) {
    if ((c.sectorFlags[i] ?? 0) > 0) emit(world, { type: 'sectorFlag', sector: i, flag: 'clear' });
    c.sectorFlags[i] = 0;
  }
  refit(world, track);
  const rolling = world.weather.wetness >= RULEBOOK.redFlag.restart.value.wetness;
  c.red = { stage: 'lap', until: 0, rolling };
  r.scExitDist = forwardDistance(track, c.safetyCar.s, track.pit.exit);
  r.scPitDist = -1;
  r.scPickedUp = true;
  s.phase = 'formation';
  setMode(world, 'formation', rolling ? '跟隨安全車，到起跑線滾動起跑' : '跟隨安全車繞行一圈，回到發車格');
  radioAll(world, rolling ? '跟隨安全車繞行一圈，路面濕滑，到起跑線直接滾動起跑。' : '跟隨安全車繞行一圈，回到發車格重新起跑。');
}

/**
 * Blue flags for the lapped cars. Marshal posts passed with the lapping car right behind are ignored flags
 * (RULEBOOK.flags.blue): a number of them costs a penalty. The count starts again when the car is by.
 */
function stepBlueFlags(world: WorldState, track: BuiltTrack, dt: number): void {
  const half = track.length * 0.5;
  const { posts, seconds } = RULEBOOK.flags.blue.value;
  const { gapSec } = RULEBOOK.flags.post.value;
  for (const x of world.cars) {
    const r = x.race;
    if (x.status !== 'running' || x.pit.phase !== 'none') {
      r.blueFor = -1;
      x.flags.bluePosts = 0;
      continue;
    }
    let lapper: CarEntry | null = null;
    let gap = 0;
    for (const y of world.cars) {
      if (y === x || y.status !== 'running' || y.pit.phase !== 'none') continue;
      if (y.timing.progress - x.timing.progress < half) continue;
      const d = forwardDistance(track, y.phys.s, x.phys.s);
      if (d > 2 && (d < BLUE_RANGE || d < y.phys.speed * gapSec)) {
        lapper = y;
        gap = d;
        break;
      }
    }
    if (lapper) {
      r.blueTimer = 0;
      if (r.blueFor !== lapper.id) {
        r.blueFor = lapper.id;
        x.flags.bluePosts = 0;
        emit(world, { type: 'blueFlag', carId: x.id, forCarId: lapper.id });
      } else if (r.atPost && gap < lapper.phys.speed * gapSec && !overtakingBanned(world, track, x)) {
        const ignored = (x.flags.bluePosts ?? 0) + 1;
        x.flags.bluePosts = ignored % posts;
        if (ignored >= posts) applyTimePenalty(world, x, seconds, '未理會藍旗');
        else emit(world, { type: 'controlWarning', carId: x.id, reason: `藍旗 ${ignored} / ${posts}：請讓後方領先車通過` });
      }
    } else if (r.blueFor >= 0) {
      r.blueTimer += dt;
      if (r.blueTimer > BLUE_CLEAR_SEC) {
        r.blueFor = -1;
        x.flags.bluePosts = 0;
      }
    }
  }
}

// ───────────────────────────── formation lap ─────────────────────────────

/** Metres driven less than the next car ahead that still has a place on the grid. */
function formationGap(byGrid: readonly CarEntry[], i: number): number {
  let k = i - 1;
  while (k >= 0 && byGrid[k].race.pitStart) k--;
  return k < 0 || byGrid[k].race.parked ? 0 : byGrid[k].race.formationDist - byGrid[i].race.formationDist;
}

/** Too far behind the field: the car gives up its grid slot and starts from the pit lane (RULEBOOK.start.formation). */
function dropToPitLane(world: WorldState, byGrid: readonly CarEntry[], i: number): void {
  const car = byGrid[i];
  const r = car.race;
  r.pitStart = true;
  r.placeLost = true;
  r.formationAuto = isHuman(car);
  car.pit.requested = true;
  car.flags.giveBack = null;
  emit(world, { type: 'controlWarning', carId: car.id, reason: '暖胎圈落後太多：改從維修道起跑' });
  radioPitStart(world, car, 'sent');
  // whoever it held up behind it keeps the slot
  for (const o of byGrid.slice(i + 1)) o.race.heldUp = true;
}

/** The race is on: the cars at the pit exit are let out behind the field. */
function openPitExit(world: WorldState, track: BuiltTrack): void {
  const waiting = world.cars.filter((c) => c.race.pitStart);
  if (waiting.length === 0) return;
  const exit = signedDeltaS(track, 0, track.pit.exit) + FIELD_PAST;
  const coming = world.cars.some((c) => isRacing(c) && !c.race.pitStart && c.pit.phase === 'none' && c.timing.progress - c.timing.lapsCompleted * track.length < exit);
  if (coming && world.time - waiting[0].timing.lapStart < PIT_EXIT_OPENS_SEC) return;
  for (const car of waiting) {
    const r = car.race;
    r.pitStart = false;
    // (stopped already: it stays in the queue)
    if (world.session.control.mode !== 'red') r.laneQueue = false;
    // (its box is behind it: on down the lane as after a stop)
    r.pitStopTotal = 1;
    radioPitStart(world, car, 'go');
  }
}

function stepFormation(world: WorldState, track: BuiltTrack, dt: number): void {
  const s = world.session;
  const r = world.race;
  const rolling = s.control.red?.rolling === true;
  let allParked = true;
  if (s.control.red) {
    stepSafetyCar(world, track, dt);
    stepSafetyCarPass(world, track, dt);
  }
  const { gap: tooFar, warn } = RULEBOOK.start.formation.value;
  const byGrid = startOrder(world);
  const leader = byGrid[0];
  const from = leader?.race.ctlS ?? 0;
  if (leader && leader.race.formationDist > track.length * SC_LEAD_SHARE) s.control.safetyCar.lightsOn = false;
  for (let i = 0; i < byGrid.length; i++) {
    const car = byGrid[i];
    const cr = car.race;
    const p = car.phys;
    if (!cr.parked && !cr.parking) cr.formationDist += Math.max(0, signedDeltaS(track, cr.ctlS, p.s));
    cr.ctlS = p.s;
    if (cr.pitStart) {
      // at the pit exit it is as ready as a car on its slot
      if (inPits(car)) rebase(world, track, car, p.s);
      else allParked = false;
      continue;
    }
    if (!rolling && !cr.parking && !cr.parked && wantsToPark(track, car)) startParking(track, car);
    if (!cr.parked) allParked = false;
    if (cr.parking || cr.parked || car.pit.phase !== 'none') continue;
    if (isHuman(car) && !cr.formationAuto) {
      cr.formationIdle = p.speed < 1 ? cr.formationIdle + dt : 0;
      if (cr.formationIdle > FORMATION_IDLE_SEC) cr.formationAuto = true;
    }
    const lost = formationGap(byGrid, i);
    if (lost < warn) cr.heldUp = false;
    if (cr.heldUp) continue;
    cr.warnCooldown = Math.max(0, cr.warnCooldown - dt);
    const toEntry = forwardDistance(track, p.s, track.pit.entry);
    if (lost > tooFar && rolling) cr.formationAuto = isHuman(car);
    else if (lost > tooFar && toEntry > PIT_ENTRY_NOTICE && cr.formationDist + toEntry < track.length) dropToPitLane(world, byGrid, i);
    else if (lost > warn && !rolling && isHuman(car) && !cr.formationAuto && cr.warnCooldown <= 0) {
      cr.warnCooldown = WARN_COOLDOWN;
      emit(world, { type: 'controlWarning', carId: car.id, reason: `落後車陣 ${Math.round(lost)} 公尺：到 ${tooFar} 公尺就從維修道起跑` });
      radioPitStart(world, car, 'warn');
    }
  }
  checkFormationOrder(world, byGrid, dt);
  if (rolling && leader) {
    if (world.time - s.control.since > track.referenceLapTime * FORMATION_TIMEOUT_LAPS) leader.race.formationAuto = true;
    // green at the line
    if (leader.race.formationDist > track.length / 2 && from > track.length / 2 && leader.phys.s < track.length / 2) rollingStart(world, track);
    return;
  }
  if (!allParked && world.time - s.control.since > track.referenceLapTime * FORMATION_TIMEOUT_LAPS) {
    let place = 0;
    for (const car of byGrid) {
      if (car.race.pitStart) placeInQueue(track, car, place++);
      else if (!car.race.parked) parkOnSlot(track, car);
    }
    allParked = true;
  }
  if (!allParked) return;
  for (const car of world.cars) {
    car.race.formationAuto = false;
    car.race.parking = false;
    car.flags.giveBack = null;
  }
  s.phase = 'pre';
  r.formationDone = true;
  r.lightsStart = world.time + 2;
  if (s.control.red) r.lightsHold = randRange(world.rng, 0.5, 2.5);
  setMode(world, 'green', '');
}

// ───────────────────────────── per-car flags ─────────────────────────────

function updateCarFlags(world: WorldState, track: BuiltTrack): void {
  const s = world.session;
  const c = s.control;
  const now = world.time;
  const formation = s.phase === 'formation';
  for (const car of world.cars) {
    const f = car.flags;
    f.queuing = car.status !== 'retired' && (formation || c.mode === 'sc' || c.mode === 'scEnding');
    f.mandatoryStop = (car.status === 'running' || car.status === 'pitting') && (mandatoryStopOpen(world, car) || setLapsDue(world, car));
    if (c.mode !== 'vsc' && c.mode !== 'vscEnding') f.delta = null;
    let shown: CarFlag = 'none';
    if (car.status === 'retired' || car.status === 'finished' || formation) shown = 'none';
    else if (c.mode === 'red') shown = 'red';
    else if (c.mode === 'sc' || c.mode === 'scEnding') shown = 'sc';
    else if (c.mode === 'vsc' || c.mode === 'vscEnding') shown = 'vsc';
    else if (car.race.blueFor >= 0) shown = 'blue';
    else {
      const sec = sectorOf(track, car.phys.s);
      const flag = c.sectorFlags[sec] ?? 0;
      if (flag === 2) shown = 'doubleYellow';
      else if (flag === 1) shown = 'yellow';
      else if (now - world.race.greenAt < GREEN_SHOW_SEC || now - (world.race.sectorClearedAt[sec] ?? -1e9) < GREEN_SHOW_SEC) shown = 'green';
    }
    f.shown = shown;
  }
}

/** Marshal posts, evenly spaced from the line: does a car pass one in this step? */
function stepPosts(world: WorldState, track: BuiltTrack): void {
  const spacing = track.length / Math.max(1, Math.round(track.length / RULEBOOK.flags.post.value.spacing));
  for (const car of world.cars) {
    const post = Math.floor(car.phys.s / spacing);
    car.race.atPost = post !== car.race.post;
    car.race.post = post;
  }
}

// ───────────────────────────── public ─────────────────────────────

/** Advance race control by one step (after classification, before DRS). No-op outside races. */
export function stepRaceControl(world: WorldState, track: BuiltTrack, dt: number): void {
  if (world.config.kind !== 'race') return;
  const s = world.session;
  if (s.phase === 'formation') {
    stepFormation(world, track, dt);
  } else if (s.phase === 'running' || s.phase === 'chequered') {
    const r = world.race;
    stepPosts(world, track);
    updateStopTimes(world, dt);
    if (settingOf(world) !== 'off' && s.phase === 'running' && s.control.mode !== 'red') {
      scheduleRandomIncident(world, track);
      detectStoppedCars(world, track);
      detectHeavyImpacts(world, track);
      detectBrokenCars(world, track);
    }
    detectBrokenMarkers(world, track);
    for (const inc of r.incidents.slice()) progressIncident(world, track, inc);
    r.incidents = r.incidents.filter((i) => !i.resolved);
    updateSectorFlags(world, track);
    openPitExit(world, track);
    stepModes(world, track, dt);
    stepSafetyCarPass(world, track, dt);
    if (s.control.mode === 'green') stepBlueFlags(world, track, dt);
    stepGiveBack(world, dt);
  }
  stepStewards(world);
  for (const car of world.cars) car.race.impactPeak = 0;
  updateCarFlags(world, track);
}

/**
 * Debug / test hook: create an incident with the given response right now (picks a mid-field AI car; debris for
 * 'yellow'). Ignores rules.safetyCar / redFlags. False when not a running race or a neutralisation is active.
 */
export function forceIncident(world: WorldState, track: BuiltTrack, kind: IncidentResponse): boolean {
  const s = world.session;
  if (world.config.kind !== 'race' || s.phase !== 'running' || s.control.mode !== 'green') return false;
  if (kind === 'yellow') {
    const human = world.cars.find((c) => isHuman(c) && c.status === 'running');
    const sPos = wrapS(track, (human ? human.phys.s : 0) + 400);
    const inc = createIncident(world, track, 'debris', null, sPos, sampleAt(track, track.racingLine, sPos) * 0.5, 'yellow');
    decideResponse(world, track, inc);
    return true;
  }
  return triggerIncident(world, track, kind);
}

/** Retired cars still visible on track (render). */
export const isHazard = (car: CarEntry): boolean => car.status === 'retired' && car.race.hazard;
