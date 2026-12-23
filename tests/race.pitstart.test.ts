/**
 * Falling too far behind on the formation lap (RULEBOOK.start.formation), headless: the car gives up its slot, waits at the
 * pit exit and is let out behind the field. Players and AI cars alike; whoever it held up keeps its place.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { computeAIInput } from '../src/ai';
import { SIM_DT } from '../src/core/defaults';
import type { GameEvent, WorldState } from '../src/core/types';
import { RULEBOOK } from '../src/data/rulebook';
import { getLayout } from '../src/data/tracks';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { COAST_INPUT, buildSessionResult, createWorld, forceIncident, isSessionOver, stepWorld } from '../src/race';
import { forwardDistance, isInPitZone } from '../src/track/track';
import { installSeasonTracks } from '../src/supernova/seasonTracks';
import { useRealGrid } from './rosterFixture';

beforeEach(useRealGrid);
installSeasonTracks();
const track = getLayout('zandvoort');

/** Eight cars; the player (if any) starts third. */
function race(player: boolean, laps = 2): WorldState {
  const { config } = buildQuickStart({ kind: 'race', layoutId: 'zandvoort', laps, seed: 3, safetyCar: 'off', redFlags: true, formationLap: true });
  const seat = config.grid.find((g) => g.playerIndex === 0)!;
  const others = config.grid.filter((g) => g !== seat);
  config.grid = [...others.slice(0, 2), seat, ...others.slice(2, 7)];
  if (!player) {
    config.players = [];
    seat.playerIndex = -1;
  }
  return createWorld(config, track);
}

type Drive = (w: WorldState) => void;
/** Step until `until`, collecting the events; `drive` meddles before every step. The player's car drives itself unless told not to. */
function run(w: WorldState, sec: number, until: () => boolean, drive?: Drive, asleep = false): GameEvent[] {
  const events: GameEvent[] = [];
  for (let t = 0; t < sec && !isSessionOver(w) && !until(); t += SIM_DT) {
    drive?.(w);
    const me = w.cars.find((c) => c.playerIndex === 0);
    stepWorld(w, track, [me ? (asleep ? { ...COAST_INPUT } : computeAIInput(w, me, track, SIM_DT)) : null], SIM_DT);
    events.push(...w.events);
    w.events.length = 0;
  }
  expect(until() || isSessionOver(w)).toBe(true);
  return events;
}

const warnings = (events: GameEvent[], carId: number): string[] => events.flatMap((e) => (e.type === 'controlWarning' && e.carId === carId ? [e.reason] : []));
/** Keep a car from driving on. */
const stand = (id: number): Drive => (w) => {
  const p = w.cars[id].phys;
  if (w.session.phase === 'formation' && !w.cars[id].race.pitStart) p.vx = p.vz = p.speed = p.vLong = 0;
};

describe('a start from the pit lane', () => {
  for (const player of [true, false]) {
    test(`${player ? 'a player' : 'an AI car'} that falls too far behind waits at the pit exit and leaves behind the field`, () => {
      const w = race(player);
      const car = w.cars[2];
      run(w, 20, () => w.session.phase === 'formation');
      const events = run(w, 400, () => w.session.phase === 'lights', stand(car.id));
      expect(car.race.pitStart).toBe(true);
      expect(warnings(events, car.id).at(-1)).toContain('維修道起跑');
      expect(warnings(events, car.id).length > 1).toBe(player); // warned before it is too late
      // the others are on their slots, the ones it held up too; it stands at the pit exit
      for (const o of w.cars) if (o !== car) expect([o.race.parked, o.race.pitStart]).toEqual([true, false]);
      expect(car.pit.phase).toBe('lane');
      expect(car.phys.speed).toBe(0);
      expect(isInPitZone(track, car.phys.s)).toBe(true);
      expect(forwardDistance(track, car.phys.s, track.pit.exit)).toBeLessThan(200);

      const gone = run(w, 60, () => !car.race.pitStart);
      expect(w.session.phase).toBe('running');
      expect(car.timing.position).toBe(8);
      expect(car.phys.speed).toBeLessThan(1);
      for (const o of w.cars) if (o !== car) expect(o.timing.progress).toBeGreaterThan(car.timing.progress);
      expect(gone.some((e) => e.type === 'overtake' && (e.carId === car.id || e.passedCarId === car.id))).toBe(false);
      run(w, 30, () => car.pit.phase === 'none');
      expect(car.status).toBe('running');
      expect(car.race.formationAuto).toBe(false);
      expect(car.pit.stops).toBe(0);

      // it runs the same distance as the others
      run(w, 400, () => isSessionOver(w));
      const row = buildSessionResult(w).rows.find((r) => r.carId === car.id)!;
      expect(row).toMatchObject({ status: 'finished', lapsCompleted: 2, gridPosition: 3, penaltySec: 0 });
      expect(row.time! - buildSessionResult(w).rows[0].time!).toBeGreaterThan(5);
    }, 60_000);
  }

  test('a driver who falls asleep on the grid is driven round and keeps the slot', () => {
    const w = race(true);
    run(w, 20, () => w.session.phase === 'formation');
    run(w, 300, () => w.session.phase === 'lights', undefined, true);
    expect(w.cars[2].race).toMatchObject({ parked: true, pitStart: false });
  }, 60_000);

  test('nobody is sent there on a lap driven as usual, and the limit is the rulebook\'s', () => {
    const w = race(false);
    let widest = 0;
    run(w, 20, () => w.session.phase === 'formation');
    run(w, 300, () => w.session.phase === 'lights', () => {
      for (let i = 1; i < w.cars.length; i++) if (!w.cars[i].race.parking && !w.cars[i - 1].race.parked) widest = Math.max(widest, w.cars[i - 1].race.formationDist - w.cars[i].race.formationDist);
    });
    expect(widest).toBeLessThan(RULEBOOK.start.formation.value.warn);
    expect(w.cars.every((c) => c.race.parked && !c.race.pitStart)).toBe(true);
  }, 60_000);

  test('the lap before a red-flag restart is no different', () => {
    const w = race(false, 6);
    run(w, 300, () => w.session.leaderLap >= 2 && w.cars[0].phys.s > track.length / 3);
    expect(forceIncident(w, track, 'red')).toBe(true);
    run(w, 400, () => w.session.control.red?.stage === 'lap');
    const order = w.race.order.map((id) => w.cars[id]).filter((c) => c.status !== 'retired');
    const car = order[1];
    const { lapsCompleted } = car.timing;
    run(w, 60, () => car.pit.phase === 'none');
    run(w, 400, () => w.session.phase === 'lights', stand(car.id));
    expect(car.race.pitStart).toBe(true);
    run(w, 90, () => w.session.phase === 'running' && car.pit.phase === 'none');
    expect(car.timing.lapsCompleted).toBe(lapsCompleted);
    expect(car.timing.position).toBe(order.length);
    run(w, 200, () => car.timing.lapsCompleted > lapsCompleted);
  }, 60_000);
});
