/**
 * Red flag (RULEBOOK.redFlag), headless: the cars drive back to the pit lane, stand there in running order while the
 * clock runs, follow the safety car round and restart from the grid (dry) or at the line (wet); who does not make it back
 * is out; with too few laps left the race ends as it stands.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { computeAIInput } from '../src/ai';
import { SIM_DT } from '../src/core/defaults';
import type { GameEvent, WeatherKind, WorldState } from '../src/core/types';
import { RULEBOOK } from '../src/data/rulebook';
import { getLayout } from '../src/data/tracks';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { setCarHeld } from '../src/physics';
import { buildSessionResult, createWorld, forceIncident, isSessionOver, requestPit, stepWorld } from '../src/race';
import { BROKEN_REASON } from '../src/race/damageRules';
import { forwardDistance, poseAt, sampleAt } from '../src/track/track';
import { stripSpec } from '../src/ui/hud/raceControl';
import { useRealGrid } from './rosterFixture';
import { useSeasonTracks } from './seasonFixture';

beforeEach(useRealGrid);
useSeasonTracks();
const track = getLayout('zandvoort');

/** Eight AI cars (the first one is the player's with `player`). */
function race(o: { laps?: number; weather?: WeatherKind; player?: boolean } = {}): WorldState {
  const { config } = buildQuickStart({ kind: 'race', layoutId: 'zandvoort', laps: o.laps ?? 6, seed: 3, weather: o.weather ?? 'clear', safetyCar: 'off', redFlags: true, formationLap: false });
  const seat = config.grid.find((g) => g.playerIndex === 0)!;
  config.grid = [seat, ...config.grid.filter((g) => g !== seat)].slice(0, 8);
  if (!o.player) {
    config.players = [];
    seat.playerIndex = -1;
  }
  return createWorld(config, track);
}

/** Step until `until`, collecting the events. */
function run(w: WorldState, sec: number, until: () => boolean): GameEvent[] {
  const events: GameEvent[] = [];
  for (let t = 0; t < sec && !isSessionOver(w) && !until(); t += SIM_DT) {
    // the player's car: driven until the red flag, then left alone
    const me = w.session.control.mode === 'red' ? undefined : w.cars.find((c) => c.playerIndex === 0);
    stepWorld(w, track, [me ? computeAIInput(w, me, track, SIM_DT) : null], SIM_DT);
    events.push(...w.events);
    w.events.length = 0;
  }
  expect(until() || isSessionOver(w)).toBe(true);
  return events;
}

const stage = (w: WorldState): string => w.session.control.red?.stage ?? '';
const racing = (w: WorldState): WorldState['cars'] => w.race.order.map((id) => w.cars[id]!).filter((c) => c.status !== 'retired');
const retired = (events: GameEvent[]): { carId: number; reason: string }[] =>
  events.flatMap((e) => (e.type === 'retired' ? [{ carId: e.carId, reason: e.reason }] : []));

/** Red flag on lap 2, with the leader a third of the way round. */
function stopped(o: Parameters<typeof race>[0] = {}): WorldState {
  const w = race(o);
  run(w, 200, () => w.session.leaderLap >= 2 && racing(w)[0]!.phys.s > track.length / 3);
  expect(forceIncident(w, track, 'red')).toBe(true);
  return w;
}

