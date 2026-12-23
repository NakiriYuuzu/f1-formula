/**
 * limits.ts against the car: what a speed plan reads there (Capability) is what the stepped car then does, from the slowest
 * bend to the end of a straight, on dry, damp and wet roads, on new and worn tyres; and the plan of the braking assist
 * leaves the front tyres something to steer with while it brakes.
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { G } from '../src/core/math';
import type { CarPhysicsState, ControlInput, PhysicsEnv, TireCompound } from '../src/core/types';
import { FILM_GRID } from '../src/data/filmGrid';
import { TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { computeAIInput, lineCurvatureAt } from '../src/ai/index';
import { COMPOUND_PARAMS, createCarPhysics, createCarSpec, dampGrip, filmUnder, rpmForSpeed, rubberGrip, stepCarPhysics, tyrePressure, warmTyres } from '../src/physics/index';
import { brakingLimit, carLimits, drivingAccel, lateralLimit } from '../src/physics/limits';
import { createWorld, stepWorld } from '../src/race/index';
import { WATER } from '../src/supernova/contract';
import { sampleAt } from '../src/track/loop';
import { levelRoad } from './wheelRoadFixture';

const FUEL = 40;
const pedals = (p: Partial<ControlInput>): ControlInput => ({
  throttle: 0, brake: 0, steer: 0, shiftUp: false, shiftDown: false, drsPressed: false, ersCycle: false, limiterToggle: false, overtakeHeld: false, ...p,
});

/** A car at speed `v` whose tyres and discs stay as they are, with `boost` times the power, and its limits. */
function setup(compound: TireCompound, wetness: number, wear: number, v: number, boost = 1) {
  const stock = createCarSpec(TEAMS[0]!, DEFAULT_SETUP, {}, { wing: 0.5, grip: 1 });
  const spec = { ...stock, icePower: stock.icePower * boost };
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, compound, FUEL, spec);
  const temp = (COMPOUND_PARAMS[compound].windowLo + COMPOUND_PARAMS[compound].windowHi) / 2;
  const env: PhysicsEnv = {
    wheelRoad: levelRoad('asphalt', wetness), rubber: 0, trackTemp: 30, assists: { ...DEFAULT_ASSISTS, braking: 'off', abs: true, traction: 'full' },
    assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 0, damageMultiplier: 0, performanceScale: 1,
  };
  car.tire.wear = wear;
  const keep = () => { warmTyres(car.tire, temp); car.tire.wear = wear; car.discs.fill(700); };
  keep();
  car.vz = car.speed = car.vLong = v;
  car.gear = 1;
  while (car.gear < 8 && rpmForSpeed(spec, car.gear, v) > 11000) car.gear++;
  const grip = dampGrip(compound, wetness) * rubberGrip(car.tire);
  const cap = carLimits(stock, grip, FUEL, 1, 1, { film: filmUnder(compound, wear, wetness * WATER.asphalt, tyrePressure(stock, 0, temp)) });
  const step = (p: Partial<ControlInput>): void => { stepCarPhysics(car, spec, pedals(p), env, SIM_DT); keep(); };
  return { car, spec, cap, step };
}

/** The mean acceleration while the car goes from 3 % on one side of `v` to 3 % on the other. */
function through(car: CarPhysicsState, v: number, step: () => void): number {
  const side = Math.sign(v - car.speed);
  while (side * (car.speed - v * (1 - side * 0.03)) < 0) step();
  const from = car.speed;
  let n = 0;
  for (; side * (car.speed - v * (1 + side * 0.03)) < 0; n++) step();
  return Math.abs(car.speed - from) / (n * SIM_DT);
}

/** The sharpest cornering the car holds at `v` while its wheels are slowly turned further. */
function cornering(compound: TireCompound, wetness: number, wear: number, v: number): number {
  const { car, spec, cap, step } = setup(compound, wetness, wear, v, v > 60 ? 3 : 1.5);
  const end = (spec.wheelbase * lateralLimit(cap, v)) / (v * v) * 1.2 + spec.peakSlipAngle * 1.6;
  let best = 0, trim = 0.2, pull = 0, turn = 0, gain = 0;
  for (let t = 0; t < 9; t += SIM_DT) {
    const slow = v - car.speed, was = car.speed, k = 1 - Math.exp(-SIM_DT / 0.2);
    trim = Math.max(0, Math.min(1, trim + slow * SIM_DT * 0.8));
    step({ wheel: (end * t) / 9, throttle: Math.max(0, Math.min(1, trim + slow * 0.4)) });
    gain += ((car.speed - was) / SIM_DT - gain) * k;
    pull += (Math.abs(car.gLat) * G - pull) * k;
    turn += (Math.abs(car.yawRate) * car.speed - turn) * k;
    if (t > 0.5 && Math.abs(slow) < 0.03 * v && Math.abs(pull - turn) < 0.03 * pull && Math.abs(gain) < 0.7) best = Math.max(best, Math.min(pull, turn));
  }
  return best;
}

