/**
 * What a car can do: the steady-state cornering and braking limits of the four wheels, solved with the loads and the
 * tyre law the simulation steps with (body.ts, carcass.ts). Everything that plans a speed reads them
 * through one Capability: the AI, the braking assist, the simulated qualifying and the reference laps of the tracks.
 */
import type { CarSpec } from '../core/types';
import { AIR_DENSITY, G } from '../core/math';
import { attitudeShare, settledDownforce } from './aero';
import { DRY, contactShare, filmLift, type Film } from './film';
import { FRONT_ROLL_SHARE, NOMINAL_FUEL_KG, STEER_LOCK_FLOOR, STEER_SPEED_REF, downforceAt, lockStiffness } from './spec';
import { LONG_GRIP, loadGrip, slipForUse } from './carcass';

const finiteOr = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);
const massOf = (spec: CarSpec, fuelKg: number): number => spec.mass + Math.max(0, finiteOr(fuelKg, NOMINAL_FUEL_KG));
const muOf = (spec: CarSpec, gripScale: number): number => spec.baseMu * spec.tyreGripScale * Math.max(0, finiteOr(gripScale, 1));

/** Cornering grip of an axle carrying `load` with `transfer` moved from its inside to its outside wheel, each with `lift` of its load on the water. */
function axleGrip(load: number, transfer: number, lift: number): number {
  const t = Math.min(load / 2, transfer);
  const wheel = (l: number): number => loadGrip(l) * contactShare(l, lift);
  return wheel(load / 2 - t) + wheel(load / 2 + t);
}

/**
 * Steady-state max lateral acceleration (m/s²) at `speed`: the axle that saturates first, with the load the corner
 * moves to its outside wheels, the front tyres' force turned by the steering angle, the rear tyres also driving the car
 * against its drag and the differential holding the outside wheel back. `gripScale` = tyreGrip × surface × difficulty factors
 * (1 = fresh softs, dry, in their window); `film` = the water under the tyres, whose aquaplaning comes on top of it.
 */
export function maxLateralAccel(spec: CarSpec, speed: number, gripScale = 1, fuelKg = NOMINAL_FUEL_KG, film: Film = DRY): number {
  const m = massOf(spec, fuelKg);
  const { wheelbase: L, cgToFront: a, cgToRear: b } = spec;
  const v2 = finiteOr(speed, 0) ** 2;
  const df = settledDownforce(spec, speed);
  const mu = muOf(spec, gripScale);
  const resist = 0.5 * AIR_DENSITY * spec.dragArea * v2 + spec.rollingResistance * (m * G + df.front + df.rear);
  const lift = filmLift(film, speed);
  let lat = mu * G;
  for (let i = 0; i < 6; i++) {
    const slide = v2 > 0 ? Math.min(0, (b * lat) / v2 - REAR_LIMIT_SLIP) : 0;
    const front = (m * G * b) / L + df.front * attitudeShare('front', slide, 0);
    const rear = (m * G * a) / L + df.rear * attitudeShare('rear', slide, 0);
    const roll = (m * lat * spec.cgHeight) / spec.trackWidth;
    const fyF = mu * axleGrip(front, FRONT_ROLL_SHARE * roll, lift);
    const grip = axleGrip(rear, (1 - FRONT_ROLL_SHARE) * roll, lift);
    // steering angle: the path's own (at most half a radian at a crawl) plus the slip the front needs beyond the rear's
    const steer = Math.min(0.5, (L * lat) / Math.max(1, v2)) + 0.04;
    const drive = resist + fyF * Math.sin(steer);
    const used = Math.min(0.9, drive / Math.max(1, mu * LONG_GRIP * grip));
    const gap = (lat / Math.max(1, speed)) * spec.trackWidth;
    const lock = lockStiffness(spec, gap, drive) * gap * spec.trackWidth;
    // (the outside wheels, pressed harder, roll harder: that holds the car back from turning, too)
    const held = lock + spec.rollingResistance * m * lat * spec.cgHeight;
    const aFront = (fyF * Math.cos(steer) * L - held) / (m * b);
    const aRear = (mu * spec.rearGrip * grip * Math.sqrt(1 - used * used) * L + held) / (m * a);
    lat += 0.7 * (Math.min(aFront, aRear) - lat);
  }
  return Number.isFinite(lat) ? Math.max(0, lat) : 0;
}

