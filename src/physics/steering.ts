/**
 * From what a driver asks to the angle of the front wheels.
 *
 * A player's steer is a demand for turning: a share, -1 to 1, of the fastest turn the car can hold at this speed on this
 * road. The front wheels are pointed along the way their axle is moving and then turned off it by the slip angle that
 * gives the side force the demand needs. So a full key is the peak of the front tyres and never past it, a key let go
 * straightens the car without a swing, and a rear that steps out meets opposite lock without anything watching for it.
 * An AI car gives its wheel angle outright instead (ControlInput.wheel); a controller that drives a player's car asks
 * for the demand that comes to its angle (demandFor), which goes over the net like any player's.
 */
import type { CarPhysicsState, CarSpec, ControlInput } from '../core/types';
import { clamp, damp, lerp, moveToward, smoothstep } from '../core/math';
import { axleLimits } from './limits';
import { NOMINAL_FUEL_KG } from './spec';
import { CARCASS, PEAK_SLIP_RATIO, slipForUse, tyreShape } from './carcass';
import { ABS } from './slipControl';

/** Turn of a full demand over what the tyres can hold: a little beyond it, so that all of their grip is used. */
const FULL_TURN = 1.05;
/** The full turn is asked for a little before the end of the key's or the stick's travel. */
const HEADROOM = 1.05;
/** Most of the front tyres' peak that is ever used: past the peak they only scrub. */
const PEAK_USE = 0.98;
/** Front force over the one that balances the rear: what turns the car in against its own damping. */
const LEAD = 1.04;
/** How fast (1/s) the yaw rate closes on the one asked for. */
const RESPONSE = 52;
/**
 * How far ahead (s) the wheels reckon with the turning the tyres are already giving the car. Steered by the yaw rate alone they
 * push on until the turn is there, and the car swings about it at 8 Hz, as fast as a key is tapped. RESPONSE times this is how much
 * of a tap or a bump the tyres hand back to the wheels: with more than all of it they tremble.
 */
const COMING = 0.01;
/** Speeds (m/s) between which a demand changes from a share of the lock to a share of the turn. */
const CRAWL = 3;
const ROLLING = 8;
/** Slowest full turn (rad/s): a car in the air or on ice still has one to ask for. */
const LEAST_TURN = 0.05;
/** Time constant (s) of the steering gear, and the fastest it turns the wheels (rad/s). */
const GEAR = 0.02;
const GEAR_RATE = 3;

/** What a car can do in a corner just now: its fastest turn (rad/s), and the share of the front tyres that balances the rear ones at their peak. */
interface Hold {
  turn: number;
  balance: number;
}

function hold(spec: CarSpec, u: number, grip: number, fuelKg: number): Hold {
  const v = Math.max(1, Math.abs(u));
  const { front, rear } = axleLimits(spec, v, grip, fuelKg);
  const tyres = (FULL_TURN * Math.min(front, rear)) / v;
  // (the lock is the limit of a slow car)
  return { turn: Math.max(LEAST_TURN, Math.min(tyres, (v * Math.tan(spec.maxSteer)) / spec.wheelbase)), balance: rear / Math.max(1, front) };
}

/** The fastest turn (rad/s) a full demand asks for at forward speed u. */
export const turnLimit = (spec: CarSpec, u: number, grip = 1, fuelKg = NOMINAL_FUEL_KG): number => hold(spec, u, grip, fuelKg).turn;

/**
 * What the tyres of an axle give aside per slip angle, both over their peak, the loaded one counting most. A tyre that only rolls
 * follows its curve to the slip angle `next`. A braked one counts as it stands, at the slip angle `now`: its slip as a whole stays,
 * because the ABS lets it slip less along the more it is turned (down to its floor). Taken for one that goes on slipping along, it
 * turns the car twice as much as it was asked to, and the wheels shake at 24 Hz.
 */
