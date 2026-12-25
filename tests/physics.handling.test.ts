/**
 * Keyboard-style handling regressions: digital steering at full lock, lifting off or trail-braking mid-corner,
 * must not snap the car into a spin (the limit balance pushes wide instead). Expert/no-TC power oversteer is allowed.
 */
import { describe, expect, test } from 'bun:test';
import { ASSIST_PRESETS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import type { Assists, ControlInput, PhysicsEnv } from '../src/core/types';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { keysAtRest, stepKeySteer } from '../src/input/smoothing';
import { createCarPhysics, createCarSpec, stepCarPhysics, turnLimit, warmTyres } from '../src/physics/index';
import { createWorld, stepWorld } from '../src/race/index';
import { poseAt, sampleAt } from '../src/track/track';
import { levelRoad } from './wheelRoadFixture';

const team = TEAMS.find((t) => t.id === 'nordlys') ?? TEAMS[0];
const input = (throttle: number, brake: number, steer: number): ControlInput => ({
  throttle,
  brake,
  steer,
  shiftUp: false,
  shiftDown: false,
  drsPressed: false,
  ersCycle: false,
  limiterToggle: false,
  overtakeHeld: false,
});

/** Accelerate to `kmh`, then hold the pedals and ramp the digital steering to `steer`; returns the max body slip (rad). */
function maxBodySlip(kmh: number, throttle: number, brake: number, steer: number, assists: Assists): number {
  const spec = createCarSpec(team, DEFAULT_SETUP);
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'medium', 20, spec);
  warmTyres(car.tire, 92);
  const env: PhysicsEnv = {
    wheelRoad: levelRoad(),
    rubber: 0.3,
    trackTemp: 30,
    assists,
    assistTargetSpeed: null,
    wearMultiplier: 0,
    fuelMultiplier: 1,
    damageMultiplier: 0.5,
    performanceScale: 1,
  };
  for (let i = 0; i < 120 * 40 && car.speed * 3.6 < kmh; i++) stepCarPhysics(car, spec, input(1, 0, 0), env, SIM_DT);
  const keys = keysAtRest();
  let worst = 0;
  for (let i = 0; i < 120 * 2.5; i++) {
    const s = stepKeySteer(keys, steer, SIM_DT);
    stepCarPhysics(car, spec, input(throttle, brake, s), env, SIM_DT);
    worst = Math.max(worst, Math.abs(Math.atan2(car.vLat, Math.max(0.1, Math.abs(car.vLong)))));
  }
  return worst;
}

/** Left and right in turn on the keys, half a second each, at a held speed; returns the hardest turn of the nose (rad/s²). */
function hardestSwing(kmh: number): number {
  const spec = createCarSpec(team, DEFAULT_SETUP);
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'medium', 20, spec);
  warmTyres(car.tire, 92);
  const env: PhysicsEnv = {
    wheelRoad: levelRoad(),
    rubber: 0.3,
    trackTemp: 30,
    assists: ASSIST_PRESETS.intermediate,
    assistTargetSpeed: null,
    wearMultiplier: 0,
    fuelMultiplier: 1,
    damageMultiplier: 0.5,
    performanceScale: 1,
  };
  for (let i = 0; i < 120 * 40 && car.speed * 3.6 < kmh; i++) stepCarPhysics(car, spec, input(1, 0, 0), env, SIM_DT);
  const held = car.speed;
  const keys = keysAtRest();
  let worst = 0;
  for (let i = 0; i < 120 * 5; i++) {
    const s = stepKeySteer(keys, Math.floor(i / 60) % 2 ? 1 : -1, SIM_DT);
    const before = car.yawRate;
    stepCarPhysics(car, spec, input(Math.min(1, Math.max(0, (held - car.speed) * 0.6 + 0.35)), 0, s), env, SIM_DT);
    worst = Math.max(worst, Math.abs(car.yawRate - before) / SIM_DT);
  }
  return worst;
}

/** Full key at `kmh` for 1.2 s, then let go: seconds until the car runs straight, how far it swings back (rad/s), and the front tyres' most slip over their peak. */
function letGo(kmh: number, flat: boolean, assists: Assists): { straight: number; back: number; front: number } {
  const spec = createCarSpec(team, DEFAULT_SETUP);
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'medium', 20, spec);
  warmTyres(car.tire, 92);
  const env: PhysicsEnv = {
    wheelRoad: levelRoad(), rubber: 0.3, trackTemp: 30, assists, assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 1, damageMultiplier: 0.5, performanceScale: 1,
  };
  for (let i = 0; i < 120 * 40 && car.speed * 3.6 < kmh; i++) stepCarPhysics(car, spec, input(1, 0, 0), env, SIM_DT);
  const held = car.speed;
  const keys = keysAtRest();
  let straight = 0, back = 0, front = 0;
  for (let i = 0; i < 120 * 3.2; i++) {
    const t = i * SIM_DT - 1.2;
    const s = stepKeySteer(keys, t < 0 ? 1 : 0, SIM_DT);
    stepCarPhysics(car, spec, input(flat ? 1 : Math.min(1, Math.max(0, (held - car.speed) * 0.6 + 0.35)), 0, s), env, SIM_DT);
    if (t < 0) front = Math.max(front, Math.abs(car.slipAngleFront) / spec.peakSlipAngle);
    else {
      if (Math.abs(car.yawRate) > 0.04) straight = t;
      back = Math.max(back, car.yawRate);
    }
  }
  return { straight, back, front };
}

const SPIN = 0.5; // ≈ 29° body slip
const SPEEDS = [80, 130, 180, 230, 280];

