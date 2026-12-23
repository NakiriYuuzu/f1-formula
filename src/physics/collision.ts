/**
 * Collisions and damage of cars on their wheels: barrier containment against the track projection, car-vs-car (the
 * parts of hull.ts in plan, positional separation + rigid-body impulse with yaw and friction, a tyre climbing another),
 * impact damage to wings / floor. A car that leaves its wheels is wreck.ts' business.
 */
import type { CarPhysicsState, CarSpec, TrackProjection } from '../core/types';
import { angleDiff, clamp, clamp01, forwardX, forwardZ, rightX, rightZ, worldToLocal, wrapAngle } from '../core/math';
import { NOSE, touching, wheelX, wheelZ, type Touch } from './hull';
import { NOMINAL_FUEL_KG } from './spec';

const BARRIER_RESTITUTION = 0.2;
const BARRIER_FRICTION = 0.35;
/** Turn (rad/s) a barrier gives a car per radian it does not point along it, and at most, in each step they touch. */
const WALL_TURN = 4;
const WALL_TURN_MOST = 2;
const CAR_RESTITUTION = 0.3;
/** Friction between two cars by how many of the two parts are tyres. */
const CAR_FRICTION = [0.25, 0.5, 0.8] as const;
/** Moments of inertia about the lateral and the long axis (m² per kg of the car). */
export const PITCH_INERTIA = 1.35;
export const ROLL_INERTIA = 0.35;
/** Climbing tyres: rubber on rubber, mass (kg) of a spinning wheel seen at its tread, and the share of a hit past
 * CLIMB_FROM (N·s) that the round of the other wheel turns upwards. */
const CLIMB_GRIP = 1;
const TREAD_MASS = 12.7;
const CLIMB_FROM = 2000;
const CLIMB_RAMP = 0.5;
/** impulse (N·s) below which contact causes no damage */
const DAMAGE_THRESHOLD = 2500;
/** impulse (N·s) above the threshold that destroys a part at multiplier 1 */
const DAMAGE_SCALE = 16_000;
/**
 * Suspension / structure: only heavy hits bend it. Wheel-to-wheel racing contact stays below ~4000 N·s (AI races),
 * a wall hit at a shallow angle is 11–15k (bent), steering into a wall at racing speed 27–37k. At multiplier 1 one
 * hit of SUSPENSION_THRESHOLD + SUSPENSION_SCALE (18k, ≈ 80 km/h straight into the wall) breaks it; at 0.5
 * ('reduced') it takes 31k (the team's damageScale, from its reliability, scales both).
 */
const SUSPENSION_THRESHOLD = 5000;
const SUSPENSION_SCALE = 13_000;

const num = (v: number, fallback = 0): number => (Number.isFinite(v) ? v : fallback);

export function carMass(car: CarPhysicsState, spec: CarSpec): number {
  return Math.max(1, spec.mass + Math.max(0, num(car.fuelKg)));
}

export function carInertia(car: CarPhysicsState, spec: CarSpec, mass: number): number {
  return Math.max(1, spec.yawInertia * (mass / (spec.mass + NOMINAL_FUEL_KG)));
}

/** Refresh speed / body-frame velocity after a velocity change outside the step. */
export function refreshDerived(car: CarPhysicsState): void {
  car.speed = Math.hypot(car.vx, car.vz);
  const loc = worldToLocal(car.yaw, car.vx, car.vz);
  car.vLong = loc.forward;
  car.vLat = loc.right;
}

/**
 * Keep the car inside the barriers given a fresh projection. If the car body crosses `proj.wallDistance`,
 * push it back, remove/reflect the normal velocity, scrub speed and return the impulse (N·s); else 0.
 */
