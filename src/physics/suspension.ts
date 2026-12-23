/**
 * The car's up and down against the plane of the road under it, which itself bends (WheelRoad.bend). Each wheel is a mass
 * of its own between spring and road: the road pushes it, never pulls it, so over a drop it falls at 9.81 m/s² and is
 * thrown down by its spring as far as that lets it. The body heaves, pitches and rolls under the springs, the downforce,
 * the skids of its plank and the forces at the road, which act its centre of mass's height below that centre.
 */
import type { CarPhysicsState, CarSpec } from '../core/types';
import { G, clamp } from '../core/math';
import type { Four, Wheel } from '../supernova/contract';
import { PLANK_DEPTH } from './aero';
import { PITCH_INERTIA, ROLL_INERTIA } from './collision';
import { ANTI_ROLL, SKIDS, downforceAt } from './spec';
import type { Suspension, WheelRoad } from './types';

/**
 * A wheel with its tyre, hub and brake (kg): the wheels of 2022 made a set 11 kg heavier, "roughly a 10% increase in the unsprung
 * mass" (G. Anderson, The Race), so four of them come to some 110 to 120.
 */
export const UNSPRUNG = 28;
/**
 * What the tread gives under its load (N/m), in series with the springs. A real tyre is some four times as soft, but springRate and
 * ANTI_ROLL are rates at the road, tyre included: on a soft one no spring could reach them, and no damper would hold the body.
 */
const TREAD = 1_200_000;
/** Its damping (N·s/m): it calms the wheel between the bumps, and keeps the bounce of a car that runs too low within bounds. */
const TREAD_DAMPING = 2500;
/**
 * Grip follows the load a real tyre, softer than that (N/m), would pass on: this share of a bump at once, the rest as the damper
 * lets the wheel follow the road, in SOAK seconds. (On the stiff tread alone the bumps shook the nose twenty times in a bend.)
 */
const REAL_TREAD = 300_000;
const AT_ONCE = REAL_TREAD / TREAD;
/** Damper at each wheel (N·s/m): a car that runs too low bounces with it at 7 to 10 Hz, by less than a tenth of its load. */
const DAMPER = 8000;
const SOAK = DAMPER / REAL_TREAD;
/** The plank under the floor where a skid meets the road (N/m, N·s/m): the rules let it give 2 mm under the car's weight (3.15.8). */
const PLANK = { stiffness: 1.2e6, damping: 8e3 } as const;
/** Friction of the plank and its skids on the road. */
export const PLANK_FRICTION = 0.3;

/** Speed (m/s), load (N) and slip of a wheel, the bend (m) of its tyre, and the travel (m) of one in the air, are kept in such steps, the rest of the motion on the springs in single precision: online they go as they are, so that a guest's prediction starts from the very state the host has. */
export const GRAIN = { rate: 2e-4, load: 1, slip: 2e-4, bend: 2e-6, compression: 1e-5 } as const;
/** Most slip told of a wheel (one spinning on the spot has no end of it). */
const MOST_SLIP = 6;
const grained = (value: number, step: number): number => Math.round(value / step) * step;

/** Spring that gives, in series with the tread, the rate `at` the road. */
const inSeries = (at: number): number => (at * TREAD) / (TREAD - at);

/** Load (N) each wheel stands with at rest. */
const restLoad = (spec: CarSpec, weight: number, i: number): number => (weight * (i < 2 ? spec.cgToRear : spec.cgToFront)) / (2 * spec.wheelbase);

/** Grid, flying start or an old snapshot: initialise at the current rolling speed and aero load. */
export function initialSuspension(car: CarPhysicsState, spec: CarSpec, road: WheelRoad, speed: number): Suspension {
  const aero = downforceAt(spec, speed);
  const weight = (spec.mass + car.fuelKg) * G;
  const wheel = (i: number): Wheel => {
    const down = aero * (i < 2 ? spec.aeroBalance : 1 - spec.aeroBalance) / 2;
    return { omega: speed / spec.wheelRadius, spin: car.wheelSpin, load: restLoad(spec, weight, i) + down, height: 0,
      compression: down / spec.springRate, slip: 0, water: road.patches[i].water, spray: 0 };
  };
  return {
    heave: -aero / (4 * spec.springRate), heaveRate: 0, pitchRate: 0, rollRate: 0,
    wheels: [wheel(0), wheel(1), wheel(2), wheel(3)],
  };
}