// (a car on worn rain tyres floats above 50 m/s: it cannot hold a speed at the limit there any more)
const ROADS: [string, TireCompound, number, number, number][] = [
  ['dry, new', 'medium', 0, 0, 80], ['dry, worn', 'medium', 0, 0.8, 80], ['damp, new', 'inter', 0.35, 0, 70], ['damp, worn', 'inter', 0.35, 0.8, 60],
  ['wet, new', 'wet', 1, 0, 60], ['wet, worn', 'wet', 1, 0.8, 50],
];

describe('the car does what its limits promise, within 2 %', () => {
  for (const [name, compound, wetness, wear, top] of ROADS) {
    const speeds = [15, 20, 30, 40, 50, 60, 70, 80];
    test(`cornering: ${name}`, () => {
      for (const v of speeds.filter((v) => v <= top)) expect(cornering(compound, wetness, wear, v) / lateralLimit(setup(compound, wetness, wear, v).cap, v), `${v} m/s`).toBeWithin(0.98, 1.02);
    }, 20_000);
    test(`braking: ${name}`, () => {
      for (const v of [10, ...speeds]) {
        const { car, cap, step } = setup(compound, wetness, wear, v * 1.25 + 3);
        expect(through(car, v, () => step({ brake: 1 })) / brakingLimit(cap, v), `${v} m/s`).toBeWithin(0.98, 1.02);
      }
    });
    // (with an engine that always has more than the tyres hold; the real one has not above 70 m/s, on any road)
    test(`driving: ${name}`, () => {
      for (const v of [10, ...speeds].filter((v) => v <= 70)) {
        const { car, cap, step } = setup(compound, wetness, wear, v * 0.9, 12);
        expect(through(car, v, () => step({ throttle: 1 })) / drivingAccel(cap, 1e9, v, 0), `${v} m/s`).toBeWithin(0.98, 1.02);
      }
    });
  }
});

describe('the braking assist slows the car for the bend and still leaves it a way to turn', () => {
  for (const braking of ['high', 'low'] as const) {
    test(`${braking}, with the throttle held down all round Monaco`, () => {
      const track = getLayout('monaco'), { teams, drivers } = FILM_GRID, d = drivers[0]!;
      const world = createWorld({
        mode: 'timeTrial', kind: 'race', layoutId: 'monaco', laps: 5, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false, timeOfDay: 'day',
        aiDifficulty: 90, players: [], teams, drivers, grid: [{ driverId: d.id, teamId: d.teamId, playerIndex: 0, startCompound: 'medium' }],
        rules: { ...DEFAULT_RULES, safetyCar: 'off', tyreWear: false, fuel: false }, seed: 5, ghost: null, objective: null,
      }, track);
      const me = world.cars[0]!, uses: number[] = [];
      me.assists = { ...DEFAULT_ASSISTS, braking, abs: true, traction: 'full' };
      let use = 0, off = 0;
      while (me.timing.lapsCompleted < 1 && world.time < 120) {
        // (the AI's hands, and a foot that never lifts)
        stepWorld(world, track, [{ ...computeAIInput(world, me, track, SIM_DT), throttle: 1, brake: 0 }], SIM_DT);
        world.events.length = 0;
        if (Math.abs(me.phys.lateral) > sampleAt(track, track.halfWidth, me.phys.s) + 0.6) off += SIM_DT;
        if (Math.abs(lineCurvatureAt(track, me.phys.s)) > 1 / 80) use = Math.max(use, Math.abs(me.phys.slipAngleFront) / me.spec.peakSlipAngle);
        else if (use > 0) { uses.push(use); use = 0; }
      }
      uses.sort((a, b) => a - b);
      expect(uses.length).toBeGreaterThan(8);
      expect(off).toBe(0);
      expect(uses[uses.length >> 1]).toBeLessThan(0.75);
      expect(uses[Math.floor(uses.length * 0.9)]).toBeLessThan(0.95);
    }, 30_000);
  }
});
