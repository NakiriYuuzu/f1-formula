/**
 * Pit plans A, B and C (src/ai/plans.ts, RULEBOOK.plans.abc): plain data for every car from the grid on, the AI driving by
 * the plan it runs, plan C waiting for a safety car, the windows a player is promised.
 */
import { describe, expect, test } from 'bun:test';
import { aiPlan, decidePitStop, isDry, planStopMade, planText, reviewPlayer, updatePlans, type StopPlan } from '../src/ai/index';
import { SIM_DT } from '../src/core/defaults';
import { forwardX, forwardZ } from '../src/core/math';
import type { BuiltTrack, CarEntry, PlanId, TireCompound, WorldState } from '../src/core/types';
import { RULEBOOK } from '../src/data/rulebook';
import { getLayout } from '../src/data/tracks/index';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { createWorld, estimatePitLoss, mandatoryStopOpen, pitLossFactor } from '../src/race/index';
import { indexAtS, poseAt, wrapS } from '../src/track/track';

function race(layoutId: string, laps: number, o: { plan?: PlanId; wet?: boolean; seed?: number } = {}): { world: WorldState; track: BuiltTrack } {
  const { config } = buildQuickStart({ kind: 'race', layoutId, laps, seed: o.seed ?? 7, ...(o.wet ? { weather: 'heavyRain' as const } : {}) });
  config.rules.mandatoryPitStop = true;
  if (o.plan) config.players[0].plan = o.plan;
  const track = getLayout(layoutId);
  return { world: createWorld(config, track), track };
}

const context = (world: WorldState, track: BuiltTrack, car: CarEntry) => ({
  usedCompounds: car.race.usedCompounds,
  mandatoryOpen: mandatoryStopOpen(world, car),
  pitLoss: estimatePitLoss(track),
  lossFactor: pitLossFactor(world.session.control.mode),
});

/** The car on its way to the pit entry of a lap, on tyres with this wear (its own rate measured from it). */
function onLap(world: WorldState, track: BuiltTrack, car: CarEntry, lap: number, wear: number): void {
  world.session.phase = 'running';
  car.status = 'running';
  car.timing.lap = lap;
  car.timing.lapsCompleted = lap - 1;
  car.phys.tire.wear = wear;
  const s = wrapS(track, track.pit.entry - 400);
  const p = poseAt(track, s, 0);
  car.phys.s = s;
  car.phys.trackIndex = indexAtS(track, s);
  car.phys.x = p.x;
  car.phys.z = p.z;
  car.phys.yaw = p.yaw;
  car.phys.vx = forwardX(p.yaw) * 60;
  car.phys.vz = forwardZ(p.yaw) * 60;
  car.timing.progress = (lap - 1) * track.length + s;
  car.ai.stintStartProgress = 0;
  car.ai.stintWear = 0;
  car.ai.strategyLap = -1;
}

/** An AI car alone on the road, so that nothing but its plan decides. */
function alone(layoutId: string, laps: number, id: PlanId): { world: WorldState; track: BuiltTrack; car: CarEntry } {
  const { world, track } = race(layoutId, laps);
  const car = world.cars.find((c) => c.playerIndex === -1 && c.phys.tire.compound === 'medium')!;
  for (const o of world.cars) if (o !== car) o.status = 'retired';
  car.timing.interval = 0;
  car.race.plan = id;
  return { world, track, car };
}

const plan = (car: CarEntry, id: PlanId): StopPlan => car.race.plans.find((p) => p.id === id)!;