/** How far (m) the body has risen at a wheel, against the plane of the road and its height at rest. */
export const cornerHeight = (car: Pick<CarPhysicsState, 'pitch' | 'roll'>, state: Pick<Suspension, 'heave'>, spec: Pick<CarSpec, 'cgToFront' | 'cgToRear' | 'trackWidth'>, i: number): number =>
  state.heave + (i < 2 ? spec.cgToFront : -spec.cgToRear) * car.pitch + (i % 2 === 0 ? 0.5 : -0.5) * spec.trackWidth * car.roll;

/** A car on its springs through one step: read from its state, moved on by `press` and `ride`, written back by `settle`. */
export function startRide(car: CarPhysicsState, spec: CarSpec, road: WheelRoad, speed: number, dt: number) {
  const state = car.internal.suspension ??= initialSuspension(car, spec, road, speed);
  const { wheels } = state;
  const mass = spec.mass + car.fuelKg;
  const weight = wheels.map((_, i) => restLoad(spec, mass * G, i)) as Four<number>;
  const bar = (axle: number): number => inSeries(spec.springRate * (1 + 2 * axle));
  return {
    car, state, road, mass, weight,
    spring: inSeries(spec.springRate), bars: [bar(ANTI_ROLL.front), bar(ANTI_ROLL.rear)],
    /** height of each hub over its place at rest (m): a tyre in the air is round, one on the ground gives under its load */
    hub: wheels.map((w, i) => (w.load > 0 ? w.height + (weight[i] - w.load) / TREAD : w.compression + cornerHeight(car, state, spec, i) + weight[i] / TREAD)) as Four<number>,
    rate: wheels.map((w) => w.rate ?? 0) as Four<number>,
    /** the road under each wheel, on its way from the last step's height to this one's, and how fast (m/s) */
    ground: wheels.map((w) => w.height) as Four<number>,
    rise: wheels.map((w, i) => (road.patches[i].height - w.height) / dt) as Four<number>,
    load: [0, 0, 0, 0] as Four<number>,
    /** load (N) the grip of each tyre follows */
    felt: [0, 0, 0, 0] as Four<number>,
    /** height (m) of the skids over the road at rest (the ride height is that of the empty car: fuel presses it down) */
    clear: spec.rideHeight - PLANK_DEPTH - (car.fuelKg * G) / (4 * spec.springRate),
    /** force (N) on each skid now, impulse (N·s) on it over the step */
    plank: [0, 0] as [number, number], skid: [0, 0] as [number, number],
  };
}

export type Ride = ReturnType<typeof startRide>;

/** The road moves on by `h` seconds under the wheels: what it presses on each of them, beside the downforce of the axles (N), and on the skids. */
export function press(r: Ride, front: number, rear: number, h: number): void {
  const { car, state, road } = r;
  for (let i = 0; i < 4; i++) {
    r.ground[i] += r.rise[i] * h;
    const still = r.weight[i] + TREAD * (r.ground[i] - r.hub[i]);
    const load = r.load[i] = still > 0 ? Math.max(0, still + TREAD_DAMPING * (r.rise[i] - r.rate[i])) : 0;
    // (weight and downforce are there without delay)
    const steady = r.weight[i] + (i < 2 ? front : rear) / 2, beside = load - steady, wheel = state.wheels[i];
    const taken = wheel.taken = ((wheel.taken ?? beside) * SOAK + beside * h) / (SOAK + h);
    r.felt[i] = Math.max(0, steady + taken + AT_ONCE * (beside - taken));
  }
  for (let i = 0; i < 2; i++) {
    const deep = (road.skids?.[i] ?? 0) - (r.clear + state.heave + SKIDS[i] * car.pitch);
    r.plank[i] = deep > 0 ? Math.max(0, PLANK.stiffness * deep - PLANK.damping * (state.heaveRate + SKIDS[i] * state.pitchRate)) : 0;
    r.skid[i] += r.plank[i] * h;
  }
}

