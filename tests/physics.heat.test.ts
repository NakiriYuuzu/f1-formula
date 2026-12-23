/**
 * Heat of tyres and brakes per wheel, and water under the tyres (physics/heat.ts, tyres.ts, film.ts): what each is
 * caused by, what it costs, that whoever plans with the limits knows of it, and how an online guest, a replay and the
 * drying line see it.
 */
import { describe, expect, test } from 'bun:test';
import { ReplayRecorder, sampleClip } from '../src/app/replay';
import { computeAIInput } from '../src/ai/index';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { angleDiff } from '../src/core/math';
import type { CarPhysicsState, ControlInput, PhysicsEnv, SessionConfig, TireCompound, WeatherKind } from '../src/core/types';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { contactShare, filmLift, filmUnder } from '../src/physics/film';
import { discBite, tyrePressure } from '../src/physics/heat';
import {
  brakeBite, createCarPhysics, createCarSpec, maxBrakeDecel, rubberGrip, seenWork, stepCarPhysics, stepHeat, warmTyres, wetGrip,
} from '../src/physics/index';
import { wheelGrip } from '../src/physics/tyres';
import { buildRenderFrame, createWorld, stepWorld } from '../src/race/index';
import { wetnessAt } from '../src/race/weather';
import { WATER } from '../src/supernova/contract';
import { levelRoad } from './wheelRoadFixture';

const spec = createCarSpec(TEAMS[0]!, DEFAULT_SETUP);
const mean = (a: readonly number[]): number => a.reduce((s, x) => s + x, 0) / a.length;

function makeCar(compound: TireCompound, kmh: number, discs = 500): CarPhysicsState {
  const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, compound, 50, spec);
  warmTyres(car.tire, 95);
  car.discs = [discs, discs, discs, discs];
  car.vz = car.speed = car.vLong = kmh / 3.6;
  car.gear = 6;
  return car;
}

function makeEnv(wetness = 0): PhysicsEnv {
  return {
    wheelRoad: levelRoad('asphalt', wetness), rubber: 0, trackTemp: 35, airTemp: 25, assists: { ...DEFAULT_ASSISTS, abs: true, traction: 'full' }, assistTargetSpeed: null,
    wearMultiplier: 1, fuelMultiplier: 1, damageMultiplier: 1, performanceScale: 1,
  };
}

const input = (p: Partial<ControlInput>): ControlInput => ({
  throttle: 0, brake: 0, steer: 0, shiftUp: false, shiftDown: false, drsPressed: false, ersCycle: false, limiterToggle: false, overtakeHeld: false, ...p,
});

/** Hold a speed (km/h) and an angle of the front wheels (rad) for some seconds. */
function hold(car: CarPhysicsState, env: PhysicsEnv, kmh: number, wheel: number, seconds: number): void {
  for (let i = 0; i < seconds / SIM_DT; i++) stepCarPhysics(car, spec, input({ throttle: Math.min(1, Math.max(0, (kmh / 3.6 - car.speed) * 0.5)), wheel }), env, SIM_DT);
}

/** Metres it takes to stop from `from` to `to` km/h at full pedal. */
function stop(car: CarPhysicsState, env: PhysicsEnv, to: number): number {
  const z = car.z;
  for (let t = 0; car.speed > to / 3.6 && t < 15; t += SIM_DT) stepCarPhysics(car, spec, input({ brake: 1 }), env, SIM_DT);
  return car.z - z;
}

