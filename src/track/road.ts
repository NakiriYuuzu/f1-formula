/**
 * The road as a tyre meets it: the lap's own height, the kerbs on it and which way both slope. One answer for the physics
 * (race/env.ts), for the view data (race/frame.ts) and for the drawn tyres of both renderers. The WebGPU pavement is laid with
 * the same numbers (supernova/circuit/world.ts).
 */
import type { BuiltTrack, TrackProjection } from '../core/types';
import { forwardX, forwardZ, lerp, rightX, rightZ } from '../core/math';
import { segmentAt } from './loop';
import { projectToTrack } from './project';

/** Where across its width a kerb is highest. */
const KERB_PEAK = 0.35;

/** How high (m) a kerb of this width is at its highest. */
const kerbHeight = (width: number): number => Math.min(1, width) * 0.05;

/** Height (m) of a kerb `distance` metres from the road over a kerb `width` wide: up to 5 cm after a third of it, and down again. */
export function kerbRise(distance: number, width: number, highest = kerbHeight(width)): number {
  if (width <= 0 || distance <= 0 || distance >= width) return 0;
  const u = distance / width;
  return highest * Math.min(u / KERB_PEAK, (1 - u) / (1 - KERB_PEAK));
}

/**
 * What a kerb does under a tread that is `half` metres wide to each side of a projected place, on a car heading `yaw`:
 * how high over the road its middle stands, and its slope (rise per metre to the car's left). A tread that reaches over an
 * edge of the kerb stands on that edge.
 */
export function kerbUnder(track: BuiltTrack, hit: TrackProjection, yaw: number, half: number): { rise: number; tilt: number } {
  const { s, lateral, halfWidth, heading } = hit;
  if (Math.abs(lateral) + half <= halfWidth) return { rise: 0, tilt: 0 };
  const { i, f } = segmentAt(track, s), j = i + 1 === track.count ? 0 : i + 1;
  // A kerb is laid straight from one section of the lap to the next: in a bend it cuts the corner, and where it begins or ends it is a ramp.
  const beside = Math.abs(lateral) / Math.hypot(lerp(track.rx[i], track.rx[j], f), lerp(track.rz[i], track.rz[j], f)) - halfWidth;
  const kerbs = lateral > 0 ? track.kerbRight : track.kerbLeft, from = kerbs[i], to = kerbs[j];
  const width = lerp(from, to, f), highest = lerp(kerbHeight(from), kerbHeight(to), f);
  if (width <= 0 || beside - half >= width) return { rise: 0, tilt: 0 };
  // Metres away from the road per metre to the left on the tread.
  const out = -Math.sign(lateral) * (forwardX(yaw) * forwardX(heading) + forwardZ(yaw) * forwardZ(heading)) || 1e-6;
  const tilt = (kerbRise(beside + half * out, width, highest) - kerbRise(beside - half * out, width, highest)) / (2 * half);
  let rise = (kerbRise(beside + half * out, width, highest) + kerbRise(beside - half * out, width, highest)) / 2;
  for (const edge of [0, KERB_PEAK * width, width]) {
    const left = (edge - beside) / out;
    if (Math.abs(left) < half) rise = Math.max(rise, kerbRise(edge, width, highest) - left * tilt);
  }
  return { rise, tilt };
}

/** Slope of the road at a place on the lap, as the rise per metre east and south. Across the road it is level. */
export function slopeAt(track: BuiltTrack, s: number, lateral: number): { x: number; z: number } {
  const { i } = segmentAt(track, s), j = i + 1 === track.count ? 0 : i + 1;
  const tx = track.tx[i] + track.tx[j], tz = track.tz[i] + track.tz[j], n = Math.hypot(tx, tz) || 1;
  // (in a bend its inside is shorter than its middle, and as much steeper)
  const dx = track.px[j] - track.px[i] + lateral * (track.rx[j] - track.rx[i]);
  const dz = track.pz[j] - track.pz[i] + lateral * (track.rz[j] - track.rz[i]);
  const run = Math.max(0.1 * track.spacing, (dx * tx + dz * tz) / n);
  const slope = (track.py[j] - track.py[i]) / run;
  return { x: (slope * tx) / n, z: (slope * tz) / n };
}

type Four<T> = [T, T, T, T];
export interface Axles {
  trackWidth: number;
  wheelbase: number;
  cgToFront: number;
  cgToRear: number;
}
export interface RoadUnder {
  /** where each wheel stands on the lap, FL, FR, RL, RR */
  hits: Four<TrackProjection>;
  /** rise of the road per metre ahead, and per metre to the right */
  grade: number;
  crossGrade: number;
  /** height of the plane at the car's origin: less than the road's over a crest */
  middle: number;
}

/** The plane of the road under the wheels of a car, without the kerbs. */
export function roadUnder(track: BuiltTrack, axles: Axles, x: number, z: number, yaw: number, hint?: number, y?: number): RoadUnder {
  const fx = forwardX(yaw), fz = forwardZ(yaw), rx = rightX(yaw), rz = rightZ(yaw), half = axles.trackWidth / 2;
  const at = (right: number, ahead: number) => projectToTrack(track, x + right * rx + ahead * fx, z + right * rz + ahead * fz, hint, y);
  const hits: Four<TrackProjection> = [at(-half, axles.cgToFront), at(half, axles.cgToFront), at(-half, -axles.cgToRear), at(half, -axles.cgToRear)];
  const [fl, fr, rl, rr] = hits;
  return {
    hits,
    grade: (fl.height + fr.height - rl.height - rr.height) / (2 * axles.wheelbase),
    crossGrade: (fr.height + rr.height - fl.height - rl.height) / (2 * axles.trackWidth),
    middle: ((fl.height + fr.height) * axles.cgToRear + (rl.height + rr.height) * axles.cgToFront) / (2 * axles.wheelbase),
  };
}

/** The same plane as angles of a car standing on it: nose up, right side down (rad). */
export const lieOf = ({ grade, crossGrade }: Pick<RoadUnder, 'grade' | 'crossGrade'>): { pitch: number; roll: number } => ({ pitch: Math.atan(grade), roll: -Math.atan(crossGrade) });

/** Middle of a tread from the car's origin (m to its left and ahead) and half its width. */
export interface Tread {
  left: number;
  ahead: number;
  half: number;
}
export interface Footing {
  /** how high (m) the ground there is over the road under the car's origin */
  height: number;
  /** its slope: rise per metre ahead of the car and to its left */
  along: number;
  across: number;
}

/** The ground under each tyre of a car that is drawn at a place. */
export function footings(track: BuiltTrack, car: { x: number; y: number; z: number; yaw: number }, treads: readonly Tread[], hint?: number): Footing[] {
  const { x, y, z, yaw } = car;
  const fx = forwardX(yaw), fz = forwardZ(yaw), rx = rightX(yaw), rz = rightZ(yaw);
  const middle = projectToTrack(track, x, z, hint, y);
  return treads.map(({ left, ahead, half }) => {
    const hit = projectToTrack(track, x - left * rx + ahead * fx, z - left * rz + ahead * fz, middle.index, y);
    const slope = slopeAt(track, hit.s, hit.lateral), kerb = kerbUnder(track, hit, yaw, half);
    return { height: hit.height - middle.height + kerb.rise, along: slope.x * fx + slope.z * fz, across: kerb.tilt - slope.x * rx - slope.z * rz };
  });
}
