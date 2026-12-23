/**
 * No jolt that nobody asked for: with the pedals and the wheel held still the car's acceleration never jumps from one step to the
 * next, it runs straight as soon as its front wheels do, and a parked car stays where it is.
 */
import { describe, expect, test } from 'bun:test';
import { ASSIST_PRESETS, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import type { Assists, ControlInput, PhysicsEnv } from '../src/core/types';
import { TEAMS } from '../src/data/teams';
import { createCarPhysics, createCarSpec, stepCarPhysics, warmTyres } from '../src/physics/index';
import type { WheelRoad } from '../src/physics/types';
import { levelRoad } from './wheelRoadFixture';

const spec = createCarSpec(TEAMS[0], DEFAULT_SETUP);
const input = (throttle: number, brake: number, steer: number): ControlInput => ({
  throttle, brake, steer, shiftUp: false, shiftDown: false, drsPressed: false, ersCycle: false, limiterToggle: false, overtakeHeld: false,
});
const env = (assists: Assists = ASSIST_PRESETS.intermediate, wheelRoad: WheelRoad = levelRoad()): PhysicsEnv => ({
  wheelRoad, rubber: 0.3, trackTemp: 30, assists, assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 0, damageMultiplier: 0, performanceScale: 1,
});
const at = (kmh: number) => {
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'medium', 20, spec);
  warmTyres(car.tire, 92);
  for (let i = 0; i < 120 * 40 && car.speed * 3.6 < kmh; i++) stepCarPhysics(car, spec, input(1, 0, 0), env(), SIM_DT);
  return car;
};

/** Largest change in one step of the acceleration along the car (m/s²) and of the nose's (rad/s²), once the inputs have settled. */
function jolts(kmh: number, seconds: number, drive: (t: number, speed: number) => ControlInput): { along: number; nose: number } {
  const car = at(kmh), road = env();
  let { vLong, yawRate } = car, pull = 0, swing = 0, along = 0, nose = 0;
  for (let i = 0; i < seconds * 120; i++) {
    stepCarPhysics(car, spec, drive(i * SIM_DT, car.speed), road, SIM_DT);
    const a = (car.vLong - vLong) / SIM_DT, w = (car.yawRate - yawRate) / SIM_DT;
    if (i > 60) {
      along = Math.max(along, Math.abs(a - pull));
      nose = Math.max(nose, Math.abs(w - swing));
    }
    ({ vLong, yawRate } = car);
    pull = a;
    swing = w;
  }
  return { along, nose };
}

describe('nothing in the car jumps', () => {
  test('through the gears on full throttle, straight on and in a bend', () => {
    expect(jolts(40, 12, () => input(1, 0, 0)).along).toBeLessThan(4);
    const bend = jolts(80, 7, () => input(1, 0, 0.25));
    expect(bend.along).toBeLessThan(4);
    expect(bend.nose).toBeLessThan(2);
  });

  test('off the pedals, from 250 km/h down through the gears', () => {
    const { along, nose } = jolts(250, 8, () => input(0, 0, 0.3));
    expect(along).toBeLessThan(1);
    expect(nose).toBeLessThan(0.5);
  });

  test('as the throttle creeps on and the wheel creeps to its stop', () => {
    expect(jolts(200, 4, (t) => input(t * 0.025, 0, 0.2)).along).toBeLessThan(0.2);
    for (const kmh of [100, 250]) {
      const hold = (speed: number) => Math.max(0, Math.min(1, (kmh / 3.6 - speed) * 0.6 + 0.4));
      expect(jolts(kmh, 8, (t, speed) => input(hold(speed), 0, t / 8)).nose).toBeLessThan(0.3);
    }
  });
});

test('the car runs straight as soon as its front wheels do, and swings back by no more than a tenth', () => {
  for (const kmh of [90, 150, 220, 290]) {
    const car = at(kmh);
    for (let i = 0; i < 120; i++) stepCarPhysics(car, spec, input(0.4, 0, 1), env(), SIM_DT);
    const turning = car.yawRate;
    let straight = 0, since = 0, back = 0;
    for (let i = 0; i < 360; i++) {
      stepCarPhysics(car, spec, input(0.4, 0, 0), env(), SIM_DT);
      if (Math.abs(car.steerAngle) > 1e-3) continue;
      since += SIM_DT;
      if (Math.abs(car.yawRate / turning) > 0.05) straight = since;
      back = Math.max(back, -car.yawRate / turning);
    }
    expect(straight, `${kmh} km/h`).toBeLessThan(0.2);
    expect(back, `${kmh} km/h`).toBeLessThan(0.1);
  }
});

test('a car held by its brakes stays where it stands, on any slope of a circuit', () => {
  for (const [grade, crossGrade] of [[0, 0], [0.12, 0], [-0.1, 0.06], [0, -0.08]]) {
    const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'medium', 20, spec);
    for (let i = 0; i < 1200; i++) stepCarPhysics(car, spec, input(0, 0.4, 0), env(ASSIST_PRESETS.intermediate, { ...levelRoad(), grade, crossGrade }), SIM_DT);
    expect(Math.hypot(car.x, car.z), `${grade} ${crossGrade}`).toBeLessThan(0.005);
    expect(car.speed).toBeLessThan(1e-3);
  }
});
