/**
 * What the car must do on paper, driven through the real step: the published figures of a 2023 car (0–200 km/h, the
 * stopping distances Brembo gives for Monza, lateral g by speed, top speed by wing level), and the limits the AI, the
 * assists and the simulated qualifying plan with, which must be the ones the wheels reach.
 * Dry, a new soft in its window, 10 kg of fuel, the best car, neutral setup.
 */
import { describe, expect, test } from 'bun:test';
import type { Assists, CarPhysicsState, CarSetup, CarSpec, ControlInput, PhysicsEnv } from '../src/core/types';
import { DEFAULT_ASSISTS, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { G } from '../src/core/math';
import { TEAMS } from '../src/data/teams';
import { createCarPhysics, createCarSpec, maxBrakeDecel, maxLateralAccel, rpmForSpeed, stepCarPhysics, warmTyres } from '../src/physics/index';
import { circuitTrim } from '../src/physics/trim';
import { levelRoad } from './wheelRoadFixture';

const FUEL = 10;
const TEMP = 92;
const LOW = 0;
const MEDIUM = 0.5;
const HIGH = 1;

const input = (p: Partial<ControlInput>): ControlInput => ({
  throttle: 0, brake: 0, steer: 0, shiftUp: false, shiftDown: false, drsPressed: false, ersCycle: false, limiterToggle: false,
  overtakeHeld: false, ...p,
});

const env = (assists: Partial<Assists> = {}): PhysicsEnv => ({
  wheelRoad: levelRoad(), rubber: 0, trackTemp: 35, assists: { ...DEFAULT_ASSISTS, traction: 'full', ersAssist: false, ...assists },
  assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 0, damageMultiplier: 1, performanceScale: 1,
});

/** The best car at a wing level, rolling at `kmh` in the gear for it. */
function carAt(wing: number, kmh = 0, setup: CarSetup = DEFAULT_SETUP): { spec: CarSpec; car: CarPhysicsState } {
  const spec = createCarSpec(TEAMS[0]!, setup, {}, { wing, grip: 1 });
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'soft', FUEL, spec);
  warmTyres(car.tire, TEMP);
  const v = kmh / 3.6;
  car.vz = car.speed = car.vLong = v;
  car.gear = 1;
  while (car.gear < 8 && rpmForSpeed(spec, car.gear, v) > 11_000) car.gear++;
  return { spec, car };
}

/** Seconds from a standstill to `kmh`, flat out with the battery helping. */
function sprint(wing: number, kmh: number): number {
  const { spec, car } = carAt(wing);
  const e = env({ ersAssist: true });
  let steps = 0;
  for (; steps < 30 / SIM_DT && car.speed * 3.6 < kmh; steps++) stepCarPhysics(car, spec, input({ throttle: 1 }), e, SIM_DT);
  return steps * SIM_DT;
}

/** Top speed (km/h) on the battery's strongest mode. */
function topSpeed(wing: number, drs = false, setup: CarSetup = DEFAULT_SETUP): number {
  const { spec, car } = carAt(wing, 0, setup);
  const e = env();
  car.ers.mode = 'hotlap';
  let peak = 0;
  for (let i = 0; i < 45 / SIM_DT; i++) {
    car.drs.available = drs;
    stepCarPhysics(car, spec, input({ throttle: 1, drsPressed: drs }), e, SIM_DT);
    peak = Math.max(peak, car.speed);
  }
  return peak * 3.6;
}

/** A stop from one speed to another with ABS: the pedal is down in an eighth of a second. */
function stop(wing: number, from: number, to: number): { metres: number; seconds: number; peakG: number } {
  const { spec, car } = carAt(wing, from);
  const e = env({ abs: true });
  let peakG = 0;
  let steps = 0;
  for (; steps < 20 / SIM_DT && car.speed * 3.6 > to; steps++) {
    stepCarPhysics(car, spec, input({ brake: Math.min(1, steps * SIM_DT * 8) }), e, SIM_DT);
    peakG = Math.max(peakG, -car.gLong);
  }
  return { metres: car.z, seconds: steps * SIM_DT, peakG };
}

/** Most lateral g held at `kmh` while the front wheels turn slowly to beyond what they grip at, or a player winds on his full steer, over a tenth of a second. */
function lateralG(wing: number, kmh: number, player = false): number {
  const { spec, car } = carAt(wing, kmh);
  const e = env({ traction: 'medium', ersAssist: true });
  const v = kmh / 3.6;
  const seconds = 8;
  const end = (1.2 * spec.wheelbase * maxLateralAccel(spec, v, 1, FUEL)) / (v * v) + 1.6 * spec.peakSlipAngle;
  let best = 0;
  let mean = 0;
  let trim = 0;
  for (let i = 0; i < seconds / SIM_DT; i++) {
    const err = v - car.speed;
    trim = Math.max(-1, Math.min(1, trim + err * 0.02));
    const wound = (i * SIM_DT) / seconds;
    stepCarPhysics(car, spec, input({ throttle: Math.max(0, Math.min(1, err * 0.8 + trim)), ...(player ? { steer: Math.min(1, 1.1 * wound) } : { wheel: end * wound }) }), e, SIM_DT);
    warmTyres(car.tire, TEMP);
    mean += (Math.abs(car.gLat) - mean) * (1 - Math.exp(-SIM_DT / 0.1));
    if (i > 60 && Math.abs(err) < 1.5) best = Math.max(best, mean);
  }
  return best;
}

/** [what, measured, at least, at most] */
type Row = readonly [string, () => number, number, number];

