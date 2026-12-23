/**
 * Tyre sets (RULEBOOK.tyres, src/race/tyreSets.ts): how many each car has, a set fitted twice is a used set, the softs from
 * qualifying, the circuit's lap limit, and an AI plan that uses the same sets.
 */
import { describe, expect, test } from 'bun:test';
import { CLIFF_WEAR, FINISH_WEAR, PIT_WEAR, chooseDryCompound, planRace, tyreLapFactor, type PlanInput, type PlanSet } from '../src/ai/index';
import { SIM_DT } from '../src/core/defaults';
import type { CarEntry, TireCompound, WorldState } from '../src/core/types';
import { getLayout } from '../src/data/tracks';
import { RULEBOOK } from '../src/data/rulebook';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { COMPOUND_PARAMS } from '../src/physics/index';
import { createWorld, isSessionOver, stepWorld } from '../src/race';
import { changeSet, raceSets, setsLeft } from '../src/race/tyreSets';

function race(o: { layoutId?: string; laps?: number; start?: TireCompound; endurance?: boolean; wear?: boolean } = {}): WorldState {
  const { config } = buildQuickStart({ kind: 'race', layoutId: o.layoutId ?? 'isola-verde', laps: o.laps ?? 5, seed: 11, safetyCar: 'off', formationLap: false });
  config.players = [];
  for (const g of config.grid) {
    g.playerIndex = -1;
    if (o.start) g.startCompound = o.start;
  }
  if (o.wear === false) config.rules.tyreWear = false;
  if (o.endurance) config.raceFormat = { kind: 'endurance', duration: 1200 };
  return createWorld(config, getLayout(config.layoutId));
}

const count = (car: CarEntry, c: TireCompound): number => setsLeft(car, c).fresh + setsLeft(car, c).used + (car.phys.tire.compound === c ? 1 : 0);

describe('sets of a race', () => {
  test('every car has the rulebook number per compound; one more new soft from P11 back', () => {
    const w = race();
    expect(w.cars.length).toBeGreaterThan(12);
    w.cars.forEach((car, i) => {
      for (const c of ['hard', 'medium', 'inter', 'wet'] as const) expect(count(car, c)).toBe(RULEBOOK.tyres.sets.value[c]);
      expect(count(car, 'soft')).toBe(RULEBOOK.tyres.sets.value.soft + (i >= 10 ? 1 : 0));
      expect(setsLeft(car, 'soft').fresh).toBe(i >= 10 ? 1 : 0);
    });
  });

  test('a start on softs takes a used set and keeps the new one; without tyre wear the used softs are as new', () => {
    const w = race({ start: 'soft' });
    const [front, back] = [w.cars[0], w.cars[12]];
    for (const car of [front, back]) expect(car.phys.tire).toMatchObject({ compound: 'soft', wear: 0.12, laps: 3 });
    expect(setsLeft(front, 'soft')).toEqual({ fresh: 0, used: 1 });
    expect(setsLeft(back, 'soft')).toEqual({ fresh: 1, used: 1 });
    expect(race({ start: 'soft', wear: false }).cars[0].phys.tire.wear).toBe(0);
  });

  test('a set that comes back is a used set; the least worn one of the compound is fitted', () => {
    const w = race({ start: 'medium' });
    const car = w.cars[0];
    Object.assign(car.phys.tire, { wear: 0.4, laps: 9, blistering: [0, 0.3], carcass: [130, 130, 130, 130] });
    changeSet(car, 'hard', false);
    expect(car.phys.tire).toMatchObject({ compound: 'hard', wear: 0, laps: 0 });
    expect(setsLeft(car, 'medium')).toEqual({ fresh: 1, used: 1 });
    changeSet(car, 'medium', false);
    expect(car.phys.tire.wear).toBe(0);
    Object.assign(car.phys.tire, { wear: 0.6, laps: 14 });
    changeSet(car, 'medium', false);
    // it is as blistered as it came off, and as warm as any other set from the blankets
    expect(car.phys.tire).toMatchObject({ compound: 'medium', wear: 0.4, laps: 9, graining: [0, 0], blistering: [0, 0.3] });
    expect(car.phys.tire.carcass[0]).toBeLessThan(110);
    expect(count(car, 'medium')).toBe(2);
    // no better set in the garage: the same one stays on
    changeSet(car, 'medium', false);
    expect(car.phys.tire.wear).toBe(0.4);
  });

  test('endurance races have more sets', () => {
    const w = race({ endurance: true });
    expect(count(w.cars[0], 'hard')).toBe(RULEBOOK.tyres.sets.value.hard * RULEBOOK.tyres.endurance.value);
    expect(raceSets(w.config, 1).length).toBe(26);
  });

  test('a race with stops neither makes nor loses a set, and an AI car keeps to its own', () => {
    const w = race({ laps: 8, layoutId: 'isola-verde' });
    w.config.rules.mandatoryPitStop = true;
    const track = getLayout('isola-verde');
    const before = w.cars.map((car) => car.race.sets!.length);
    let stops = 0;
    for (let i = 0; i < 900 / SIM_DT && !isSessionOver(w); i++) {
      stepWorld(w, track, [], SIM_DT);
      for (const e of w.events) if (e.type === 'pitStop') stops++;
      w.events.length = 0;
    }
    expect(stops).toBeGreaterThan(5);
    expect(w.cars.map((car) => car.race.sets!.length)).toEqual(before);
  }, 60_000);
});

