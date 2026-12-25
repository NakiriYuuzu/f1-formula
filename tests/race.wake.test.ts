/**
 * Aerodynamic wake: tow and dirty air from the car ahead (race/wake.ts), the physics applying it (drag / downforce)
 * and the AI planning with it (capability).
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { DEFAULT_ASSISTS, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import type { AeroWake, CarEntry, ControlInput, PhysicsEnv, WorldState } from '../src/core/types';
import { capability, cornerSpeed } from '../src/ai/index';
import { FILM_GRID } from '../src/data/filmGrid';
import { TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { createCarPhysics, createCarSpec, stepCarPhysics, warmTyres } from '../src/physics/index';
import { parseQuickStart } from '../src/app/quickStart';
import { sanitizeRules } from '../src/meta/guards';
import { createWorld, stepWorld } from '../src/race/index';
import { CLEAN_AIR, HANDED, TOW_FURTHER, WAKE_RANGE, aeroWake, dirtyLoss, towGain, towOver } from '../src/race/wake';
import { sampleAt } from '../src/track/track';
import { wakeIndicator } from '../src/ui/hud/telemetry';
import { useFictionalRoster } from './rosterFixture';
import { levelRoad } from './wheelRoadFixture';

function world(kind: 'race' | 'quali' = 'race', aeroWake?: boolean): WorldState {
  const { config } = buildQuickStart({ kind, layoutId: 'isola-verde', laps: 3, seed: 7, safetyCar: 'off' });
  if (aeroWake !== undefined) config.rules = { ...config.rules, aeroWake };
  return createWorld(config, getLayout(config.layoutId));
}

/** The first cars of the grid on the racing line (`lat` m beside it), `gaps` metres ahead of the first (at `from`), at 60 m/s (the second at `vB`); every other car parked far away. */
function train(w: WorldState, gaps: readonly number[], lat = 0, vB = 60, from = 1000): CarEntry[] {
  const track = getLayout('isola-verde');
  for (const c of w.cars) c.phys.s = 2500;
  return [0, ...gaps].map((gap, i) => {
    const c = w.cars[i]!;
    c.phys.s = from + gap;
    c.phys.lateral = sampleAt(track, track.racingLine, c.phys.s) + (i === 0 ? 0 : lat);
    c.phys.speed = i === 1 ? vB : 60;
    c.status = 'running';
    c.pit.phase = 'none';
    return c;
  });
}

/** The tow of a wake: from the air past the car, as its drag also has what a follower takes from the car ahead. */
const towOf = (wake: AeroWake): number => 1 - wake.air ** 2;

/** Car `b` placed `ds` metres ahead of `a` (offset `lat`, speed `vB`); every other car parked far away. */
function pair(w: WorldState, ds: number, lat = 0, vB = 60, from = 1000): { a: CarEntry; b: CarEntry } {
  const [a, b] = train(w, [ds], lat, vB, from);
  return { a: a!, b: b! };
}

// written against the fictional field (data/teams.ts); the game's default is the real grid
beforeEach(useFictionalRoster);

