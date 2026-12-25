/**
 * AI behaviour under race control (reads world.session.control and car.flags): speed caps for the formation lap and for each
 * duty behind the safety car (follow the car / safety car ahead at a fixed gap, catch up when far back), the minimum time and
 * the red flag, caution in yellow sectors, yielding to blue flags and easing off to give a place back.
 */
import type { BuiltTrack, CarEntry, SafetyCarStage, WorldState } from '../core/types';
import { RULEBOOK } from '../data/rulebook';
import { clamp } from '../core/math';
import { forwardDistance, sampleAt } from '../track/track';
import { hasIncident } from '../race/events';
import { lineLeader } from '../race/safetyCar';
import { letsPass, sectorOf } from '../race/legality';
import {
  FORMATION_MAX_SPEED,
  FORMATION_SPEED_FACTOR,
  MINIMUM_TIME_FACTOR,
  minimumTimeSpeed,
  pacedSpeedAhead,
  safetyCarPace,
} from '../race/neutralPace';

export interface NeutralPlan {
  /** speed cap (m/s); Infinity = none */
  cap: number;
  /** multiplier on the racing target speed */
  scale: number;
  /** no attacking / defending moves */
  noOvertake: boolean;
}

/** Queue gap (m) behind the car / safety car ahead: safety car (with room to tuck in while lapped cars go past, and the share
 * of the line's pace at which it opens up), formation lap. */
const SC_QUEUE_GAP = 15;
/** ... closer below 10 m/s, so much (m) at a stand and so many seconds more: a field that is caught nose to tail in a hairpin
 * opens up driving on. With one gap for every speed each stood waiting for the one ahead. */
const STANDING_GAP = 7.5;
const HEADWAY = 0.75;
const UNLAP_GAP = 28;
const OPEN_UP_PACE = 0.6;
const FORMATION_GAP = 20;
/** Beyond this gap (m) the car catches up at near racing pace. */
const CATCH_UP_GAP = 150;
/** Speed (m/s) gained per metre of excess gap while queuing. */
const FOLLOW_GAIN = 0.5;
/** Only cars / the safety car within this distance (m) ahead form the queue target. */
const QUEUE_RANGE = 400;
/** Restart: the leader may accelerate within this distance (m) of the line once the safety car has gone in. */
const RESTART_RUN = 600;
/** Catch-up pace: fraction of the reference profile. */
const CATCH_UP_FACTOR = 0.85;
/** Minimum time: delta the AI aims for and the speed gain per second of delta. */
const DELTA_TARGET = 0.8;
const DELTA_GAIN = 0.35;
/**
 * VSC: a car within this distance (m) ahead caps the delta catch-up (it closes to the gap of a line, no closer). Without it
 * a car that had lifted to give a place back sped up to 1.15 × the VSC pace to recover its delta and drove past the
 * car it had just let by (side by side on another line: no overtaking move to stop) — a second illegal pass.
 */
const VSC_FOLLOW_RANGE = 60;
const YELLOW_SCALE = RULEBOOK.flags.yellow.value.slower;
/** Blue flag: no racing pace while the lapping car is behind (traffic.ts lettingBy lets it past on the straights). */
const BLUE_SCALE = 0.95;
const GIVE_BACK_SCALE = 0.85;
/** ... and this much (m/s) slower than the car it owes the place to, down to a share of its own pace. */
const GIVE_BACK_LIFT = 6;
const GIVE_BACK_FLOOR = 0.5;

/** A car in trouble (pulling over, spinning, stopped off the road or where the flags warn of it) is passed, not queued behind. */
function inTrouble(world: WorldState, track: BuiltTrack, o: CarEntry): boolean {
  if (o.ai.failing || o.ai.crashTimer > 0) return true;
  return o.phys.speed < 5 && (Math.abs(o.phys.lateral) > sampleAt(track, track.halfWidth, o.phys.s) + 0.5 || hasIncident(world, o.id));
}

/**
 * Nearest car physically ahead within `range` (grid / formation cars included, pit-lane cars excluded). A car that has to
 * let us by is not a queue target.
 */
