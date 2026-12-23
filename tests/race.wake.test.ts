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
import { CLEAN_AIR, TOW_DRAG, aeroWake, dirtyLoss } from '../src/race/wake';
import { wakeIndicator } from '../src/ui/hud/telemetry';
import { useFictionalRoster } from './rosterFixture';
import { levelRoad } from './wheelRoadFixture';

function world(kind: 'race' | 'quali' = 'race', aeroWake?: boolean): WorldState {
  const { config } = buildQuickStart({ kind, layoutId: 'isola-verde', laps: 3, seed: 7, safetyCar: 'off' });
  if (aeroWake !== undefined) config.rules = { ...config.rules, aeroWake };
  return createWorld(config, getLayout(config.layoutId));
}

/** Car `b` placed `ds` metres ahead of `a` (offset `lat`, speed `vB`); every other car parked far away. */
function pair(w: WorldState, ds: number, lat = 0, vB = 60): { a: CarEntry; b: CarEntry } {
  const [a, b] = w.cars;
  for (const c of w.cars) c.phys.s = 2500;
  a.phys.s = 1000;
  a.phys.lateral = 0;
  a.phys.speed = 60;
  b.phys.s = 1000 + ds;
  b.phys.lateral = lat;
  b.phys.speed = vB;
  for (const c of [a, b]) {
    c.status = 'running';
    c.pit.phase = 'none';
  }
  return { a, b };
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
    expect(at(15).drag).toBeCloseTo(1 - TOW_DRAG * (1 - 15 / 80), 6);
    // the downforce lost at 10 and 20 m, three fifths of it at the front
    const { a } = pair(w, 10);
    expect(lost(a, at(10)).total).toBeGreaterThan(0.2);
    expect(lost(a, at(10)).total).toBeLessThan(0.25);
    expect(lost(a, at(20)).total).toBeCloseTo(0.13, 2);
    for (const gap of [6, 10, 25, 60]) {
      expect(lost(a, at(gap)).total).toBeCloseTo(dirtyLoss(gap), 9);
      expect(lost(a, at(gap)).front).toBeCloseTo(0.6, 9);
    }
    for (const [near, far] of [[6, 10], [10, 25], [25, 60]] as const) {
      expect(at(near).drag).toBeLessThan(at(far).drag);
      expect(at(near).frontDownforce).toBeLessThan(at(far).frontDownforce);
      expect(at(near).rearDownforce).toBeLessThan(at(far).rearDownforce);
    }
    // nose to tail it does not grow any further
    expect(lost(a, at(6)).total).toBeCloseTo(0.25, 9);
    expect(at(60).drag).toBeLessThan(1);
    expect(at(81)).toBe(CLEAN_AIR);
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
    const tow: AeroWake = { drag: 1 - TOW_DRAG, frontDownforce: 1, rearDownforce: 1 };
    expect(flatOut(tow) - flatOut()).toBeGreaterThan(2);
    // dirty air: a fast corner is slower, a tow alone does not slow it (the rear tyres have less drag to push against)
    const dirty: AeroWake = { drag: 1, frontDownforce: 0.7, rearDownforce: 0.84 };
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
  const tow: AeroWake = { drag: 0.9, frontDownforce: 1, rearDownforce: 1 };
  const close: AeroWake = { drag: 0.88, frontDownforce: 0.9, rearDownforce: 1 };
  test('tow on the straight, dirty air while cornering hard, nothing slow or in clean air', () => {
    expect(wakeIndicator(tow, 70, 0.1)).toEqual({ state: 'tow', text: '吸尾流' });
    expect(wakeIndicator(close, 70, 0.2)).toEqual({ state: 'tow', text: '吸尾流' });
    expect(wakeIndicator(close, 50, 2.5)).toEqual({ state: 'dirty', text: '髒空氣' });
    expect(wakeIndicator(tow, 50, 2.5)).toEqual({ state: 'tow', text: '吸尾流' });
    expect(wakeIndicator(close, 20, 2.5)).toBeNull();
    expect(wakeIndicator(CLEAN_AIR, 70, 0)).toBeNull();
    expect(wakeIndicator(undefined, 70, 0)).toBeNull();
    expect(wakeIndicator({ drag: NaN, frontDownforce: NaN, rearDownforce: NaN }, 70, NaN)).toBeNull();
  });
});
