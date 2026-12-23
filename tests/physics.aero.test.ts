/**
 * Downforce by ride height, slide and roll (physics/aero.ts), the floor's stall and the bouncing it starts when a car runs
 * too low, the plank on the road, dirty air in the planned limits, and the teeth of the kerbs (race/env.ts).
 */
import { describe, expect, test } from 'bun:test';
import { lateralLimit } from '../src/ai/profile';
import { capability } from '../src/ai/index';
import { DEFAULT_ASSISTS, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { G } from '../src/core/math';
import type { AeroWake, CarPhysicsState, CarSetup, CarSpec, ControlInput, PhysicsEnv } from '../src/core/types';
import { TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { attitudeShare, floorGain, settledDownforce } from '../src/physics/aero';
import { createCarPhysics, createCarSpec, setCarHeld, stepCarPhysics, warmTyres } from '../src/physics/index';
import { buildEnv, kerbTeeth } from '../src/race/env';
import { COAST_INPUT, createWorld, predictHumanStep, snapshotWorld } from '../src/race/index';
import { aeroWake } from '../src/race/wake';
import { poseAt } from '../src/track/track';
import { levelRoad } from './wheelRoadFixture';

const env = (wake?: AeroWake): PhysicsEnv => ({
  wheelRoad: levelRoad(), rubber: 0, trackTemp: 35, assists: { ...DEFAULT_ASSISTS, traction: 'medium', ersAssist: true },
  assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 0, damageMultiplier: 1, performanceScale: 1, ...(wake ? { wake } : {}),
});
const input = (p: Partial<ControlInput>): ControlInput => ({ ...COAST_INPUT, brake: 0, ...p });

function carAt(kmh: number, setup: Partial<CarSetup> = {}, wing = 0.5): { spec: CarSpec; car: CarPhysicsState } {
  const spec = createCarSpec(TEAMS[0]!, { ...DEFAULT_SETUP, ...setup }, {}, { wing, grip: 1 });
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'soft', 10, spec);
  warmTyres(car.tire, 92);
  car.vz = car.speed = car.vLong = kmh / 3.6;
  car.gear = 8;
  return { spec, car };
}

/** Three seconds at a held speed, once settled: load on the tyres (N), its swing, the bounces a second, time on the plank. */
function cruise(kmh: number, setup: Partial<CarSetup> = {}, wing = 0.5) {
  const { spec, car } = carAt(kmh, setup, wing);
  let sum = 0, low = Infinity, high = 0, turns = 0, plank = 0, rate = 0;
  const n = 3 / SIM_DT;
  for (let i = 0; i < 2 * n; i++) {
    stepCarPhysics(car, spec, input({ throttle: 0.6 }), env(), SIM_DT);
    const hold = kmh / 3.6 / car.vLong;
    car.vx *= hold;
    car.vz *= hold;
    if (i < n) continue;
    const s = car.internal.suspension!;
    const load = s.wheels.reduce((a, w) => a + w.load, 0);
    sum += load;
    low = Math.min(low, load);
    high = Math.max(high, load);
    if (spec.rideHeight + s.heave - spec.cgToRear * car.pitch < 0) plank++;
    if (rate * s.heaveRate < 0) turns++;
    rate = s.heaveRate;
  }
  return { spec, car, load: sum / n, swing: (high - low) / 2 / (sum / n), hertz: turns / 6, plank: plank / n };
}

describe('downforce and the attitude of the car', () => {
  test('grows as the floor comes down, falls away below the stall height, never by more than a third', () => {
    const gain = [60, 42, 30, 20, 12, 6].map((mm) => floorGain(mm / 1000));
    for (let i = 1; i < gain.length; i++) expect(gain[i]).toBeGreaterThan(gain[i - 1]!);
    expect(floorGain(0.03)).toBeCloseTo(1, 9);
    expect(floorGain(0.002)).toBeLessThan(floorGain(0.006) - 0.05);
    for (const mm of [4, 0, -5, -50]) expect(floorGain(mm / 1000)).toBeGreaterThan(floorGain(0.006) - 0.3);
    // no steps for the springs to trip over
    for (let h = -0.02; h < 0.08; h += 1e-4) expect(Math.abs(floorGain(h + 1e-4) - floorGain(h))).toBeLessThan(0.005);
  });

  test('a sliding or rolling car loses downforce, most of it at the rear', () => {
    for (const [slide, roll] of [[0.1, 0], [0.3, 0], [0, 0.03]] as const) {
      const front = attitudeShare('front', slide, roll);
      const rear = attitudeShare('rear', slide, roll);
      expect(front).toBeLessThan(1);
      expect(rear).toBeLessThan(front);
      expect(attitudeShare('rear', -slide, -roll)).toBe(rear);
    }
    expect(attitudeShare('rear', 0.05, 0.015)).toBeGreaterThan(0.97); // cornering cleanly costs next to nothing
    expect(attitudeShare('rear', 0.3, 0)).toBeLessThan(0.7);
  });

  test('the downforce planned with is the one the springs settle at', () => {
    for (const rideHeight of [1, 5, 11]) {
      for (const [wing, top] of [[0, 340], [1, 300]] as const) {
        for (const kmh of rideHeight === 1 ? [150, 240] : [150, 240, top]) {
          const { spec, load } = cruise(kmh, { rideHeight }, wing);
          const { front, rear } = settledDownforce(spec, kmh / 3.6);
          const planned = (spec.mass + 10) * G + front + rear;
          expect(Math.abs(load / planned - 1), `ride ${rideHeight}, wing ${wing} at ${kmh}`).toBeLessThan(0.01);
        }
      }
    }
  });
});

describe('running too low', () => {
  test('at top speed a low car bounces, within a tenth of its load; the standard ride height does not', () => {
    const low = cruise(330, { rideHeight: 2 });
    expect(low.swing).toBeGreaterThan(0.01);
    for (const rideHeight of [1, 2, 3]) {
      for (const kmh of [300, 315, 330, 345]) {
        const { swing, hertz } = cruise(kmh, { rideHeight });
        expect(swing, `ride ${rideHeight} at ${kmh}`).toBeLessThan(0.1);
        if (swing > 0.03) expect(hertz).toBeGreaterThan(5);
        // (its plank reaches the road before the floor has stalled far, and throws it back up sooner than the springs would)
        if (swing > 0.03) expect(hertz).toBeLessThan(14);
      }
    }
    // as fast as each circuit's wings let the car go, and in slower corners at any height
    for (const [wing, kmh] of [[0, 352], [0.5, 328], [1, 310]] as const) expect(cruise(kmh, {}, wing).swing).toBeLessThan(0.002);
    for (const wing of [0, 0.5, 1]) expect(cruise(230, { rideHeight: 1 }, wing).swing).toBeLessThan(0.002);
    // stiffer springs hold the floor up
    const soft = cruise(330, { rideHeight: 1 }).swing;
    expect(soft).toBeGreaterThan(0.03);
    expect(cruise(330, { rideHeight: 1, suspension: 11 }).swing).toBeLessThan(0.1 * soft);
  });

  test('it costs downforce in the fastest corners and gains some in the others', () => {
    const df = (rideHeight: number, kmh: number): number => {
      const { front, rear } = settledDownforce(carAt(0, { rideHeight }).spec, kmh / 3.6);
      return front + rear;
    };
    expect(df(1, 180)).toBeGreaterThan(df(5, 180) * 1.02);
    expect(df(1, 310)).toBeLessThan(df(5, 310) * 0.95);
    expect(df(11, 180)).toBeLessThan(df(5, 180) * 0.97);
  });

  test('the plank carries what presses the floor onto the road: less load on the tyres, more drag', () => {
    const { spec, car } = carAt(200);
    const rest = carAt(200).car;
    for (const c of [car, rest]) for (let i = 0; i < 60; i++) stepCarPhysics(c, spec, input({}), env(), SIM_DT);
    const low = { ...spec, rideHeight: 0.008 };
    const before = car.speed;
    for (let i = 0; i < 60; i++) {
      stepCarPhysics(car, low, input({}), env(), SIM_DT);
      stepCarPhysics(rest, spec, input({}), env(), SIM_DT);
    }
    const load = (c: CarPhysicsState): number => c.internal.suspension!.wheels.reduce((a, w) => a + w.load, 0);
    expect(load(car)).toBeLessThan(load(rest) * 0.95);
    expect(before - car.speed).toBeGreaterThan(before - rest.speed);
    // the road holds the floor: it does not sink through
    expect(low.rideHeight + car.internal.suspension!.heave).toBeGreaterThan(-0.004);
  });
});

test('dirty air: the lateral limit planned with is the one the wheels reach', () => {
  const { config } = buildQuickStart({ kind: 'race', layoutId: 'monza', laps: 3, seed: 7, safetyCar: 'off' });
  const track = getLayout('monza');
  const world = createWorld(config, track);
  const [a, b] = world.cars;
  for (const c of world.cars) c.phys.s = 3000;
  Object.assign(a!.phys, { s: 1000, lateral: 0, speed: 60 });
  Object.assign(b!.phys, { s: 1010, lateral: 0, speed: 60 });
  a!.status = b!.status = 'running';
  const wake = aeroWake(world, track, a!);
  expect(wake.rearDownforce).toBeLessThan(0.9);
  for (const kmh of [150, 200, 250]) {
    const { spec, car } = carAt(kmh);
    car.gear = Math.round(kmh / 35);
    const v = kmh / 3.6;
    let trim = 0, mean = 0, best = 0;
    for (let i = 0; i < 8 / SIM_DT; i++) {
      const err = v - car.speed;
      trim = Math.max(-1, Math.min(1, trim + err * 0.02));
      stepCarPhysics(car, spec, input({ throttle: Math.max(0, Math.min(1, err * 0.8 + trim)), steer: Math.min(1, 0.05 + (i * SIM_DT) / 7.2) }), env(wake), SIM_DT);
      warmTyres(car.tire, 92);
      mean += (Math.abs(car.gLat) - mean) * (1 - Math.exp(-SIM_DT / 0.1));
      if (i > 60 && Math.abs(err) < 1.5) best = Math.max(best, mean);
    }
    const planned = lateralLimit(capability(spec, 1, 10, 1, 1, wake), v);
    expect((best * G) / planned, `${kmh} km/h`).toBeGreaterThan(0.97);
    expect((best * G) / planned, `${kmh} km/h`).toBeLessThan(1.03);
    expect(planned).toBeLessThan(lateralLimit(capability(spec, 1, 10, 1, 1), v) * 0.95);
  }
});

describe('serrated kerbs', () => {
  test('the teeth are a wave of the place on the track: bounded, level on average, none finer than a step resolves', () => {
    for (const step of [0.05, 0.2, 0.35, 0.5, 0.7]) {
      let sum = 0, turns = 0, last = 0;
      const n = Math.round(240 / step);
      for (let i = 0; i < n; i++) {
        const tooth = kerbTeeth(i * step, step);
        expect(Math.abs(tooth)).toBeLessThanOrEqual(0.05);
        expect(kerbTeeth(i * step, step)).toBe(tooth);
        sum += tooth;
        if (tooth * last < 0) turns++;
        last = tooth;
      }
      expect(Math.abs(sum / n)).toBeLessThan(0.002);
      expect(turns, `step ${step}`).toBeGreaterThan(100); // at least a tooth every 2.4 m
      expect(turns / n, `step ${step}`).toBeLessThan(0.8); // and never up and down from one step to the next
    }
  });

  test('a wheel on a kerb shakes, the same way every time it is driven, and settles off it', () => {
    const { config } = buildQuickStart({ kind: 'timeTrial', layoutId: 'monza', laps: 3, seed: 7, safetyCar: 'off' });
    const track = getLayout('monza');
    const straight = track.curvature.findIndex((_, i) => Array.from({ length: 100 }, (__, j) => track.curvature[(i + j) % track.count]!).every((k) => Math.abs(k) < 5e-4));
    const kerbed = { ...track, kerbRight: new Float64Array(track.count).fill(1.5) };
    const start = createWorld(config, track);
    const pose = poseAt(track, track.s[straight]!, track.halfWidth[straight]! - 0.3);
    Object.assign(start.cars[0]!.phys, pose, { trackIndex: straight, vx: 40 * Math.sin(pose.yaw), vz: 40 * Math.cos(pose.yaw), speed: 40, vLong: 40, gear: 4 });
    setCarHeld(start.cars[0]!.phys, false);
    delete start.cars[0]!.phys.internal.suspension;
    const drive = (road: typeof track) => {
      const w = snapshotWorld(start);
      const loads: number[] = [];
      for (let i = 0; i < 90; i++) {
        predictHumanStep(w, road, w.cars[0]!, input({ throttle: 0.4 }), SIM_DT);
        loads.push(w.cars[0]!.phys.internal.suspension!.wheels[1].load);
      }
      return { loads, car: w.cars[0]!.phys };
    };
    const shaken = drive(kerbed), plain = drive({ ...track, kerbRight: new Float64Array(track.count) });
    // (the bumps of the road shake it as well: what the teeth add to them)
    const added = shaken.loads.map((load, i) => Math.abs(load - plain.loads[i]!)).slice(40);
    expect(Math.max(...added)).toBeGreaterThan(400);
    expect(drive(kerbed).loads).toEqual(shaken.loads);
    expect(drive(kerbed).car).toEqual(shaken.car);
    // the kerb under the car depends on where it is, not on when
    const w = snapshotWorld(start);
    const here = buildEnv(w, kerbed, w.cars[0]!).wheelRoad;
    w.time += 3.21;
    w.tick += 385;
    expect(buildEnv(w, kerbed, w.cars[0]!).wheelRoad).toEqual(here);
  });
});