describe('tyre heat', () => {
  test('a corner heats the treads, most the outside front one; the carcass follows over laps, not corners', () => {
    const car = makeCar('medium', 180);
    const env = makeEnv();
    hold(car, env, 180, 0, 8);
    const tread = [...car.tire.tread], carcass = [...car.tire.carcass];
    hold(car, env, 180, 0.5, 3); // to the right: the left wheels are the outside ones
    const rise = car.tire.tread.map((t, i) => t - tread[i]!);
    expect(rise[0]).toBeGreaterThan(15);
    expect(rise[0]).toBeGreaterThan(rise[1]! + 5);
    expect(rise[2]).toBeGreaterThan(rise[3]!);
    car.tire.carcass.forEach((t, i) => expect(Math.abs(t - carcass[i]!)).toBeLessThan(5));
    const hot = car.tire.tread[0];
    hold(car, env, 180, 0, 6);
    expect(car.tire.tread[0]).toBeLessThan(hot - 10);
  });

  test('the pressure is the carcass temperature: about 1 psi for 10 °C', () => {
    const rise = tyrePressure(spec, 0, 100) - tyrePressure(spec, 0, 70);
    expect(tyrePressure(spec, 0, 70)).toBeCloseTo(spec.tyrePressure[0], 9);
    expect(rise).toBeGreaterThan(2.5);
    expect(rise).toBeLessThan(4);
  });

  test('graining comes from sliding on a cold carcass and wears off a warm one; blistering from an overheated one, for good', () => {
    const run = (carcass: number, wheel: number, seconds: number, wetness = 0, car = makeCar('medium', 150)): CarPhysicsState => {
      const env = makeEnv(wetness);
      for (let t = 0; t < seconds; t += 0.5) {
        car.tire.carcass = [carcass, carcass, carcass, carcass];
        hold(car, env, 150, wheel, 0.5);
      }
      return car;
    };
    const cold = run(65, 0.07, 60);
    expect(cold.tire.graining[0]).toBeGreaterThan(0.2);
    expect(cold.tire.blistering).toEqual([0, 0]);
    // (rolling straight on it tears nothing, nor does sliding on water)
    expect(run(65, 0, 60).tire.graining[0]).toBeLessThan(cold.tire.graining[0] / 5);
    expect(run(65, 0.028, 60, 0.6).tire.graining[0]).toBe(0);
    const hot = run(120, 0.07, 60);
    expect(hot.tire.blistering[0]).toBeGreaterThan(0.02);
    expect(hot.tire.graining).toEqual([0, 0]);
    // both cost grip
    for (const car of [cold, hot]) {
      warmTyres(car.tire, 95);
      const clean = { ...makeCar('medium', 150).tire, wear: car.tire.wear };
      expect(rubberGrip(car.tire)).toBeLessThan(rubberGrip(clean));
      expect(wheelGrip(car.tire, 0)).toBeLessThan(wheelGrip(clean, 0));
    }
    const grained = cold.tire.graining[0], blisters = hot.tire.blistering[0];
    run(95, 0.07, 120, 0, cold);
    run(95, 0.07, 120, 0, hot);
    expect(cold.tire.graining[0]).toBeLessThan(grained / 2);
    expect(hot.tire.blistering[0]).toBe(blisters);
  });

  test('a grained and a blistered set wear faster', () => {
    const worn = (kind: 'graining' | 'blistering' | null): number => {
      const car = makeCar('medium', 150);
      if (kind) car.tire[kind] = [1, 1];
      hold(car, makeEnv(), 150, 0.042, 3);
      return car.tire.wear;
    };
    expect(worn('graining')).toBeGreaterThan(worn(null) * 1.1);
    expect(worn('blistering')).toBeGreaterThan(worn(null) * 1.2);
  });
});

describe('brake discs', () => {
  test('cold and overheated discs take longer to stop the car; the stop itself heats them', () => {
    const from = (discs: number): number => stop(makeCar('medium', 290, discs), makeEnv(), 80);
    const best = from(700);
    expect(from(150)).toBeGreaterThan(best + 4);
    expect(from(1250)).toBeGreaterThan(best + 4);
    expect(from(500)).toBeLessThan(best + 2);
    const car = makeCar('medium', 290, 400);
    stop(car, makeEnv(), 80);
    car.discs.forEach((t) => expect(t).toBeGreaterThan(550));
    expect(car.discs[0]).toBeGreaterThan(car.discs[2]); // the ERS does part of the rear braking
  });

  test('a minute behind the safety car without braking leaves them cold', () => {
    const car = makeCar('medium', 160, 650);
    hold(car, makeEnv(), 160, 0, 60);
    expect(Math.max(...car.discs)).toBeLessThan(300);
    expect(brakeBite(car.discs, spec.brakeBias)).toBeLessThan(0.85);
    expect(discBite(650)).toBe(1);
  });

  test('the formation lap leaves the field on the grid with cold brakes', () => {
    const track = getLayout('silverstone');
    const cfg = config('silverstone', 'clear', 2, 6);
    const w = createWorld({ ...cfg, rules: { ...cfg.rules, formationLap: true } }, track);
    while (w.session.phase !== 'lights' && w.time < 400) stepWorld(w, track, [], SIM_DT);
    expect(w.session.phase).toBe('lights');
    for (const c of w.cars) {
      expect(Math.max(...c.phys.discs)).toBeLessThan(300);
      expect(brakeBite(c.phys.discs, c.spec.brakeBias)).toBeLessThan(0.8);
    }
  }, 60_000);
});