/** Slip angle (rad) of the rear tyres when the car corners at its limit: it slides by this, less the turn-in of the path itself. */
const REAR_LIMIT_SLIP = 0.052;

/** Braking force the tyres (or the brakes) give at `speed`, straight on with ABS: brake bias, load transfer, force cap. */
function brakeForceLimit(spec: CarSpec, speed: number, mu: number, m: number, capped: boolean, film: Film): number {
  const { wheelbase: L } = spec;
  const grip = mu * LONG_GRIP * spec.brakeGrip;
  const drag = 0.5 * AIR_DENSITY * spec.dragArea * speed * speed;
  const lift = filmLift(film, speed);
  let force = 0.9 * grip * (m * G + downforceAt(spec, speed));
  if (capped) force = Math.min(force, spec.maxBrakeForce);
  // the braking presses the nose, and with it the floor, down
  const df = settledDownforce(spec, speed, ((force + drag) * spec.cgHeight) / L);
  for (let i = 0; i < 5; i++) {
    const transfer = ((force + drag) * spec.cgHeight) / L;
    const front = grip * axleGrip(Math.max(0, (m * G * spec.cgToRear) / L + df.front + transfer), 0, lift);
    const rear = grip * axleGrip(Math.max(0, (m * G * spec.cgToFront) / L + df.rear - transfer), 0, lift);
    force = capped
      ? Math.min(spec.maxBrakeForce * spec.brakeBias, front) + Math.min(spec.maxBrakeForce * (1 - spec.brakeBias), rear)
      : front + rear;
  }
  return force;
}

/** Drive force the rear tyres put down at `speed`, straight on, with the load the acceleration moves to them. */
function traction(spec: CarSpec, speed: number, mu: number, m: number, film: Film): number {
  const rear = (m * G * spec.cgToFront) / spec.wheelbase + settledDownforce(spec, speed).rear;
  let force = 0;
  for (let i = 0; i < 4; i++) force = LONG_GRIP * mu * axleGrip(rear + (force * spec.cgHeight) / spec.wheelbase, 0, filmLift(film, speed));
  return force;
}

/** Max straight-line braking deceleration (m/s², positive) at `speed`, aero drag included. `gripScale` as in maxLateralAccel. */
export function maxBrakeDecel(spec: CarSpec, speed: number, gripScale = 1, fuelKg = NOMINAL_FUEL_KG, film: Film = DRY): number {
  const m = massOf(spec, fuelKg);
  const v = Math.abs(finiteOr(speed, 0));
  const decel = (brakeForceLimit(spec, v, muOf(spec, gripScale), m, true, film) + 0.5 * AIR_DENSITY * spec.dragArea * v * v) / m;
  return Number.isFinite(decel) ? Math.max(0, decel) : 0;
}

/**
 * A car's limits as functions of speed that a speed plan can evaluate and invert thousands of times a step. With
 * downforce ∝ v² and a friction coefficient that falls with load, both limits are a + b·v² − c·v⁴ to within 1 % of the
 * solved ones; braking also stops at the brakes' own force and is helped by the drag.
 */
export interface Capability {
  latA: number;
  latB: number;
  latC: number;
  brkA: number;
  brkB: number;
  brkC: number;
  /** deceleration of the brakes at full pedal (m/s²), and of the drag per v² (1/m) */
  brkMax: number;
  drag: number;
  /** traction of the rear tyres, as the curves above */
  drvA: number;
  drvB: number;
  drvC: number;
  /** trail braking 0..1: how far braking under lateral load follows the true friction circle (brakingDecel) */
  trail: number;
  /** steering lock at rest (rad) and wheelbase (m): what a hairpin asks of the car (lockSpeed) */
  maxSteer: number;
  wheelbase: number;
}

/** Speeds (m/s) the curves are fitted at. */
const FIT = [15, 45, 85] as const;

/** a + b·x − c·x² through three points of x = v² (c ≥ 0: a curve that bent the other way is drawn straight). */
function fit(y: readonly [number, number, number]): [number, number, number] {
  const [x0, x1, x2] = FIT.map((v) => v * v) as [number, number, number];
  const d01 = (y[1] - y[0]) / (x1 - x0);
  const d12 = (y[2] - y[1]) / (x2 - x1);
  const c = Math.max(0, (d01 - d12) / (x2 - x0));
  const b = c > 0 ? d01 + c * (x0 + x1) : (y[2] - y[0]) / (x2 - x0);
  return [Math.max(1, y[0] - b * x0 + c * x0 * x0), Math.max(0, b), c];
}

