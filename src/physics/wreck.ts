/**
 * A car off its wheels: a rigid body with all six degrees of freedom, from the moment it is thrown up or hits a wall
 * hard until it stands on its wheels again or lies still. It works in road space: heights count from the road under the
 * car, the road's slope pulls sideways, barriers are upright planes. Forces: gravity, air drag, the springs of the
 * wheels, and at every point that touches something an impulse that stops it, with friction. A tyre rubs with the speed
 * of its tread, so a spinning wheel climbs a wall and a locked one slides. Barriers and noses give way: up to CRUSH
 * metres a point meets a limited force, which takes the speed out without throwing the car back.
 *
 * The level part of the motion stays in the car's own fields (x, z, vx, vz, yaw, yawRate, pitch, roll); internal.wreck
 * holds the rest. Only the host of a session runs this; everybody else is shown its poses.
 */
import type { CarPhysicsState, CarSpec, Rub } from '../core/types';
import { AIR_DENSITY, G, clamp, moveToward } from '../core/math';
import { attitudeOf, matrixOf, turned, uprightness, type Matrix3 } from '../core/attitude';
import type { Four } from '../supernova/contract';
import { PITCH_INERTIA, carInertia, carMass, refreshDerived } from './collision';
import { hullOf, tyreHalf, wheelX, wheelZ } from './hull';
import { WHEEL_INERTIA } from './spec';

/** What threw the car: another car's wheel, a kerb taken sideways, a barrier. */
export type WreckCause = 'wheel' | 'kerb' | 'barrier';

export interface Wreck {
  cause: WreckCause;
  /** height (m) of the model's origin over the road, and its speed upwards (m/s) */
  lift: number;
  vy: number;
  /** turning rate (rad/s) about the world's axes */
  wx: number;
  wy: number;
  wz: number;
  /** the blow being taken: impulse (N·s) so far, at each wheel, and where (its moments, N·s·m, left and forward) */
  blow: number;
  wheels: Four<number>;
  left: number;
  forward: number;
  /** impulse (N·s) of the blows of this hit already taken: the tail follows the nose into a wall */
  dealt: number;
  /** seconds since the last hit, at rest and since the start */
  quiet: number;
  still: number;
  age: number;
  /** it has been on its roof */
  over: boolean;
  /** where its body scrapes over the ground, over the last step */
  rubs: Rub[];
}

/** An upright plane the car stays inside of: nx · x + nz · z ≤ d. */
export interface Wall {
  nx: number;
  nz: number;
  d: number;
}

/** What is around the car. */
export interface Place {
  /** friction of the ground on a sliding tyre and on bodywork */
  tyre: number;
  hull: number;
  /** pull (m/s²) of the road's slope, and how fast the road under it bends up (WheelRoad.bend; absent: it does not) */
  ax: number;
  az: number;
  bend?: number;
  /** height (m) of the kerb and the bumps under each wheel; absent: 0 */
  under?: readonly number[];
  walls: readonly Wall[];
}

const SUBSTEPS = 4;
const ITERATIONS = 6;
/** Moment of inertia about the long axis (m² per kg): the wheels' share of it is the larger. */
const ROLL = 0.2;
/** Fastest turn (rad/s): the structure takes what would spin it up further. */
const MAX_SPIN = 11;
/** Drag area (m²) of a car that no longer points where it flies. */
const DRAG_AREA = 1.6;
/** Damping of a wheel's spring, how far (m) it can be pressed in, and how far it hangs out: until its spring no longer pushes, as on
 * its wheels (suspension.ts), so that nothing jumps when a car passes from one to the other. */
const WHEEL_DAMPING = 8000;
const BUMP = 0.07;
const DROOP = 0.01;
/** Spin-down (rad/s²) of a wheel that runs free, and with the brakes locked: the car is broken or on its roof, or has
 * not come back onto its wheels in HOP seconds. */
