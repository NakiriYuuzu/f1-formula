import { clamp, clamp01, G, moveToward } from '../../core/math';
import type { CarPhysicsState, CarSpec } from '../../core/types';
import type { BodyState, ChassisParams } from '../../physics/chassis';
import { ANTI_ROLL, downforceAt, lockStiffness, speedForRpm } from '../../physics/spec';
import { LONG_GRIP, PEAK_SLIP_RATIO, loadGrip, tyreShape } from '../../physics/tyreForce';
import { SURFACE_DRAG_DECEL, SURFACE_GRIP, wetGrip } from '../../physics/tyres';
import type { Suspension, WheelRoad } from '../../physics/types';
import { WATER, type Four, type Wheel } from '../contract';

/** Grid, flying start or an old snapshot: initialise at the current rolling speed and aero load. */
export function initialSuspension(car: CarPhysicsState, spec: CarSpec, road: WheelRoad, speed: number): Suspension {
  const aero = downforceAt(spec, speed);
  const weight = (spec.mass + car.fuelKg) * G;
  const wheel = (i: number): Wheel => {
    const down = aero * (i < 2 ? spec.aeroBalance : 1 - spec.aeroBalance) / 2;
    const load = weight * (i < 2 ? spec.cgToRear : spec.cgToFront) / (2 * spec.wheelbase) + down;
    return { omega: speed / spec.wheelRadius, spin: car.wheelSpin, load, height: 0,
      compression: down / road.spring, slip: 0, water: road.patches[i].water, spray: 0 };
  };
  return {
    heave: -aero / (4 * road.spring), heaveRate: 0, pitchRate: 0, rollRate: 0,
    wheels: [wheel(0), wheel(1), wheel(2), wheel(3)],
  };
}

/** Only the spring and wheel degrees of freedom live here. The shared chassis owns the body velocities and pose. */
export function raceContacts(car: CarPhysicsState, spec: CarSpec, road: WheelRoad, wet: number, speed: number) {
  const state = car.internal.suspension ??= initialSuspension(car, spec, road, speed);
  const base = wetGrip(car.tire.compound, wet);
  const grip = road.patches.map(({ surface, water }) => {
    const surfaceGrip = surface === 'kerb' ? spec.kerbGrip : SURFACE_GRIP[surface];
    // The shared tyre model already includes the session wetness. Apply only the local film difference.
    return surfaceGrip * wetGrip(car.tire.compound, water / WATER.asphalt) / base;
  });
  /** grip of each wheel (N) per unit of friction coefficient, from this sub-step's load */
  const limits: Four<number> = [0, 0, 0, 0];
  return { car, state, road, grip, limits, redline: speedForRpm(spec, car.gear, spec.maxRpm) };
}

export type RaceContacts = ReturnType<typeof raceContacts>;

/** Spring loads about the projected road plane. Axle targets include aero and longitudinal transfer exactly once. */
export function suspensionLoads(c: RaceContacts, spec: CarSpec, p: ChassisParams, front: number, rear: number, h: number) {
  const { car, state, road, limits } = c;
  const half = spec.trackWidth / 2;
  const { cgToFront: a, cgToRear: b, wheelbase } = spec;
  let normal = 0, pitch = 0, roll = 0, drag = 0;
  for (let i = 0; i < 4; i++) {
    const w = state.wheels[i], patch = road.patches[i], other = road.patches[i ^ 1];
    const x = i % 2 === 0 ? half : -half, z = i < 2 ? a : -b;
    const preload = p.mass * G * (i < 2 ? b : a) / (2 * wheelbase);
    const travel = patch.height - state.heave - z * car.pitch - x * car.roll;
    // the anti-roll bar resists the difference to the other wheel of the axle: front and rear share the roll by their bars
    const bar = (i < 2 ? ANTI_ROLL.front : ANTI_ROLL.rear) * (patch.height - other.height - 2 * x * car.roll);
    const rise = clamp((patch.height - w.height) / h, -1, 1);
    const vertical = state.heaveRate + z * state.pitchRate + x * state.rollRate;
    w.height = patch.height;
    w.water = patch.water;
    w.compression = Math.max(-preload / road.spring, travel);
    w.load = travel <= -preload / road.spring ? 0 : Math.max(0, preload + road.spring * (travel + bar) + 5200 * (rise - vertical));
    normal += w.load;
    pitch += z * w.load;
    roll += x * w.load;
    drag += w.load * SURFACE_DRAG_DECEL[patch.surface];
    limits[i] = loadGrip(w.load) * c.grip[i];
  }
  state.heaveRate += h * (normal - front - rear) / p.mass;
  state.pitchRate += h * (pitch - a * front + b * rear) / (1.35 * p.mass);
  state.rollRate += h * (roll - p.mass * car.internal.accelLat * spec.cgHeight) / (0.35 * p.mass);
  state.heave += h * state.heaveRate;
  car.pitch += h * state.pitchRate;
  car.roll += h * state.rollRate;
  return { normal, drag: drag / Math.max(1, normal) };
}

