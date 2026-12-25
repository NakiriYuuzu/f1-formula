/**
 * Keyboard-style handling regressions: digital steering at full lock, lifting off or trail-braking mid-corner,
 * must not snap the car into a spin (the limit balance pushes wide instead). Expert/no-TC power oversteer is allowed.
 */
import { describe, expect, test } from 'bun:test';
import { ASSIST_PRESETS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import type { Assists, ControlInput, PhysicsEnv } from '../src/core/types';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { steerRampRate, stepDigitalSteer } from '../src/input/smoothing';
import { COMPOUND_PARAMS, createCarPhysics, createCarSpec, steerFor, stepCarPhysics, warmTyres } from '../src/physics/index';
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

/** A car set up to turn in, on keys held one way or the other for a second and then changed over; returns the max body slip (rad). */
function pointed(kmh: number, throttle: 'steady' | 'flat', change: boolean, assists: Assists, wetness: number): number {
  const spec = createCarSpec(team, { ...DEFAULT_SETUP, frontWing: 50, rearWing: 0 });
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, wetness > 0 ? 'wet' : 'medium', 20, spec);
  warmTyres(car.tire, 92);
  car.vz = car.vLong = car.speed = kmh / 3.6;
  car.gear = kmh > 250 ? 7 : 5;
  const env: PhysicsEnv = { wheelRoad: levelRoad('asphalt', wetness), rubber: 0.3, trackTemp: 30, assists, assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 1, damageMultiplier: 0.5, performanceScale: 1 };
  let s = 0, worst = 0;
  for (let i = 0; i < 120 * 3; i++) {
    s = stepDigitalSteer(s, change && i > 120 ? -1 : 1, SIM_DT, 1, steerRampRate(car.speed));
    stepCarPhysics(car, spec, input(throttle === 'flat' ? 1 : Math.min(1, Math.max(0, (kmh / 3.6 - car.speed) * 0.6 + 0.35)), 0, s), env, SIM_DT);
    worst = Math.max(worst, Math.abs(Math.atan2(car.vLat, Math.abs(car.vLong))));
  }
  return worst;
}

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
  let s = 0, worst = 0;
  for (let i = 0; i < 120 * 2.5; i++) {
    s = stepDigitalSteer(s, steer, SIM_DT, 1, steerRampRate(car.speed));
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
  let s = 0, worst = 0;
  for (let i = 0; i < 120 * 5; i++) {
    s = stepDigitalSteer(s, Math.floor(i / 60) % 2 ? 1 : -1, SIM_DT, 1, steerRampRate(car.speed));
    const before = car.yawRate;
    stepCarPhysics(car, spec, input(Math.min(1, Math.max(0, (held - car.speed) * 0.6 + 0.35)), 0, s), env, SIM_DT);
    worst = Math.max(worst, Math.abs(car.yawRate - before) / SIM_DT);
  }
  return worst;
}

/** Full key at `kmh` for 1.2 s, then let go: seconds until the car runs straight, how far it swings back (rad/s), and the front tyres' most slip over their peak. */
function letGo(kmh: number, flat: boolean, assists: Assists, wetness = 0): { straight: number; back: number; front: number } {
  const spec = createCarSpec(team, DEFAULT_SETUP);
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, wetness > 0 ? 'wet' : 'medium', 20, spec);
  warmTyres(car.tire, wetness > 0 ? 55 : 92);
  const env: PhysicsEnv = {
    wheelRoad: levelRoad('asphalt', wetness), rubber: 0.3, trackTemp: 30, assists, assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 1, damageMultiplier: 0.5, performanceScale: 1,
  };
  for (let i = 0; i < 120 * 40 && car.speed * 3.6 < kmh; i++) stepCarPhysics(car, spec, input(1, 0, 0), env, SIM_DT);
  const held = car.speed;
  let s = 0, straight = 0, back = 0, front = 0;
  for (let i = 0; i < 120 * 3.2; i++) {
    const t = i * SIM_DT - 1.2;
    s = stepDigitalSteer(s, t < 0 ? 1 : 0, SIM_DT, 1, steerRampRate(car.speed));
    stepCarPhysics(car, spec, input(flat ? 1 : Math.min(1, Math.max(0, (held - car.speed) * 0.6 + 0.35)), 0, s), env, SIM_DT);
    if (t < 0) front = Math.max(front, Math.abs(car.slipAngleFront) / spec.peakSlipAngle);
    else {
      if (Math.abs(car.yawRate) > 0.04) straight = t;
      back = Math.max(back, car.yawRate);
    }
  }
  return { straight, back, front };
}

