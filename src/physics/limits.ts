/**
 * What a car can do: the steady-state cornering and braking limits of the four wheels, solved with the loads and the
 * tyre law the simulation steps with (body.ts, carcass.ts). Everything that plans a speed reads them
 * through one Capability: the AI, the braking assist, the simulated qualifying and the reference laps of the tracks.
 */
import type { CarSpec } from '../core/types';
import { AIR_DENSITY, G } from '../core/math';
import { attitudeShare, settledDownforce } from './aero';
import { DRY, contactShare, filmLift, type Film } from './film';
import { FRONT_ROLL_SHARE, NOMINAL_FUEL_KG, WHEEL_INERTIA, downforceAt, lockStiffness } from './spec';
import { LONG_GRIP, PEAK_SLIP_RATIO, loadGrip, slipForUse, tyreShape } from './carcass';
import { ABS, TRACTION, type SlipHold } from './slipControl';

const finiteOr = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);
const massOf = (spec: CarSpec, fuelKg: number): number => spec.mass + Math.max(0, finiteOr(fuelKg, NOMINAL_FUEL_KG));
const muOf = (spec: CarSpec, gripScale: number): number => spec.baseMu * spec.tyreGripScale * Math.max(0, finiteOr(gripScale, 1));

/** Load (N) the water takes off a front and a rear wheel at `speed` (`film` has the pressure of the front ones). */
function lifts(spec: CarSpec, film: Film, speed: number): [number, number] {
  const front = filmLift(film, speed);
  return [front, (front * spec.tyrePressure[0]) / spec.tyrePressure[1]];
}

/** Grip of one wheel carrying `load` with `lift` of it on the water, per unit of friction. */
const wheelGrip = (load: number, lift: number): number => loadGrip(load) * contactShare(load, lift);
/** … of an axle whose wheels stand evenly. */
const evenGrip = (load: number, lift: number): number => 2 * wheelGrip(Math.max(0, load) / 2, lift);

/**
 * Steady-state max lateral acceleration (m/s²) at `speed`: the axle that saturates first, with the load the corner
 * moves to its outside wheels, the front tyres' force turned by the steering angle, the rear tyres also driving the car
 * against its drag and the differential holding the outside wheel back. `gripScale` = tyreGrip × surface × difficulty factors
 * (1 = fresh softs, dry, in their window); `film` = the water under the tyres, whose aquaplaning comes on top of it.
 */
export function maxLateralAccel(spec: CarSpec, speed: number, gripScale = 1, fuelKg = NOMINAL_FUEL_KG, film: Film = DRY): number {
  const { front, rear } = axleLimits(spec, speed, gripScale, fuelKg, film);
  return Math.min(front, rear);
}

/** The cornering (m/s²) each axle alone could hold there: front < rear is a car that pushes wide at its limit. */
export function axleLimits(spec: CarSpec, speed: number, gripScale = 1, fuelKg = NOMINAL_FUEL_KG, film: Film = DRY): { front: number; rear: number } {
  const m = massOf(spec, fuelKg);
  const { wheelbase: L, cgToFront: a, cgToRear: b, cgHeight, trackWidth } = spec;
  const v = Math.max(1, finiteOr(speed, 0)), v2 = v * v;
  const df = settledDownforce(spec, v);
  const mu = muOf(spec, gripScale);
  const resist = 0.5 * AIR_DENSITY * spec.dragArea * v2 + spec.rollingResistance * (m * G + df.front + df.rear);
  const [liftF, liftR] = lifts(spec, film, v);
  let lat = (0.9 * mu * (m * G + df.front + df.rear)) / m, lock = 0;
  const out = { front: lat, rear: lat };
  for (let i = 0; i < 4; i++) {
    // the nose points out of a slow bend and into a fast one: that turns part of the pull to its middle along the car
    const nose = Math.min(0.3, (b * lat) / v2) - REAR_LIMIT_SLIP;
    const back = m * lat * nose;
    const slide = Math.min(0, nose);
    const front = Math.max(0, (m * (G * b + lat * nose * cgHeight)) / L + df.front * attitudeShare('front', slide, 0));
    const rear = Math.max(0, (m * (G * a - lat * nose * cgHeight)) / L + df.rear * attitudeShare('rear', slide, 0));
    const roll = (m * lat * cgHeight) / trackWidth;
    const shiftF = Math.min(front / 2, FRONT_ROLL_SHARE * roll), shiftR = Math.min(rear / 2, (1 - FRONT_ROLL_SHARE) * roll);
    const outF = mu * wheelGrip(front / 2 + shiftF, liftF), inF = mu * wheelGrip(front / 2 - shiftF, liftF);
    const outR = mu * wheelGrip(rear / 2 + shiftR, liftR), inR = mu * wheelGrip(rear / 2 - shiftR, liftR);
    // steering angle: the path's own (at most half a radian at a crawl) plus the slip the front needs beyond the rear's
    const steer = Math.min(0.5, (L * lat) / v2) + spec.peakSlipAngle - REAR_LIMIT_SLIP;
    const sin = Math.sin(steer), cos = Math.cos(steer);
    const drive = Math.max(0, resist + (outF + inF) * sin - back);
    const used = Math.min(0.9, drive / Math.max(1, LONG_GRIP * (outR + inR)));
    // the inside rear wheel turns slower by the path and slips more under its share of the drive
    const spins = (force: number, grip: number): number => (v * PEAK_SLIP_RATIO * force) / Math.max(1, DRIVE_STIFFNESS * LONG_GRIP * grip);
    const gap = (lat / v) * trackWidth + spins(drive / 2 - lock, outR) - spins(drive / 2 + lock, inR);
    lock += 0.5 * (lockStiffness(spec, gap, drive) * gap - lock);
    // what holds the car back from turning: the differential, the outside front wheel, which is steered and pulls back
    // the harder for its load, and the rolling of the wheels, for theirs
    const held = lock * trackWidth + ((outF - inF) * sin * trackWidth) / 2 + spec.rollingResistance * m * lat * cgHeight;
    out.front = ((outF + inF) * cos * L - held) / (m * b);
    out.rear = (spec.rearGrip * (outR + inR) * Math.sqrt(1 - used * used) * L + held) / (m * a);
    lat += 0.8 * (Math.max(0, Math.min(out.front, out.rear)) - lat);
  }
  return { front: Math.max(0, finiteOr(out.front, 0)), rear: Math.max(0, finiteOr(out.rear, 0)) };
}