describe('aero wake', () => {
  const track = getLayout('isola-verde');

  /** Downforce (share of clean air's) `car` loses in its wake, and how much of that at the front axle. */
  const lost = (car: CarEntry, wake: AeroWake): { total: number; front: number } => {
    const front = car.spec.aeroBalance * (1 - wake.frontDownforce);
    const total = front + (1 - car.spec.aeroBalance) * (1 - wake.rearDownforce);
    return { total, front: front / total };
  };

  test('close behind in line: tow and dirty air, both fading with the gap', () => {
    const w = world();
    const at = (gap: number): AeroWake => aeroWake(w, track, pair(w, gap).a);
    // the downforce real followers lose, as far as the speed they lost in fast corners tells, three fifths of it at the front
    const { a } = pair(w, 10);
    for (const [gap, low, high] of [[20, 0.06, 0.19], [65, 0.02, 0.07]] as const) {
      expect(lost(a, at(gap)).total).toBeCloseTo(dirtyLoss(gap), 9);
      expect(lost(a, at(gap)).total).toBeGreaterThan(low);
      expect(lost(a, at(gap)).total).toBeLessThan(high);
      expect(lost(a, at(gap)).front).toBeCloseTo(0.6, 9);
    }
    for (const [near, far] of [[6, 10], [10, 25], [25, 60]] as const) {
      expect(at(near).drag).toBeLessThan(at(far).drag);
      expect(at(near).frontDownforce).toBeLessThan(at(far).frontDownforce);
      expect(at(near).rearDownforce).toBeLessThan(at(far).rearDownforce);
    }
    // nose to tail a car keeps the grip to brake with
    expect(lost(a, at(6)).total).toBeLessThan(0.2);
    expect(at(WAKE_RANGE)).toBe(CLEAN_AIR);
  });

  test('the tow behind one car: as real cars have it, near and far', () => {
    const w = world();
    // (what they lost of their drag on the straights of 2023, flat out with the flap shut)
    for (const [gap, low, high] of [[20, 0.06, 0.12], [100, 0.03, 0.06], [150, 0.02, 0.05], [370, 0.01, 0.025]] as const) {
      const wake = aeroWake(w, track, pair(w, gap).a);
      expect(towOf(wake)).toBeCloseTo(towGain(gap), 9);
      expect(towOf(wake)).toBeGreaterThan(low);
      expect(towOf(wake)).toBeLessThan(high);
      // beyond the reach of what a follower takes from the car ahead there is nothing else in its drag
      if (gap >= 140) expect(1 - wake.drag).toBeCloseTo(towGain(gap), 9);
    }
  });

  test('a train: every further car ahead adds a part of its own tow', () => {
    const w = world();
    const tow = (cars: CarEntry[], i = 0): number => towOf(aeroWake(w, track, cars[i]!));
    // (real cars: .42, give or take .03)
    expect(Math.abs(TOW_FURTHER - 0.42)).toBeLessThanOrEqual(0.03);
    expect(tow(train(w, [40, 90]))).toBeCloseTo(towGain(40) + TOW_FURTHER * towGain(90), 9);
    // the order on the grid does not matter, and beyond the fourth car nobody has measured anything
    expect(tow(train(w, [90, 40]))).toBeCloseTo(towGain(40) + TOW_FURTHER * towGain(90), 9);
    const four = towGain(40) + TOW_FURTHER * (towGain(80) + towGain(120) + towGain(160));
    expect(tow(train(w, [40, 80, 120, 160]))).toBeCloseTo(four, 9);
    expect(tow(train(w, [40, 80, 120, 160, 200, 240]))).toBeCloseTo(four, 9);
    for (const gap of [10, 30, 60, 100, 140]) {
      const cars = train(w, [gap, 2 * gap]);
      expect(tow(cars, 0) - tow(cars, 1)).toBeCloseTo(TOW_FURTHER * towGain(2 * gap), 9);
    }
  });

  test('a follower in line takes drag off, the car ahead gets it; in the middle of a group the tow alone counts', () => {
    const w = world();
    const both = (gap: number, lat = 0): [AeroWake, AeroWake] => { const { a, b } = pair(w, gap, lat); return [aeroWake(w, track, a), aeroWake(w, track, b)]; };
    for (const [gap, part] of [[10, 1], [40, 1], [80, 1], [110, 0.5]] as const) {
      const [behind, ahead] = both(gap);
      expect(behind.drag).toBeCloseTo(1 - towGain(gap) - part * HANDED, 9);
      expect(ahead.drag).toBeCloseTo(1 + part * HANDED, 9);
      expect(ahead).toEqual({ ...CLEAN_AIR, drag: ahead.drag });
    }
    expect(both(140)[1]).toBe(CLEAN_AIR);
    // not for one beside it, nor for one it leaves behind
    expect(both(40, 5)[1]).toBe(CLEAN_AIR);
    const { a, b } = pair(w, 40);
    a.phys.speed = 50;
    expect(aeroWake(w, track, b)).toBe(CLEAN_AIR);
    // nor in the rain
    w.weather.wetness = 0.5;
    const [behind, ahead] = both(40);
    expect(behind.drag).toBeCloseTo(1 - towGain(40), 9);
    expect(ahead).toBe(CLEAN_AIR);
    w.weather.wetness = 0;
    // three in a row: the one in the middle runs by the tow alone, and both followers gain on the car ahead of them
    const cars = train(w, [60, 120]);
    expect(aeroWake(w, track, cars[1]!).drag).toBeCloseTo(1 - towGain(60), 9);
    expect(towOver(w, track, cars[0]!)).toBeCloseTo(TOW_FURTHER * towGain(120) + HANDED, 9);
    expect(towOver(w, track, cars[1]!)).toBeCloseTo(towGain(60) + HANDED, 9);
    expect(towOver(w, track, cars[2]!)).toBe(0);
  });

  test('the wake lies on the line the car ahead took and widens behind it', () => {
    const w = world();
    const share = (gap: number, lat: number): number => towOf(aeroWake(w, track, pair(w, gap, lat).a)) / towGain(gap);
    // on the racing line both, wherever on the road that is
    expect(share(300, 0)).toBeCloseTo(1, 9);
    expect(share(15, 1.4)).toBeCloseTo(1, 9);
    expect(share(15, 2.6)).toBeGreaterThan(0.3);
    expect(share(15, 2.6)).toBeLessThan(0.7);
    expect(share(15, 3.9)).toBe(0);
    // 3 m beside it a car close behind has pulled out of most of it, one 150 m back is still in it
    expect(share(12, 3)).toBeLessThan(0.4);
    expect(share(150, 3)).toBeGreaterThan(0.8);
  });

  test('the car ahead brakes for the corner: the tow lasts to the end of the straight', () => {
    const w = world();
    // (the main straight ends in a corner of 37 m/s at 560 m)
    const { a } = pair(w, 120, 0, 35, 430);
    a.phys.speed = 88;
    expect(towOf(aeroWake(w, track, a))).toBeCloseTo(towGain(120), 9);
  });

  test('a car that stands or crawls on a straight leaves no tow at any distance', () => {
    const w = world();
    for (const v of [0, 22]) for (const gap of [10, 30, 64, 80, 120, 200, 300, 440]) {
      const { a } = pair(w, gap, 0, v, 0);
      a.phys.speed = 88;
      expect(aeroWake(w, track, a)).toBe(CLEAN_AIR);
    }
  });

  test('a car that loses more in dirty air: APXGP, and no other of the season', () => {
    const w = world();
    const { a } = pair(w, 15);
    const normal = aeroWake(w, track, a);
    a.spec = { ...a.spec, dirtyAir: 1.25 };
    const worse = aeroWake(w, track, a);
    expect(1 - worse.frontDownforce).toBeCloseTo(1.25 * (1 - normal.frontDownforce), 9);
    expect(1 - worse.rearDownforce).toBeCloseTo(1.25 * (1 - normal.rearDownforce), 9);
    expect(worse.drag).toBe(normal.drag);
    const loss = (t: (typeof TEAMS)[number]) => createCarSpec(t, DEFAULT_SETUP).dirtyAir;
    expect(FILM_GRID.teams.filter((t) => loss(t) !== 1).map((t) => [t.id, loss(t)])).toEqual([['apxgp', 1.25]]);
    expect(TEAMS.map(loss)).toEqual(TEAMS.map(() => 1));
  });

  test('clean air: off line, alongside, a much slower car ahead, or not a race', () => {
    const w = world();
    const { a } = pair(w, 15, 4);
    expect(aeroWake(w, track, a)).toBe(CLEAN_AIR);
    pair(w, 3);
    expect(aeroWake(w, track, a)).toBe(CLEAN_AIR);
    pair(w, 15, 0, 20);
    expect(aeroWake(w, track, a)).toBe(CLEAN_AIR);
    const q = world('quali');
    expect(q.config.kind).not.toBe('race');
    const qa = pair(q, 15).a;
    expect(aeroWake(q, track, qa)).toBe(CLEAN_AIR);
  });

  test('physics: the tow raises the speed down a straight; the AI plans slower corners in dirty air', () => {
    const spec = createCarSpec(TEAMS[0]!, DEFAULT_SETUP);
    const env = (wake?: AeroWake): PhysicsEnv => ({
      wheelRoad: levelRoad(),
      rubber: 0,
      trackTemp: 35,
      assists: { ...DEFAULT_ASSISTS, ersAssist: false, traction: 'full' },
      assistTargetSpeed: null,
      wearMultiplier: 1,
      fuelMultiplier: 1,
      damageMultiplier: 1,
      performanceScale: 1,
      ...(wake ? { wake } : {}),
    });
    const input: ControlInput = {
      throttle: 1,
      brake: 0,
      steer: 0,
      shiftUp: false,
      shiftDown: false,
      drsPressed: false,
      ersCycle: false,
      limiterToggle: false,
      overtakeHeld: false,
    };
    const flatOut = (wake?: AeroWake): number => {
      const car = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'soft', 50, spec);
      warmTyres(car.tire, 92);
      car.ers.mode = 'hotlap';
      for (let i = 0; i < Math.round(20 / SIM_DT); i++) stepCarPhysics(car, spec, input, env(wake), SIM_DT);
      return car.speed;
    };
    const tow: AeroWake = { ...CLEAN_AIR, drag: 1 - towGain(15), air: Math.sqrt(1 - towGain(15)) };
    const followed: AeroWake = { ...CLEAN_AIR, drag: 1 + HANDED };
    expect(flatOut(tow) - flatOut()).toBeGreaterThan(2);
    expect(flatOut() - flatOut(followed)).toBeGreaterThan(1);
    expect(capability(spec, 1, 50, 1, 1, followed).drag / capability(spec, 1, 50, 1, 1).drag).toBeCloseTo(1 + HANDED, 2);
    // dirty air: a fast corner is slower, a tow alone does not slow it (the rear tyres have less drag to push against)
    const dirty: AeroWake = { ...CLEAN_AIR, frontDownforce: 0.7, rearDownforce: 0.84 };
    const clean = cornerSpeed(capability(spec, 1, 50, 1, 1), 1 / 150);
    expect(cornerSpeed(capability(spec, 1, 50, 1, 1, dirty), 1 / 150)).toBeLessThan(clean * 0.94);
    const towed = cornerSpeed(capability(spec, 1, 50, 1, 1, tow), 1 / 150);
    expect(towed).toBeGreaterThanOrEqual(clean);
    expect(towed).toBeLessThan(clean * 1.005);
  });

  test('rules.aeroWake: off means clean air everywhere; on, the cars record the wake they run in', () => {
    const off = world('race', false);
    expect(aeroWake(off, track, pair(off, 15).a)).toBe(CLEAN_AIR);
    const seen = (w: WorldState): boolean => {
      let any = false;
      for (let i = 0; i < Math.round(40 / SIM_DT); i++) {
        stepWorld(w, track, [null, null], SIM_DT);
        w.events.length = 0;
        if (w.cars.some((c) => c.race.wake.drag < 1)) any = true;
      }
      return any;
    };
    expect(seen(world('race', false))).toBe(false);
    expect(seen(world('race', true))).toBe(true);
  }, 60000);

  test('URL quick start: wake=0 / 1 sets the rule, anything else keeps the default (on)', () => {
    const any = (): boolean => true;
    expect(parseQuickStart('?quick=race&wake=0', any)?.aeroWake).toBe(false);
    expect(parseQuickStart('?quick=split&wake=1', any)?.aeroWake).toBe(true);
    expect(parseQuickStart('?quick=race&wake=yes', any)?.aeroWake).toBeUndefined();
    expect(buildQuickStart({ kind: 'race', seed: 1, aeroWake: false }).config.rules.aeroWake).toBe(false);
    expect(buildQuickStart({ kind: 'race', seed: 1 }).config.rules.aeroWake).toBe(true);
  });

  test('old saves without the rule get it on; an explicit off is kept', () => {
    const { aeroWake: _, ...legacy } = sanitizeRules({});
    expect(sanitizeRules(legacy).aeroWake).toBe(true);
    expect(sanitizeRules({ ...legacy, aeroWake: false }).aeroWake).toBe(false);
  });
});

