/**
 * Laps of the season's circuits: the reference lap (track/speedProfile.ts) against the pole of 2023, and the best AI
 * driver's qualifying laps on every layout, both directions, stepped through the whole simulation.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import type { SessionConfig } from '../../src/core/types';

const { circuits } = await import('../../src/supernova/circuit/catalog');
const { installSeasonTracks } = await import('../../src/supernova/seasonTracks');
const { LAYOUTS, REAL_TRACK_DEFS, getLayout, setRealTrackDefs } = await import('../../src/data/tracks');
const previousDefs = [...REAL_TRACK_DEFS];
const previousPractice = [...circuits];
installSeasonTracks();
afterAll(() => {
  setRealTrackDefs(previousDefs);
  circuits.splice(0, circuits.length, ...previousPractice);
});

const { FILM_GRID } = await import('../../src/data/filmGrid');
const { DEFAULT_RULES, SIM_DT } = await import('../../src/core/defaults');
const { createWorld, isSessionOver, stepWorld } = await import('../../src/race');
const { buildQuickStart } = await import('../../src/meta/sessionBuilder');
const { sampleAt } = await import('../../src/track/track');

test('practice hands the car over on a straight, on every layout: nobody at the wheel, on the road two seconds later', () => {
  const off = LAYOUTS.filter(({ id }) => {
    const track = getLayout(id);
    const world = createWorld(buildQuickStart({ kind: 'practice', layoutId: id }).config, track);
    for (let t = 0; t < 2; t += SIM_DT) stepWorld(world, track, [null, null], SIM_DT);
    const { phys } = world.cars.find((c) => c.playerIndex === 0)!;
    return Math.abs(phys.lateral) > sampleAt(track, track.halfWidth, phys.s);
  });
  expect(off.map(({ id }) => id)).toEqual([]);
}, 60_000);

/** Two flying laps of the best AI driver of the film season, alone on a dry track. */
function qualify(layoutId: string, aiDifficulty: number): { best: number | null; topKmh: number; trackLimits: number; offRoad: number } {
  const track = getLayout(layoutId);
  const driver = FILM_GRID.drivers.find((d) => d.id === 'verstappen')!;
  const config: SessionConfig = {
    mode: 'grandPrix', kind: 'qualifying', layoutId, laps: 0, timeLimit: 900, qualifyingLaps: 2, weather: 'clear', dynamicWeather: false,
    timeOfDay: 'day', aiDifficulty, players: [], grid: [{ driverId: driver.id, teamId: driver.teamId, playerIndex: -1, startCompound: 'soft' }],
    teams: FILM_GRID.teams, drivers: FILM_GRID.drivers, rules: { ...DEFAULT_RULES, safetyCar: 'off', fuel: false }, seed: 42, ghost: null, objective: null,
  };
  const world = createWorld(config, track);
  const car = world.cars[0]!;
  let top = 0;
  let trackLimits = 0;
  let offRoad = 0;
  while (!isSessionOver(world) && world.time < 600) {
    stepWorld(world, track, [], SIM_DT);
    trackLimits += world.events.filter((e) => e.type === 'trackLimits').length;
    world.events.length = 0;
    if (car.status !== 'running' || car.pit.phase !== 'none') continue;
    top = Math.max(top, car.phys.speed);
    if (car.phys.surface === 'grass' || car.phys.surface === 'gravel') offRoad += SIM_DT;
  }
  return { best: car.timing.bestLap, topKmh: top * 3.6, trackLimits, offRoad };
}

/** [pole lap of 2023 (s), fastest speed-trap figure of the FIA's qualifying sheets (km/h)]. Spa: the dry pole of 2022. */
const FILM: Record<string, readonly [number, number?]> = {
  silverstone: [86.72, 329],
  hungaroring: [76.609],
  monza: [80.294, 356],
  zandvoort: [70.567],
  suzuka: [88.877, 306],
  'mexico-city': [77.166, 353],
  spa: [103.665, 345],
  'las-vegas': [92.726, 358],
  'yas-marina': [83.445, 332],
};

describe('the nine circuits of the film', () => {
  for (const [id, [pole, trap]] of Object.entries(FILM)) {
    test(`${id}: reference lap, AI pole and top speed`, () => {
      expect(Math.abs(getLayout(id).referenceLapTime / pole - 1)).toBeLessThan(0.03);
      const top = qualify(id, 110);
      expect(top.best! / pole).toBeGreaterThan(0.99);
      expect(top.best! / pole).toBeLessThan(1.03);
      if (trap !== undefined) expect(Math.abs(top.topKmh - trap)).toBeLessThanOrEqual(8);
    });
  }
});

describe('every layout, both directions: the AI sets a clean lap', () => {
  for (const { id } of LAYOUTS) {
    test(id, () => {
      const lap = qualify(id, 100);
      const ratio = lap.best! / getLayout(id).referenceLapTime;
      expect(ratio).toBeGreaterThan(0.98);
      expect(ratio).toBeLessThan(1.04);
      expect(lap.trackLimits).toBe(0);
      expect(lap.offRoad).toBe(0);
    });
  }
});