/** Slip angle (rad) of the rear tyres when the car corners at its limit: it slides by this, less the turn-in of the path itself. */
const REAR_LIMIT_SLIP = 0.052;
/** Drive of a rear tyre per slip ratio there, over its peak force by its peak slip ratio (tyreShape at the slip it corners with). */
const DRIVE_STIFFNESS = 1.4;

/** What a wheel's turning adds to the mass (kg) the engine or the brakes have to move. */
const wheelMass = (spec: CarSpec): number => WHEEL_INERTIA / (spec.wheelRadius * spec.wheelRadius);

/** Share of its peak force a wheel gives at the slip a control holds it at. */
const heldAt = ({ hold }: SlipHold): number => hold * tyreShape(hold);
const HELD = { front: heldAt(ABS.front), rear: heldAt(ABS.rear), drive: heldAt(TRACTION.full!) } as const;

/** Braking force the tyres (or the brakes) give at `speed`, straight on with ABS: brake bias, load transfer, force cap. */
function brakeForceLimit(spec: CarSpec, speed: number, mu: number, m: number, capped: boolean, film: Film): number {
  const { wheelbase: L } = spec;
  const grip = mu * LONG_GRIP * spec.brakeGrip;
  const drag = 0.5 * AIR_DENSITY * spec.dragArea * speed * speed;
  const [liftF, liftR] = lifts(spec, film, speed);
  let force = 0.9 * grip * (m * G + downforceAt(spec, speed));
  if (capped) force = Math.min(force, spec.maxBrakeForce);
  // the braking presses the nose, and with it the floor, down
  const df = settledDownforce(spec, speed, ((force + drag) * spec.cgHeight) / L);
  for (let i = 0; i < 5; i++) {
    const transfer = ((force + drag) * spec.cgHeight) / L;
    const front = HELD.front * grip * evenGrip((m * G * spec.cgToRear) / L + df.front + transfer, liftF);
    const rear = HELD.rear * grip * evenGrip((m * G * spec.cgToFront) / L + df.rear - transfer, liftR);
    // (the brakes also stop the turning wheels)
    const wheels = (2 * wheelMass(spec) * (force + drag)) / m;
    force = capped
      ? Math.min(spec.maxBrakeForce * spec.brakeBias - wheels, front) + Math.min(spec.maxBrakeForce * (1 - spec.brakeBias) - wheels, rear)
      : front + rear;
  }
  return force;
}