/** Combined slip (1 = the peak) the electronics hold a wheel at: ABS per axle (the rear keeps some of its cornering grip), TC per setting. */
const ABS_HOLD = { front: 0.88, rear: 0.65 };
const TC_HOLD = { medium: 0.95, full: 0.85 };
/** Share of the peak slip always left to them, however much of it the corner takes: hardly any at the rear, which would step out. */
const HOLD_FLOOR = { front: 0.25, rear: 0.05 };

/** Solve tread inertia against tyre stiffness implicitly, with no braking torque past zero wheel speed. */
export function axleForces(c: RaceContacts, spec: CarSpec, p: ChassisParams, body: BodyState, first: 0 | 2, drive: number, brake: number, h: number) {
  const front = first === 0;
  const half = spec.trackWidth / 2;
  const cos = front ? Math.cos(p.steer) : 1, sin = front ? Math.sin(p.steer) : 0;
  const arm = front ? spec.cgToFront : -spec.cgToRear;
  const lateral = body.v + body.w * arm;
  const step = h * spec.wheelRadius ** 2 / 1.65; // effective wheel inertia, kg m²
  // a tyre never pushes back more of the axle's sideways motion than there is (low speed, long steps)
  const stop = 0.45 / ((1 / p.mass + arm * arm / p.iz) * h);
  const floor = front ? HOLD_FLOOR.front : HOLD_FLOOR.rear;
  const hold = brake > 0 && p.abs ? (front ? ABS_HOLD.front : ABS_HOLD.rear) : drive !== 0 && p.tc !== 'off' ? TC_HOLD[p.tc] : 0;
  const [left, right] = [c.state.wheels[first], c.state.wheels[first + 1]];
  let lock = 0;
  if (!front) {
    const gap = (left.omega - right.omega) * spec.wheelRadius;
    const stiff = lockStiffness(spec, gap, drive);
    lock = stiff * gap / (1 + 2 * step * stiff);
  }
  let fx = 0, fy = 0, yaw = 0, slipPower = 0, spinning = 0, locked = 0;
  for (let i = first; i < first + 2; i++) {
    const w = c.state.wheels[i];
    const x = i === first ? half : -half;
    const forward = body.u + body.w * x;
    const along = forward * cos + lateral * sin, across = lateral * cos - forward * sin;
    const speed = Math.max(3, Math.abs(along));
    const grip = c.limits[i] * p.mu;
    const motor = drive / 2 + (i === first ? -lock : lock);
    const braking = brake / 2;
    const gripX = grip * LONG_GRIP * (braking > Math.abs(motor) ? spec.brakeGrip : 1);
    // slips over their peaks: κ/κₚ from the tread, tan α/αₚ from the path
    const peak = PEAK_SLIP_RATIO * speed;
    const side = across / (spec.peakSlipAngle * speed);
    const tread = w.omega * spec.wheelRadius;
    let next = tread, ratio = 0, shape = 0;
    for (let k = 0; k < 3; k++) {
      ratio = (next - along) / peak;
      const stiff = gripX * tyreShape(Math.sqrt(ratio * ratio + side * side)) / peak;
      next = moveToward((tread + step * (motor + stiff * along)) / (1 + step * stiff), 0, step * braking / (1 + step * stiff));
    }
    if (hold > 0) {
      const room = peak * Math.sqrt(Math.max(floor * floor, hold * hold - side * side));
      next = clamp(next, along - room, along + room);
    }
    if (motor !== 0) {
      const cap = Math.max(Math.abs(along), c.redline);
      next = clamp(next, -cap, cap);
    }
    ratio = (next - along) / peak;
    shape = tyreShape(Math.sqrt(ratio * ratio + side * side));
    const force = gripX * shape * ratio;
    const push = clamp(grip * (front ? 1 : spec.rearGrip) * shape * side, -Math.abs(across) * stop, Math.abs(across) * stop);
    w.omega = next / spec.wheelRadius;
    w.spin += h * (tread + next) / (2 * spec.wheelRadius);
    w.slip = (next - along) / speed;
    w.spray = w.water / (w.water + 0.001) * clamp01((Math.abs(along) - 1) / 25) * clamp01(w.load / 1800);
    const skid = clamp01((Math.abs(w.slip) - 0.12) / 0.88);
    if (force * along < 0) locked = Math.max(locked, skid);
    else spinning = Math.max(spinning, skid);
    fx += force;
    fy -= push;
    yaw += x * (force * cos + push * sin);
    slipPower += Math.abs(force * (next - along)) + Math.abs(push * across);
  }
  return { fx, fy, yaw, slipPower, spin: spinning, lock: locked };
}
