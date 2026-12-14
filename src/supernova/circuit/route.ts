import type { BuiltTrack } from '../../core/types';
import { sampleAt } from '../../track/loop';
import { poseAt, projectToTrack } from '../../track/project';
import { CORNERS, WATER, type Surface, type Vehicle } from '../contract';
import { createVehicle } from '../dynamics';

export function kerbRise(distance: number, width: number) {
  if (width <= 0 || distance <= 0 || distance >= width) return 0;
  const u = distance / width;
  return Math.min(1, width) * .05 * Math.min(u / .35, (1 - u) / .65);
}

export function contact(track: BuiltTrack, x: number, z: number, wet: boolean, hint: number): Surface {
  const { s, lateral, halfWidth, height } = projectToTrack(track, x, z, hint);
  const d = Math.abs(lateral) - halfWidth;
  if (d <= 0) return { kind: 'asphalt', height, water: wet ? WATER.asphalt : 0 };
  const width = sampleAt(track, lateral > 0 ? track.kerbRight : track.kerbLeft, s);
  if (d < width) return { kind: 'kerb', height: height + kerbRise(d, width), water: wet ? WATER.kerb : 0 };
  return { kind: 'grass', height, water: wet ? WATER.grass : 0 };
}

// Work back from each bend, including bends across the start line. The driver still has to brake.
function speedPlan(t: BuiltTrack, wet: boolean) {
  const lateral = wet ? 5.4 : 9.1;
  const brake = wet ? 4.5 : 8;
  const v = t.curvature.map(k => Math.min(wet ? 54 : 79, Math.sqrt(lateral / Math.max(.0001, Math.abs(k)))));
  for (let k = 2 * t.count - 1; k >= 0; k--) {
    const i = k % t.count, next = (i + 1) % t.count;
    v[i] = Math.min(v[i], Math.sqrt(v[next] ** 2 + 2 * brake * t.spacing));
  }
  return v;
}

export class Route {
  readonly dry: Float64Array;
  readonly wet: Float64Array;
  readonly slopes: Float64Array;

  constructor(readonly track: BuiltTrack) {
    this.dry = speedPlan(track, false);
    this.wet = speedPlan(track, true);
    this.slopes = track.py.map((_, i) => (track.py[(i + 1) % track.count] - track.py[(i + track.count - 1) % track.count]) / (2 * track.spacing));
  }

  spawn(s: number, lateral: number, speed: number) {
    const t = this.track;
    const { x, y, z, yaw } = poseAt(t, s, lateral);
    const car = createVehicle(x, z, yaw, Math.min(speed, sampleAt(t, this.wet, s)));
    car.y += y;
    car.pitch = sampleAt(t, this.slopes, s);
    for (const [i, wheel] of car.wheels.entries()) wheel.height = y + CORNERS[i].z * car.pitch;
    return car;
  }

  project(car: Vehicle) {
    const p = projectToTrack(this.track, car.x, car.z, undefined, car.y);
    // The last segment's endpoint can round one floating-point step to either side of the line.
    const length = this.track.length;
    if (Math.min(p.s, length - p.s) <= length * Number.EPSILON) p.s = 0;
    return p;
  }
}