/** What the road and the brakes are like right now: the water under the tyres and the share of their force the discs give (heat.ts brakeBite). */
export interface Condition {
  film?: Film;
  bite?: number;
}

/** Limits of a car at a grip (as in maxLateralAccel) and fuel load, using `latFactor` / `brakeFactor` of them. */
export function carLimits(spec: CarSpec, gripScale: number, fuelKg: number, latFactor = 1, brakeFactor = 1, { film = DRY, bite = 1 }: Condition = {}): Capability {
  const m = massOf(spec, fuelKg);
  const mu = muOf(spec, gripScale);
  const lat = (v: number): number => latFactor * maxLateralAccel(spec, v, gripScale, fuelKg, film);
  const brk = (v: number): number => (brakeFactor * brakeForceLimit(spec, v, mu, m, false, film)) / m;
  const [latA, latB, latC] = fit([lat(FIT[0]), lat(FIT[1]), lat(FIT[2])]);
  const drv = (v: number): number => traction(spec, v, mu, m, film) / m;
  const [brkA, brkB, brkC] = fit([brk(FIT[0]), brk(FIT[1]), brk(FIT[2])]);
  const [drvA, drvB, drvC] = fit([drv(FIT[0]), drv(FIT[1]), drv(FIT[2])]);
  return {
    latA, latB, latC, brkA, brkB, brkC, drvA, drvB, drvC,
    brkMax: (brakeFactor * spec.maxBrakeForce * bite) / m,
    drag: (0.5 * AIR_DENSITY * spec.dragArea) / m,
    trail: 0,
    maxSteer: spec.maxSteer,
    wheelbase: spec.wheelbase,
  };
}

// A road that bends upwards by `bend` (1/m, BuiltTrack.bend; negative over a crest) presses the car down with bend·v² beside its
// weight: as downforce does, so the grip of its weight counts so much more or less per v².

/** Lateral limit (m/s²) at a speed. */
export function lateralLimit(cap: Capability, v: number, bend = 0): number {
  const v2 = v * v;
  return Math.max(1, cap.latA + (cap.latB + (cap.latA * bend) / G - cap.latC * v2) * v2);
}

/** Straight-line braking limit (m/s², drag included) at a speed. */
export function brakingLimit(cap: Capability, v: number, bend = 0): number {
  const v2 = v * v;
  return Math.min(cap.brkMax, Math.max(1, cap.brkA + (cap.brkB + (cap.brkA * bend) / G - cap.brkC * v2) * v2)) + cap.drag * v2;
}

/** Share of the rear tyres' cornering grip in use when the front ones are at their limit. */
const REAR_USE = 0.9;
/** Slip angle (rad) of the front tyres at the limit: with the steering angle it turns part of their force into drag. */
const LIMIT_SLIP = 0.09;

/**
 * Acceleration (m/s²) out of a sample of curvature κ at full throttle, `power` = wheel power per kg of car: the engine
 * or what the rear tyres have left beside the corner, less the drag of the air and of the steered front wheels.
 */
export function drivingAccel(cap: Capability, power: number, v: number, curvature: number, bend = 0): number {
  const v2 = v * v;
  const k = Math.abs(curvature);
  const use = Math.min(1, (v2 * k) / lateralLimit(cap, v, bend));
  const grip = Math.max(1, cap.drvA + (cap.drvB + (cap.drvA * bend) / G - cap.drvC * v2) * v2) * Math.sqrt(1 - REAR_USE * REAR_USE * use * use);
  return Math.min(power / Math.max(v, 1), grip) - cap.drag * v2 - 0.45 * v2 * k * (cap.wheelbase * k + LIMIT_SLIP * use) - 0.11;
}

/** Speed cap (m/s) used for straights: above any physical top speed. */
export const SPEED_CAP = 100;
/** Line radius (m) below which the steering lock can be what limits the corner speed (Monaco's hairpin). */
const LOCK_RADIUS = 20;
/** Wheel angle (rad) the front tyres need beyond the path's own near the limit: their slip less the rear's. */
const LOCK_UNDERSTEER = 0.04;
/** Slowest speed (m/s) taken to gain lock: below it hardly any is left to gain, and the car uses the road's width. */
const LOCK_FLOOR = 11;