/** A car rolling at `kmh` on a level road, driven on the keys: a pedal, and -1, 0 or 1 for the steering; `aside` is the slip of its rear tyres over their peak. */
function rolling(kmh: number, assists: Assists, wetness = 0, wear = 0) {
  const spec = createCarSpec(team, DEFAULT_SETUP), tyre = wetness > 0 ? 'wet' : 'medium', { windowLo, windowHi } = COMPOUND_PARAMS[tyre];
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, tyre, 20, spec);
  warmTyres(car.tire, (windowLo + windowHi) / 2);
  car.tire.wear = wear;
  car.vz = car.vLong = car.speed = kmh / 3.6;
  car.gear = Math.min(7, Math.ceil(kmh / 45));
  const env: PhysicsEnv = { wheelRoad: levelRoad('asphalt', wetness), rubber: 0.3, trackTemp: 30, assists, assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 1, damageMultiplier: 0.5, performanceScale: 1 };
  let s = 0;
  return {
    car,
    step(throttle: number | 'steady', key: number, brake = 0): void {
      s = stepDigitalSteer(s, key, SIM_DT, 1, steerRampRate(car.speed));
      stepCarPhysics(car, spec, input(throttle === 'steady' ? Math.min(1, Math.max(0, (kmh / 3.6 - car.speed) * 0.6 + 0.35)) : throttle, brake, s), env, SIM_DT);
    },
    aside: (): number => Math.abs(Math.atan2(car.vLat + car.yawRate * spec.cgToRear, car.vLong)) / spec.peakSlipAngle,
  };
}

const SPIN = 0.5; // ≈ 29° body slip
const SPEEDS = [80, 130, 180, 230, 280];