export function collideWithBarrier(car: CarPhysicsState, spec: CarSpec, proj: TrackProjection, trackHeading: number): number {
  const lateral = num(proj.lateral);
  const wall = num(proj.wallDistance, Infinity);
  const heading = num(trackHeading, num(proj.heading));
  if (!Number.isFinite(wall) || wall <= 0) return 0;
  const side = lateral >= 0 ? 1 : -1;
  const rel = angleDiff(heading, num(car.yaw));
  const extent = Math.abs(Math.sin(rel)) * spec.length * 0.5 + Math.abs(Math.cos(rel)) * spec.width * 0.5;
  const penetration = Math.abs(lateral) + extent - wall;
  if (!(penetration > 0)) return 0;

  // push back along the track right vector, towards the centre line
  const nx = rightX(heading) * side;
  const nz = rightZ(heading) * side;
  const push = Math.min(penetration, 5);
  car.x -= nx * push;
  car.z -= nz * push;

  const vn = car.vx * nx + car.vz * nz; // > 0 = moving into the wall
  if (vn <= 0) {
    refreshDerived(car);
    return 0;
  }
  const m = carMass(car, spec);
  const dvn = (1 + BARRIER_RESTITUTION) * vn;
  car.vx -= dvn * nx;
  car.vz -= dvn * nz;
  // tangential scrub (Coulomb, never reversing the sliding direction)
  const tx = -nz;
  const tz = nx;
  const vt = car.vx * tx + car.vz * tz;
  const scrub = Math.min(Math.abs(vt), BARRIER_FRICTION * dvn);
  const dvt = Math.sign(vt) * scrub;
  car.vx -= dvt * tx;
  car.vz -= dvt * tz;
  // yaw: the spin is damped, and the nose turned along the wall: by a push, it does not stand there at once
  const align = angleDiff(car.yaw, Math.abs(rel) < Math.PI / 2 ? heading : wrapAngle(heading + Math.PI));
  car.yawRate = num(car.yawRate) * 0.6 + clamp(align * WALL_TURN, -WALL_TURN_MOST, WALL_TURN_MOST);
  refreshDerived(car);
  const impulse = m * Math.hypot(dvn, scrub);
  car.impact = Math.max(num(car.impact), impulse);
  return Number.isFinite(impulse) ? impulse : 0;
}

/** Velocity of a body point at world offset (ox, oz): v + yawRate × r (yaw convention of core/math). */
function pointVelocity(car: CarPhysicsState, ox: number, oz: number): { x: number; z: number } {
  return { x: car.vx + car.yawRate * oz, z: car.vz - car.yawRate * ox };
}

/** A tyre that climbs another one: which car of the pair (0 = a), which wheel, and the upward impulse (N·s) on it. */
export interface Climb {
  car: 0 | 1;
  wheel: number;
  impulse: number;
}
/** Where two cars touched, as collideCars leaves it. */
export interface CarContact {
  x: number;
  z: number;
  climb?: Climb | null;
  /** in: the impulse (N·s) a front wing takes before it breaks off (absent: it holds); out: the car (0 = a) that lost it */
  wingHolds?: number;
  lostWing?: 0 | 1 | null;
}

/** Speed (m/s) of a wheel's tread. */
const treadSpeed = (car: CarPhysicsState, spec: CarSpec, wheel: number): number =>
  num((car.internal.suspension?.wheels[wheel].omega ?? car.vLong / spec.wheelRadius) * spec.wheelRadius);

/**
 * Two treads meet: the leading face of a rolling wheel runs down, the trailing face of the one ahead runs up, so the
 * rubber drags the wheel behind upwards until the treads run at one speed (all it can take out of the two wheels'
 * spin), and a hard hit pushes it up the round of the other. Side against side neither happens.
 */