function firmness(car: CarPhysicsState, axle: 0 | 2, now: number, next = now): number {
  let force = 0, load = 0;
  for (const i of [axle, axle + 1]) {
    const wheel = car.internal.suspension?.wheels[i];
    // (a newton more, for a car in the air)
    const along = Math.abs(wheel?.slip ?? 0) / PEAK_SLIP_RATIO, on = 1 + (wheel?.load ?? 0);
    force += on * tyreShape(Math.hypot(lerp(next, now, Math.min(1, along / ABS.front.floor)), along));
    load += on;
  }
  return force / load;
}

/** How fast (rad/s²) the bent carcasses of the tyres are turning the car to the right (without a bend to go by: not at all). */
function gathering(car: CarPhysicsState, spec: CarSpec): number {
  const cos = Math.cos(car.steerAngle), sin = Math.sin(car.steerAngle);
  let moment = 0;
  car.internal.suspension?.wheels.forEach(({ bendX = 0, bendY = 0 }, i) => {
    const along = CARCASS.along * bendX, aside = CARCASS.aside * bendY, x = (i % 2 === 0 ? 0.5 : -0.5) * spec.trackWidth;
    moment += i < 2 ? spec.cgToFront * (along * sin + aside * cos) + x * (along * cos - aside * sin) : x * along - spec.cgToRear * aside;
  });
  return (moment * (spec.mass + NOMINAL_FUEL_KG)) / (spec.yawInertia * (spec.mass + car.fuelKg));
}

/** Wheel angle (rad, + right) a demand asks for, from the motion of the car. */
function angleFor(car: CarPhysicsState, spec: CarSpec, demand: number, { turn, balance }: Hold): number {
  const { vLong: u, vLat: v } = car;
  const w = -car.yawRate;
  const lock = demand * spec.maxSteer;
  if (u <= CRAWL) return lock;
  // the front holds the balance of what the rear pushes now, and what is left of it turns the car
  const rear = Math.atan2(v - w * spec.cgToRear, u) / spec.peakSlipAngle;
  const even = -LEAD * balance * clamp(firmness(car, 2, rear) * rear, -1, 1);
  const yawAccel = ((spec.mass + NOMINAL_FUEL_KG) * spec.cgToFront * spec.cgToRear * turn * Math.max(ROLLING, u)) / (spec.wheelbase * spec.yawInertia);
  const short = clamp(demand * HEADROOM, -1, 1) * turn - w - COMING * gathering(car, spec);
  const use = clamp(even + (RESPONSE * short) / yawAccel, -PEAK_USE, PEAK_USE);
  const path = Math.atan2(v + w * spec.cgToFront, u);
  const now = Math.min(1, Math.abs(car.steerAngle - path) / spec.peakSlipAngle);
  const slip = spec.peakSlipAngle * clamp(use / firmness(car, 0, now, slipForUse(Math.abs(use))), -1, 1);
  return lerp(lock, clamp(path + slip, -spec.maxSteer, spec.maxSteer), smoothstep(CRAWL, ROLLING, u));
}

/** Turns the front wheels for one step. `grip`: what tyres, water and road leave of the dry grip. */
export function steer(car: CarPhysicsState, spec: CarSpec, input: Pick<ControlInput, 'steer' | 'wheel'>, grip: number, h: number): void {
  let wanted: number;
  if (input.wheel !== undefined && Number.isFinite(input.wheel)) wanted = clamp(input.wheel, -spec.maxSteer, spec.maxSteer);
  else {
    const demand = clamp(Number.isFinite(input.steer) ? input.steer : 0, -1, 1);
    wanted = angleFor(car, spec, demand, hold(spec, car.vLong, grip, car.fuelKg));
  }
  car.steerAngle = moveToward(car.steerAngle, damp(car.steerAngle, wanted, 1 / GEAR, h), GEAR_RATE * h);
}

/** The demand that turns the wheels to `angle` (rad) with the car moving as it does: how a controller drives a player's car. */
export function demandFor(car: CarPhysicsState, spec: CarSpec, angle: number, grip: number): number {
  const most = hold(spec, car.vLong, grip, car.fuelKg);
  let lo = -1, hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (angleFor(car, spec, mid, most) < angle) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
