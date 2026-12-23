/**
 * What the tyres and the floor of a car do to the ground at one moment, for smoke, dust, spray, sparks and marks.
 *
 * The frames do not carry all of it yet. Estimated here, with the physics field that should take the place of each estimate:
 *
 *   sliding across the tread   path of the car, yaw rate, steering angle     -> slip angle of each wheel
 *   sliding along, no wheels   slip and lockup of the car (online rivals)    -> slip ratio of each wheel
 *   heat of the tread          load x sliding speed, forgotten in .12 s      -> surface temperature of each tread
 *   height of the plank        STATIC_HEIGHT, heave, pitch and hashed bumps  -> ride height front and rear, force on the plank
 *   water, no wheels           wetness of the track and speed                -> water depth under each wheel
 *   brake dust                 pedal x speed                                 -> disc temperature, or brake power of each wheel
 *   surface under a wheel      side of the car's projection on the lap       -> surface kind of each wheel
 *
 * All of it is display only: nothing here goes back into the simulation or over the network.
 */
import type { BuiltTrack, SurfaceKind } from '../../core/types';
import { angleDiff, clamp, clamp01, lerp, smoothstep } from '../../core/math';
import { projectToTrack } from '../../track/project';
import { brokenOff, harmOf, type Harm } from '../car/pieces';
import { CORNERS, TYRES, type Wheel } from '../contract';
import { SAFETY_CAR, type DrawCar } from '../pose';

type Contact = Pick<Wheel, 'slip' | 'load' | 'spray' | 'compression'>;
/** A car as the frame shows it, copied: frames may be reused. */
export interface Moment {
  x: number; y: number; z: number; yaw: number;
  /** nose up against the road, and the road itself (rad) */
  pitch: number; grade: number;
  roll: number; heave: number; steer: number; throttle: number; brake: number;
  slip: number; lockup: number; impact: number;
  /** what is broken, and the pieces it has lost (car/pieces.ts) */
  harm?: Harm; gone: number;
  surface?: SurfaceKind;
  wheels?: Contact[];
}
const BLENDED = ['x', 'y', 'z', 'pitch', 'grade', 'roll', 'heave', 'steer', 'throttle', 'brake', 'slip', 'lockup', 'impact'] as const;
const CONTACT = ['slip', 'load', 'spray', 'compression'] as const;

/** Undefined: a car that touches nothing. `coarse`: without its wheels, for a look at what it hits. */
export function momentOf(car: DrawCar, coarse = false): Moment | undefined {
  if ('visible' in car && (!car.visible || car.ghost)) return;
  const state = 'damage' in car ? car : undefined;
  const grade = state?.groundPitch ?? (state?.wheels ? 0 : car.pitch);
  if (state?.carried) return;
  const wheels = 'wheels' in car && !coarse ? car.wheels : undefined, harm = state && harmOf(state);
  return {
    harm, gone: state && harm ? state.gone ?? brokenOff(harm, state.carId) : 0,
    x: car.x, y: car.y, z: car.z, yaw: car.yaw, pitch: car.pitch - grade, grade, roll: car.roll, heave: state?.heave ?? 0, steer: car.steerAngle,
    throttle: state?.throttle ?? 0, brake: state?.brake ?? 0, slip: state?.slip ?? 0, lockup: state?.lockup ?? 0, impact: state?.impact ?? 0,
    surface: state?.surface,
    wheels: wheels?.map(({ slip, load, spray, compression }) => ({ slip, load, spray, compression })),
  };
}
export function blend(a: Moment, b: Moment, t: number): Moment {
  const out = { ...b, yaw: a.yaw + angleDiff(a.yaw, b.yaw) * t };
  for (const key of BLENDED) out[key] = lerp(a[key], b[key], t);
  if (a.wheels && b.wheels) {
    out.wheels = b.wheels.map((to, i) => {
      const wheel = { ...to };
      for (const key of CONTACT) wheel[key] = lerp(a.wheels![i][key], to[key], t);
      return wheel;
    });
  }
  return out;
}

/** Tyre centres: ahead of the car's origin and to its left (m). */
export interface Axles { width: number; cgToFront: number; cgToRear: number }
const plain: Axles = { width: 2, cgToFront: CORNERS[0].z, cgToRear: -CORNERS[2].z };