function climbing(a: CarPhysicsState, specA: CarSpec, b: CarPhysicsState, specB: CarSpec, hit: Touch, j: number): Climb | null {
  const { wheel: wa } = hit.partA, { wheel: wb } = hit.partB;
  if (wa === undefined || wb === undefined) return null;
  const headOn = (car: CarPhysicsState): number => hit.nx * forwardX(car.yaw) + hit.nz * forwardZ(car.yaw);
  const slip = treadSpeed(a, specA, wa) * headOn(a) + treadSpeed(b, specB, wb) * headOn(b);
  const car = slip <= 0 ? 0 : 1;
  const ramp = CLIMB_RAMP * Math.max(0, j - CLIMB_FROM) * Math.abs(headOn(car === 0 ? a : b));
  const impulse = Math.min(CLIMB_GRIP * j, (Math.abs(slip) * TREAD_MASS) / 2) + ramp;
  return { car, wheel: car === 0 ? wa : wb, impulse };
}

/**
 * Resolve the deepest contact of two cars on their wheels (hull.ts): they are moved apart and exchange momentum where
 * they touch, along the contact (restitution) and across it (friction), which also turns them. Returns the impulse
 * (N·s) along the contact, 0 if none; on an impulse the contact point (world), a tyre climbing the other and a front
 * wing broken off (it takes what it holds, and what is behind it meets the other car next) are written into `contact`
 * when given.
 */
export function collideCars(a: CarPhysicsState, specA: CarSpec, b: CarPhysicsState, specB: CarSpec, contact?: CarContact): number {
  const reach = 2 * NOSE;
  const dcx = b.x - a.x;
  const dcz = b.z - a.z;
  if (!(dcx * dcx + dcz * dcz < reach * reach)) return 0;
  const hit = touching(a, specA, b, specB);
  if (!hit) return 0;
  const { nx, nz } = hit;
  const ma = carMass(a, specA);
  const mb = carMass(b, specB);
  const ia = carInertia(a, specA, ma);
  const ib = carInertia(b, specB, mb);
  const part = (): void => {
    const depth = Math.min(hit.depth, 3);
    a.x += (nx * depth * mb) / (ma + mb);
    a.z += (nz * depth * mb) / (ma + mb);
    b.x -= (nx * depth * ma) / (ma + mb);
    b.z -= (nz * depth * ma) / (ma + mb);
  };

  const oax = hit.x - a.x;
  const oaz = hit.z - a.z;
  const obx = hit.x - b.x;
  const obz = hit.z - b.z;
  const va = pointVelocity(a, oax, oaz);
  const vb = pointVelocity(b, obx, obz);
  const ux = va.x - vb.x;
  const uz = va.z - vb.z;
  const vrel = ux * nx + uz * nz;
  if (vrel >= 0) {
    part();
    refreshDerived(a);
    refreshDerived(b);
    return 0;
  }
  // cross(r, n) in the yaw convention: Δ yawRate = (rz·Jx − rx·Jz) / I
  const share = (ex: number, ez: number): number => 1 / ma + 1 / mb + (oaz * ex - oax * ez) ** 2 / ia + (obz * ex - obx * ez) ** 2 / ib;
  const whole = (-(1 + CAR_RESTITUTION) * vrel) / share(nx, nz);
  if (!Number.isFinite(whole) || whole <= 0) return 0;
  const lostWing = (hit.partA.wing || hit.partB.wing) && whole > (contact?.wingHolds ?? Infinity) ? (hit.partA.wing ? 0 : 1) : null;
  const j = lostWing === null ? whole : contact!.wingHolds!;
  if (lostWing === null) part();
  const rubber = Number(hit.partA.wheel !== undefined) + Number(hit.partB.wheel !== undefined);
  const vt = uz * nx - ux * nz; // along (−nz, nx)
  const jt = -Math.sign(vt) * Math.min(CAR_FRICTION[rubber] * j, Math.abs(vt) / share(-nz, nx));
  const jx = j * nx - jt * nz;
  const jz = j * nz + jt * nx;
  const climb = climbing(a, specA, b, specB, hit, j);
  a.vx += jx / ma;
  a.vz += jz / ma;
  b.vx -= jx / mb;
  b.vz -= jz / mb;
  a.yawRate = clamp(num(a.yawRate) + (oaz * jx - oax * jz) / ia, -6, 6);
  b.yawRate = clamp(num(b.yawRate) - (obz * jx - obx * jz) / ib, -6, 6);
  refreshDerived(a);
  refreshDerived(b);
  a.impact = Math.max(num(a.impact), j);
  b.impact = Math.max(num(b.impact), j);
  if (contact) {
    contact.x = hit.x;
    contact.z = hit.z;
    contact.climb = climb;
    contact.lostWing = lostWing;
  }
  return j;
}

