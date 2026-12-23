/**
 * Chassis force model + integrator for one sub-step: axle loads (static + aero + longitudinal transfer) carried by
 * the four wheels, tyre forces per wheel (combined slip: tyreForce.ts), dynamic integration in the body frame and a
 * smooth kinematic blend below ~3 m/s.
 *
 * Body frame: u = forward speed, v = lateral speed (+ right), w = turn rate (+ = turning RIGHT = -yawRate).
 */
import type { CarSpec, TractionControl } from '../core/types';
import { AIR_DENSITY, G, clamp, lerp, moveToward, smoothstep } from '../core/math';
import { axleForces, suspensionLoads, type RaceContacts } from '../supernova/dynamics/race';
import { attitudeShare, floorGain, floorLag } from './aero';

const KIN_BLEND_LO = 1.5;
const KIN_BLEND_HI = 3;
/** Friction of the plank and its skids on the road. */
export const PLANK_FRICTION = 0.3;
const MAX_TURN_RATE = 6;
const MAX_U = 130;
const MAX_V = 80;

export interface BodyState {
  u: number;
  v: number;
  w: number;
}

/** Per-step constants shared by the sub-steps. */
export interface ChassisParams {
  contacts: RaceContacts;
  mass: number;
  iz: number;
  /** wheel angle (rad, + right) */
  steer: number;
  /** tractive force demand at the rear (N, + forward) */
  drive: number;
  /** total brake force demand (N) incl. assists, and engine braking (N, rear) */
  brakeForce: number;
  engineBrake: number;
  /** braking power (W) the ERS takes at the rear axle */
  harvest: number;
  /** other resistive forces (N): regen coasting drag, a broken corner */
  extraResist: number;
  dragArea: number;
  /** downforce areas (m²) of the axles with the floor at its nominal height */
  clFront: number;
  clRear: number;
  /** friction coefficient the wheels share right now, at LOAD_REF (tyreForce.ts); each wheel's own part is in `contacts` */
  mu: number;
  abs: boolean;
  tc: TractionControl;
  /** filtered longitudinal acceleration (m/s², + forward) for load transfer */
  accelLong: number;
}

/** Results of the latest sub-step. */
export interface ChassisOut {
  alphaFront: number;
  alphaRear: number;
  slipRatio: number;
  spin: number;
  lockFront: number;
  lockRear: number;
  /** kinematic blend weight 0..1 */
  kinematic: number;
}

export function createChassisOut(): ChassisOut {
  return {
    alphaFront: 0,
    alphaRear: 0,
    slipRatio: 0,
    spin: 0,
    lockFront: 0,
    lockRear: 0,
    kinematic: 1,
  };
}

/** What rests on the axles at speed `u` (`v` across), and how springs, wheels and plank carry it over the road for `h` seconds. */
export function rideSubstep(spec: CarSpec, p: Pick<ChassisParams, 'contacts' | 'mass' | 'accelLong' | 'clFront' | 'clRear'>, u: number, v: number, h: number): ReturnType<typeof suspensionLoads> {
  const m = p.mass;
  const a = spec.cgToFront;
  const b = spec.cgToRear;
  const L = spec.wheelbase;
  const q = 0.5 * AIR_DENSITY * u * u;
  const contacts = p.contacts;
  // (the force of the tyres that moves the load holds the car on a slope, too)
  const transfer = clamp((m * (p.accelLong + G * contacts.road.grade) * spec.cgHeight) / L, -0.35 * m * G, 0.35 * m * G);
  const { car, state } = contacts;
  const lag = floorLag(spec, u);
  const slide = v / Math.max(3, Math.abs(u));
  const downforce = (axle: 'front' | 'rear', z: number, area: number): number => {
    const height = spec.rideHeight + state.heave + z * car.pitch - lag * (state.heaveRate + z * state.pitchRate);
    return q * area * floorGain(height) * attitudeShare(axle, slide, car.roll);
  };
  const fzF = Math.max((0.15 * m * G * b) / L, (m * G * b) / L + downforce('front', a, p.clFront) - transfer);
  const fzR = Math.max((0.15 * m * G * a) / L, (m * G * a) / L + downforce('rear', -b, p.clRear) + transfer);
  return suspensionLoads(contacts, spec, p.mass, fzF, fzR, h);
}

/** Advance the body state by `h` seconds. Writes results into `out`. */
export function chassisSubstep(body: BodyState, spec: CarSpec, p: ChassisParams, h: number, out: ChassisOut): void {
  const { u, v, w } = body;
  const m = p.mass;
  const a = spec.cgToFront;
  const b = spec.cgToRear;
  const L = spec.wheelbase;
  const absU = Math.abs(u);
  const q = 0.5 * AIR_DENSITY * u * u;
  const contacts = p.contacts;

  // ── normal loads ──
  const loads = rideSubstep(spec, p, u, v, h);

  // ── tyre forces ──
  const delta = p.steer;
  const cosD = Math.cos(delta);
  const sinD = Math.sin(delta);
  const front = axleForces(contacts, spec, p, body, 0, 0, p.brakeForce * spec.brakeBias, 0, h);
  const rear = axleForces(contacts, spec, p, body, 2, p.drive, p.brakeForce * (1 - spec.brakeBias), p.engineBrake, h);
  const fyF = front.fy;
  const fyR = rear.fy;

  // ── integrate (semi-implicit Euler, resistive forces never reverse the motion) ──
  const rolling = spec.rollingResistance * loads.normal;
  const drag = q * p.dragArea;
  const loose = m * loads.drag * clamp(absU / 20, 0.15, 1);
  const resist = drag + (absU > 0.05 ? rolling + p.extraResist + loose + PLANK_FRICTION * loads.plank : 0);
  const fxFree = rear.fx + front.fx * cosD - fyF * sinD - m * G * contacts.road.grade;
  const steerForce = front.fx * sinD;
  const fyBody = fyF * cosD + fyR + steerForce - m * G * contacts.road.crossGrade;
  const mz = a * fyF * cosD - b * fyR + a * steerForce + front.yaw + rear.yaw;
  let u1 = u + h * (fxFree / m + v * w);
  u1 = moveToward(u1, 0, (h * resist) / m);
  if (p.brakeForce > 0 && !p.drive && u1 * u <= 0) u1 = 0;
  let v1 = v + h * (fyBody / m - u * w);
  let w1 = w + (h * mz) / p.iz;

  // blend on total speed: a car sliding sideways at speed (u ≈ 0) must stay fully dynamic
  const kin = 1 - smoothstep(KIN_BLEND_LO, KIN_BLEND_HI, Math.hypot(u1, v1));
  if (kin > 0) {
    const wK = (u1 * Math.tan(delta)) / L;
    v1 = lerp(v1, wK * b, kin);
    w1 = lerp(w1, wK, kin);
  }
  body.u = clamp(u1, -MAX_U, MAX_U);
  body.v = clamp(v1, -MAX_V, MAX_V);
  body.w = clamp(w1, -MAX_TURN_RATE, MAX_TURN_RATE);

  // ── outputs ──
  const vF = v + w * a;
  out.alphaFront = Math.atan2(cosD * vF - sinD * u, Math.max(Math.abs(cosD * u + sinD * vF), 0.5));
  out.alphaRear = Math.atan2(v - w * b, Math.max(absU, 0.5));
  out.kinematic = kin;
  const [, , rl, rr] = contacts.state.wheels;
  out.slipRatio = clamp((rl.slip + rr.slip) / 2, -1, 1);
  out.spin = rear.spin;
  out.lockFront = front.lock;
  out.lockRear = rear.lock;
}