export interface WheelWork {
  /** the contact patch */
  x: number; y: number; z: number;
  /** half the width of the tread */
  half: number;
  kind: SurfaceKind;
  /** unit vector in which the wheel rolls */
  dx: number; dz: number;
  /** speed at which the tread slides over the ground, along and across the wheel (m/s) */
  along: number; across: number;
  /** what the tyre turns into heat (kW), 0 in the air */
  power: number;
  /** how gross the slide is: 0 grip, 1 a locked or spinning wheel */
  gross: number;
  spray: number;
}
const GRIP: Record<SurfaceKind, number> = { asphalt: 1.6, kerb: 1.5, runoff: 1.5, pitlane: 1.6, grass: .8, gravel: .7 };
/** Half the tread, and how far its middle stands outside the hub (m). */
const TREAD = [TYRES.front, TYRES.rear].map(({ outer, inner, tread }) => ({ half: tread / 2, middle: (outer - inner) / 2 }));

/** `turn` is the yaw rate, `vx` and `vz` the velocity over the ground. */
export function wheelWork(m: Moment, id: number, vx: number, vz: number, turn: number, wet: number, axles: Axles = plain, track?: BuiltTrack, hint?: number) {
  const sin = Math.sin(m.yaw), cos = Math.cos(m.yaw);
  const ahead = vx * sin + vz * cos, right = vz * sin - vx * cos;
  const hit = track && projectToTrack(track, m.x, m.z, hint, m.y);
  const wheels = CORNERS.map((corner, i): WheelWork => {
    const front = i < 2;
    const { half, middle } = TREAD[+!front], left = corner.x * axles.width / 2 + Math.sign(corner.x) * middle, z = front ? axles.cgToFront : -axles.cgToRear;
    const x = m.x + left * cos + z * sin, depth = m.z + z * cos - left * sin;
    const contact = m.wheels?.[i];
    const steer = front ? m.steer : 0, c = Math.cos(steer), s = Math.sin(steer);
    const forward = ahead - left * turn, side = right - z * turn;
    const rolling = forward * c + side * s;
    let across = side * c - forward * s;
    // A locked front or a spinning rear axle, for cars that come without their wheels.
    const loose = front ? -(m.lockup > .02 ? .1 + .9 * m.lockup : 0) : m.throttle > .5 && m.slip > m.lockup ? m.slip / 3 : 0;
    const along = (contact?.slip ?? loose) * Math.max(3, Math.abs(rolling));
    let kind = m.surface ?? 'asphalt';
    // Off the road each wheel may stand on something else.
    if (track && hit) {
      kind = Math.abs(hit.lateral) + 2 > hit.halfWidth ? projectToTrack(track, x, depth, hit.index, m.y).surface : 'asphalt';
    }
    const load = contact?.load ?? (id === SAFETY_CAR ? 0 : 4000);
    // A rival on the network jitters across its way: it slides as much as it says.
    if (!contact) across = clamp(across, -.2 * m.slip * Math.abs(rolling), .2 * m.slip * Math.abs(rolling));
    const sliding = Math.hypot(along, across);
    return {
      x, z: depth, y: m.y + m.grade * z + (contact ? m.heave + m.pitch * z + m.roll * left + contact.compression : 0), half, kind,
      dx: sin * c - cos * s, dz: cos * c + sin * s, along, across,
      power: load * GRIP[kind] * (1 - .45 * wet) * sliding / 1000, gross: smoothstep(.12, .5, sliding / Math.max(6, Math.abs(rolling))) * +(load > 0),
      spray: contact?.spray ?? wet / (wet + .625) * clamp01((Math.abs(ahead) - 1) / 25),
    };
  });
  return { wheels, ahead, right, hit };
}

/** The plank hangs this far over the road at rest, as car/floor.ts builds it (m). It touches ahead of the front of its skids and at its tail. */
const STATIC_HEIGHT = .04, SKIDS = [1.1, -1.35];
/** The lap has no bumps of its own: some places, the same for every car, rise by up to BUMP metres. */
const CELL = 13, BUMP = .036, BUMPY = .1;

export function hash(a: number, b: number, c: number) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35) ^ Math.imul(c + 1, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}
function bump(x: number, z: number) {
  const u = x / CELL, v = z / CELL, i = Math.floor(u), j = Math.floor(v);
  const height = hash(i, j, 77);
  if (height > BUMPY) return 0;
  return BUMP * (.45 + .55 * height / BUMPY) * Math.sin(Math.PI * (u - i)) * Math.sin(Math.PI * (v - j));
}
/** How deep the skids press into the road (m) and where: metres ahead of the car's origin. */
export function strike(m: Moment, kerb: boolean) {
  const sin = Math.sin(m.yaw), cos = Math.cos(m.yaw);
  let depth = 0, at = SKIDS[1];
  for (const z of SKIDS) {
    const clearance = STATIC_HEIGHT + m.heave + m.pitch * z - bump(m.x + z * sin, m.z + z * cos) - (kerb ? .016 : 0);
    if (-clearance > depth) { depth = -clearance; at = z; }
  }
  return { depth, at };
}