/** An upward impulse (N·s) on one wheel, taken by the car's body on its springs: it hops, noses up and rolls. */
export function liftWheel(car: CarPhysicsState, spec: CarSpec, wheel: number, impulse: number): void {
  const state = car.internal.suspension;
  if (!state) return;
  const m = carMass(car, spec);
  state.heaveRate += impulse / m;
  state.pitchRate += (wheelZ(spec, wheel) * impulse) / (PITCH_INERTIA * m);
  state.rollRate += (wheelX(wheel) * impulse) / (ROLL_INERTIA * m);
}

/** Was the contact on the car's nose? (helper for the runtime: pass as `frontal` to applyImpactDamage) */
export function isFrontalContact(car: CarPhysicsState, spec: CarSpec, px: number, pz: number): boolean {
  const loc = worldToLocal(car.yaw, px - car.x, pz - car.z);
  return loc.forward > spec.length * 0.3;
}

/** Corner of the car (0 FL, 1 FR, 2 RL, 3 RR) facing a contact at world point (px, pz): pass as `corner` to
 * applyImpactDamage. */
export function contactCorner(car: CarPhysicsState, px: number, pz: number): number {
  const loc = worldToLocal(car.yaw, num(px) - car.x, num(pz) - car.z);
  return (loc.forward >= 0 ? 0 : 2) + (loc.right > 0 ? 1 : 0);
}

/**
 * Apply collision damage from an impulse. `frontal` = impact on the nose (front wing), `corner` = the corner hit
 * (contactCorner), multiplier = env.damageMultiplier. The damage shows at the corner (damageCorner) of the hit that
 * did more than all earlier hits together: once the suspension is bent, by its bend (kept once it broke); before
 * that, by the wing / floor damage. `earlier`: impulse the same hit has already done its damage with (nose first, then the tail).
 */
export function applyImpactDamage(car: CarPhysicsState, impulse: number, frontal: boolean, multiplier: number, corner: number, earlier = 0): void {
  const mult = clamp(num(multiplier), 0, 2);
  const had = Math.max(0, num(earlier));
  const imp = had + num(impulse);
  if (mult <= 0 || imp <= DAMAGE_THRESHOLD) return;
  const amount = ((imp - Math.max(had, DAMAGE_THRESHOLD)) / DAMAGE_SCALE) * mult;
  const d = car.damage;
  const bentBefore = clamp01(num(d.suspension));
  const partsBefore = num(d.frontWing) + num(d.rearWing) + num(d.floor);
  const bend = imp > SUSPENSION_THRESHOLD ? ((imp - Math.max(had, SUSPENSION_THRESHOLD)) / SUSPENSION_SCALE) * mult : 0;
  if (bend > 0) d.suspension = clamp01(bentBefore + bend);
  if (frontal) {
    d.frontWing = clamp01(num(d.frontWing) + amount);
    d.floor = clamp01(num(d.floor) + amount * 0.2);
  } else {
    d.floor = clamp01(num(d.floor) + amount * 0.45);
    d.rearWing = clamp01(num(d.rearWing) + amount * 0.35);
  }
  const partsAdded = d.frontWing + d.rearWing + d.floor - partsBefore;
  const moves = bentBefore > 0 ? bentBefore < 1 && bend > bentBefore : bend > 0 || partsAdded > partsBefore;
  if (moves) car.damageCorner = clamp(Math.floor(num(corner)), 0, 3);}
