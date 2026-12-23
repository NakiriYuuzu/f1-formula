/**
 * The solid parts of a car as boxes in its own frame, as both renderers draw it: x to the left, z forward from the
 * centre of mass, heights over the road. Between upright cars only the plan counts, so wheels can lock into each other
 * and a nose reaches in beside a rear tyre; a car off its wheels (wreck.ts) meets them in all three directions.
 */
import type { CarSpec } from '../core/types';

export interface Box {
  x: number;
  z: number;
  hx: number;
  hz: number;
  lo: number;
  hi: number;
  /** 0..3 = FL, FR, RL, RR; none: bodywork */
  wheel?: number;
  /** the front wing, which breaks off (damage 1: it is gone) */
  wing?: true;
}

/** Half widths (m) of the tyres and how far out their centres stand. */
export const TYRES = { front: { x: 0.8475, half: 0.1525 }, rear: { x: 0.7975, half: 0.2025 } } as const;
/** Distance (m) from the centre of mass to the front wing's edge. */
export const NOSE = 3.06;

export const wheelX = (i: number): number => (i % 2 === 0 ? 1 : -1) * (i < 2 ? TYRES.front : TYRES.rear).x;
export const wheelZ = (spec: CarSpec, i: number): number => (i < 2 ? spec.cgToFront : -spec.cgToRear);
export const tyreHalf = (i: number): number => (i < 2 ? TYRES.front : TYRES.rear).half;

const BODY: readonly Box[] = [
  { x: 0, z: 2.71, hx: 1, hz: 0.35, lo: 0.05, hi: 0.36, wing: true }, // front wing
  { x: 0, z: 1.8, hx: 0.2, hz: 0.6, lo: 0.15, hi: 0.55 }, // nose
  { x: 0, z: 0, hx: 0.76, hz: 1.2, lo: 0.04, hi: 0.6 }, // floor and sidepods
  { x: 0, z: -1.775, hx: 0.52, hz: 0.575, lo: 0.08, hi: 0.95 }, // gearbox and rear wing
  { x: 0, z: 0, hx: 0.3, hz: 0.85, lo: 0.6, hi: 0.96 }, // halo and airbox
];
/** … of them the ones that count between two cars on their wheels (the halo stands over the floor). */
const PLAN = 4;

const boxes = new WeakMap<CarSpec, readonly Box[]>();

/** Bodywork first, then the four wheels. */
export function hullOf(spec: CarSpec): readonly Box[] {
  let hull = boxes.get(spec);
  if (!hull) {
    const r = spec.wheelRadius;
    hull = [...BODY, ...[0, 1, 2, 3].map((wheel) => ({ x: wheelX(wheel), z: wheelZ(spec, wheel), hx: tyreHalf(wheel), hz: r, lo: 0, hi: 2 * r, wheel }))];
    boxes.set(spec, hull);
  }
  return hull;
}

/** A car in plan: where it is, how it points and how it moves. */
export interface Plan {
  x: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  yawRate: number;
  damage?: { frontWing: number };
}

/** Where two cars touch: the way out for a (unit vector from b to a), how deep, and between which parts. */
export interface Touch {
  nx: number;
  nz: number;
  depth: number;
  x: number;
  z: number;
  partA: Box;
  partB: Box;
}

/** Closing speed (m/s) assumed at least when it is asked which face of a part was hit. */
const CREEP = 0.5;
/** Cars deeper (m) in each other than this without closing were put there, not driven: they part sideways. */
const STACKED = 0.25;

/**
 * The deepest contact between two upright cars, or null. Of the faces two parts could have met at it takes the one the
 * closing speed crossed last, not the one with the least overlap: at racing speed a wheel that ran into another from
 * behind is deeper in it than the two are wide. Two that stand in each other part sideways.
 */
export function touching(a: Plan, specA: CarSpec, b: Plan, specB: CarSpec): Touch | null {
  const sa = Math.sin(a.yaw), ca = Math.cos(a.yaw), sb = Math.sin(b.yaw), cb = Math.cos(b.yaw);
  let best: Touch | null = null;
  const hullA = hullOf(specA), hullB = hullOf(specB);
  const gone = (car: Plan, part: Box): boolean => part.wing === true && (car.damage?.frontWing ?? 0) >= 1;
  let speed = 0;
  for (let i = 0; i < hullA.length; i++) {
    const pa = hullA[i];
    if ((pa.wheel === undefined && i >= PLAN) || gone(a, pa)) continue;
    const ax = a.x + pa.x * ca + pa.z * sa, az = a.z - pa.x * sa + pa.z * ca;
    for (let j = 0; j < hullB.length; j++) {
      const pb = hullB[j];
      if ((pb.wheel === undefined && j >= PLAN) || gone(b, pb)) continue;
      const bx = b.x + pb.x * cb + pb.z * sb, bz = b.z - pb.x * sb + pb.z * cb;
      const dx = ax - bx, dz = az - bz;
      const reach = pa.hx + pa.hz + pb.hx + pb.hz;
      if (dx * dx + dz * dz > reach * reach) continue;
      // speed of a's part against b's
      const ux = a.vx + a.yawRate * (az - a.z) - b.vx - b.yawRate * (bz - b.z);
      const uz = a.vz - a.yawRate * (ax - a.x) - b.vz + b.yawRate * (bx - b.x);
      let time = Infinity, nx = 0, nz = 0, depth = 0;
      for (let k = 0; k < 4 && time > 0; k++) {
        // the faces of a's part, then of b's
        const ex = k === 0 ? ca : k === 1 ? sa : k === 2 ? cb : sb;
        const ez = k === 0 ? -sa : k === 1 ? ca : k === 2 ? -sb : cb;
        const ra = pa.hx * Math.abs(ex * ca - ez * sa) + pa.hz * Math.abs(ex * sa + ez * ca);
        const rb = pb.hx * Math.abs(ex * cb - ez * sb) + pb.hz * Math.abs(ex * sb + ez * cb);
        const along = dx * ex + dz * ez;
        const over = ra + rb - Math.abs(along);
        if (over <= 0) { time = -1; break; }
        const side = along >= 0 ? 1 : -1;
        const t = over / Math.max(CREEP, -side * (ux * ex + uz * ez));
        if (t < time) { time = t; nx = side * ex; nz = side * ez; depth = over; }
      }
      if (time < 0 || (best && depth <= best.depth)) continue;
      // the middle of the overlap, along the contact and through it
      const middle = (ex: number, ez: number): number => {
        const ra = pa.hx * Math.abs(ex * ca - ez * sa) + pa.hz * Math.abs(ex * sa + ez * ca);
        const rb = pb.hx * Math.abs(ex * cb - ez * sb) + pb.hz * Math.abs(ex * sb + ez * cb);
        const d = dx * ex + dz * ez; // a's middle from b's
        return (Math.max(-rb, d - ra) + Math.min(rb, d + ra)) / 2;
      };
      const n = middle(nx, nz), t = middle(-nz, nx);
      speed = -(ux * nx + uz * nz);
      best = { nx, nz, depth, x: bx + n * nx - t * nz, z: bz + n * nz + t * nx, partA: pa, partB: pb };
    }
  }
  if (best && best.depth > STACKED && speed < CREEP) {
    const aside = (a.x - b.x) * cb - (a.z - b.z) * sb, side = aside >= 0 ? 1 : -1;
    const depth = 1 + Math.abs(ca * cb + sa * sb) + NOSE * Math.abs(sa * cb - ca * sb) - Math.abs(aside);
    if (depth > 0) best = { ...best, nx: side * cb, nz: -side * sb, depth };
  }
  return best;
}