/** Body and wheels move for `h` seconds under those loads, the downforce of the axles and the forces at the road, forward and to the right (N). */
export function ride(r: Ride, spec: CarSpec, front: number, rear: number, forward: number, right: number, h: number): void {
  const { car, state, road, mass, hub, rate, spring } = r;
  const half = spec.trackWidth / 2;
  const { cgToFront: a, cgToRear: b, wheelbase, cgHeight } = spec;
  const bendFront = road.bend?.[0] ?? 0, bendRear = road.bend?.[1] ?? 0;
  // (beside what they carry at rest)
  let push = r.plank[0] + r.plank[1] - front - rear;
  let pitch = SKIDS[0] * r.plank[0] + SKIDS[1] * r.plank[1] - a * front + b * rear + cgHeight * forward;
  let roll = -cgHeight * right;
  for (let l = 0; l < 4; l += 2) {
    const i = l + 1, z = l === 0 ? a : -b, bend = l === 0 ? bendFront : bendRear;
    // the anti-roll bar resists the difference between the two wheels: front and rear share the roll by their bars
    const bar = r.bars[l === 0 ? 0 : 1];
    const own = (spring + bar) / 2, other = (spring - bar) / 2;
    const middle = state.heave + z * car.pitch, rising = state.heaveRate + z * state.pitchRate;
    const inL = hub[l] - middle - half * car.roll, inR = hub[i] - middle + half * car.roll;
    const upL = rising + half * state.rollRate, upR = rising - half * state.rollRate;
    const pushL = own * inL + other * inR, pushR = own * inR + other * inL;
    const slow = 1 + (h * DAMPER) / UNSPRUNG;
    rate[l] = (rate[l] + h * ((r.load[l] - r.weight[l] - pushL + DAMPER * upL) / UNSPRUNG - bend)) / slow;
    rate[i] = (rate[i] + h * ((r.load[i] - r.weight[i] - pushR + DAMPER * upR) / UNSPRUNG - bend)) / slow;
    const forceL = pushL + DAMPER * (rate[l] - upL), forceR = pushR + DAMPER * (rate[i] - upR);
    push += forceL + forceR;
    pitch += z * (forceL + forceR);
    roll += half * (forceL - forceR);
    hub[l] += h * rate[l];
    hub[i] += h * rate[i];
  }
  state.heaveRate += h * (push / (mass - 4 * UNSPRUNG) - (b * bendFront + a * bendRear) / wheelbase);
  state.pitchRate += h * (pitch / (PITCH_INERTIA * mass) - (bendFront - bendRear) / wheelbase);
  state.rollRate += (h * roll) / (ROLL_INERTIA * mass);
  state.heave += h * state.heaveRate;
  car.pitch += h * state.pitchRate;
  car.roll += h * state.rollRate;
}

/** The ride's end written into the car's state after `dt` seconds. */
export function settle(r: Ride, spec: CarSpec, dt: number): void {
  const { car, state, road, hub, weight } = r;
  state.heave = Math.fround(state.heave);
  state.heaveRate = Math.fround(state.heaveRate);
  state.pitchRate = Math.fround(state.pitchRate);
  state.rollRate = Math.fround(state.rollRate);
  for (let i = 0; i < 4; i++) {
    const w = state.wheels[i];
    w.omega = Math.fround(w.omega);
    w.load = grained(Math.max(0, weight[i] + TREAD * (r.ground[i] - hub[i])), GRAIN.load);
    w.taken = grained(w.taken ?? 0, GRAIN.load);
    // (a car that is only shown has none)
    if (w.bendX !== undefined) w.bendX = grained(w.bendX, GRAIN.bend);
    if (w.bendY !== undefined) w.bendY = grained(w.bendY, GRAIN.bend);
    w.rate = grained(r.rate[i], GRAIN.rate);
    w.height = Math.fround(r.ground[i]);
    w.water = road.patches[i].water;
    const corner = cornerHeight(car, state, spec, i);
    // (in the air there is nothing to slip on)
    w.slip = w.load > 0 ? grained(clamp(w.slip, -MOST_SLIP, MOST_SLIP), GRAIN.slip) : 0;
    w.compression = w.load > 0 ? w.height - corner : grained(hub[i] - weight[i] / TREAD - corner, GRAIN.compression);
  }
  state.skid = [r.skid[0] / dt, r.skid[1] / dt];
}