describe('keyboard handling stays catchable', () => {
  test('from left to right on the keys the nose swings over without a jolt', () => {
    // the original game 10 to 14 rad/s² (tests/feel)
    for (const kmh of [150, 220, 290]) expect(hardestSwing(kmh)).toBeLessThan(16);
  });

  test('after full lock a key let go straightens the car at once, in the rain a little later, and it does not swing back', () => {
    for (const preset of ['beginner', 'intermediate'] as const) for (const wetness of [0, 0.9]) {
      for (const kmh of [80, 120, 160, 220, 290]) {
        for (const flat of [false, true]) {
          const r = letGo(kmh, flat, ASSIST_PRESETS[preset], wetness);
          const what = `${preset} ${kmh} km/h, wetness ${wetness}${flat ? ', flat out' : ''}`;
          // the original game 0.20-0.25 s at a steady pace, and up to 0.60 s flat out, which pulls the nose on
          expect(r.straight, what).toBeLessThan(flat ? 0.7 : wetness > 0 ? 0.5 : 0.35);
          expect(r.back, what).toBeLessThan(0.15);
          // (the wheels go no further than MOST_SLIP of physics/steering.ts, a fifth over the peak)
          expect(r.front, what).toBeLessThan(1.25);
        }
      }
    }
  });

  test('two wheels on the grass, hands off: the car goes straight on', () => {
    for (const kmh of [170, 230]) {
      const spec = createCarSpec(team, DEFAULT_SETUP);
      const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'medium', 20, spec);
      warmTyres(car.tire, 92);
      car.vz = car.vLong = car.speed = kmh / 3.6;
      car.gear = 5;
      const road = levelRoad(), [grass] = levelRoad('grass').patches;
      const env: PhysicsEnv = {
        wheelRoad: { ...road, patches: [grass, road.patches[1], grass, road.patches[3]] }, rubber: 0.3, trackTemp: 30, assists: ASSIST_PRESETS.intermediate,
        assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 1, damageMultiplier: 0.5, performanceScale: 1,
      };
      let most = 0;
      for (let i = 0; i < 120; i++) {
        stepCarPhysics(car, spec, input(0.3, 0, 0), env, SIM_DT);
        most = Math.max(most, Math.abs(car.yawRate));
      }
      // not at all in the original game; 0.03 rad/s while the grass held those wheels alone back
      expect(most, `${kmh} km/h`).toBeLessThan(0.015);
    }
  });

  test('set up to turn in (front wing 50, rear wing 0) the keys do not turn it round, with the assists in the rain or without them', () => {
    for (const [preset, wetness] of [['intermediate', 0.9], ['expert', 0], ['expert', 0.9]] as const) {
      for (const kmh of [150, 200, 250, 290]) for (const throttle of ['steady', 'flat'] as const) for (const change of [false, true]) {
        // (the original game turned round on every one of these)
        expect(pointed(kmh, throttle, change, ASSIST_PRESETS[preset], wetness), `${preset} ${wetness} ${kmh} ${throttle} ${change}`).toBeLessThan(0.42);
      }
    }
  });

  test('foot flat and a key held in the rain, traction control leaves the rear tyres their grip aside', () => {
    for (const traction of ['medium', 'full'] as const) for (const kmh of SPEEDS) {
      const { step, aside } = rolling(kmh, { ...ASSIST_PRESETS.intermediate, traction }, 0.9);
      let most = 0;
      for (let i = 0; i < 120 * 3; i++) {
        step(1, 1);
        if (i > 60) most = Math.max(most, aside());
      }
      // (half of the peak in the original game; 0.79 to 0.98 of it here if driving counted as much as cornering)
      expect(most, `${traction} ${kmh} km/h`).toBeLessThan(traction === 'full' ? 0.74 : 0.8);
    }
  });

  /** The key held for `seconds`: the least and the most the car turns its way after the first `from` of them (rad/s). */
  function held({ car, step }: ReturnType<typeof rolling>, throttle: number | 'steady', seconds: number, from = 1): { least: number; most: number } {
    let least = Infinity, most = -Infinity;
    for (let i = 0; i < 120 * seconds; i++) {
      step(throttle, 1);
      if (i <= 120 * from) continue;
      least = Math.min(least, -car.yawRate);
      most = Math.max(most, -car.yawRate);
    }
    return { least, most };
  }

  test('foot flat and a key held in the rain on worn tyres, the turning does not come and go', () => {
    for (const kmh of [200, 260, 320]) {
      const { least, most } = held(rolling(kmh, ASSIST_PRESETS.intermediate, 0.9, 0.9), 1, 3, 0.5);
      // (0.8 in the original game; 0.1 to 0.4 while the front tyres gave way only once the tail was out)
      expect(least / most, `${kmh} km/h`).toBeGreaterThan(0.45);
    }
  });

  test('a key held for a moment in the rain and let go: the car turns on as far as in the original game, no further', () => {
    for (const kmh of [120, 160, 200, 230, 260, 290, 320]) {
      const { car, step } = rolling(kmh, ASSIST_PRESETS.intermediate, 0.9);
      for (let i = 0; i < 48; i++) step('steady', 1);
      const { yaw } = car;
      for (let i = 0; i < 180; i++) step('steady', 0);
      // (4.4 to 6.7 degrees there; 7.1 to 7.8 while the front tyres pulled as hard with the hands off)
      expect(yaw - car.yaw, `${kmh} km/h`).toBeLessThan(0.115);
    }
  });

  test('a car thrown round turns its front wheels, they do not jump', () => {
    for (const [aside, round] of [[20, 0], [25, 8], [-25, 8], [10, -12]] as const) for (const kmh of [30, 80, 160]) {
      const { car, step } = rolling(kmh, ASSIST_PRESETS.intermediate);
      car.yawRate = round;
      car.vx -= aside;
      car.vLat = aside;
      let most = 0;
      for (let i = 0; i < 240; i++) {
        const before = car.steerAngle;
        step('steady', 0);
        most = Math.max(most, Math.abs(car.steerAngle - before));
      }
      // (rad in a 120th of a second; 0.16 while they turned faster the further the tail was out, without an end)
      expect(most, `${aside} m/s aside at ${kmh} km/h`).toBeLessThan(0.07);
    }
  });

  const noTraction: Assists = { ...ASSIST_PRESETS.intermediate, traction: 'off' };
  test('without traction control a key turns the car although the rear wheels spin', () => {
    for (const wetness of [0, 0.9]) for (const kmh of [20, 30, 50, 90, 150]) {
      const { car, step } = rolling(kmh, noTraction, wetness);
      for (let i = 0; i < 36; i++) step(1, 0);
      const { yaw } = car;
      let t = 0;
      for (; t < 2 && Math.abs(car.yaw - yaw) < 0.035; t += SIM_DT) step(1, 1);
      // 2 degrees; the original game 0.13 to 0.16 s
      expect(t, `${kmh} km/h, wetness ${wetness}`).toBeLessThan(0.2);
    }
  });

  test('without traction control a key held in the rain keeps turning the car', () => {
    for (const kmh of [200, 230, 260, 290]) {
      const { least, most } = held(rolling(kmh, noTraction, 0.9), 'steady', 4);
      expect(least, `${kmh} km/h`).toBeGreaterThan(0.3);
      expect(most, `${kmh} km/h`).toBeLessThan(0.62);
    }
  });

  test('foot flat without traction control the car sways under a held key, but not over to the other side', () => {
    for (const wetness of [0, 0.9]) for (const kmh of [60, 100, 150, 200]) {
      // (it spins in the original game; 0.6 rad/s the other way while spinning wheels made the front ones give way)
      expect(held(rolling(kmh, noTraction, wetness), 1, 5).least, `${kmh} km/h, wetness ${wetness}`).toBeGreaterThan(-0.12);
    }
  });

  test('wheels locked without ABS, a key still turns the car', () => {
    for (const wetness of [0, 0.9]) for (const kmh of [100, 180, 260]) {
      const { car, step } = rolling(kmh, { ...ASSIST_PRESETS.intermediate, abs: false }, wetness);
      for (let i = 0; i < 36; i++) step(0, 0, 1);
      const { yaw } = car;
      for (let i = 0; i < 144; i++) step(0, 1, 1);
      // 2 to 3 degrees; a tenth of one while locked wheels counted like spinning ones
      expect(yaw - car.yaw, `${kmh} km/h, wetness ${wetness}`).toBeGreaterThan(0.026);
    }
  });

  test('another car throws the tail round in the rain, hands off: the car comes back by itself', () => {
    for (const kmh of [60, 100, 160, 230, 300]) {
      const { car, step } = rolling(kmh, ASSIST_PRESETS.intermediate, 0.9);
      // pushed at the rear: 4 m/s aside, and the turning that comes with it
      car.yawRate = 2.2;
      car.vx -= 4;
      car.vLat = 4;
      let most = 0, calm = 0;
      for (let i = 0; i < 240; i++) {
        step('steady', 0);
        most = Math.max(most, Math.abs(Math.atan2(car.vLat, car.vLong)));
        if (Math.abs(car.yawRate) > 0.09) calm = i * SIM_DT;
      }
      // (the original game turned round, and so did this one below 160 km/h while the front tyres might not pull the nose back)
      expect(most, `${kmh} km/h`).toBeLessThan(0.6);
      expect(calm, `${kmh} km/h`).toBeLessThan(1.2);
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
    const wanted = Math.max(-1, Math.min(1, steerFor(p.speed, Math.atan(arc * car.spec.wheelbase)) + arc * p.speed + p.yawRate));
    if (device === 'pad') steer += Math.max(-6 * SIM_DT, Math.min(6 * SIM_DT, wanted - steer));
    else {
      if (i % 6 === 0) key = steer * wanted < 0 || Math.abs(wanted) > Math.abs(steer) + 0.08 ? Math.sign(wanted) : 0;
      steer = stepDigitalSteer(steer, key, SIM_DT, 1, steerRampRate(p.speed));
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