describe('plans on the grid', () => {
  for (const [id, laps] of [['silverstone', 52], ['monza', 53], ['monaco', 10], ['spa', 5]] as const) {
    test(`${id}, ${laps} laps: every car has A, B and C with windows in order and tyres from its garage`, () => {
      const { world } = race(id, laps);
      for (const car of world.cars) {
        expect(car.race.plans.map((p) => p.id)).toEqual(['A', 'B', 'C']);
        for (const p of car.race.plans) {
          let last = 0;
          for (const s of p.stops) {
            expect(s.from).toBeGreaterThan(last);
            expect(s.to).toBeGreaterThanOrEqual(s.from);
            last = s.to;
            expect(car.race.sets!.some((set) => set.compound === s.compound)).toBe(true);
          }
          expect(last).toBeLessThan(laps);
          // the mandatory stop is in every plan
          expect(p.stops.some((s) => s.compound !== car.phys.tire.compound)).toBe(true);
          expect(p.loss).toBeGreaterThanOrEqual(0);
        }
        const [a, b, c] = car.race.plans;
        expect(a.loss).toBe(0);
        expect(b.stops.length !== a.stops.length || b.stops[0].compound !== a.stops[0].compound).toBe(true);
        // C waits past plan A's window, for at most what the gamble may cost
        expect(c.stops[0].to).toBeGreaterThanOrEqual(a.stops[0].to);
        expect(c.loss).toBeLessThanOrEqual(RULEBOOK.plans.abc.value.gamble);
        expect(isDry(c.chance!)).toBe(true);
      }
      expect(structuredClone(world.cars[0].race.plans)).toEqual(world.cars[0].race.plans);
    });
  }

  test('the player starts on the plan picked before the race, A without a pick; the AI spreads over the three, the same way every time', () => {
    const player = (w: WorldState): CarEntry => w.cars.find((c) => c.playerIndex === 0)!;
    expect(player(race('monza', 20).world).race.plan).toBe('A');
    expect(player(race('monza', 20, { plan: 'C' }).world).race.plan).toBe('C');
    const picks = (seed: number): string => race('silverstone', 52, { seed }).world.cars.map((c) => c.race.plan).join('');
    expect(picks(7)).toBe(picks(7));
    const all = [1, 2, 3, 4].map(picks).join('');
    for (const id of ['A', 'B', 'C']) expect(all).toContain(id);
    expect(all.split('A').length - 1).toBeGreaterThan(all.length / 2);
  });

  test('an AI car does not pick a plan that costs too much; the back of the grid gambles more', () => {
    const plans = race('monza', 53).world.cars[0].race.plans.map((p) => ({ ...p, loss: p.id === 'A' ? 0 : RULEBOOK.plans.ai.value.cost + 1 }));
    for (let u = 0; u < 1; u += 0.05) expect(aiPlan(plans, u, 1, 1)).toBe('A');
    const cheap = plans.map((p) => ({ ...p, loss: 0 }));
    const share = (back: number): number => Array.from({ length: 200 }, (_, i) => aiPlan(cheap, i / 200, 0.5, back)).filter((id) => id === 'C').length;
    expect(share(0)).toBe(0);
    expect(share(1)).toBeGreaterThan(share(0.5));
  });

  test('on rain tyres there is no plan: the weather decides', () => {
    const { world, track } = race('silverstone', 20, { wet: true });
    for (const car of world.cars) {
      if (isDry(car.phys.tire.compound)) continue;
      updatePlans(world, car, track, context(world, track, car));
      expect(car.race.plans).toEqual([]);
    }
    expect(world.cars.some((c) => !isDry(c.phys.tire.compound))).toBe(true);
  });
});

describe('the AI drives by its plan', () => {
  /** Laps 2.. until it stops, wear at `rate` a lap; safety car from lap `sc` on. */
  function stopLap(id: PlanId, sc = Infinity): { lap: number; compound: TireCompound; car: CarEntry } {
    const { world, track, car } = alone('monza', 20, id);
    for (let lap = 2; lap < 20; lap++) {
      onLap(world, track, car, lap, 0.04 * lap);
      if (lap >= sc) world.session.control.mode = 'sc';
      const compound = decidePitStop(world, car, track, SIM_DT, context(world, track, car));
      if (compound) return { lap, compound, car };
    }
    throw new Error('never stopped');
  }

  test('A stops in its window; C stays out past it and stops at the end of its own', () => {
    const a = stopLap('A');
    const c = stopLap('C');
    expect(a.lap).toBeGreaterThanOrEqual(plan(a.car, 'A').stops[0].from);
    expect(a.lap).toBeLessThanOrEqual(plan(a.car, 'A').stops[0].to);
    expect(c.lap).toBeGreaterThan(a.lap);
    expect(c.lap).toBe(plan(c.car, 'C').stops[0].to);
    expect(c.compound).toBe(plan(c.car, 'C').stops[0].compound);
  });

  test('a safety car brings plan C in on a set plan A still keeps, long before its late stop', () => {
    expect(stopLap('C', 7).lap).toBe(7);
    expect(stopLap('A', 7).lap).toBeGreaterThan(7);
    expect(stopLap('C').lap).toBeGreaterThan(10);
    // too early to pay: the cheap stop is weighed like any other
    expect(stopLap('C', 3).lap).toBeGreaterThan(3);
  });
});

describe('the pit wall', () => {
  test('an open window keeps its first lap, and a stop takes the plans on to the next one', () => {
    const { world, track } = race('monza', 53);
    const car = world.cars.find((c) => c.playerIndex === 0)!;
    const first = plan(car, 'A').stops[0];
    onLap(world, track, car, first.from, 0.045 * first.from);
    reviewPlayer(world, car, track, context(world, track, car));
    expect(car.ai.strategyLap).toBe(first.from);
    const now = plan(car, 'A').stops[0];
    if (now.from <= first.from) expect(now.from).toBe(first.from);
    expect(now.to).toBeGreaterThanOrEqual(first.from);
    const made = planStopMade(car.race.plans);
    made.forEach((p, i) => expect(p.stops).toEqual(car.race.plans[i].stops.slice(1)));
    // reviewed without a word from the player: the car does not box by itself
    expect(car.pit.requested).toBe(false);
  });

  test('a line of text per plan', () => {
    const p: StopPlan = { id: 'A', stops: [{ from: 27, to: 33, compound: 'hard' }], loss: 0, chance: null, without: null };
    expect(planText(p)).toBe('一停・第 27–33 圈換硬胎');
    expect(planText({ ...p, stops: [] }, true)).toBe('不再進站');
    expect(planText({ ...p, id: 'C', chance: 'soft' })).toBe('等安全車，否則第 27–33 圈換硬胎');
  });
});
