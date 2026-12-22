import { clamp, clamp01, G, moveToward } from '../../core/math';
import type { CarPhysicsState, CarSpec } from '../../core/types';
import type { BodyState, ChassisParams } from '../../physics/chassis';
import { downforceAt, speedForRpm } from '../../physics/spec';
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
    const w = state.wheels[i], patch = road.patches[i];
    const x = i % 2 === 0 ? half : -half, z = i < 2 ? a : -b;
    const preload = p.mass * G * (i < 2 ? b : a) / (2 * wheelbase);
    const travel = patch.height - state.heave - z * car.pitch - x * car.roll;
    const rise = clamp((patch.height - w.height) / h, -1, 1);
    const vertical = state.heaveRate + z * state.pitchRate + x * state.rollRate;
    w.height = patch.height;
    w.water = patch.water;
    w.compression = Math.max(-preload / road.spring, travel);
    w.load = travel <= -preload / road.spring ? 0 : Math.max(0, preload + road.spring * travel + 5200 * (rise - vertical));
    normal += w.load;
    pitch += z * w.load;
    roll += x * w.load;
    drag += w.load * SURFACE_DRAG_DECEL[patch.surface];
    // A loaded outside tyre gains less grip than the inside one loses.
    const axle = i < 2 ? front : rear;
    limits[i] = w.load * c.grip[i] * (axle / Math.max(axle / 2, 2 * w.load)) ** 0.1;
  }
  state.heaveRate += h * (normal - front - rear) / p.mass;
  state.pitchRate += h * (pitch - a * front + b * rear) / p.iz;
  state.rollRate += h * (roll - p.mass * car.internal.accelLat * spec.cgHeight) / (0.35 * p.mass);
  state.heave += h * state.heaveRate;
  car.pitch += h * state.pitchRate;
  car.roll += h * state.rollRate;
  return { normal, drag: drag / Math.max(1, normal) };
}

/**
 * Cornering grip per unit of the braking grip. The axle capabilities (physics/spec maxLateralAccel, which the AI, the
 * braking assist and the qualifying simulation plan with) know neither the load sensitivity of a loaded outside tyre
 * nor the drag of the steered front wheels. This gives the four wheels the cornering limit those capabilities state
 * (steady circles at 20-50 m/s: 0.92-0.94 of it without this, 0.97-0.99 with it).
 */
const CORNERING_GRIP = 1.06;

/** Solve tread inertia against tyre stiffness implicitly, with no braking torque past zero wheel speed. */
export function axleForces(c: RaceContacts, spec: CarSpec, p: ChassisParams, body: BodyState, first: 0 | 2,
  mu: number, drive: number, brake: number, pac: number, h: number) {
  const front = first === 0;
  const half = spec.trackWidth / 2;
  const cos = front ? Math.cos(p.steer) : 1, sin = front ? Math.sin(p.steer) : 0;
  const lateral = body.v + body.w * (front ? spec.cgToFront : -spec.cgToRear);
  const step = h * spec.wheelRadius ** 2 / 1.65; // effective wheel inertia, kg m²
  let fx = 0, fy = 0, yaw = 0, slipPower = 0, spin = 0, lock = 0;
  for (let i = first; i < first + 2; i++) {
    const w = c.state.wheels[i];
    const x = i === first ? half : -half;
    const along = (body.u + body.w * x) * cos + lateral * sin;
    const speed = Math.max(3, Math.abs(along));
    const limit = c.limits[i] * mu;
    const traction = limit * p.traction;
    const motor = p.tc === 'off' ? drive / 2 : clamp(drive / 2, -traction, traction);
    const braking = p.abs ? Math.min(brake / 2, 0.98 * limit * spec.brakeGrip) : brake / 2;
    const tread = w.omega * spec.wheelRadius;
    let force = 0;
    if (limit > 0) {
      // better brakes also stiffen the tread under braking: the same share of the limit costs the same slip (and wear)
      const compliance = speed / (14 * limit * (braking > Math.abs(motor) ? spec.brakeGrip : 1));
      const free = (tread - along + step * motor) / (compliance + step);
      const bound = step * braking / (compliance + step);
      const demand = clamp(-along / compliance, free - bound, free + bound);
      const capacity = demand * along < 0 ? limit * spec.brakeGrip : front ? limit : traction;
      const excess = clamp01((Math.abs(demand) / capacity - 1) * 2.5);
      force = clamp(demand, -capacity, capacity) * (1 - 0.12 * excess);
    }
    const rpmCap = Math.max(Math.abs(along), c.redline);
    const freeTread = moveToward(tread + step * (motor - force), 0, step * braking);
    const next = motor === 0 ? freeTread : clamp(freeTread, -rpmCap, rpmCap);
    w.omega = next / spec.wheelRadius;
    w.spin += h * (tread + next) / (2 * spec.wheelRadius);
    w.slip = (next - along) / speed;
    w.spray = w.water / (w.water + 0.001) * clamp01((Math.abs(along) - 1) / 25) * clamp01(w.load / 1800);
    const skid = clamp01((Math.abs(w.slip) - 0.1) / 0.9);
    if (force * along < 0) lock = Math.max(lock, skid);
    else spin = Math.max(spin, skid);
    const used = force * along < 0 ? force / spec.brakeGrip : force;
    const side = -pac * CORNERING_GRIP * Math.sqrt(Math.max(0, limit * limit - used * used)) * (1 - 0.7 * skid);
    fx += force;
    fy += side;
    yaw += x * (force * cos - side * sin);
    slipPower += Math.abs(force * (next - along));
  }
  return { fx, fy, yaw, slipPower, spin, lock };
}
