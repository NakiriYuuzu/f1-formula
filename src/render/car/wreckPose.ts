/**
 * How a car off its wheels is drawn (pure, no three.js; both renderers): how far a wheel hangs out, where a wheel torn
 * off its corner is on its tethers, and the shade such a car throws on the road under it. All from CarRenderState
 * alone, so a replay, a guest and a paused frame show the same.
 */
import type { CarRenderState } from '../../core/types';
import { matrixOf, type Matrix3 } from '../../core/attitude';
import { clamp, clamp01, lerp } from '../../core/math';

type Vec = [number, number, number];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: Vec, or: Vec): Vec => {
  const n = Math.hypot(...v);
  return n > 0.1 ? [v[0] / n, v[1] / n, v[2] / n] : or;
};
/** `v` without its part along the unit vector `n`. */
const across = (v: Vec, n: Vec): Vec => {
  const k = dot(v, n);
  return [v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]];
};

/** Travel (m) of a hanging and of a pressed-in wheel. */
const DROOP = 0.05;
const BUMP = 0.07;
/** Length (m) of the wheel tethers, and where they are tied to the car: share of the way out to the wheel, height. */
const TETHER = 0.75;
const TIED = { out: 0.45, up: 0.3 } as const;

const torn = (car: CarRenderState, wheel: number): boolean => (((car.damage.torn ?? 0) >> wheel) & 1) === 1;

/** How far (m) a wheel at (x, z) of the car stands into it: down onto the road as far as its travel lets it. */
export function wheelTravel(car: CarRenderState, x: number, z: number): number {
  return clamp(((car.groundPitch ?? 0) - car.pitch) * z - car.roll * x - (car.lift ?? 0), -DROOP, BUMP);
}

/** A wheel in the car's frame: its middle, and its axle (to the left), up and forward directions. */
export interface HangingWheel {
  at: Vec;
  axle: Vec;
  up: Vec;
  ahead: Vec;
}

/**
 * A torn wheel (null: it is still on). It hangs straight down from the car as long as there is room under it; the
 * closer the car is to the road, the further it lies out beside it, down to flat on its side.
 */
export function hangingWheel(car: CarRenderState, wheel: number, x: number, z: number, radius: number, half: number): HangingWheel | null {
  if (!torn(car, wheel)) return null;
  const m = matrixOf(car);
  const up: Vec = [m[3], m[4], m[5]];
  const tie: Vec = [x * TIED.out, TIED.up, z];
  const side = Math.sign(x);
  const height = (car.lift ?? 0) + dot(up, tie);
  const down = clamp01((TETHER + radius - height) / TETHER);
  const drop = clamp(height - lerp(radius, half, down), -0.3, TETHER);
  const out = unit(across([side, 0, -0.5], up), unit(across([0, 0, -1], up), [0, 0, -1]));
  const reach = Math.sqrt(TETHER ** 2 - drop ** 2);
  const lean = down * 1.5, cos = Math.cos(lean), sin = Math.sin(lean);
  const axle: Vec = [side * (out[0] * cos + up[0] * sin), side * (out[1] * cos + up[1] * sin), side * (out[2] * cos + up[2] * sin)];
  const ahead = unit(across([0, 0, 1], axle), unit(across(up, axle), up));
  return {
    at: [tie[0] + out[0] * reach - up[0] * drop, tie[1] + out[1] * reach - up[1] * drop, tie[2] + out[2] * reach - up[2] * drop],
    axle, ahead,
    up: [ahead[1] * axle[2] - ahead[2] * axle[1], ahead[2] * axle[0] - ahead[0] * axle[2], ahead[0] * axle[1] - ahead[1] * axle[0]],
  };
}

/** The shade on the road under a car off its wheels: its middle from the car's, the way it points, its size as a share
 * of the standing car's, how dark it is (1: the car lies on the road) and how dark its tyres' part (0: not on them). */
export interface Shade {
  x: number;
  z: number;
  yaw: number;
  length: number;
  width: number;
  strength: number;
  tyres: number;
}

export function shadeOf(car: CarRenderState): Shade {
  const m: Matrix3 = matrixOf(car);
  // the way it lies along the road: its nose, or, standing on it, its roof
  const nose = Math.hypot(m[2], m[8]) > 0.3 ? [m[2], m[8]] : [m[1], m[7]];
  const n = Math.hypot(nose[0], nose[1]) || 1;
  const ax = nose[0] / n, az = nose[1] / n;
  const along = (i: number): number => Math.abs(m[i] * ax + m[6 + i] * az);
  const beside = (i: number): number => Math.abs(m[i] * az - m[6 + i] * ax);
  // its lowest point: roof, side or an end
  const clear = Math.max(0, (car.lift ?? 0) - 0.95 * Math.max(0, -m[4]) - 0.95 * Math.abs(m[3]) - 2.4 * Math.abs(m[5]));
  const length = Math.min(1, along(2) + 0.3 * along(1)), width = Math.min(1, beside(0) + 0.45 * beside(1));
  // (standing on an end it keeps less of the sky off the road)
  const strength = (0.35 + 0.65 * length * width) / (1 + (1.6 * clear) ** 2);
  return { x: 0.45 * m[1], z: 0.45 * m[7], yaw: Math.atan2(ax, az), length, width, strength, tyres: strength * clamp01(10 * m[4] - 9) };
}