/** Every plan by hand: the first stop after k laps, then any order of up to `stops` different sets. */
function exhaustive(input: PlanInput, sets: readonly PlanSet[], stops: number): number {
  const rate = (c: TireCompound): number => input.rate * COMPOUND_PARAMS[c].wearRate;
  const stint = (c: TireCompound, wear: number, laps: number): number => {
    let t = 0;
    for (let j = 1; j <= laps; j++) t += input.base * tyreLapFactor(c, wear + rate(c) * (j - 0.5));
    return t;
  };
  let best = Infinity;
  const next = (used: number[], left: number, cost: number, fresh: boolean): void => {
    sets.forEach((set, i) => {
      if (used.includes(i)) return;
      const isNew = fresh || !input.used.includes(set.compound);
      for (let m = 1; m <= Math.min(left, set.laps ?? Infinity); m++) {
        const end = set.wear + rate(set.compound) * m;
        const total = cost + input.pitLoss + stint(set.compound, set.wear, m);
        if (m === left) {
          if (end <= FINISH_WEAR + 1e-9 && (!input.mandatory || isNew)) best = Math.min(best, total);
        } else if (end <= PIT_WEAR + 1e-9 && used.length + 1 < stops) next([...used, i], left - m, total, isNew);
      }
    });
  };
  const cur = (k: number): number => input.wear + rate(input.compound) * k;
  if (!input.mandatory && cur(input.laps) <= FINISH_WEAR + 1e-9) best = stint(input.compound, input.wear, input.laps);
  for (let k = 0; k < input.laps && (k === 0 || cur(k) <= PIT_WEAR + 1e-9); k++) next([], input.laps - k, stint(input.compound, input.wear, k), false);
  return best;
}

describe('the plan on those sets', () => {
  const base: PlanInput = { laps: 30, base: 90, compound: 'medium', wear: 0.3, rate: 0.05, pitLoss: 20, mandatory: false, used: ['medium'] };

  test('the quickest of every possible plan, each set at most once', () => {
    let seed = 99;
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
    const compounds: TireCompound[] = ['soft', 'medium', 'hard'];
    let planned = 0;
    for (let i = 0; i < 120; i++) {
      const sets = Array.from({ length: 1 + Math.floor(rnd() * 4) }, (): PlanSet => ({
        compound: compounds[Math.floor(rnd() * 3)],
        wear: rnd() < 0.5 ? 0 : rnd() * 0.5,
        ...(rnd() < 0.3 ? { laps: 1 + Math.floor(rnd() * 5) } : {}),
      }));
      const input: PlanInput = { ...base, laps: 1 + Math.floor(rnd() * 7), wear: rnd() * 0.7, rate: 0.04 + rnd() * 0.16, pitLoss: 1 + rnd() * 5, mandatory: rnd() < 0.4, sets };
      const { best } = planRace(input);
      const cost = exhaustive(input, sets, 4);
      expect(best?.cost ?? Infinity).toBeCloseTo(cost, 6);
      if (!best) continue;
      planned++;
      expect(best.stay + best.stintLaps.reduce((a, b) => a + b, 0)).toBe(input.laps);
      for (const c of compounds) expect(best.stints.filter((x) => x === c).length).toBeLessThanOrEqual(sets.filter((x) => x.compound === c).length);
    }
    expect(planned).toBeGreaterThan(60);
  });

  test('the last soft gone, the plan takes what is left; a set past its limit is no plan', () => {
    expect(planRace(base).best!.stints).toContain('soft');
    expect(planRace({ ...base, sets: [{ compound: 'hard', wear: 0 }, { compound: 'medium', wear: 0 }] }).best!.stints).not.toContain('soft');
    expect(planRace({ ...base, sets: [{ compound: 'hard', wear: CLIFF_WEAR }] }).best).toBeNull();
  });

  test('a stop for a short run takes the soft only while one is in the garage', () => {
    const w = race();
    const track = getLayout('isola-verde');
    const car = w.cars[0];
    expect(chooseDryCompound(car, track, 2)).toBe('soft');
    car.race.sets = car.race.sets!.filter((set) => set.compound !== 'soft');
    expect(chooseDryCompound(car, track, 2)).toBe('medium');
  });
});