/** Drive force the rear tyres put down at `speed`, straight on with traction control, with the load the acceleration moves to them. */
function traction(spec: CarSpec, speed: number, mu: number, m: number, film: Film): number {
  const rear = (m * G * spec.cgToFront) / spec.wheelbase + settledDownforce(spec, speed).rear;
  const drag = 0.5 * AIR_DENSITY * spec.dragArea * speed * speed;
  const [, lift] = lifts(spec, film, speed);
  let force = 0;
  for (let i = 0; i < 4; i++) force = HELD.drive * LONG_GRIP * mu * evenGrip(rear + (Math.max(0, force - drag) * spec.cgHeight) / spec.wheelbase, lift);
  return force;
}

/** What holds a coasting car back per v² (1/m): the air and the rolling of the wheels under the downforce. */
const resistance = (spec: CarSpec, m: number): number => (0.5 * AIR_DENSITY * (spec.dragArea + spec.rollingResistance * spec.downforceArea)) / m;

/** Max straight-line braking deceleration (m/s², positive) at `speed`, drag included. `gripScale` as in maxLateralAccel. */
export function maxBrakeDecel(spec: CarSpec, speed: number, gripScale = 1, fuelKg = NOMINAL_FUEL_KG, film: Film = DRY): number {
  const m = massOf(spec, fuelKg);
  const v = Math.abs(finiteOr(speed, 0));
  const decel = brakeForceLimit(spec, v, muOf(spec, gripScale), m, true, film) / m + resistance(spec, m) * v * v + spec.rollingResistance * G;
  return Number.isFinite(decel) ? Math.max(0, decel) : 0;
}

/**
 * A car's limits as functions of speed that a speed plan can evaluate and invert thousands of times a step. On a road without
 * standing water, with downforce ∝ v², a friction coefficient that falls with load and front wheels that a slow bend turns
 * far, they are a + b·v² − c·v⁴ − d/v² to within 1 % of the solved ones; what floats on water takes its share of that
 * (Afloat). Braking also stops at the brakes' own force and is helped by the drag.
 */
export interface Capability {
  latA: number;
  latB: number;
  latC: number;
  latD: number;
  brkA: number;
  brkB: number;
  brkC: number;
  /** deceleration of the brakes at full pedal (m/s²), of the drag per v² (1/m) and of the rolling wheels (m/s²) */
  brkMax: number;
  drag: number;
  roll: number;
  /** traction of the rear tyres, as the curves above */
  drvA: number;
  drvB: number;
  drvC: number;
  /** what one turning wheel adds to the mass the engine and the brakes have to move, as a share of it */
  wheel: number;
  /** the water under the tyres (null: they carry all of it away at any speed) */
  water: Afloat | null;
  /** trail braking 0..1: how far braking under lateral load follows the true friction circle (brakingDecel) */
  trail: number;
  wheelbase: number;
}

/** Tyres on more water than they carry away: the share of their grip that is left, 1 / (1 + lift / load), above the speed `from` (m/s). */
interface Afloat {
  film: Film;
  from: number;
  /** load (N) of a wheel at rest and per v², and how many of them count against the lift in each of the limits */
  load: number;
  press: number;
  lat: number;
  brk: number;
  drv: number;
}
type Limit = 'lat' | 'brk' | 'drv';

/** Share of a limit the water leaves at speed `v`. */
function afloat(water: Afloat, of: Limit, v: number): number {
  return v > water.from ? contactShare(water[of] * (water.load + water.press * v * v), filmLift(water.film, v)) : 1;
}

/** Speeds (m/s) the curves are fitted at, the lateral one's (it has a fourth term) and the others', and where the share afloat is. */
const FIT_LAT = [15, 24, 50, 85] as const;
const FIT = [15, 45, 85] as const;
const FIT_WET = 70;
/** Under this speed (squared, m²/s²) the front wheels turn no further. */
const LOCKED = 10 ** 2;

/** a + b·x − c·x² through three points of x = v² (c ≥ 0: a curve that bent the other way is drawn straight). */
function fit(y: readonly number[]): number[] {
  const [x0, x1, x2] = FIT.map((v) => v * v) as [number, number, number];
  const d01 = (y[1] - y[0]) / (x1 - x0);
  const d12 = (y[2] - y[1]) / (x2 - x1);
  const c = Math.max(0, (d01 - d12) / (x2 - x0));
  const b = c > 0 ? d01 + c * (x0 + x1) : (y[2] - y[0]) / (x2 - x0);
  return [Math.max(1, y[0] - b * x0 + c * x0 * x0), Math.max(0, b), c];
}

/** What a, b, c and d of a + b·x − c·x² − d/x take of the values at the four speeds FIT_LAT. */
const FIT_LAT_ROWS = ((): number[][] => {
  const rows = FIT_LAT.map((v, i) => [1, v * v, -(v ** 4), -1 / (v * v), ...FIT_LAT.map((_, j) => (i === j ? 1 : 0))]);
  for (let i = 0; i < 4; i++) {
    const lead = rows[i][i];
    rows[i] = rows[i].map((x) => x / lead);
    for (let k = 0; k < 4; k++) if (k !== i) rows[k] = rows[k].map((x, j) => x - rows[k][i] * rows[i][j]);
  }
  return rows.map((row) => row.slice(4));
})();

