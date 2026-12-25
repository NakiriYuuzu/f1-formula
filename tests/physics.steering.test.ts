/** From a demand to the angle of the front wheels (physics/steering.ts). */
import { describe, expect, test } from 'bun:test';
import { ASSIST_PRESETS, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import type { CarPhysicsState, CarSpec, ControlInput, PhysicsEnv } from '../src/core/types';
import { TEAMS } from '../src/data/teams';
import { createCarPhysics, createCarSpec, demandFor, stepCarPhysics, turnLimit, warmTyres } from '../src/physics/index';
import { levelRoad } from './wheelRoadFixture';

const input = (p: Partial<ControlInput>): ControlInput => ({
  throttle: 0.4, brake: 0, steer: 0, shiftUp: false, shiftDown: false, drsPressed: false, ersCycle: false, limiterToggle: false, overtakeHeld: false, ...p,
});
const env = (): PhysicsEnv => ({
  wheelRoad: levelRoad(), rubber: 0, trackTemp: 30, assists: ASSIST_PRESETS.intermediate, assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 1, damageMultiplier: 0.5, performanceScale: 1,
});

function carAt(speed: number): { spec: CarSpec; car: CarPhysicsState } {
  const spec = createCarSpec(TEAMS[0]!, DEFAULT_SETUP);
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'medium', 50, spec);
  warmTyres(car.tire, 92);
  car.vz = car.vLong = car.speed = speed;
  car.gear = 5;
  return { spec, car };
}

const run = (car: CarPhysicsState, spec: CarSpec, p: Partial<ControlInput>, seconds: number): void => {
  for (let i = 0; i < seconds / SIM_DT; i++) stepCarPhysics(car, spec, input(p), env(), SIM_DT);
};

describe('a demand for turning', () => {
  test('half the demand turns the car about half as fast, at any speed', () => {
    for (const v of [30, 50, 75]) {
      const turn = (steer: number): number => {
        const { spec, car } = carAt(v);
        run(car, spec, { steer }, 1);
        return -car.yawRate / turnLimit(spec, car.vLong);
      };
      expect(turn(0.4)).toBeGreaterThan(0.38);
      expect(turn(0.4)).toBeLessThan(0.58);
      expect(turn(-0.4)).toBeCloseTo(-turn(0.4), 2);
    }
  });

  test('at a crawl it is a share of the lock', () => {
    const { spec, car } = carAt(1);
    run(car, spec, { steer: -0.5, throttle: 0 }, 0.3);
    expect(car.steerAngle).toBeCloseTo(-0.5 * spec.maxSteer, 2);
  });

  test('hands off: a rear that steps out meets opposite lock, and the slide dies', () => {
    const { spec, car } = carAt(50);
    // in a left turn, with the tail well out to the right
    car.vLat = 8;
    car.vx = -8;
    car.yawRate = 0.9;
    run(car, spec, { throttle: 0.2 }, 0.05);
    expect(car.steerAngle).toBeGreaterThan(0.05);
    run(car, spec, { throttle: 0.2 }, 1.2);
    expect(Math.abs(car.yawRate)).toBeLessThan(0.05);
    expect(Math.abs(car.vLat)).toBeLessThan(0.5);
  });

  test('a push on the nose in a bend is over without a swing to the other side', () => {
    // steered by the yaw rate alone it went past by about 5 %, at the 8 Hz a key is tapped with
    for (const v of [42, 61, 81]) {
      const { spec, car } = carAt(v);
      run(car, spec, { steer: 0.6 }, 1.5);
      const pushed = structuredClone(car);
      pushed.yawRate -= 0.05;
      let past = 0;
      for (let i = 0; i < 0.6 / SIM_DT; i++) {
        run(car, spec, { steer: 0.6 }, SIM_DT);
        run(pushed, spec, { steer: 0.6 }, SIM_DT);
        past = Math.max(past, (pushed.yawRate - car.yawRate) / 0.05);
      }
      expect(past).toBeLessThan(0.02);
    }
  });

  test('a controller gets the wheel angle it wants from a player car, and outright from an AI car', () => {
    for (const angle of [-0.05, -0.01, 0.02, 0.06]) {
      const { spec, car } = carAt(45);
      const asked = demandFor(car, spec, angle, 1);
      expect(Math.sign(asked)).toBe(Math.sign(angle));
      expect(Math.abs(asked)).toBeLessThan(1);
      stepCarPhysics(car, spec, input({ steer: asked }), env(), SIM_DT);
      const other = carAt(45).car;
      stepCarPhysics(other, spec, input({ wheel: angle }), env(), SIM_DT);
      expect(car.steerAngle).toBeCloseTo(other.steerAngle, 3);
    }
  });
});