const WHEEL_DRAG = 15;
const WHEEL_LOCK = 2000;
const HOP = 1.5;
/** Restitution of bodywork on the road and on a wall. */
const BOUNCE = { ground: 0.18, wall: 0.12 } as const;
/** Depth (m) over which a barrier and the car's structure give way, the force (N) per point there, and what stays in. */
const CRUSH = 0.35;
const CRUSH_FORCE = 170_000;
const EMBEDDED = 0.12;
const WALL_FRICTION = 0.4;
const TYRE_WALL_FRICTION = 0.8;
/** A touch slower than this (m/s) is no hit: scraping along, or the car's own weight. */
const HIT_SPEED = 1;
/** A barrier's blow counts for more than its impulse: the damage limits were set for walls that threw a car back. */
const WALL_BLOW = 1.15;
/** Seconds without a hit that end a blow. */
const BLOW_GAP = 0.04;
/** … and that end a hit: its blows do the damage of one. */
const HIT_GAP = 0.25;
/** Below this (m/s, rad/s) for REST seconds the car lies still; at the latest after LONGEST seconds. */
const STILL = 0.35;
export const REST = 0.5;
const LONGEST = 20;

/** Points of the bodywork that can touch something: left, height over the road, forward. */
const POINTS: readonly (readonly [number, number, number])[] = [
  [0, 0.25, 2.95], [0.95, 0.12, 3.0], [-0.95, 0.12, 3.0], // nose and front wing
  [0.7, 0.045, 1.15], [-0.7, 0.045, 1.15], [0.7, 0.045, -1.2], [-0.7, 0.045, -1.2], // floor
  [0.68, 0.58, 0.7], [-0.68, 0.58, 0.7], [0.45, 0.55, -1.0], [-0.45, 0.55, -1.0], // sidepods
  [0.2, 0.9, 0.7], [-0.2, 0.9, 0.7], [0, 0.97, -0.2], // halo and airbox
  [0.52, 0.95, -2.2], [-0.52, 0.95, -2.2], [0.4, 0.12, -2.3], [-0.4, 0.12, -2.3], // rear wing and diffuser
];

/** How much of each of them is metal: the titanium halo, roll hoop and skids between carbon. Estimates. The stump of a corner is all metal. */
const METAL = [0.1, 0.1, 0.1, 0.5, 0.5, 0.5, 0.5, 0.05, 0.05, 0.05, 0.05, 1, 1, 0.8, 0.1, 0.1, 0.3, 0.3];
/** Less than this (W) shows nothing. */
const FAINT = 300;

interface Contact {
  /** place in POINTS, behind them the stump of each corner (−1: a tyre) */
  part: number;
  /** from the centre of mass */
  rx: number;
  ry: number;
  rz: number;
  nx: number;
  ny: number;
  nz: number;
  depth: number;
  friction: number;
  bounce: number;
  /** impulse (N·s) it can give at most in a substep */
  limit: number;
  /** wheel that rubs here, and the way its tread runs (−1: bodywork) */
  wheel: number;
  tx: number;
  ty: number;
  tz: number;
  /** speed apart it aims at, speed it came in with, impulses so far */
  aim: number;
  came: number;
  push: number;
  rub: number;
}

/** A car as a rigid body: position and speed of its centre of mass, its turn, and how impulses change them. */
class Body {
  cx: number;
  cy: number;
  cz: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  m: Matrix3;
  readonly mass: number;
  /** about the lateral, vertical and long axis */
  readonly inertia: readonly [number, number, number];
  /** a car on its wheels only moves and turns in the plane */
  readonly free: boolean;

  constructor(readonly car: CarPhysicsState, readonly spec: CarSpec, free = !!car.internal.wreck) {
    const w = car.internal.wreck;
    this.mass = carMass(car, spec);
    this.inertia = [PITCH_INERTIA * this.mass, carInertia(car, spec, this.mass), ROLL * this.mass];
    this.free = free;
    this.m = matrixOf(car);
    const h = spec.cgHeight;
    this.cx = car.x + this.m[1] * h;
    this.cy = (w?.lift ?? 0) + this.m[4] * h;
    this.cz = car.z + this.m[7] * h;
    this.vx = car.vx;
    this.vy = w?.vy ?? 0;
    this.vz = car.vz;
    this.wx = w?.wx ?? 0;
    this.wy = w?.wy ?? car.yawRate;
    this.wz = w?.wz ?? 0;
  }

  /** A point of the car (left, height over the road, forward) from the centre of mass, in the world. */
  arm(x: number, y: number, z: number): [number, number, number] {
    const m = this.m, h = y - this.spec.cgHeight;
    return [m[0] * x + m[1] * h + m[2] * z, m[3] * x + m[4] * h + m[5] * z, m[6] * x + m[7] * h + m[8] * z];
  }