describe('HUD wake pill', () => {
  const close: AeroWake = { drag: 0.88, frontDownforce: 0.86, rearDownforce: 0.95, air: 0.94 };
  const far: AeroWake = { drag: 0.95, frontDownforce: 0.95, rearDownforce: 0.98, air: 0.97 };
  test('the tow while it takes the car closer to the one ahead, dirty air while it costs a tenth of the front downforce in a corner', () => {
    expect(wakeIndicator(close, 0.05, 70, 0.1)).toEqual({ state: 'tow', text: '吸尾流' });
    expect(wakeIndicator(close, 0.05, 50, 2.5)).toEqual({ state: 'dirty', text: '髒空氣' });
    // the car ahead has as much of a tow; a corner too far behind it to feel its air
    expect(wakeIndicator(close, 0.02, 70, 0.1)).toBeNull();
    expect(wakeIndicator(far, 0.05, 50, 2.5)).toBeNull();
    expect(wakeIndicator(close, 0.05, 20, 2.5)).toBeNull();
    expect(wakeIndicator(CLEAN_AIR, 0, 70, 0)).toBeNull();
    expect(wakeIndicator(undefined, 0, 70, 0)).toBeNull();
    expect(wakeIndicator({ drag: NaN, frontDownforce: NaN, rearDownforce: NaN, air: NaN }, NaN, 70, NaN)).toBeNull();
  });
});