describe('water', () => {
  const lift = (compound: TireCompound, wetness: number, speed: number, wear = 0, psi = 22): number => filmLift(filmUnder(compound, wear, wetness * WATER.asphalt, psi), speed);

  test('a tyre floats more with depth, speed, wear and less pressure, a slick first and a full wet last; a loaded wheel less', () => {
    expect(lift('soft', 0.8, 70)).toBeGreaterThan(lift('soft', 0.4, 70) * 1.5);
    expect(lift('soft', 0.8, 80)).toBeGreaterThan(lift('soft', 0.8, 50) * 2);
    expect(lift('soft', 1, 80)).toBeGreaterThan(lift('inter', 1, 80));
    expect(lift('inter', 1, 80)).toBeGreaterThan(lift('wet', 1, 80));
    expect(lift('wet', 0.5, 80)).toBe(0);
    expect(lift('wet', 1, 80, 0.8)).toBeGreaterThan(lift('wet', 1, 80));
    expect(lift('inter', 1, 80, 0, 18)).toBeGreaterThan(lift('inter', 1, 80, 0, 24));
    expect(lift('inter', 0, 90)).toBe(0);
    expect(contactShare(3000, 2000)).toBeLessThan(contactShare(9000, 2000));
    expect(contactShare(3000, 0)).toBe(1);
  });

  test('slicks, then inters, then full wets are the quickest as the water rises', () => {
    const best = (w: number): TireCompound => (['soft', 'inter', 'wet'] as const).reduce((a, b) => (wetGrip(b, w) > wetGrip(a, w) ? b : a));
    expect([0, 0.1, 0.35, 0.5, 0.75, 1].map(best)).toEqual(['soft', 'soft', 'inter', 'inter', 'wet', 'wet']);
  });

  test('on a flooded road a slick takes about twice as far to brake; the limits the drivers plan with say what the wheels do', () => {
    const psi = (car: CarPhysicsState): number => tyrePressure(spec, 0, car.tire.carcass[0]);
    for (const [compound, wetness] of [['soft', 0.6], ['inter', 0.5], ['wet', 0.9]] as const) {
      const car = makeCar(compound, 280, 700);
      const temp = compound === 'soft' ? 95 : 60;
      warmTyres(car.tire, temp);
      const film = filmUnder(compound, 0, wetness * WATER.asphalt, psi(car));
      const env = makeEnv(wetness);
      const damp = wetGrip(compound, wetness) / contactShare(5500, filmLift(filmUnder(compound, 0, wetness * WATER.asphalt, 22), 55));
      let braked = 0, planned = 0;
      for (let t = 0; t < 1.5; t += SIM_DT) {
        const before = car.speed;
        stepCarPhysics(car, spec, input({ brake: 1 }), env, SIM_DT);
        if (t < 0.3) continue;
        braked += before - car.speed;
        planned += maxBrakeDecel(spec, before, damp * rubberGrip(car.tire), car.fuelKg, film) * SIM_DT;
      }
      expect(Math.abs(braked / planned - 1)).toBeLessThan(0.12);
    }
    const dry = stop(makeCar('soft', 280, 700), makeEnv(), 100);
    expect(stop(makeCar('soft', 280, 700), makeEnv(0.8), 100)).toBeGreaterThan(dry * 1.8);
  });

  test('the racing line dries first: beside it the water lies on', () => {
    const track = getLayout('silverstone');
    const w = createWorld(config('silverstone', 'heavyRain', 2, 3), track);
    expect(w.weather.offLine).toBe(w.weather.wetness);
    w.weather.kind = 'clear';
    w.weather.rain = 0;
    for (let i = 0; i < 120 / SIM_DT; i++) stepWorld(w, track, [], SIM_DT);
    const { wetness, offLine } = w.weather;
    expect(offLine).toBeGreaterThan(wetness + 0.1);
    const line = track.racingLine[100]!;
    expect(wetnessAt(track, w.weather, track.s[100]!, line)).toBeCloseTo(wetness, 6);
    expect(wetnessAt(track, w.weather, track.s[100]!, line + (line > 0 ? -5 : 5))).toBeCloseTo(offLine, 6);
    // the wheels of a car across the edge of the strip run through different depths
    const depths = w.cars.flatMap((c) => c.phys.internal.suspension?.wheels.map((x) => x.water) ?? []);
    expect(Math.max(...depths)).toBeGreaterThan(Math.min(...depths));
  }, 60_000);
});