  /** Turn a moment about the world's axes into the turning rate it gives, or (`back`) a rate into its moment. */
  spin(x: number, y: number, z: number, back = false): [number, number, number] {
    const m = this.m;
    if (!this.free) return [0, back ? y * this.inertia[1] : y / this.inertia[1], 0];
    const l = [m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z];
    for (let i = 0; i < 3; i++) l[i] = back ? l[i] * this.inertia[i] : l[i] / this.inertia[i];
    return [m[0] * l[0] + m[1] * l[1] + m[2] * l[2], m[3] * l[0] + m[4] * l[1] + m[5] * l[2], m[6] * l[0] + m[7] * l[1] + m[8] * l[2]];
  }

  velocity(rx: number, ry: number, rz: number): [number, number, number] {
    return [this.vx + this.wy * rz - this.wz * ry, this.vy + this.wz * rx - this.wx * rz, this.vz + this.wx * ry - this.wy * rx];
  }

  push(rx: number, ry: number, rz: number, jx: number, jy: number, jz: number): void {
    this.vx += jx / this.mass;
    if (this.free) this.vy += jy / this.mass;
    this.vz += jz / this.mass;
    const [wx, wy, wz] = this.spin(ry * jz - rz * jy, rz * jx - rx * jz, rx * jy - ry * jx);
    this.wx += wx;
    this.wy += wy;
    this.wz += wz;
  }

  /** Speed (m/s) an impulse of 1 N·s along (ex, ey, ez) gives the point there. */
  give(rx: number, ry: number, rz: number, ex: number, ey: number, ez: number): number {
    const [wx, wy, wz] = this.spin(ry * ez - rz * ey, rz * ex - rx * ez, rx * ey - ry * ex);
    const level = this.free ? 1 : ex * ex + ez * ez;
    return level / this.mass + ex * (wy * rz - wz * ry) + ey * (wz * rx - wx * rz) + ez * (wx * ry - wy * rx);
  }

  /** Write the motion back into the car. */
  store(): void {
    const { car, spec, m } = this;
    const w = car.internal.wreck;
    car.x = this.cx - m[1] * spec.cgHeight;
    car.z = this.cz - m[7] * spec.cgHeight;
    car.vx = this.vx;
    car.vz = this.vz;
    car.yawRate = clamp(this.wy, -6, 6);
    if (w) {
      w.lift = this.cy - m[4] * spec.cgHeight;
      w.vy = this.vy;
      w.wx = this.wx;
      w.wy = this.wy;
      w.wz = this.wz;
      Object.assign(car, attitudeOf(m));
    }
    refreshDerived(car);
  }
}

const torn = (car: CarPhysicsState, wheel: number): boolean => (((car.torn ?? 0) >> wheel) & 1) === 1;

export const newWreck = (cause: WreckCause): Wreck => ({
  cause, lift: 0, vy: 0, wx: 0, wy: 0, wz: 0, blow: 0, wheels: [0, 0, 0, 0], left: 0, forward: 0, dealt: 0, quiet: 0, still: 0, age: 0, over: false, rubs: [],
});

/** Let a car go from its wheels, with the motion its springs had. */
export function startWreck(car: CarPhysicsState, spec: CarSpec, cause: WreckCause): Wreck {
  const state = car.internal.suspension;
  const m = matrixOf(car);
  const pitchRate = state?.pitchRate ?? 0, rollRate = state?.rollRate ?? 0;
  const cos = Math.cos(car.yaw), sin = Math.sin(car.yaw);
  const wreck: Wreck = {
    ...newWreck(cause), lift: state?.heave ?? 0, vy: state?.heaveRate ?? 0,
    // noses up: about the axis to its right; rolls right: about the way it points
    wx: -pitchRate * cos + rollRate * m[2], wy: car.yawRate + rollRate * m[5], wz: pitchRate * sin + rollRate * m[8],
  };
  if (state) state.heave = state.heaveRate = state.pitchRate = state.rollRate = 0;
  car.internal.wreck = wreck;
  car.drs.open = false;
  car.gLat = car.gLong = car.internal.accelLat = car.internal.accelLong = 0;
  return wreck;
}

/** Mass (kg) an upward push at a point of the car (left, height over the road, forward) has to move. */
export function heft(car: CarPhysicsState, spec: CarSpec, at: readonly [number, number, number]): number {
  const body = new Body(car, spec, true);
  return 1 / body.give(...body.arm(...at), 0, 1, 0);
}

