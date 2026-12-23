/**
 * The car's up and down (supernova/dynamics/race.ts): gravity on body and wheels at all times, the road only ever pushes a tyre,
 * crests lighten and dips press.
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_ASSISTS, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import type { ControlInput, PhysicsEnv } from '../src/core/types';
import { G } from '../src/core/math';
import { createCarPhysics, createCarSpec, rideAlong, stepCarPhysics } from '../src/physics/index';
import type { WheelRoad } from '../src/physics/types';
import { FILM_GRID } from '../src/data/filmGrid';
import { UNSPRUNG } from '../src/supernova/dynamics/race';
import { endWreck, standing as standingAgain, startWreck, stepWreck } from '../src/physics/wreck';
import { levelRoad } from './wheelRoadFixture';

const spec = createCarSpec(FILM_GRID.teams[0], DEFAULT_SETUP);
const COAST = { steer: 0, throttle: 0, brake: 1, shiftUp: false, shiftDown: false, drs: false, overtakeHeld: false } as unknown as ControlInput;
const env = (wheelRoad: WheelRoad): PhysicsEnv => ({ wheelRoad, rubber: 0, trackTemp: 30, assists: DEFAULT_ASSISTS, assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 0, damageMultiplier: 0 }) as unknown as PhysicsEnv;
const standing = () => {
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'medium', 50, spec);
  for (let i = 0; i < 240; i++) stepCarPhysics(car, spec, COAST, env(levelRoad()), SIM_DT);
  return car;
};
type Car = ReturnType<typeof standing>;
const mass = (car: Car) => spec.mass + car.fuelKg;
const weigh = (car: Car) => car.internal.suspension!.wheels.reduce((sum, w) => sum + w.load, 0);
/** Lowest point of each tyre over the road (m): where the body is, and how far the wheel hangs out of it. */
const gaps = (car: Car) => car.internal.suspension!.wheels.map((w, i) =>
  w.compression + car.internal.suspension!.heave + (i < 2 ? spec.cgToFront : -spec.cgToRear) * car.pitch + (i % 2 ? -.5 : .5) * spec.trackWidth * car.roll - w.height);