describe('red flag', () => {
  test('back to the pit lane, ten minutes on the clock, a lap behind the safety car, standing restart', () => {
    const w = stopped();
    expect(stage(w)).toBe('return');
    const order = w.race.order.slice();
    const [leader, second] = racing(w);
    const laps = leader!.timing.lapsCompleted;
    second!.phys.damage.frontWing = 0.4;
    const last = racing(w).at(-1)!;
    // a lap down
    last.timing.lapsCompleted -= 1;
    last.timing.lap -= 1;
    last.timing.progress -= track.length;

    const back = run(w, 300, () => stage(w) === 'work');
    // the car that crashed is the only one out
    expect(retired(back)).toHaveLength(1);
    const cars = racing(w);
    expect(cars).toHaveLength(7);
    expect(cars.map((c) => c.id)).toEqual(order.filter((id) => w.cars[id]!.status !== 'retired'));
    expect(w.session.control.red!.until - w.time).toBeCloseTo(RULEBOOK.redFlag.clock.value.seconds / RULEBOOK.redFlag.clock.value.rate, 6);
    for (let i = 0; i < cars.length; i++) {
      expect(cars[i]!.pit.phase).toBe('lane');
      expect(cars[i]!.phys.speed).toBe(0);
      if (i > 0) expect(forwardDistance(track, cars[i]!.phys.s, cars[i - 1]!.phys.s)).toBeCloseTo(7, 1);
    }

    run(w, 60, () => stage(w) === 'lap');
    expect(w.session.phase).toBe('formation');
    expect(second!.phys.damage.frontWing).toBe(0);
    for (const c of racing(w)) {
      expect(c.phys.tire.wear).toBeLessThan(0.2);
      expect(c.timing.lapsCompleted).toBe(c === last ? laps - 1 : laps);
      // a red flag is not a pit stop
      expect(c.pit.stops).toBe(0);
    }
    const { safetyCar } = w.session.control;
    expect(safetyCar.onTrack).toBe(true);
    run(w, 60, () => racing(w).every((c) => c.pit.phase === 'none'));
    expect(forwardDistance(track, leader!.phys.s, safetyCar.s)).toBeLessThan(300);

    const lap = run(w, 300, () => w.session.phase === 'lights');
    expect(lap.filter((e) => e.type === 'penalty' || e.type === 'retired')).toHaveLength(0);
    expect(safetyCar.onTrack).toBe(false);
    for (const c of racing(w)) {
      expect(c.race.parked).toBe(true);
      expect(Math.abs(c.phys.lateral - c.race.gridLat)).toBeLessThan(0.1);
    }
    run(w, 20, () => w.session.phase === 'running');
    expect(w.session.control.red).toBeNull();
    expect(leader!.timing.lap).toBe(laps + 1);
    run(w, 900, () => false);
    const result = buildSessionResult(w);
    expect(result.rows[0]!.lapsCompleted).toBe(6);
    expect(result.control).toMatchObject({ red: 1, finish: 'green' });
  }, 120_000);

  test('a car that stays out there is out of the race, and so is a broken one; an idle driver is driven back and picks the tyres', () => {
    const w = stopped({ player: true });
    const me = w.cars.find((c) => c.playerIndex === 0)!;
    const [stuck, broken] = racing(w).filter((c) => c !== me && !c.ai.failing && c.ai.crashTimer <= 0).slice(-2);
    setCarHeld(stuck!.phys, true);
    broken!.phys.damage.suspension = 1;
    const events = run(w, 300, () => stage(w) === 'work');
    expect(retired(events)).toContainEqual({ carId: stuck!.id, reason: '紅旗期間未能自行回到維修道' });
    expect(retired(events)).toContainEqual({ carId: broken!.id, reason: BROKEN_REASON });
    expect(me.status).toBe('pitting');
    requestPit(w, me.id, 'hard');
    run(w, 60, () => stage(w) === 'lap');
    expect(me.phys.tire.compound).toBe('hard');
    expect(me.race.formationAuto).toBe(false);
  }, 120_000);

  test('time is up: who is still driving, on the road or in the pit lane, takes its place in the queue', () => {
    const w = stopped();
    run(w, 200, () => racing(w)[0]!.pit.phase === 'lane');
    const cars = racing(w);
    expect(cars).toHaveLength(7);
    expect(cars.at(-1)!.pit.phase).toBe('none');
    w.session.control.red!.until = w.time;
    expect(retired(run(w, 1, () => stage(w) === 'work'))).toEqual([]);
    for (const c of cars) expect([c.pit.phase, c.phys.speed]).toEqual(['lane', 0]);
  }, 60_000);

  test('a wreck across the racing line: everyone finds the way round it, an idle player too', () => {
    for (const player of [false, true]) {
      const w = stopped({ player });
      const wreck = w.cars[w.race.incidents[0]!.carId]!;
      const s = racing(w).find((c) => c !== wreck)!.phys.s + 150;
      const { x, y, z, yaw } = poseAt(track, s, sampleAt(track, track.racingLine, s));
      Object.assign(wreck.phys, { x, y, z, yaw: yaw + 1 });
      setCarHeld(wreck.phys, true);
      const start = w.time;
      const events = run(w, 300, () => stage(w) === 'work');
      expect(retired(events).map((e) => e.carId)).toEqual([wreck.id]);
      expect(w.time - start).toBeLessThan(track.referenceLapTime * (player ? 1.8 : 1.4));
    }
  }, 120_000);

  test('a full field: only the car that crashed is out, the others are back with time to spare', () => {
    for (const [layoutId, seed] of [['monza', 1], ['silverstone', 6]] as const) {
      const t = getLayout(layoutId);
      const { config } = buildQuickStart({ kind: 'race', layoutId, laps: 7, seed, weather: 'clear', safetyCar: 'off', redFlags: true, formationLap: false });
      const w = createWorld(config, t);
      const me = w.cars.find((c) => c.playerIndex === 0)!;
      const events: GameEvent[] = [];
      let start = 0;
      while (w.time < 600 && (start === 0 || stage(w) === 'return')) {
        stepWorld(w, t, [computeAIInput(w, me, t, SIM_DT)], SIM_DT);
        events.push(...w.events);
        w.events.length = 0;
        if (start === 0 && w.session.leaderLap === 2 && racing(w)[0]!.phys.s > t.length * 0.4 && forceIncident(w, t, 'red')) start = w.time;
      }
      expect(retired(events).map((e) => e.carId)).toEqual([w.race.incidents.find((i) => i.response === 'red')!.carId]);
      expect(w.cars).toHaveLength(22);
      expect(racing(w)).toHaveLength(21);
      expect(w.time - start).toBeLessThan(t.referenceLapTime * 1.5);
    }
  }, 240_000);

  test('wet: no grid, the race is on when the leader crosses the line; rain tyres stay the choice', () => {
    const w = stopped({ weather: 'heavyRain' });
    run(w, 400, () => stage(w) === 'lap');
    expect(w.session.control.red!.rolling).toBe(true);
    for (const c of racing(w)) expect(c.phys.tire.compound).toBe('wet');
    const events = run(w, 300, () => w.session.phase === 'running');
    expect(events.some((e) => e.type === 'lightsOn')).toBe(false);
    const [leader] = racing(w);
    expect(leader!.phys.speed).toBeGreaterThan(25);
    expect(leader!.phys.s).toBeLessThan(5);
    expect(leader!.timing.lap).toBe(leader!.timing.lapsCompleted + 1);
    // the cars behind start the same lap when they get to the line
    const lap = leader!.timing.lap;
    run(w, 60, () => racing(w).every((c) => c.phys.s > 5 && c.phys.s < track.length / 2));
    for (const c of racing(w)) expect(c.timing.lap).toBe(lap);
  }, 120_000);

  test('fewer than three laps left: it ends there, in the order of the red flag; one compound costs time, not the result', () => {
    const w = race({ laps: 4 });
    w.config.rules.mandatoryPitStop = true;
    run(w, 400, () => w.session.leaderLap >= 3 && racing(w)[0]!.phys.s > track.length / 3);
    const [first] = racing(w);
    for (const c of w.cars) c.race.usedCompounds = ['soft', 'medium'];
    first!.race.usedCompounds = ['soft'];
    expect(forceIncident(w, track, 'red')).toBe(true);
    expect(stage(w)).toBe('over');
    const order = racing(w).map((c) => c.id);
    run(w, 30, () => false);
    const result = buildSessionResult(w);
    expect(result.control!.finish).toBe('redFlag');
    expect(first!.penalties).toMatchObject({ timeSec: 30, disqualified: false });
    const classified = result.rows.filter((r) => r.status === 'finished').map((r) => r.carId);
    expect(classified).toHaveLength(7);
    expect(classified.filter((id) => id !== first!.id)).toEqual(order.filter((id) => id !== first!.id && classified.includes(id)));
    expect(result.rows.find((r) => r.carId === order[1])!.lapsCompleted).toBe(2);
  }, 60_000);

  test('the strip shows each stage and the clock', () => {
    const red = (s: 'return' | 'work' | 'lap' | 'over') => ({ stage: s, until: 110, rolling: false });
    expect(stripSpec('red', '', red('return'), 20)!.sub).toContain('1:30');
    expect(stripSpec('red', '', red('work'), 95)!.title).toBe('紅旗 — 重新起跑倒數 10:00');
    expect(stripSpec('red', '', red('over'), 100)!.title).toBe('紅旗 — 比賽結束');
    expect(stripSpec('formation', '跟隨安全車', red('lap'), 200)).toMatchObject({ tone: 'formation', sub: '跟隨安全車' });
  });
});