function config(layoutId: string, weather: WeatherKind, laps: number, cars: number): SessionConfig {
  return {
    mode: 'grandPrix', kind: 'race', layoutId, laps, timeLimit: null, qualifyingLaps: 0, weather, dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 90, players: [],
    grid: DRIVERS.slice(0, cars).map((d) => ({ driverId: d.id, teamId: d.teamId, playerIndex: -1, startCompound: weather === 'clear' ? 'medium' : 'wet' })),
    teams: TEAMS, drivers: DRIVERS, rules: { ...DEFAULT_RULES, safetyCar: 'off', mandatoryPitStop: false }, seed: 5, ghost: null, objective: null,
  } as SessionConfig;
}

describe('the heat other screens show', () => {
  test("a guest works out the other cars' treads and discs from their motion", () => {
    const track = getLayout('monza');
    const w = createWorld(config('monza', 'clear', 3, 1), track);
    const car = w.cars[0]!;
    const seen = structuredClone(car.phys);
    const every = 4; // 30 Hz
    let tread = 0, disc = 0, n = 0;
    let v = 0, course = 0;
    for (let i = 0; i < 100 / SIM_DT; i++) {
      stepWorld(w, track, [], SIM_DT);
      w.events.length = 0;
      if (i % every !== 0) continue;
      const p = car.phys, h = every * SIM_DT;
      const c = p.speed > 1 ? Math.atan2(p.vx, p.vz) : p.yaw;
      Object.assign(seen, { speed: p.speed, brake: p.brake, throttle: p.throttle, fuelKg: p.fuelKg });
      const { trackTemp, airTemp } = w.weather;
      stepHeat(seen, car.spec, { trackTemp, airTemp, speed: p.speed, airflow: p.speed }, h, seenWork(seen, car.spec, (p.speed - v) / h, angleDiff(course, c) / h, 0, h));
      seen.tire.carcass = [...p.tire.carcass];
      v = p.speed; course = c;
      if (w.time < 30) continue;
      n++;
      tread += mean(p.tire.tread.map((t, k) => Math.abs(t - seen.tire.tread[k]!)));
      disc += mean(p.discs.map((t, k) => Math.abs(t - seen.discs[k]!)));
    }
    expect(tread / n).toBeLessThan(12);
    expect(disc / n).toBeLessThan(80);
  }, 60_000);

  test('the frame and a replay carry treads, discs, sliding and the height of the floor per wheel', () => {
    const track = getLayout('monza');
    const w = createWorld(config('monza', 'clear', 2, 2), track);
    for (let i = 0; i < 40 / SIM_DT; i++) stepWorld(w, track, w.cars.map((c) => computeAIInput(w, c, track, SIM_DT)), SIM_DT);
    const frame = buildRenderFrame(w, track);
    const recorder = new ReplayRecorder(10, 2);
    recorder.maybeRecord(1, () => frame);
    recorder.maybeRecord(1.1, () => frame);
    const shown = sampleClip(recorder.toClip(), 1.05)!;
    expect(shown.weather.offLine).toBe(w.weather.offLine);
    frame.cars.forEach((c, k) => {
      const p = w.cars[k]!.phys;
      expect(c.tread).toEqual([...p.tire.tread]);
      expect(c.discs).toEqual([...p.discs]);
      const r = shown.cars[k]!;
      c.wheels!.forEach((wheel, i) => {
        expect(wheel.ride).toBeGreaterThan(0);
        expect(wheel.ride).toBeLessThan(0.08);
        expect(Math.abs(r.tread![i]! - c.tread![i]!)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(r.discs![i]! - c.discs![i]!)).toBeLessThanOrEqual(2.5);
        expect(Math.abs(r.wheels![i]!.ride - wheel.ride)).toBeLessThanOrEqual(0.00026);
        expect(Math.abs(r.wheels![i]!.slide - Math.min(5.1, wheel.slide))).toBeLessThanOrEqual(0.011);
      });
    });
  }, 60_000);
});