function carAhead(world: WorldState, track: BuiltTrack, car: CarEntry, range: number, formation: boolean): LineTarget | null {
  let best: LineTarget | null = null;
  for (const o of world.cars) {
    if (o === car || o.status === 'retired' || o.status === 'finished' || o.pit.phase !== 'none') continue;
    if (!formation && inTrouble(world, track, o)) continue;
    // (nor is one on its way past the line)
    if (letsPass(car, o) || (o.flags.duty === 'unlap' && car.flags.duty !== 'unlap')) continue;
    const gap = forwardDistance(track, car.phys.s, o.phys.s);
    if (gap > 0.5 && gap < range && (!best || gap < best.gap)) best = { gap, speed: Math.max(0, o.phys.speed) };
  }
  return best;
}

/** The car or safety car it follows in the line, the nearest ahead of it: how far ahead (m) and how fast (m/s). */
export interface LineTarget {
  gap: number;
  speed: number;
}

/** The gap (m) a car of the line keeps to one ahead that does `speed`. */
const lineGap = (speed: number): number => Math.min(SC_QUEUE_GAP, STANDING_GAP + HEADWAY * speed);

/** null: nobody within range. */
export function lineTarget(world: WorldState, track: BuiltTrack, car: CarEntry, formation: boolean): LineTarget | null {
  const sc = world.session.control.safetyCar;
  const target = carAhead(world, track, car, QUEUE_RANGE, formation);
  // the safety car heads the line, but not for a car it lets by
  if (!headsLine(sc.stage) || !(formation ? sc.lightsOn : car.flags.duty === 'queue')) return target;
  const gap = forwardDistance(track, car.phys.s, sc.s);
  return gap < QUEUE_RANGE && (!target || gap < target.gap) ? { gap, speed: sc.speed } : target;
}

const headsLine = (stage: SafetyCarStage | null): boolean => stage === 'out' || stage === 'lapped' || stage === 'inThisLap';

function queuePlan(world: WorldState, track: BuiltTrack, car: CarEntry, formation: boolean, target = lineTarget(world, track, car, formation)): NeutralPlan {
  const c = world.session.control;
  const s = car.phys.s;
  const { duty } = car.flags;
  const pace = formation
    ? pacedSpeedAhead(track, s, FORMATION_SPEED_FACTOR, FORMATION_MAX_SPEED)
    : safetyCarPace(track, s);
  const catchUp = pacedSpeedAhead(track, s, CATCH_UP_FACTOR, 90);
  let cap: number;
  if (target) {
    const follow = (gap: number): number => target.speed + FOLLOW_GAIN * (target.gap - gap);
    const near = formation ? FORMATION_GAP : lineGap(target.speed);
    // (the line opens up by going on slowly, not by standing still at its end)
    const opening = !formation && world.cars.some((o) => o.flags.duty === 'unlap');
    const desired = opening ? Math.max(follow(UNLAP_GAP), Math.min(follow(near), pace * OPEN_UP_PACE)) : follow(near);
    const ceiling = target.gap > CATCH_UP_GAP ? catchUp : Math.max(pace * 1.3, target.speed + 8);
    cap = clamp(desired, 0, ceiling);
    // (a rolling restart: the leader gets its run at the line, as after a safety car)
  } else if (formation) cap = c.red?.rolling && !headsLine(c.safetyCar.stage) && forwardDistance(track, s, 0) < RESTART_RUN ? Infinity : pace;
  else if (duty === 'restart' && lineLeader(world) === car) cap = forwardDistance(track, s, 0) < RESTART_RUN ? Infinity : pace;
  else cap = duty === 'unlap' ? Infinity : catchUp;
  return giveBackPlan(world, car, { cap: Math.min(cap, minimumTimeCap(world, track, car)), scale: 1, noOvertake: true });
}