/** Throw a point of a car off its wheels upwards at `speed` (m/s). */
export function kick(car: CarPhysicsState, spec: CarSpec, at: readonly [number, number, number], speed: number): void {
  const body = new Body(car, spec);
  body.push(...body.arm(...at), 0, speed * heft(car, spec, at), 0);
  body.store();
}

/** It stands on its wheels: at rest, or level, down on the road, turning no more than springs can catch, and nothing
 * hit it for a moment. */
export function standing(car: CarPhysicsState): boolean {
  const w = car.internal.wreck;
  if (!w || w.over) return false;
  const up = uprightness(car);
  return w.still >= REST ? up > 0.9 : w.quiet > 0.15 && up > 0.98 && Math.abs(w.lift) < 0.05 && Math.abs(w.vy) < 0.5 && Math.hypot(w.wx, w.wz) < 0.7;
}

/** Back on its wheels: the springs go on from the pose it has. */
export function endWreck(car: CarPhysicsState, spec: CarSpec): void {
  const w = car.internal.wreck;
  if (!w) return;
  const state = car.internal.suspension;
  if (state) {
    const cos = Math.cos(car.yaw), sin = Math.sin(car.yaw);
    state.heave = w.lift;
    state.heaveRate = w.vy;
    state.pitchRate = -(w.wx * cos - w.wz * sin);
    state.rollRate = w.wx * sin + w.wz * cos;
    // the wheels on the road have come to rest there, one still in the air goes with the body
    state.wheels.forEach((wheel, i) => {
      wheel.rate = wheel.load > 0 ? 0 : state.heaveRate + wheelZ(spec, i) * state.pitchRate + wheelX(i) * state.rollRate;
      // (its tyre does not go on from the bend it had before the flight)
      wheel.bendX = wheel.bendY = wheel.taken = 0;
    });
  }
  car.internal.wreck = null;
}

/** Take the blow that has just ended (null: none, or still being taken); `earlier`: what the same hit gave before it. */
export function takeBlow(car: CarPhysicsState): { impulse: number; earlier: number; wheels: Four<number>; left: number; forward: number } | null {
  const w = car.internal.wreck;
  if (!w || w.blow <= 0 || w.quiet < BLOW_GAP) return null;
  const out = { impulse: w.blow, earlier: w.dealt, wheels: w.wheels, left: w.left / w.blow, forward: w.forward / w.blow };
  w.dealt += w.blow;
  w.blow = w.left = w.forward = 0;
  w.wheels = [0, 0, 0, 0];
  return out;
}

/** Count an impulse (N·s) that hit the car at an arm from its centre of mass. */
function hurt(body: Body, j: number, rx: number, ry: number, rz: number, wheel: number): void {
  const w = body.car.internal.wreck, m = body.m;
  if (!w) return;
  if (w.quiet > HIT_GAP) w.dealt = 0;
  w.blow += j;
  w.left += j * (m[0] * rx + m[3] * ry + m[6] * rz);
  w.forward += j * (m[2] * rx + m[5] * ry + m[8] * rz);
  if (wheel >= 0) w.wheels[wheel] += j;
  w.quiet = 0;
}

