import type { BuiltTrack } from '../core/types';
import { sampleAt } from '../track/loop';
import { poseAt } from '../track/project';
import { DT, type Vehicle, type Controls } from './contract';
import { sampleMotion } from './motion';
import { Route, contact } from './circuit/route';
import { HALF_WIDTH, pointAt, project, sampleRoad } from './circuit';
import { HALF_LAP, STRAIGHT } from './circuit/profile';
import { assist, createVehicle, steeringLock, stepVehicle } from './dynamics';

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

// Pure pursuit produces controls, never recorded positions. Traffic uses the same solver.
function follow(car: Vehicle, lane: number, s: number, wet: boolean, route?: Route, leader?: Vehicle): Controls {
  const look = route ? clamp(.44 * car.speed, 5, 27) : clamp(.48 * car.speed, 10, 25);
  const aim = route ? poseAt(route.track, s + look, lane) : pointAt(s + look, lane);
  const dx = aim.x - car.x, dz = aim.z - car.z;
  const right = dz * Math.sin(car.yaw) - dx * Math.cos(car.yaw);
  const curvature = 2 * right / Math.max(1, dx * dx + dz * dz);
  const turn = Math.atan(3.4 * curvature) / steeringLock(car.speed);
  let target: number;
  if (route) {
    const plan = wet ? route.wet : route.dry;
    target = Math.min(sampleAt(route.track, plan, s), sampleAt(route.track, plan, s + 3 + .14 * car.speed));
    if (leader) {
      const gap = Math.hypot(leader.x - car.x, leader.z - car.z);
      target = Math.min(target, leader.speed + .52 * (gap - 10 - .55 * car.speed));
    }
  } else {
    const distance = Math.max(0, STRAIGHT - s % HALF_LAP - 18);
    target = Math.min(wet ? 47 : 65, Math.sqrt((wet ? 20 : 28) ** 2 + (wet ? 11 : 22) * distance));
  }
  return {
    throttle: clamp((target - car.speed) * .26, 0, wet ? .32 : route ? .65 : 1),
    brake: clamp((car.speed - target) * .22, 0, .78),
    steer: clamp(turn, -1, 1),
  };
}

export type FieldSize = 1 | 20 | 22;

function lane(i: number, route?: Route): number {
  const offset = route ? 2.65 * .55 : 2.65;
  return i === 0 ? 0 : i % 2 ? offset : -offset;
}

function grid(count: FieldSize, route?: Route) {
  return Array.from({ length: count }, (_, i) => {
    if (route) return route.spawn(i * 24, lane(i, route), 25);
    const start = pointAt(47 + i * 13, lane(i));
    return createVehicle(start.x, start.z, start.yaw, 29);
  });
}

export class Simulation {
  size: FieldSize = 1;
  readonly route?: Route;
  cars: ReturnType<typeof grid> = [];
  private previous: Vehicle[] = [];
  private displayed: Vehicle[] = [];
  private hint = 0;
  auto = true;
  assisted = true;
  wet = false;
  ticks = 0;
  private remainder = 0;
  private readonly surface = (x: number, z: number) => this.route
    ? contact(this.route.track, x, z, this.wet, this.hint) : sampleRoad(x, z, this.wet);

  constructor(track?: BuiltTrack) {
    if (track) this.route = new Route(track);
    this.reset();
  }

  reset(count: FieldSize = this.size) {
    this.size = count;
    this.cars = grid(count, this.route);
    this.previous = structuredClone(this.cars);
    this.displayed = structuredClone(this.cars);
    this.ticks = 0;
    this.remainder = 0;
  }

  get renderTime() {
    return this.ticks ? (this.ticks - 1) * DT + this.remainder : 0;
  }

  get renderCars() {
    const alpha = Math.max(0, this.remainder / DT);
    for (let i = 0; i < this.cars.length; i++) sampleMotion(this.displayed[i], this.previous[i], this.cars[i], alpha);
    return this.displayed;
  }

  advance(seconds: number, controls: Controls) {
    this.remainder += seconds;
    while (this.remainder + 1e-12 >= DT) {
      const lastStep = this.remainder + 1e-12 < 2 * DT;
      for (const [i, car] of this.cars.entries()) {
        if (lastStep) sampleMotion(this.previous[i], car, car, 1);
        const route = this.route;
        const world = route?.project(car);
        const { s, lateral } = world ?? project(car.x, car.z);
        const input = this.auto || i > 0 ? follow(car, lane(i, route), s, this.wet, route, this.cars[i + 1]) : controls;
        const grade = route ? sampleAt(route.track, route.slopes, s) : 0;
        const angle = world ? car.yaw - world.heading : 0;
        this.hint = world?.index ?? 0;
        stepVehicle(car, i > 0 || this.assisted ? assist(car, input) : input, this.surface, grade * Math.cos(angle), grade * Math.sin(angle));
        const limit = world ? Math.min(world.halfWidth + 2, world.wallDistance - 1) : HALF_WIDTH + 2;
        if (Math.abs(lateral) > limit) {
          const offset = Math.sign(lateral) * (limit - .1);
          const speed = Math.min(8, Math.abs(car.speed));
          if (route) Object.assign(car, route.spawn(s, offset, speed));
          else {
            const edge = pointAt(s, offset);
            Object.assign(car, createVehicle(edge.x, edge.z, edge.yaw, speed));
          }
        }
      }
      this.ticks++;
      this.remainder -= DT;
    }
  }
}
