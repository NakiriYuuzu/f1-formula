/**
 * How a body stands in the world, for one that no longer stands on its wheels: yaw, pitch and roll as the renderers
 * apply them (turn about the vertical, then nose up, then right side down) as a rotation matrix and back, and the
 * shortest way between two attitudes. Angles alone cannot be blended there: a car rolling over jumps from +π to −π,
 * and one that goes over its nose turns its yaw half around.
 */
import { angleDiff, lerp } from './math';

export interface Attitude {
  yaw: number;
  pitch: number;
  roll: number;
}

/** Row by row: its columns are the body's left, up and forward axes in the world. */
export type Matrix3 = [number, number, number, number, number, number, number, number, number];

export function matrixOf({ yaw, pitch, roll }: Attitude): Matrix3 {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  return [
    cy * cr - sy * sp * sr, -cy * sr - sy * sp * cr, sy * cp,
    cp * sr, cp * cr, sp,
    -sy * cr - cy * sp * sr, sy * sr - cy * sp * cr, cy * cp,
  ];
}

export function attitudeOf(m: Matrix3): Attitude {
  const pitch = Math.asin(Math.max(-1, Math.min(1, m[5])));
  // nose straight up or down: yaw and roll turn about the same axis, all of it is called yaw
  if (Math.abs(m[5]) > 0.99999) return { yaw: Math.atan2(-m[6], m[0]), pitch, roll: 0 };
  return { yaw: Math.atan2(m[2], m[8]), pitch, roll: Math.atan2(m[3], m[4]) };
}

/** `m` turned by the vector `w` (axis times angle) about the world's axes. */
export function turned(m: Matrix3, wx: number, wy: number, wz: number): Matrix3 {
  const angle = Math.hypot(wx, wy, wz);
  if (angle < 1e-12) return m;
  const x = wx / angle, y = wy / angle, z = wz / angle;
  const c = Math.cos(angle), s = Math.sin(angle), k = 1 - c;
  const r = [c + k * x * x, k * x * y - s * z, k * x * z + s * y, k * x * y + s * z, c + k * y * y, k * y * z - s * x, k * x * z - s * y, k * y * z + s * x, c + k * z * z];
  const out: Matrix3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out[3 * i + j] = r[3 * i] * m[j] + r[3 * i + 1] * m[3 + j] + r[3 * i + 2] * m[6 + j];
  return out;
}

/** The body's up axis against the vertical: 1 on its wheels, 0 on its side, −1 on its roof. */
export const uprightness = (a: { pitch: number; roll: number }): number => Math.cos(a.pitch) * Math.cos(a.roll);

/** The angle (rad) of the shortest turn between two attitudes. */
export function turnBetween(a: Attitude, b: Attitude): number {
  const p = matrixOf(a), q = matrixOf(b);
  let trace = 0;
  for (let i = 0; i < 9; i++) trace += p[i] * q[i];
  return Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
}

/** Tilt (cosine) past which a car is blended as a tumbling body instead of angle by angle. */
const TUMBLING = 0.97;

/** The attitude a share `t` of the way from `a` to `b`, by the shortest turn. */
export function blendAttitude(a: Attitude, b: Attitude, t: number): Attitude {
  if (uprightness(a) > TUMBLING && uprightness(b) > TUMBLING) {
    return { yaw: a.yaw + angleDiff(a.yaw, b.yaw) * t, pitch: lerp(a.pitch, b.pitch, t), roll: lerp(a.roll, b.roll, t) };
  }
  const from = matrixOf(a), to = matrixOf(b);
  // the turn from a to b: to · fromᵀ, as axis and angle
  const d = (i: number, j: number): number => to[3 * i] * from[3 * j] + to[3 * i + 1] * from[3 * j + 1] + to[3 * i + 2] * from[3 * j + 2];
  const x = d(2, 1) - d(1, 2), y = d(0, 2) - d(2, 0), z = d(1, 0) - d(0, 1);
  const sin = Math.hypot(x, y, z) / 2, cos = (d(0, 0) + d(1, 1) + d(2, 2) - 1) / 2;
  // half a turn has no shortest way: the nearer end
  if (sin < 1e-6) return cos > 0 || t >= 0.5 ? { ...b } : { ...a };
  const share = (t * Math.atan2(sin, cos)) / (2 * sin);
  return attitudeOf(turned(from, x * share, y * share, z * share));
}