/** Points that touch the ground or a wall now, or (wheels) press their springs, which act at once. */
function contacts(body: Body, place: Place, h: number): Contact[] {
  const { car, spec, m, cx, cy, cz } = body;
  const out: Contact[] = [];
  const add = (r: readonly number[], nx: number, ny: number, nz: number, depth: number, more: Pick<Contact, 'friction' | 'bounce' | 'limit'>, part: number, wheel = -1, t: readonly number[] = [0, 0, 0]): void => {
    out.push({ part, rx: r[0], ry: r[1], rz: r[2], nx, ny, nz, depth, ...more, wheel, tx: t[0], ty: t[1], tz: t[2], aim: 0, came: 0, push: 0, rub: 0 });
  };
  const near = place.walls.map((wall) => wall.nx * cx + wall.nz * cz - wall.d).map((gap) => gap > -4);
  POINTS.forEach(([x, y, z], part) => {
    const r = body.arm(x, y, z);
    const low = -(cy + r[1]);
    if (low > 0) add(r, 0, 1, 0, low, { friction: place.hull, bounce: BOUNCE.ground, limit: Infinity }, part);
    place.walls.forEach((wall, i) => {
      if (!near[i]) return;
      const depth = wall.nx * (cx + r[0]) + wall.nz * (cz + r[2]) - wall.d;
      if (depth > 0) add(r, -wall.nx, 0, -wall.nz, depth, { friction: WALL_FRICTION, bounce: BOUNCE.wall, limit: depth < CRUSH ? CRUSH_FORCE * h : Infinity }, part);
    });
  });
  const weight = (i: number): number => (body.mass * G * (i < 2 ? spec.cgToRear : spec.cgToFront)) / (2 * spec.wheelbase);
  const state = car.internal.suspension;
  for (let i = 0; i < 4; i++) {
    const wheel = state?.wheels[i];
    if (torn(car, i)) {
      // what is left of the corner drags along; the wheel hangs on its tethers
      const r = body.arm(wheelX(i) * 0.75, 0.12, wheelZ(spec, i));
      const low = -(cy + r[1]);
      if (low > 0) add(r, 0, 1, 0, low, { friction: place.hull, bounce: BOUNCE.ground, limit: Infinity }, POINTS.length + i);
      if (wheel) wheel.load = 0;
      continue;
    }
    const hub = body.arm(wheelX(i), spec.wheelRadius, wheelZ(spec, i));
    // the point of the tyre furthest along (dx, dy, dz), and the way the tread runs there
    const reach = (dx: number, dy: number, dz: number): [number[], number[], number] => {
      const along = dx * m[0] + dy * m[3] + dz * m[6];
      let ex = dx - along * m[0], ey = dy - along * m[3], ez = dz - along * m[6];
      const flat = Math.hypot(ex, ey, ez);
      const k = flat > 1e-3 ? 1 / flat : 0;
      ex *= k; ey *= k; ez *= k;
      const side = Math.sign(along) * tyreHalf(i) * Math.min(1, Math.abs(along) * 8);
      const R = spec.wheelRadius;
      return [
        [hub[0] + ex * R + side * m[0], hub[1] + ey * R + side * m[3], hub[2] + ez * R + side * m[6]],
        // axle × arm: a wheel rolling forward moves its lowest point back
        [m[3] * ez - m[6] * ey, m[6] * ex - m[0] * ez, m[0] * ey - m[3] * ex], flat,
      ];
    };
    const [r, t, flat] = reach(0, -1, 0);
    const under = place.under?.[i] ?? 0, deep = under - (cy + r[1]);
    if (wheel) wheel.height = under;
    if (deep > -DROOP) {
      const vy = body.velocity(r[0], r[1], r[2])[1];
      // upright it stands on its spring, on its side on its face
      const spring = clamp((weight(i) + spec.springRate * deep - WHEEL_DAMPING * vy) * flat, 0, 60_000);
      if (spring > 0) {
        body.push(r[0], r[1], r[2], 0, spring * h, 0);
        add(r, 0, 1, 0, deep - BUMP * flat, { friction: place.tyre, bounce: BOUNCE.ground, limit: Infinity }, -1, i, t);
        out[out.length - 1].push = spring * h;
      } else if (deep > BUMP) add(r, 0, 1, 0, deep - BUMP, { friction: place.tyre, bounce: BOUNCE.ground, limit: Infinity }, -1, i, t);
      if (wheel) wheel.load = spring;
    } else if (wheel) wheel.load = 0;
    if (wheel) wheel.compression = clamp(deep, -DROOP, BUMP);
    place.walls.forEach((wall, k) => {
      if (!near[k]) return;
      const [q, run] = reach(wall.nx, 0, wall.nz);
      const depth = wall.nx * (cx + q[0]) + wall.nz * (cz + q[2]) - wall.d;
      if (depth > 0) add(q, -wall.nx, 0, -wall.nz, depth, { friction: TYRE_WALL_FRICTION, bounce: BOUNCE.wall, limit: depth < CRUSH / 2 ? CRUSH_FORCE * h : Infinity }, -1, i, run);
    });
  }
  return out;
}

