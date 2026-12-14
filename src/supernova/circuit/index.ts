import { WATER, type Surface } from '../contract';
import { HALF_LAP, HALF_WIDTH, RADIUS, STRAIGHT, kerbHeight } from './profile';

export { HALF_WIDTH };
export const LENGTH = 2 * HALF_LAP;

export function pointAt(s: number, lateral = 0): { x: number; z: number; yaw: number } {
  s %= LENGTH;
  if (s < 0) s += LENGTH;
  const returning = s >= HALF_LAP;
  const phase = returning ? s - HALF_LAP : s;
  if (phase <= STRAIGHT) {
    return returning
      ? { x: 2 * RADIUS + lateral, z: STRAIGHT - phase, yaw: Math.PI }
      : { x: 0 - lateral, z: phase, yaw: 0 };
  }
  const yaw = (returning ? Math.PI : 0) + (phase - STRAIGHT) / RADIUS;
  return {
    x: RADIUS - (RADIUS + lateral) * Math.cos(yaw),
    z: (returning ? 0 : STRAIGHT) + (RADIUS + lateral) * Math.sin(yaw),
    yaw,
  };
}

export function project(x: number, z: number): { s: number; lateral: number } {
  if (z >= 0 && z <= STRAIGHT) {
    return x <= RADIUS
      ? { s: z, lateral: 0 - x }
      : { s: HALF_LAP + (STRAIGHT - z), lateral: x - 2 * RADIUS };
  }
  const dx = x - RADIUS;
  const dz = z < 0 ? -z : z - STRAIGHT;
  const angle = Math.atan2(dz, z < 0 ? dx : -dx);
  const s = (z < 0 ? HALF_LAP : 0) + STRAIGHT + angle * RADIUS;
  return { s: s >= LENGTH ? 0 : s, lateral: Math.hypot(dx, dz) - RADIUS };
}

export function sampleRoad(x: number, z: number, wet: boolean): Surface {
  const { s, lateral } = project(x, z);
  if (Math.abs(lateral) <= HALF_WIDTH + 1e-9) {
    return { kind: 'asphalt', height: 0, water: wet ? WATER.asphalt : 0 };
  }
  const height = kerbHeight(s, lateral);
  return height > 1e-9
    ? { kind: 'kerb', height, water: wet ? WATER.kerb : 0 }
    : { kind: 'grass', height: 0, water: wet ? WATER.grass : 0 };
}
