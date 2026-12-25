/** From a player's steer, or the wheel angle an AI car asks for, to the angle of the front wheels (physics/steering.ts). */
import { describe, expect, test } from 'bun:test';
import { ASSIST_PRESETS, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import type { CarPhysicsState, CarSpec, ControlInput, PhysicsEnv } from '../src/core/types';
import { TEAMS } from '../src/data/teams';
import { createCarPhysics, createCarSpec, lockAt, steerFor, stepCarPhysics, warmTyres } from '../src/physics/index';
import { PEAK_SLIP_RATIO } from '../src/physics/carcass';
import { steer } from '../src/physics/steering';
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

describe('a player\'s steer', () => {
  test('is a share of the lock, the same to either side and whatever the car is doing', () => {
    for (const v of [1, 12, 30, 50, 80]) {
      for (const steer of [-0.3, 0.2]) {
        const { spec, car } = carAt(v);
        run(car, spec, { steer, throttle: 0 }, 0.3);
        expect(car.steerAngle).toBeCloseTo(steer * lockAt(car.speed), 3);
      }
    }
  });

  test('the faster the car, the smaller the lock; it is enough for the hairpin of Monaco', () => {
    for (let v = 1; v < 100; v++) expect(lockAt(v)).toBeLessThanOrEqual(lockAt(v - 1));
    // the original game's 10 degrees at 108 km/h, 4 at 216 and 2.1 at 324
    for (const [v, angle] of [[30, 0.175], [60, 0.07], [90, 0.035]] as const) expect(lockAt(v)).toBeCloseTo(angle, 4);
    // (10.8 m of radius at 50 km/h, and 3 degrees more slip at the front than at the rear)
    expect(lockAt(50 / 3.6)).toBeGreaterThan(Math.atan(3.6 / 10.8) + 0.05);
    expect(lockAt(80)).toBeLessThan(0.05);
  });

  test('half as much turns the car about half as fast', () => {
    for (const v of [30, 50, 75]) {
      const turn = (steer: number): number => {
        const { spec, car } = carAt(v);
        run(car, spec, { steer }, 0.8);
        return -car.yawRate;
      };
      expect(turn(0.25) / turn(0.5)).toBeWithin(0.45, 0.6);
      expect(turn(-0.5)).toBeCloseTo(-turn(0.5), 2);
    }
  });

  test('at a walking pace the wheels turn all the way', () => {
    const { spec, car } = carAt(4);
    run(car, spec, { steer: 1, throttle: 0.05 }, 0.8);
    expect(car.steerAngle).toBeCloseTo(lockAt(car.speed), 3);
    // (also when a bump has it turning on the spot: which way an axle moves says nothing there)
    Object.assign(car, { vLong: 1, vLat: 1, yawRate: -1 });
    steer(car, spec, { steer: 0 }, 1);
    expect(car.steerAngle).toBe(0);
  });

  test('nor do they turn any further under power out of a slow bend: a car on a circle does not slide', () => {
    for (const v of [6.5, 9, 12, 16]) {
      for (const share of [0.3, 0.6, 0.9]) {
        const { spec, car } = carAt(v);
        for (let i = 0; i < 1.5 / SIM_DT; i++) {
          run(car, spec, { steer: share, throttle: 0.5 }, SIM_DT);
          expect(car.steerAngle).toBeLessThan(1.03 * share * lockAt(car.speed) + 0.002);
        }
      }
    }
  });

  test('the front tyres pull less on a tail that is out, never less against it; the key let go, the wheels go along with the tail', () => {
    /** Wheel angle for a steer while the car moves `aside` (rad) and the rear tyres (and the front ones) slip along the road at so many times their peak. */
    const angle = (speed: number, share: number, aside: number, rear: [number, number] = [0, 0], { airborne = false, front = 0 } = {}): number => {
      const { spec, car } = carAt(speed);
      run(car, spec, {}, 0.1);
      const { wheels } = car.internal.suspension!;
      wheels.forEach((w, i) => { w.slip = [front, front, ...rear][i]! * PEAK_SLIP_RATIO; });
      if (airborne) wheels[3]!.load = 0;
      Object.assign(car, { vLong: speed, vLat: aside * speed, yawRate: 0 });
      steer(car, spec, { steer: share }, 1);
      return car.steerAngle;
    };
    // the original game's 0.12 rad with the tail in line; at twice the peak the wheels roll where the car goes
    const pull = (tail: number): number => angle(40, 1, -tail) + Math.atan(tail);
    expect(pull(0)).toBeCloseTo(0.12, 6);
    expect(pull(0.05)).toBeCloseTo(0.12, 3);
    expect(pull(0.1)).toBeWithin(0.04, 0.06);
    expect(pull(0.25)).toBeCloseTo(0, 6);
    // (wheelspin takes nothing from them)
    expect(angle(40, 1, 0, [2, 2])).toBeCloseTo(0.12, 6);
    // the key into the slide has the whole lock
    expect(angle(15, -1, -0.25)).toBeCloseTo(-lockAt(15 * Math.hypot(1, 0.25)), 6);
    // hands off, they go along with the tail where the rear tyres are the weaker ones by far, not when all four brake
    expect(angle(80, 0, 0.025, [0.4, 0.4])).toBe(0);
    const along = angle(80, 0, 0.025, [1, 1]);
    expect(along).toBeWithin(0.008, 0.02);
    expect(angle(80, 0, 0.025, [1, 1], { front: 1 })).toBe(0);
    expect(angle(80, 1, 0.025, [1, 1])).toBeCloseTo(lockAt(80), 3);
    // (one that holds will do; one in the air holds nothing, whatever it turns at)
    expect(angle(80, 0, 0.025, [1, 0])).toBe(0);
    expect(angle(80, 0, 0.025, [1, 0], { airborne: true })).toBe(along);
    // further out they give way even so: hands off they pull the nose in with 0.4 of what they do under a key
    expect(0.1 - angle(40, 0, 0.1)).toBeWithin(0.01, 0.025);
    expect(0.1 - angle(40, -1, 0.1)).toBeWithin(0.04, 0.06);
  });

  test('past the peak of the front tyres the wheels go no further from the way their axle moves', () => {
    for (const v of [7, 10, 18, 24]) {
      const { spec, car } = carAt(v);
      let most = 0;
      for (let i = 0; i < 1 / SIM_DT; i++) {
        run(car, spec, { steer: 1 }, SIM_DT);
        most = Math.max(most, Math.abs(car.slipAngleFront));
      }
      // (the original game's 0.12 rad)
      expect(most).toBeWithin(1.15 * spec.peakSlipAngle, 1.25 * spec.peakSlipAngle);
      if (v > 15) expect(Math.abs(car.steerAngle)).toBeLessThan(0.98 * lockAt(car.speed));
    }
  });

  test('hands off: a tail that is 12 or 20 degrees out and still coming round goes back by itself, the wheels turned into the slide', () => {
    for (const [v, out] of [[25, 0.21], [50, 0.21], [80, 0.21], [35, 0.36], [60, 0.36]] as const) {
      const { spec, car } = carAt(v);
      // in a left turn, the tail out to the right
      car.vLat = out * v;
      car.vx = -car.vLat;
      car.yawRate = 0.9;
      run(car, spec, { throttle: 0.2 }, 0.1);
      expect(car.steerAngle).toBeGreaterThan(0.02);
      // (the original game's 0.8 to 1.2 s)
      run(car, spec, { throttle: 0.2 }, 1.2);
      expect(Math.abs(car.yawRate)).toBeLessThan(0.05);
      expect(Math.abs(car.vLat)).toBeLessThan(0.02 * v);
    }
  });

  test('a tail on its way out leaves the front tyres less to pull with than one on its way back', () => {
    for (const v of [25, 50, 80]) {
      const slip = (yawRate: number): number => {
        const { spec, car } = carAt(v);
        car.vLat = 0.18 * v;
        car.vx = -car.vLat;
        car.yawRate = yawRate;
        run(car, spec, { throttle: 0.2 }, 0.08);
        return Math.abs(car.slipAngleFront);
      };
      expect(slip(0.9)).toBeLessThan(0.8 * slip(-0.9));
    }
  });
});

test('from full lock to straight takes a player\'s hands as long as in the original game, whose lock is smaller below 62 km/h', () => {
  for (const v of [6, 10, 14, 17, 25]) {
    const { spec, car } = carAt(v);
    run(car, spec, { steer: 1 }, 1);
    // (the front tyres may have kept the wheels short of it)
    const share = car.steerAngle / lockAt(car.speed), hands = 0.35 / (1 + (car.speed / 30) ** 2) / 1.6;
    let t = 0;
    for (; car.steerAngle > 0; t += SIM_DT) run(car, spec, { steer: -1 }, SIM_DT);
    expect(share, `${v} m/s`).toBeGreaterThan(0.6);
    expect(t / share, `${v} m/s`).toBeWithin(hands - SIM_DT, hands + 2 * SIM_DT);
  }
});

test('an AI driver turns the wheels faster than a player', () => {
  const turned = (p: Partial<ControlInput>): number => {
    const { spec, car } = carAt(8);
    run(car, spec, { throttle: 0.2, ...p }, 0.08);
    return car.steerAngle;
  };
  expect(turned({ steer: 1 })).toBeWithin(0.16, 0.18);
  expect(turned({ wheel: 0.4 })).toBeWithin(0.23, 0.26);
});

test('a controller gets the wheel angle it wants from a player car, and outright from an AI car', () => {
  for (const angle of [-0.05, -0.01, 0.02, 0.06]) {
    for (const p of [{ steer: steerFor(45, angle) }, { wheel: angle }]) {
      const { spec, car } = carAt(45);
      run(car, spec, { throttle: 0.25, ...p }, 0.15);
      expect(car.steerAngle).toBeCloseTo(angle, 2.5);
    }
  }
  expect(steerFor(80, 0.4)).toBe(1);
  expect(steerFor(80, -0.4)).toBe(-1);
});