/** Stop every touching point and rub along it, by impulses in turn until they agree. */
function solve(body: Body, list: Contact[], omega: number[]): void {
  const { spec } = body;
  for (const c of list) {
    const v = body.velocity(c.rx, c.ry, c.rz);
    c.came = v[0] * c.nx + v[1] * c.ny + v[2] * c.nz;
    c.aim = c.came < -HIT_SPEED && c.limit === Infinity ? -c.bounce * c.came : 0;
  }
  for (let n = 0; n < ITERATIONS; n++) {
    for (const c of list) {
      if (c.depth > 0) {
        const v = body.velocity(c.rx, c.ry, c.rz);
        const out = v[0] * c.nx + v[1] * c.ny + v[2] * c.nz;
        // (a wheel's contact starts from what its spring gives)
        const give = body.give(c.rx, c.ry, c.rz, c.nx, c.ny, c.nz);
        const j = clamp(c.push + (c.aim - out) / give, 0, c.limit) - c.push;
        if (j > 0 || c.wheel < 0 || c.ny === 0) {
          c.push += j;
          body.push(c.rx, c.ry, c.rz, j * c.nx, j * c.ny, j * c.nz);
        }
      }
      const room = c.friction * c.push - c.rub;
      if (room <= 0) continue;
      const v = body.velocity(c.rx, c.ry, c.rz);
      const run = c.wheel >= 0 ? omega[c.wheel] * spec.wheelRadius : 0;
      let sx = v[0] + run * c.tx, sy = v[1] + run * c.ty, sz = v[2] + run * c.tz;
      const off = sx * c.nx + sy * c.ny + sz * c.nz;
      sx -= off * c.nx; sy -= off * c.ny; sz -= off * c.nz;
      const slip = Math.hypot(sx, sy, sz);
      if (slip < 1e-6) continue;
      sx /= slip; sy /= slip; sz /= slip;
      const tread = c.wheel >= 0 ? sx * c.tx + sy * c.ty + sz * c.tz : 0;
      const give = body.give(c.rx, c.ry, c.rz, sx, sy, sz) + (tread * tread * spec.wheelRadius ** 2) / WHEEL_INERTIA;
      const j = Math.min(room, slip / give);
      c.rub += j;
      body.push(c.rx, c.ry, c.rz, -j * sx, -j * sy, -j * sz);
      if (c.wheel >= 0) omega[c.wheel] -= (j * tread * spec.wheelRadius) / WHEEL_INERTIA;
    }
  }
}

/** One simulation step of a car off its wheels. */
export function stepWreck(car: CarPhysicsState, spec: CarSpec, place: Place, dt: number): void {
  const w = car.internal.wreck;
  if (!w || w.still >= REST) return;
  w.age += dt;
  w.quiet += dt;
  const body = new Body(car, spec);
  const wheels = car.internal.suspension?.wheels;
  const omega = [0, 1, 2, 3].map((i) => wheels?.[i].omega ?? 0);
  const slowing = w.over || w.age > HOP || car.damage.suspension >= 1 ? WHEEL_LOCK : WHEEL_DRAG;
  const h = dt / SUBSTEPS;
  const rubs = new Map<number, Rub>();
  for (let n = 0; n < SUBSTEPS; n++) {
    const air = Math.max(0, 1 - ((0.5 * AIR_DENSITY * DRAG_AREA * Math.hypot(body.vx, body.vy, body.vz)) / body.mass) * h);
    body.vx = body.vx * air + place.ax * h;
    body.vy = body.vy * air - (G + (place.bend ?? 0)) * h;
    body.vz = body.vz * air + place.az * h;
    for (let i = 0; i < 4; i++) omega[i] = moveToward(omega[i], 0, slowing * h);
    const list = contacts(body, place, h);
    solve(body, list, omega);
    let up = 0;
    const inward = place.walls.map(() => 0);
    for (const c of list) {
      if (c.depth > 0 && c.came < -HIT_SPEED) hurt(body, (c.ny === 0 ? WALL_BLOW : 1) * Math.hypot(c.push, c.rub), c.rx, c.ry, c.rz, c.wheel);
      if (c.ny > 0) {
        up = Math.max(up, c.depth - 0.005);
        if (c.part < 0 || c.rub <= 0) continue;
        const [vx, , vz] = body.velocity(c.rx, c.ry, c.rz);
        const power = (rubs.get(c.part)?.power ?? 0) + (c.rub * Math.hypot(vx, vz)) / dt;
        rubs.set(c.part, { x: body.cx + c.rx, z: body.cz + c.rz, power, metal: METAL[c.part] ?? 1 });
      } else {
        const wall = place.walls.findIndex((o) => o.nx === -c.nx && o.nz === -c.nz);
        inward[wall] = Math.max(inward[wall], c.depth - EMBEDDED);
      }
    }
    // the turning momentum stays while the body turns
    const turning = body.spin(body.wx, body.wy, body.wz, true);
    const fast = Math.hypot(body.wx, body.wy, body.wz);
    const held = fast > MAX_SPIN ? MAX_SPIN / fast : 1;
    body.m = turned(body.m, body.wx * h * held, body.wy * h * held, body.wz * h * held);
    [body.wx, body.wy, body.wz] = body.spin(turning[0] * held, turning[1] * held, turning[2] * held);
    body.cx += body.vx * h;
    body.cy += body.vy * h + 0.2 * up;
    body.cz += body.vz * h;
    place.walls.forEach((wall, i) => {
      // out of the barrier: what is past the crush zone at once, the rest slowly
      const back = Math.max(inward[i] - (CRUSH - EMBEDDED), Math.min(inward[i], 2 * h));
      if (back <= 0) return;
      body.cx -= wall.nx * back;
      body.cz -= wall.nz * back;
    });
  }
  body.store();
  w.rubs = [...rubs.values()].filter(({ power }) => power > FAINT).map((rub) => ({ ...rub, x: rub.x - car.x, z: rub.z - car.z }));
  wheels?.forEach((wheel, i) => {
    wheel.omega = omega[i];
    wheel.spin += omega[i] * dt;
    wheel.slip = wheel.spray = wheel.water = 0;
  });
  // locked wheels on the road smoke; nothing else about the tyres means anything now
  car.slipAngleFront = car.slipAngleRear = car.slipRatio = 0;
  car.lockup = car.speed > 3 && wheels?.some((wheel) => wheel.load > 0 && wheel.omega === 0) ? 1 : 0;
  car.impact = Math.max(car.impact * Math.exp(-5 * dt), w.quiet < dt ? w.blow : 0);
  if (uprightness(car) < 0) w.over = true;
  const calm = Math.hypot(body.vx, body.vy, body.vz) < STILL && Math.hypot(body.wx, body.wy, body.wz) < STILL;
  w.still = w.age > LONGEST ? REST : calm && w.age > REST ? w.still + dt : 0;
  if (w.still < REST) return;
  car.vx = car.vz = car.yawRate = w.vy = w.wx = w.wy = w.wz = car.lockup = 0;
  w.rubs = [];
  refreshDerived(car);
}