/** What the road and the brakes are like right now: the water under the tyres and the share of their force the discs give (heat.ts brakeBite). */
export interface Condition {
  film?: Film;
  bite?: number;
}

/** Coefficients of the curves of a car on a road without standing water, for the grip and the fuel they were solved at. */
interface Curves {
  grip: number;
  fuel: number;
  lat: number[];
  brk: number[];
  drv: number[];
}
/** The last ones of each car: tyres and tank change slowly, and a plan asks at every step. */
const solved = new WeakMap<CarSpec, Curves>();
/** Steps the grip and the fuel (kg) are read in, so that what comes out does not depend on when it was solved. */
const GRIP_STEP = 1 / 2000;
const FUEL_STEP = 0.25;

function curvesOf(spec: CarSpec, gripScale: number, fuelKg: number): Curves {
  const grip = Math.round(Math.max(0, finiteOr(gripScale, 1)) / GRIP_STEP) * GRIP_STEP;
  const fuel = Math.round(Math.max(0, finiteOr(fuelKg, NOMINAL_FUEL_KG)) / FUEL_STEP) * FUEL_STEP;
  const last = solved.get(spec);
  if (last && last.grip === grip && last.fuel === fuel) return last;
  const m = massOf(spec, fuel);
  const mu = muOf(spec, grip);
  const y = FIT_LAT.map((v) => maxLateralAccel(spec, v, grip, fuel));
  const curves: Curves = {
    grip,
    fuel,
    lat: FIT_LAT_ROWS.map((row, i) => Math.max(i === 0 ? 1 : 0, row[0] * y[0] + row[1] * y[1] + row[2] * y[2] + row[3] * y[3])),
    brk: fit(FIT.map((v) => brakeForceLimit(spec, v, mu, m, false, DRY) / m)),
    drv: fit(FIT.map((v) => traction(spec, v, mu, m, DRY) / m)),
  };
  solved.set(spec, curves);
  return curves;
}

/** Limits of a car at a grip (as in maxLateralAccel) and fuel load, using `latFactor` / `brakeFactor` of them. */
export function carLimits(spec: CarSpec, gripScale: number, fuelKg: number, latFactor = 1, brakeFactor = 1, { film = DRY, bite = 1 }: Condition = {}): Capability {
  const m = massOf(spec, fuelKg);
  const { lat, brk, drv } = curvesOf(spec, gripScale, fuelKg);
  const cap: Capability = {
    latA: latFactor * lat[0],
    latB: latFactor * lat[1],
    latC: latFactor * lat[2],
    latD: latFactor * lat[3],
    brkA: brakeFactor * brk[0],
    brkB: brakeFactor * brk[1],
    brkC: brakeFactor * brk[2],
    drvA: drv[0],
    drvB: drv[1],
    drvC: drv[2],
    brkMax: (brakeFactor * spec.maxBrakeForce * bite) / m,
    drag: resistance(spec, m),
    roll: spec.rollingResistance * G,
    wheel: wheelMass(spec) / m,
    water: null,
    trail: 0,
    wheelbase: spec.wheelbase,
  };
  const lift = filmLift(film, FIT_WET);
  if (lift > 0) {
    const mu = muOf(spec, gripScale);
    const x = FIT_WET * FIT_WET;
    const load = (m * G) / 4, press = 0.125 * AIR_DENSITY * spec.downforceArea;
    // (the lift that leaves this much of the limit, over the one there is)
    const counts = (wet: number, dry: number): number => lift / Math.max(1e-3, dry / wet - 1) / (load + press * x);
    cap.water = {
      film,
      from: film.clears / film.depth,
      load,
      press,
      lat: counts(latFactor * maxLateralAccel(spec, FIT_WET, gripScale, fuelKg, film), lateralLimit(cap, FIT_WET)),
      brk: counts(brakeForceLimit(spec, FIT_WET, mu, m, false, film) / m, curve(brk[0], brk[1], brk[2], x)),
      drv: counts(traction(spec, FIT_WET, mu, m, film) / m, curve(drv[0], drv[1], drv[2], x)),
    };
  }
  return cap;
}

// A road that bends upwards by `bend` (1/m, BuiltTrack.bend; negative over a crest) presses the car down with bend·v² beside its
// weight: as downforce does, so the grip of its weight counts so much more or less per v².