const STRAIGHT: readonly Row[] = [
  ['0–100 km/h (s)', () => sprint(MEDIUM, 100), 2.4, 2.8],
  ['0–200 km/h (s)', () => sprint(MEDIUM, 200), 4.4, 5.1],
  ['0–300 km/h (s)', () => sprint(MEDIUM, 300), 8.8, 10.8],
  ['top speed, low wing (km/h)', () => topSpeed(LOW), 345, 355],
  ['top speed, medium wing (km/h)', () => topSpeed(MEDIUM), 320, 332],
  ['top speed, high wing (km/h)', () => topSpeed(HIGH), 300, 312],
  ['DRS, low wing (km/h)', () => topSpeed(LOW, true) - topSpeed(LOW), 10, 22],
  ['DRS, medium wing (km/h)', () => topSpeed(MEDIUM, true) - topSpeed(MEDIUM), 10, 22],
  ['DRS, high wing (km/h)', () => topSpeed(HIGH, true) - topSpeed(HIGH), 10, 22],
];

const BRAKING: readonly Row[] = [
  ['200–0 km/h (m)', () => stop(MEDIUM, 200, 3).metres, 58, 68],
  ['200–0 km/h (s)', () => stop(MEDIUM, 200, 3).seconds, 2.3, 2.9],
  ['300–100 km/h (m)', () => stop(MEDIUM, 300, 100).metres, 80, 95],
  ['Monza turn 1, 349–87 km/h (m): 137 ± 12 %', () => stop(LOW, 349, 87).metres, 120.6, 153.4],
  ['Monza Ascari, 334–89 km/h (m)', () => stop(LOW, 334, 89).metres, 105, 122],
  ['peak deceleration at Monza (g)', () => stop(LOW, 349, 87).peakG, 5.2, 6.2],
];

const CORNERING: readonly Row[] = [
  ['80 km/h', () => lateralG(MEDIUM, 80), 2.1, 2.5],
  ['100 km/h', () => lateralG(MEDIUM, 100), 2.3, 2.7],
  ['150 km/h', () => lateralG(MEDIUM, 150), 2.8, 3.3],
  ['200 km/h', () => lateralG(MEDIUM, 200), 3.5, 4.0],
  ['250 km/h', () => lateralG(MEDIUM, 250), 4.3, 5.0],
  ['300 km/h', () => lateralG(MEDIUM, 300), 5.2, 5.9],
  ['260 km/h with the wings of Suzuka', () => lateralG(circuitTrim('suzuka').wing, 260), 4.7, 5.3],
];

for (const [name, rows] of [['straight line', STRAIGHT], ['braking', BRAKING], ['lateral g', CORNERING]] as const) {
  describe(name, () => {
    for (const [what, measure, min, max] of rows) {
      test(what, () => {
        const value = measure();
        expect(value).toBeGreaterThanOrEqual(min);
        expect(value).toBeLessThanOrEqual(max);
      });
    }
  });
}

describe('one set of limits', () => {
  test('a player who holds the key all the way corners at what the tyres give, at high speed at nine tenths of it', () => {
    // (the lock of the original game leaves the rest from 250 km/h; the wheels of the one before gave all of it there)
    for (const [kmh, share] of [[80, 0.98], [150, 0.98], [200, 0.97], [250, 0.93], [300, 0.9]] as const) {
      expect(lateralG(MEDIUM, kmh, true) / lateralG(MEDIUM, kmh), `${kmh} km/h`).toBeWithin(share, 1.01);
    }
  });

  test('the lateral limit planned with is the one the wheels reach, at any speed and wing', () => {
    for (const wing of [LOW, MEDIUM, HIGH]) {
      for (const kmh of [60, 100, 150, 200, 250]) {
        const { spec } = carAt(wing);
        const ratio = (lateralG(wing, kmh) * G) / maxLateralAccel(spec, kmh / 3.6, 1, FUEL);
        expect(ratio, `wing ${wing} at ${kmh}`).toBeGreaterThan(0.97);
        expect(ratio, `wing ${wing} at ${kmh}`).toBeLessThan(1.03);
      }
    }
  });

  test('the braking limit planned with is the one ABS reaches, once the nose is down', () => {
    for (const wing of [LOW, MEDIUM, HIGH]) {
      const { spec, car } = carAt(wing, 340);
      const e = env({ abs: true });
      for (const kmh of [260, 200, 150, 100, 60]) {
        let decel = 0;
        while (car.speed * 3.6 > kmh) {
          const before = car.speed;
          stepCarPhysics(car, spec, input({ brake: 1 }), e, SIM_DT);
          decel = (before - car.speed) / SIM_DT;
          warmTyres(car.tire, TEMP);
        }
        // (what the last step took: gLong follows it a few steps behind)
        const ratio = decel / maxBrakeDecel(spec, car.speed, 1, FUEL);
        expect(ratio, `wing ${wing} at ${kmh}`).toBeGreaterThan(0.98);
        expect(ratio, `wing ${wing} at ${kmh}`).toBeLessThan(1.02);
      }
    }
  });

  test('the wing sliders move the car around the wings of the circuit', () => {
    const wings = (at: number): CarSetup => ({ ...DEFAULT_SETUP, frontWing: at, rearWing: at });
    for (const wing of [LOW, HIGH]) {
      const slim = createCarSpec(TEAMS[0]!, wings(0), {}, { wing, grip: 1 });
      const steep = createCarSpec(TEAMS[0]!, wings(50), {}, { wing, grip: 1 });
      expect(steep.downforceArea).toBeGreaterThan(slim.downforceArea * 1.15);
      expect(topSpeed(wing, false, wings(0)) - topSpeed(wing, false, wings(50))).toBeGreaterThan(8);
    }
  });
});