/** Weight and friction (0..1) of a car that is only shown, and how much higher (m) than its lowest point one still touches the ground. */
const SHOWN = { weight: 850 * G, friction: 0.4, reach: 0.03 } as const;

/**
 * The same for a car that somebody else moves, from how it lies and its speed alone: the points of its body that touch the ground
 * share its weight. The host of an online race does not send what it worked out.
 */
export function rubsSeen(pose: Parameters<typeof matrixOf>[0], lift: number, speed: number): Rub[] {
  const m = matrixOf(pose);
  const points = POINTS.map(([x, y, z], part) => ({ x: m[0] * x + m[1] * y + m[2] * z, y: lift + m[3] * x + m[4] * y + m[5] * z, z: m[6] * x + m[7] * y + m[8] * z, metal: METAL[part] }));
  const low = Math.min(...points.map(({ y }) => y));
  const down = low < 2 * SHOWN.reach ? points.filter(({ y }) => y < low + SHOWN.reach) : [];
  const power = (SHOWN.friction * SHOWN.weight * speed) / Math.max(1, down.length);
  return power > FAINT ? down.map(({ x, z, metal }) => ({ x, z, power, metal })) : [];
}

/** Corners a car can touch another one with: its bodywork and four points round each wheel. */
function corners(spec: CarSpec, car: CarPhysicsState): (readonly [number, number, number])[] {
  const R = spec.wheelRadius * 0.9;
  const out = [...POINTS];
  for (let i = 0; i < 4; i++) {
    if (torn(car, i)) continue;
    const x = wheelX(i), z = wheelZ(spec, i);
    out.push([x, spec.wheelRadius, z + R], [x, spec.wheelRadius, z - R], [x, spec.wheelRadius - R, z], [x, spec.wheelRadius + R, z]);
  }
  return out;
}

const PAIR_FRICTION = 0.4;
const PAIR_BOUNCE = 0.15;

/**
 * Contact of two cars of which at least one is off its wheels: every corner of either that is inside a part of the
 * other is pushed out through the face it came in by. The car on its wheels takes the level part. Returns the largest
 * impulse (N·s) and writes where into `contact`.
 */