const curve = (a: number, b: number, c: number, x: number, bend = 0): number => a + (b + a * bend * PER_G - c * x) * x;
const PER_G = 1 / G;

/** Lateral limit (m/s²) at a speed. */
export function lateralLimit(cap: Capability, v: number, bend = 0): number {
  const x = v * v;
  const held = curve(cap.latA, cap.latB, cap.latC, x, bend) - cap.latD / (x > LOCKED ? x : LOCKED);
  return Math.max(1, cap.water === null ? held : held * afloat(cap.water, 'lat', v));
}

/** Straight-line braking limit (m/s², drag included) at a speed. */
export function brakingLimit(cap: Capability, v: number, bend = 0): number {
  const x = v * v;
  const held = curve(cap.brkA, cap.brkB, cap.brkC, x, bend);
  const against = cap.drag * x + cap.roll;
  return Math.min(Math.max(1, cap.water === null ? held : held * afloat(cap.water, 'brk', v)) + against, (cap.brkMax + against) / (1 + 4 * cap.wheel));
}

/** Traction of the rear tyres (m/s²) at a speed. */
function tractionLimit(cap: Capability, v: number, bend = 0): number {
  const held = curve(cap.drvA, cap.drvB, cap.drvC, v * v, bend);
  return Math.max(1, cap.water === null ? held : held * afloat(cap.water, 'drv', v));
}

/** Share of the rear tyres' cornering grip in use when the front ones are at their limit. */
const REAR_USE = 0.9;
/** Slip angle (rad) of the tyres at the limit, the mean of the axles: it turns part of their force into drag. */
const LIMIT_SLIP = 0.075;

/**
 * Acceleration (m/s²) out of a sample of curvature κ at full throttle, `power` = wheel power per kg of car: the engine
 * or what the rear tyres have left beside the corner, less the drag of the air and of the tyres, over the car and its
 * wheels, which have to turn faster, too.
 */
export function drivingAccel(cap: Capability, power: number, v: number, curvature: number, bend = 0): number {
  const lat = v * v * Math.abs(curvature);
  const use = Math.min(1, lat / lateralLimit(cap, v, bend));
  const grip = tractionLimit(cap, v, bend) * Math.sqrt(1 - REAR_USE * REAR_USE * use * use);
  const against = cap.drag * v * v + cap.roll + LIMIT_SLIP * lat * use;
  return Math.min((power / Math.max(v, 1) - against) / (1 + 4 * cap.wheel), (grip - against) / (1 + 2 * cap.wheel));
}

/** Speed cap (m/s) used for straights: above any physical top speed. */
export const SPEED_CAP = 100;
/** Steady-state corner speed (m/s) for curvature κ under a capability. */
export function cornerSpeed(cap: Capability, curvature: number, bend = 0): number {
  const k = Math.abs(curvature);
  const free = k - cap.latB - (cap.latA * bend) / G;
  const root = (a: number): number => (2 * a) / Math.max(1e-9, free + Math.sqrt(free * free + 4 * a * cap.latC));
  // (the steered wheels' share, small, by the speed found without it)
  let x = root(cap.latA);
  for (let i = 0; i < 2; i++) x = root(Math.max(1, cap.latA - cap.latD / Math.max(LOCKED, x)));
  const dry = Math.min(SPEED_CAP, Math.sqrt(x));
  const { water } = cap;
  if (!water || dry <= water.from) return dry;
  let lo = water.from, hi = dry;
  for (let i = 0; i < 6; i++) {
    const v = (lo + hi) / 2;
    if (v * v * k < lateralLimit(cap, v, bend)) lo = v;
    else hi = v;
  }
  return (lo + hi) / 2;
}

/** The lower of `v` and the corner speed: a plan reaches most of its samples far below it, which takes no root to see. */
export function atMostCorner(cap: Capability, v: number, curvature: number, bend = 0): number {
  const u = Math.min(v, SPEED_CAP);
  return u * u * Math.abs(curvature) < lateralLimit(cap, u, bend) ? u : cornerSpeed(cap, curvature, bend);
}

/** Share of the rear tyres' traction it takes to hold speed `v` against the drag. */
export function dragUse(cap: Capability, v: number): number {
  return Math.min(1, (cap.drag * v * v + cap.roll) / tractionLimit(cap, v));
}

/** What the rear tyres have to push of their share: the front ones hold the differential, which resists the turn, as well. */
const RELIEVED = 0.975;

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
  const rear = (RELIEVED * u * a * front) / (b * back);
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
  const r = (v * v * curvature) / latMax;
  const q = Math.max(0, 1 - r * r);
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
