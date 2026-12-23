/** What draws the eyes of those who stand and sit about: cars that go by, or now this and now that. Pure functions of the cars, the time and a seed. */
import type { CarRenderState } from '../../../core/types';
import { chance, span } from './math';

/** Now this, now that, each for two or three seconds and then on to the next: -1..1. */
export function gaze(time: number, seed: number): number {
  const beat = 1.8 + 1.6 * chance(seed, 21), t = time / beat + 9 * chance(seed, 22), n = Math.floor(t), at = (k: number) => 2 * chance(seed + .0137 * (k % 512), 23) - 1;
  return at(n) + (at(n + 1) - at(n)) * span((t - n) * beat, beat - .6, beat);
}

export type Car = Pick<CarRenderState, 'x' | 'y' | 'z' | 'speed' | 'visible' | 'ghost' | 'surface'>;
/**
 * Where cars go by within `reach` of a place (m), the nearest counts most. Into `out`: x, y, z in the world and how much that draws the eyes, 0..1.
 * `lane`: whether those in the pit lane count, or those on the road.
 */
export function passing(cars: readonly Car[], x: number, y: number, z: number, reach: number, lane: boolean, out: Float64Array): void {
  let sum = 0, most = 0;
  out[0] = out[1] = out[2] = 0;
  for (const car of cars) {
    if (!car.visible || car.ghost || car.surface === 'pitlane' !== lane) continue;
    const far = ((car.x - x) ** 2 + (car.y - y) ** 2 + (car.z - z) ** 2) / (reach * reach);
    if (far >= 1) continue;
    const w = (1 - far) ** 2 * span(car.speed, 1, 9), k = w ** 4;
    out[0] += k * car.x; out[1] += k * car.y; out[2] += k * car.z;
    sum += k; most = Math.max(most, w);
  }
  if (sum > 0) for (let c = 0; c < 3; c++) out[c] /= sum;
  out[3] = 1 - (1 - most) ** 3;
}
/**
 * The same as a point before somebody who stands at x, z and faces `yaw`, in his own frame. It is `off` farther away than it is: what goes by
 * close is followed with the eyes, not the head. Nobody turns round for it.
 */
export function before(seen: Float64Array, x: number, y: number, z: number, yaw: number, off: number, out: Float64Array): void {
  const dx = seen[0] - x, dz = seen[2] - z, cos = Math.cos(yaw), sin = Math.sin(yaw), ahead = dx * sin + dz * cos;
  out[0] = dx * cos - dz * sin; out[1] = seen[1] - y + .6; out[2] = Math.max(0, ahead) + off;
  out[3] = seen[3] * span(ahead, -12, 2);
}