export function collideWreck(a: CarPhysicsState, specA: CarSpec, b: CarPhysicsState, specB: CarSpec, contact: { x: number; z: number }): number {
  const A = new Body(a, specA), B = new Body(b, specB);
  if (Math.hypot(A.cx - B.cx, A.cy - B.cy, A.cz - B.cz) > 6.2) return 0;
  let worst = 0;
  let deepest = 0, ox = 0, oy = 0, oz = 0;
  for (const [P, Q] of [[A, B], [B, A]]) {
    const m = Q.m;
    for (const point of corners(P.spec, P.car)) {
      const r = P.arm(...point);
      const px = P.cx + r[0], py = P.cy + r[1], pz = P.cz + r[2];
      const qx = px - Q.cx, qy = py - Q.cy, qz = pz - Q.cz;
      const lx = m[0] * qx + m[3] * qy + m[6] * qz, ly = m[1] * qx + m[4] * qy + m[7] * qz + Q.spec.cgHeight, lz = m[2] * qx + m[5] * qy + m[8] * qz;
      if (Math.abs(lx) > 1 || Math.abs(lz) > 3.1 || ly < 0 || ly > 1) continue;
      const v = P.velocity(...r), u = Q.velocity(qx, qy, qz);
      const dx = v[0] - u[0], dy = v[1] - u[1], dz = v[2] - u[2];
      const inX = m[0] * dx + m[3] * dy + m[6] * dz, inY = m[1] * dx + m[4] * dy + m[7] * dz, inZ = m[2] * dx + m[5] * dy + m[8] * dz;
      for (const box of hullOf(Q.spec)) {
        if (box.wheel !== undefined && torn(Q.car, box.wheel)) continue;
        const face = (off: number, half: number, speed: number): [number, number, number] => {
          // back through the face it came in by; hardly moving, through the nearer one
          const side = Math.abs(speed) > 0.5 ? -Math.sign(speed) : off < 0 ? -1 : 1;
          return [half - side * off, side, Math.abs(speed)];
        };
        const middle = (box.lo + box.hi) / 2;
        if (Math.abs(lx - box.x) >= box.hx || Math.abs(ly - middle) >= box.hi - middle || Math.abs(lz - box.z) >= box.hz) continue;
        const faces = [face(lx - box.x, box.hx, inX), face(ly - middle, box.hi - middle, inY), face(lz - box.z, box.hz, inZ)];
        let k = 0;
        for (let i = 1; i < 3; i++) if (faces[i][0] / Math.max(0.5, faces[i][2]) < faces[k][0] / Math.max(0.5, faces[k][2])) k = i;
        const [depth, side] = faces[k];
        const nx = side * m[k], ny = side * m[3 + k], nz = side * m[6 + k];
        const closing = dx * nx + dy * ny + dz * nz;
        if (depth > deepest) {
          deepest = depth;
          const sign = P === A ? 1 : -1;
          ox = sign * nx; oy = sign * ny; oz = sign * nz;
        }
        if (closing >= 0) break;
        const j = (-(1 + PAIR_BOUNCE) * closing) / (P.give(...r, nx, ny, nz) + Q.give(qx, qy, qz, nx, ny, nz));
        let sx = dx - closing * nx, sy = dy - closing * ny, sz = dz - closing * nz;
        const slip = Math.hypot(sx, sy, sz) || 1;
        sx /= slip; sy /= slip; sz /= slip;
        const f = Math.min(PAIR_FRICTION * j, slip / (P.give(...r, sx, sy, sz) + Q.give(qx, qy, qz, sx, sy, sz)));
        const jx = j * nx - f * sx, jy = j * ny - f * sy, jz = j * nz - f * sz;
        P.push(...r, jx, jy, jz);
        Q.push(qx, qy, qz, -jx, -jy, -jz);
        if (closing < -HIT_SPEED) {
          hurt(P, j, ...r, -1);
          hurt(Q, j, qx, qy, qz, box.wheel ?? -1);
        }
        for (const { car } of [A, B]) if (car.internal.wreck) car.internal.wreck.still = 0;
        if (j > worst) {
          worst = j;
          contact.x = px;
          contact.z = pz;
        }
        break;
      }
    }
  }
  if (deepest <= 0) return 0;
  const share = A.free && B.free ? 0.5 : 1;
  const back = Math.min(deepest, 0.1) * share;
  // the one off its wheels gives way; the other only along the road
  if (A.free) { A.cx += ox * back; A.cy += oy * back; A.cz += oz * back; }
  if (B.free) { B.cx -= ox * back; B.cy -= oy * back; B.cz -= oz * back; }
  A.store();
  B.store();
  a.impact = Math.max(a.impact, worst);
  b.impact = Math.max(b.impact, worst);
  return worst;
}
