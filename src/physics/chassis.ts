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

const KIN_BLEND_LO = 1.5;
const KIN_BLEND_HI = 3;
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
  /** other resistive forces (N): regen coasting drag, a broken corner */
  extraResist: number;
  dragArea: number;
  clFront: number;
  clRear: number;
  /** friction coefficient of the tyres right now, at LOAD_REF (tyreForce.ts) */
  mu: number;
  abs: boolean;
  tc: TractionControl;
  /** filtered longitudinal acceleration (m/s², + forward) for load transfer */
  accelLong: number;
}

/** Results of the latest sub-step (forces in the wheel frame, slip values). */
export interface ChassisOut {
  fyFront: number;
  fyRear: number;
  alphaFront: number;
  alphaRear: number;
  slipRatio: number;
  spin: number;
  lockFront: number;
  lockRear: number;
  /** frictional slip power (W) */
  slipPower: number;
  /** kinematic blend weight 0..1 */
  kinematic: number;
}

export function createChassisOut(): ChassisOut {
  return {
    fyFront: 0,
    fyRear: 0,
    alphaFront: 0,
    alphaRear: 0,
    slipRatio: 0,
    spin: 0,
    lockFront: 0,
    lockRear: 0,
    slipPower: 0,
    kinematic: 1,
  };
}

/** Advance the body state by `h` seconds. Writes results into `out`. */
export function chassisSubstep(body: BodyState, spec: CarSpec, p: ChassisParams, h: number, out: ChassisOut): void {
  const { u, v, w } = body;
  const m = p.mass;
  const a = spec.cgToFront;
  const b = spec.cgToRear;
  const L = spec.wheelbase;
  const absU = Math.abs(u);

  // ── normal loads ──
  const q = 0.5 * AIR_DENSITY * u * u;
  const transfer = clamp((m * p.accelLong * spec.cgHeight) / L, -0.35 * m * G, 0.35 * m * G);
  const fzF = Math.max((0.15 * m * G * b) / L, (m * G * b) / L + q * p.clFront - transfer);
  const fzR = Math.max((0.15 * m * G * a) / L, (m * G * a) / L + q * p.clRear + transfer);
  const contacts = p.contacts;
  const loads = suspensionLoads(contacts, spec, p, fzF, fzR, h);

  // ── tyre forces ──
  const delta = p.steer;
  const cosD = Math.cos(delta);
  const sinD = Math.sin(delta);
  const front = axleForces(contacts, spec, p, body, 0, 0, p.brakeForce * spec.brakeBias, h);
  const rear = axleForces(contacts, spec, p, body, 2, p.drive, p.brakeForce * (1 - spec.brakeBias) + p.engineBrake, h);
  const fyF = front.fy;
  const fyR = rear.fy;

  // ── integrate (semi-implicit Euler, resistive forces never reverse the motion) ──
  const rolling = spec.rollingResistance * loads.normal;
  const drag = q * p.dragArea;
  const loose = m * loads.drag * clamp(absU / 20, 0.15, 1);
  const resist = drag + (absU > 0.05 ? rolling + p.extraResist + loose : 0);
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
  out.fyFront = fyF;
  out.fyRear = fyR;
  const vF = v + w * a;
  out.alphaFront = Math.atan2(cosD * vF - sinD * u, Math.max(Math.abs(cosD * u + sinD * vF), 0.5));
  out.alphaRear = Math.atan2(v - w * b, Math.max(absU, 0.5));
  out.kinematic = kin;
  const [, , rl, rr] = contacts.state.wheels;
  out.slipRatio = clamp((rl.slip + rr.slip) / 2, -1, 1);
  out.spin = rear.spin;
  out.lockFront = front.lock;
  out.lockRear = rear.lock;
  out.slipPower = front.slipPower + rear.slipPower;
}
