/**
 * Quasi-steady laps on a path, from the limits of a car (physics/limits.ts): corner limit, forward power / traction
 * pass, backward braking pass (friction circle), iterated around the closed loop until converged. The reference lap of
 * a track is the fastest car's on its racing line; the simulated qualifying drives the same laps with each car.
 */
import { angleDiff } from '../core/math';
import { DEFAULT_SETUP } from '../core/defaults';
import { type Capability, brakingDecel, carLimits, cornerSpeed, drivingAccel } from '../physics/limits';
import { createCarSpec } from '../physics/spec';
import { circuitTrim } from '../physics/trim';
import { smoothClosed } from './signal';

const MIN_SPEED = 5;

/** A car on a quasi-steady lap: its limits and the wheel power per kg (W/kg) it averages at full throttle. */
export interface LapCar {
  cap: Capability;
  power: number;
}

/** Fuel (kg) of a flying lap. */
export const FLYING_LAP_FUEL = 10;

const referenceCars = new Map<string, LapCar>();

/** The car of a circuit's reference lap: the best ratings there are, the circuit's wings, fresh softs, light fuel, no DRS. */
export function referenceCar(circuitId: string): LapCar {
  let car = referenceCars.get(circuitId);
  if (!car) {
    const spec = createCarSpec({ rating: { aero: 1, power: 1, chassis: 1, reliability: 1 } }, DEFAULT_SETUP, {}, circuitTrim(circuitId));
    const cap = carLimits(spec, 1, FLYING_LAP_FUEL);
    cap.trail = 1;
    car = { cap, power: ((spec.icePower + 0.85 * spec.ersPower) * spec.drivetrainEfficiency * 0.96) / (spec.mass + FLYING_LAP_FUEL) };
    referenceCars.set(circuitId, car);
  }
  return car;
}

export interface LinePath {
  /** world XZ of the racing line */
  qx: Float64Array;
  qz: Float64Array;
  /** length of segment i → i+1 (m) */
  ds: Float64Array;
  /** signed curvature (+ right) of the racing line at each sample */
  curvature: Float64Array;
}

/** Geometry of the path p + offset·right (closed). */
export function linePath(
  px: Float64Array,
  pz: Float64Array,
  rx: Float64Array,
  rz: Float64Array,
  offset: Float64Array,
): LinePath {
  const n = px.length;
  const qx = new Float64Array(n);
  const qz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    qx[i] = px[i] + offset[i] * rx[i];
    qz[i] = pz[i] + offset[i] * rz[i];
  }
  const ds = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    ds[i] = Math.max(1e-6, Math.hypot(qx[j] - qx[i], qz[j] - qz[i]));
  }
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = (i - 1 + n) % n;
    const b = (i + 1) % n;
    const yawIn = Math.atan2(qx[i] - qx[a], qz[i] - qz[a]);
    const yawOut = Math.atan2(qx[b] - qx[i], qz[b] - qz[i]);
    // + = right: turning right decreases yaw
    raw[i] = -angleDiff(yawIn, yawOut) / (0.5 * (ds[a] + ds[i]));
  }
  return { qx, qz, ds, curvature: smoothClosed(raw, 2, 2) };
}

/**
 * Speed profile (m/s) for the closed path described by per-sample curvature and segment lengths; `dragCut` (1/m) =
 * drag per v² saved at a sample (DRS open), `bend` (1/m) = how the road bends upwards there (BuiltTrack.bend).
 */
export function computeSpeedProfile(car: LapCar, curvature: Float64Array, ds: Float64Array, bend: ArrayLike<number>, dragCut?: ArrayLike<number>): Float64Array {
  const n = curvature.length;
  const limit = new Float64Array(n);
  let start = 0;
  for (let i = 0; i < n; i++) {
    limit[i] = Math.max(MIN_SPEED, cornerSpeed(car.cap, curvature[i], bend[i]));
    if (limit[i] < limit[start]) start = i;
  }
  const v = Float64Array.from(limit);
  for (let iter = 0; iter < 12; iter++) {
    let change = 0;
    // forward: acceleration limited by power, drag and remaining grip
    for (let k = 0; k < n; k++) {
      const i = (start + k) % n;
      const j = (i + 1) % n;
      const accel = drivingAccel(car.cap, car.power, v[i], curvature[i], bend[i]) + (dragCut ? dragCut[i] * v[i] * v[i] : 0);
      const reach = Math.sqrt(Math.max(MIN_SPEED * MIN_SPEED, v[i] * v[i] + 2 * accel * ds[i]));
      if (reach < v[j]) {
        change = Math.max(change, v[j] - reach);
        v[j] = reach;
      }
    }
    // backward: braking limited by grip (incl. aero) and drag
    for (let k = 0; k < n; k++) {
      const j = (start - k + n) % n;
      const i = (j - 1 + n) % n;
      const reach = Math.sqrt(v[j] * v[j] + 2 * brakingDecel(car.cap, v[j], curvature[j], bend[j]) * ds[i]);
      if (reach < v[i]) {
        change = Math.max(change, v[i] - reach);
        v[i] = reach;
      }
    }
    if (change < 1e-6) break;
  }
  return v;
}

/**
 * Speed profile (m/s) along an open path that starts at v0 and is free at its end (the same corner limit, power and
 * braking as computeSpeedProfile; samples i → i+1 are ds[i] apart).
 */
export function pathSpeeds(car: LapCar, curvature: ArrayLike<number>, ds: ArrayLike<number>, v0: number): Float64Array {
  const n = curvature.length;
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) v[i] = Math.max(MIN_SPEED, cornerSpeed(car.cap, curvature[i]));
  v[0] = v0;
  for (let i = 0; i + 1 < n; i++) {
    v[i + 1] = Math.min(v[i + 1], Math.sqrt(v[i] * v[i] + 2 * drivingAccel(car.cap, car.power, v[i], curvature[i]) * ds[i]));
  }
  for (let j = n - 1; j > 1; j--) {
    v[j - 1] = Math.min(v[j - 1], Math.sqrt(v[j] * v[j] + 2 * brakingDecel(car.cap, v[j], curvature[j]) * ds[j - 1]));
  }
  return v;
}

/** Time (s) to drive an open path at the given per-sample speeds (mean speed per segment). */
export function pathTime(speed: ArrayLike<number>, ds: ArrayLike<number>): number {
  let t = 0;
  for (let i = 0; i + 1 < speed.length; i++) t += ds[i] / Math.max(0.1, 0.5 * (speed[i] + speed[i + 1]));
  return t;
}

/** Time (s) to drive the closed path at the given per-sample speeds (mean speed per segment). */
export function lapTime(speed: Float64Array, ds: Float64Array): number {
  const n = speed.length;
  let t = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const vAvg = Math.max(0.1, 0.5 * (speed[i] + speed[j]));
    t += ds[i] / vAvg;
  }
  return t;
}