describe('keyboard handling stays catchable', () => {
  test('from left to right on the keys the nose swings over without a jolt', () => {
    for (const kmh of [150, 220, 290]) expect(hardestSwing(kmh)).toBeLessThan(8);
  });

  test('after full lock a key let go straightens the car at once: it does not run on, and it does not swing back', () => {
    for (const preset of ['beginner', 'intermediate'] as const) {
      for (const kmh of [80, 120, 160, 220, 290]) {
        for (const flat of [false, true]) {
          const r = letGo(kmh, flat, ASSIST_PRESETS[preset]);
          const what = `${preset} ${kmh} km/h${flat ? ' flat out' : ''}`;
          // measured 0.13-0.25 s and up to 0.10 rad/s; the steering before this one took 0.33-1.5 s
          expect(r.straight, what).toBeLessThan(0.35);
          expect(r.back, what).toBeLessThan(0.15);
          expect(r.front, what).toBeLessThan(1.15);
        }
      }
    }
  });

  for (const preset of ['beginner', 'intermediate'] as const) {
    const assists = ASSIST_PRESETS[preset];
    test(`${preset}: lifting off at full lock never spins`, () => {
      for (const kmh of SPEEDS) expect(maxBodySlip(kmh, 0, 0, 1, assists)).toBeLessThan(SPIN);
    });
    test(`${preset}: trail-braking at 50 % with full lock never spins`, () => {
      for (const kmh of SPEEDS) expect(maxBodySlip(kmh, 0, 0.5, 1, assists)).toBeLessThan(SPIN);
    });
    test(`${preset}: full throttle at full lock never spins`, () => {
      for (const kmh of SPEEDS) expect(maxBodySlip(kmh, 1, 0, 1, assists)).toBeLessThan(SPIN);
    });
  }
});

/**
 * Two laps of a novice who never lifts: throttle flat, no brake (the braking assist does both), steering at the drawn
 * line 0.42 s ahead, no nearer the road edge than `margin` m. A stick gives the angle it wants; keys are tapped until
 * the ramped steering is there.
 */
function noviceLaps(layoutId: string, device: 'pad' | 'keys', margin: number) {
  const track = getLayout(layoutId);
  const driver = DRIVERS.find((d) => d.teamId !== '')!;
  const seat = { driverId: driver.id, teamId: driver.teamId, playerIndex: 0 };
  const world = createWorld(
    {
      mode: 'timeTrial', kind: 'timeTrial', layoutId, laps: 2, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false,
      timeOfDay: 'day', aiDifficulty: 90, players: [{ ...seat, setup: { ...DEFAULT_SETUP }, assists: { ...ASSIST_PRESETS.beginner } }],
      grid: [{ ...seat, startCompound: 'soft' }], teams: TEAMS, drivers: DRIVERS, rules: { ...DEFAULT_RULES }, seed: 3, ghost: null, objective: null,
    },
    track,
  );
  const car = world.cars[0]!;
  const p = car.phys;
  const keys = keysAtRest();
  let steer = 0;
  let key = 0;
  let spins = 0;
  let hits = 0;
  let offRoad = 0;
  const laps: number[] = [];
  for (let i = 0; laps.length < 2 && world.time < track.referenceLapTime * 3; i++) {
    const s = (p.s + 8 + 0.42 * p.speed) % track.length;
    const edge = sampleAt(track, track.halfWidth, s) - margin;
    const aim = poseAt(track, s, Math.max(-edge, Math.min(edge, sampleAt(track, track.racingLine, s))));
    // (seen along the way the car goes, not along its nose)
    const way = p.yaw - Math.atan2(p.vLat, Math.max(1, p.vLong));
    const ahead = (aim.x - p.x) * Math.sin(way) + (aim.z - p.z) * Math.cos(way);
    const right = (aim.z - p.z) * Math.sin(way) - (aim.x - p.x) * Math.cos(way);
    const arc = (2 * right) / (ahead * ahead + right * right);
    const wanted = Math.max(-1, Math.min(1, (arc * p.speed) / turnLimit(car.spec, p.speed, 1, p.fuelKg) + arc * p.speed + p.yawRate));
    if (device === 'pad') steer += Math.max(-6 * SIM_DT, Math.min(6 * SIM_DT, wanted - steer));
    else {
      if (i % 6 === 0) key = steer * wanted < 0 || Math.abs(wanted) > Math.abs(steer) + 0.08 ? Math.sign(wanted) : 0;
      steer = stepKeySteer(keys, key, SIM_DT);
    }
    stepWorld(world, track, [input(1, 0, steer), null, null, null], SIM_DT);
    for (const e of world.events) {
      if (e.type === 'lapComplete') laps.push(car.timing.lastLap!);
      if (e.type === 'collision') hits++;
    }
    world.events.length = 0;
    if (p.speed > 8 && Math.abs(p.vLat) > Math.tan(SPIN) * Math.abs(p.vLong)) spins++;
    if (p.surface !== 'asphalt' && p.surface !== 'kerb') offRoad += SIM_DT;
  }
  return { laps: laps.length, best: Math.min(...laps) / track.referenceLapTime, spins, hits, offRoad };
}

describe('a novice with the beginner assists laps flat out: the car is slowed for every bend and turns the tightest', () => {
  for (const id of ['monza', 'monaco', 'silverstone', 'suzuka']) {
    test(id, () => {
      for (const [device, margin] of [['pad', 1.3], ['keys', 2.5]] as const) {
        const r = noviceLaps(id, device, margin);
        expect(r.laps).toBe(2);
        expect(r.spins).toBe(0);
        // measured 1.066-1.104 of the reference lap, up to 1.1 s of the two laps beside the road with a stick, 3.8 s with keys
        expect(r.best).toBeLessThan(1.13);
        expect(r.offRoad).toBeLessThan(device === 'pad' ? 2 : 5);
        if (device === 'pad') expect(r.hits).toBe(0);
      }
    });
  }
});