describe('gravity', () => {
  test('a car at rest presses on the road with its weight, and stays where it is', () => {
    const car = standing(), { heave } = car.internal.suspension!;
    expect(weigh(car) / (mass(car) * G)).toBeCloseTo(1, 3);
    expect(Math.abs(heave)).toBeLessThan(5e-4);
    expect(Math.max(...gaps(car).map(Math.abs))).toBeLessThan(1e-9);
  });

  test('let go in the air it falls as the closed form says, its tyres with it, and comes to rest on its wheels', () => {
    const car = standing(), state = car.internal.suspension!, height = .5;
    state.heave += height;
    for (const w of state.wheels) w.load = 0; // (its springs let the wheels down in the first moment)
    // All of it falls: body and wheels, weighed together. A tyre off the road is round, so its hub is so much higher.
    const middle = () => {
      const s = car.internal.suspension!, free = mass(car) * G / 4 / 1_200_000, hub = s.wheels.reduce((sum, w, i) => sum + gaps(car)[i] + (w.load > 0 ? 0 : free), 0) / 4;
      return ((mass(car) - 4 * UNSPRUNG) * s.heave + 4 * UNSPRUNG * hub) / mass(car);
    };
    const start = middle();
    let t = 0, worst = 0, landed = 0, hardest = 0;
    while (t < 3) {
      stepCarPhysics(car, spec, COAST, env(levelRoad()), SIM_DT);
      t += SIM_DT;
      if (!landed && weigh(car) > 0) landed = t;
      if (!landed) worst = Math.max(worst, Math.abs(start - middle() - G * t * t / 2));
      hardest = Math.max(hardest, weigh(car));
      expect(Math.min(...gaps(car))).toBeGreaterThan(-1e-9);
    }
    // 1 % of the fall, and the tyres down when they should be: half a metre less what they hang out.
    expect(worst).toBeLessThan(.01 * height);
    expect(landed).toBeGreaterThan(Math.sqrt(2 * (height - .015) / G) - SIM_DT);
    expect(landed).toBeLessThan(Math.sqrt(2 * height / G) + 2 * SIM_DT);
    expect(hardest).toBeGreaterThan(4 * mass(car) * G);
    expect(weigh(car) / (mass(car) * G)).toBeCloseTo(1, 2);
    expect(Math.abs(car.internal.suspension!.heave)).toBeLessThan(1e-3);
  });

  test('a crest takes load off and a dip adds it, by the bend of the road; past 1 g the wheels leave it', () => {
    for (const bend of [-6, 6]) {
      const car = standing(), road = { ...levelRoad(), bend: [bend, bend] as const };
      for (let i = 0; i < 240; i++) stepCarPhysics(car, spec, COAST, env(road), SIM_DT);
      expect(weigh(car) / (mass(car) * (G + bend))).toBeCloseTo(1, 2);
    }
    const car = standing(), road = { ...levelRoad(), bend: [-G - 3, -G - 3] as const };
    for (let i = 0; i < 60; i++) stepCarPhysics(car, spec, COAST, env(road), SIM_DT);
    expect(weigh(car)).toBe(0);
    // It flies off the road that falls away under it at 3 m/s² more than gravity: half a second of that, less what the springs gave it.
    expect(Math.min(...gaps(car))).toBeGreaterThan(.3);
    expect(Math.min(...gaps(car))).toBeLessThan(.5);
  });

  test('a car that flew passes back to its springs without a jolt: its height, speed and loads go on from where they were', () => {
    const car = standing();
    startWreck(car, spec, 'kerb').lift = .3;
    const height = () => car.internal.wreck?.lift ?? car.internal.suspension!.heave, open = { tyre: 1.1, hull: .4, ax: 0, az: 0, walls: [] };
    let t = 0, passed = 0, load = 0, fresh = false;
    for (; t < 3; t += SIM_DT) {
      const change = weigh(car) - load;
      load = weigh(car);
      if (car.internal.wreck) stepWreck(car, spec, open, SIM_DT);
      else stepCarPhysics(car, spec, COAST, env(levelRoad()), SIM_DT);
      if (fresh) expect(Math.abs(weigh(car) - load)).toBeLessThan(Math.abs(change)); // (it is being caught: the load falls from step to step)
      fresh = standingAgain(car);
      if (fresh) {
        const h = height(), v = car.internal.wreck!.vy;
        endWreck(car, spec);
        expect(height()).toBe(h);
        expect(car.internal.suspension!.heaveRate).toBe(v);
        passed = t;
      }
      expect(height()).toBeLessThan(.3 - G * Math.min(t, .2) ** 2 / 2 + .02);
    }
    expect(passed).toBeGreaterThan(Math.sqrt(2 * .29 / G));
    expect(car.internal.wreck).toBeNull();
    expect(weigh(car) / (mass(car) * G)).toBeCloseTo(1, 2);
  });

  test('a wheel that drops off a step falls no faster than its spring and gravity throw it, and only then carries again', () => {
    const car = standing(), step = levelRoad(), up = { ...step, patches: step.patches.map((patch, i) => ({ ...patch, height: i === 1 ? .04 : 0 })) as unknown as WheelRoad['patches'] };
    for (let i = 0; i < 240; i++) stepCarPhysics(car, spec, COAST, env(up), SIM_DT);
    const before = gaps(car)[1];
    expect(before).toBeCloseTo(0, 6);
    let longest = 0;
    for (let i = 0; i < 120; i++) {
      stepCarPhysics(car, spec, COAST, env(step), SIM_DT);
      const gap = gaps(car)[1], { load } = car.internal.suspension!.wheels[1];
      expect(gap > 1e-9 && load > 0).toBe(false);
      longest = Math.max(longest, gap);
    }
    expect(longest).toBeGreaterThan(.005);
    expect(gaps(car)[1]).toBeCloseTo(0, 6);
  });
});

test('a car seen online leans no further than its tyres can push it, whatever turn is told of it', () => {
  // 58 m/s over a kerb with its inside wheels. The host tells the turn of the car's nose: here 6 g for half a second, as after a kerb
  const car = standing();
  car.speed = 58;
  let leant = 0, high = 0;
  for (let i = 0; i < 240; i++) {
    const road = levelRoad(), patches = road.patches.map((patch, wheel) => ({ ...patch, height: wheel % 2 && i > 100 && i < 112 ? .05 : 0 })) as unknown as WheelRoad['patches'];
    rideAlong(car, spec, { wheelRoad: { ...road, patches } }, 0, i > 100 && i < 160 ? 1 : .62, SIM_DT);
    leant = Math.max(leant, Math.abs(car.roll));
    high = Math.max(high, ...gaps(car));
  }
  expect(leant).toBeLessThan(.08);
  expect(high).toBeLessThan(.1);
  expect(Math.max(...gaps(car))).toBeLessThan(1e-3);
});