/** The speed that holds the minimum time; Infinity when none applies. */
function minimumTimeCap(world: WorldState, track: BuiltTrack, car: CarEntry): number {
  const { delta, giveBack } = car.flags;
  if (delta === null) return Infinity;
  // no catching up with the delta while giving a place back (it would undo the lift)
  const gain = giveBack ? 1 : clamp(1 + DELTA_GAIN * (delta - DELTA_TARGET), 0.65, 1.15);
  const { mode } = world.session.control;
  const vsc = mode === 'vsc' || mode === 'vscEnding';
  return (vsc ? pacedSpeedAhead(track, car.phys.s, MINIMUM_TIME_FACTOR, Infinity) : minimumTimeSpeed(track, car.phys.s, true)) * gain;
}

/**
 * Giving a place back while neutralised: the cap (not the racing target, which is far above it) is lowered, so the car
 * it passed (which no longer queues behind it and may attack it, see traffic.ts) can go by. Below the speed of that car
 * as well: ahead of it out of a slow corner it only drew away.
 */
function giveBackPlan(world: WorldState, car: CarEntry, plan: NeutralPlan): NeutralPlan {
  const { giveBack } = car.flags;
  if (!giveBack) return plan;
  const lifted = Math.max(plan.cap * GIVE_BACK_FLOOR, world.cars[giveBack.carId].phys.speed - GIVE_BACK_LIFT);
  return { ...plan, cap: Math.min(plan.cap * GIVE_BACK_SCALE, lifted), scale: GIVE_BACK_SCALE };
}

/** Whether the safety car procedure keeps a car's place in the line. */
const heldInLine = ({ duty }: CarEntry['flags']): boolean => duty !== null && duty !== 'unlap';

/** What the safety-car limiter has a car on the road follow; null: nothing. */
export const limiterTarget = (world: WorldState, track: BuiltTrack, car: CarEntry): LineTarget | null =>
  heldInLine(car.flags) ? lineTarget(world, track, car, false) : null;

/**
 * Safety-car limiter assist for a human car: the speed cap of its place in the line, Infinity when it may go. `target`:
 * what it follows, where the caller knows that better than this world (an online guest, see limiterTarget).
 */
export function safetyCarCap(world: WorldState, track: BuiltTrack, car: CarEntry, target?: LineTarget | null): number {
  if (world.config.kind !== 'race') return Infinity;
  if (world.session.phase === 'formation') return world.session.control.red ? queuePlan(world, track, car, true).cap : Infinity;
  return heldInLine(car.flags) ? queuePlan(world, track, car, false, target).cap : Infinity;
}

export function neutralPlan(world: WorldState, track: BuiltTrack, car: CarEntry): NeutralPlan {
  const plan: NeutralPlan = { cap: Infinity, scale: 1, noOvertake: false };
  if (world.config.kind !== 'race') return plan;
  const s = world.session;
  const mode = s.control.mode;
  if (s.phase === 'formation' || car.flags.duty) return queuePlan(world, track, car, s.phase === 'formation');
  if (mode === 'vsc' || mode === 'vscEnding' || mode === 'red') {
    const ref = mode === 'red' ? pacedSpeedAhead(track, car.phys.s, MINIMUM_TIME_FACTOR, Infinity) : minimumTimeCap(world, track, car);
    const ahead = carAhead(world, track, car, VSC_FOLLOW_RANGE, false);
    const follow = ahead ? Math.max(0, ahead.speed + FOLLOW_GAIN * (ahead.gap - lineGap(ahead.speed))) : Infinity;
    return giveBackPlan(world, car, { cap: Math.min(ref, follow), scale: 1, noOvertake: true });
  }
  if ((s.control.sectorFlags[sectorOf(track, car.phys.s)] ?? 0) > 0) {
    plan.scale = YELLOW_SCALE;
    plan.noOvertake = true;
  }
  if (car.flags.shown === 'blue') {
    plan.scale = Math.min(plan.scale, BLUE_SCALE);
    plan.noOvertake = true;
  }
  if (car.flags.giveBack) {
    plan.scale = Math.min(plan.scale, GIVE_BACK_SCALE);
    plan.noOvertake = true;
  }
  return plan;
}