/** Highest speed (m/s) at which the speed-scaled steering lock (spec.ts steerSpeedScale) still turns curvature |κ|. */
function lockSpeed(cap: Capability, k: number): number {
  const need = (Math.atan(cap.wheelbase * k) + LOCK_UNDERSTEER) / cap.maxSteer - STEER_LOCK_FLOOR;
  const spare = (1 - STEER_LOCK_FLOOR) / Math.max(1e-3, need) - 1;
  return spare > 0 ? Math.max(LOCK_FLOOR, STEER_SPEED_REF * Math.sqrt(spare)) : LOCK_FLOOR;
}

/** Steady-state corner speed (m/s) for curvature κ under a capability. */
export function cornerSpeed(cap: Capability, curvature: number, bend = 0): number {
  const k = Math.abs(curvature);
  const free = k - cap.latB - (cap.latA * bend) / G;
  const v = Math.min(SPEED_CAP, Math.sqrt((2 * cap.latA) / Math.max(1e-9, free + Math.sqrt(free * free + 4 * cap.latA * cap.latC))));
  return k * LOCK_RADIUS > 1 ? Math.min(v, lockSpeed(cap, k)) : v;
}

/** Share of the rear tyres' traction it takes to hold speed `v` against the drag. */
export function dragUse(cap: Capability, v: number): number {
  const v2 = v * v;
  return Math.min(1, (cap.drag * v2) / (cap.drvA + (cap.drvB - cap.drvC * v2) * v2));
}

/**
 * Wheel angle (rad) the front tyres need beyond the path's own when a corner at `speed` asks `use` (0..1) of the lateral
 * limit and the rear tyres give `drive` (0..1) of their traction: the front slip less the rear's, which driving adds to
 * and which an open DRS (`rearAero` of the rear downforce left) does too. Never less than none: steering out of a bend
 * because the rear slips more would open the arc, which would ask for more.
 */
export function understeer(spec: CarSpec, fuelKg: number, speed: number, use: number, drive: number, rearAero = 1): number {
  const { cgToFront: a, cgToRear: b } = spec;
  const weight = (massOf(spec, fuelKg) * G) / spec.wheelbase;
  const df = settledDownforce(spec, speed);
  const front = loadGrip((weight * b + df.front) / 2);
  const back = loadGrip((weight * a + df.rear * rearAero) / 2) * spec.rearGrip;
  const u = Math.min(0.97, use);
  const rear = (u * a * front) / (b * back);
  const both = Math.sqrt(rear * rear + drive * drive);
  return spec.peakSlipAngle * Math.max(0, slipForUse(u) - (both > 0 ? (slipForUse(both) * rear) / both : 0));
}

/**
 * Braking deceleration (m/s², positive) available at speed v on a sample of curvature κ (friction circle). With
 * r = lateral use, the share of braking kept is 1 − r² (conservative: trail-braking at the lateral limit unloads the
 * rear) blended toward the true circle √(1 − r²) by `cap.trail`; at least 0.1.
 */
export function brakingDecel(cap: Capability, v: number, curvature: number, bend = 0): number {
  const latMax = lateralLimit(cap, v, bend);
  const r = latMax > 0 ? (v * v * Math.abs(curvature)) / latMax : 1;
  const q = r >= 1 ? 0 : 1 - r * r;
  const f = cap.trail > 0 ? q + cap.trail * (Math.sqrt(q) - q) : q;
  return brakingLimit(cap, v, bend) * Math.max(0.1, f);
}

/** Hard cap (m/s) returned by maxCornerSpeed for straights / aero-limited curvature. */
export const MAX_CORNER_SPEED = 120;

/**
 * Highest steady-state speed (m/s) through a curvature |κ| (1/m) using maxLateralAccel (downforce included).
 * Returns MAX_CORNER_SPEED for (near-)straight sections.
 */
export function maxCornerSpeed(spec: CarSpec, curvature: number, gripScale = 1, fuelKg = NOMINAL_FUEL_KG): number {
  const k = Math.abs(finiteOr(curvature, 0));
  if (k < 1e-5) return MAX_CORNER_SPEED;
  let v = MAX_CORNER_SPEED;
  for (let i = 0; i < 40; i++) v = Math.min(MAX_CORNER_SPEED, 0.5 * (v + Math.sqrt(maxLateralAccel(spec, v, gripScale, fuelKg) / k)));
  return Number.isFinite(v) ? v : 0;
}
