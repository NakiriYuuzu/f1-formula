/**
 * Out of the pits: the AI is at racing speed on cold tyres, off the line, wherever the lane happens to end. One stop at
 * every layout, both directions: no wall, no grass and no track-limit warning in the 25 s after the exit.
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
const { createWorld, requestPit, stepWorld } = await import('../../src/race');

const AFTER = 25;

/** One driver alone, in for a stop on the first lap; what happens to the car from the pit exit on. */
function afterStop(layoutId: string, driverId: string): { out: boolean; trouble: string[]; offRoad: number } {
  const track = getLayout(layoutId);
  const driver = FILM_GRID.drivers.find((d) => d.id === driverId)!;
  const config: SessionConfig = {
    mode: 'grandPrix', kind: 'race', layoutId, laps: 5, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false,
    timeOfDay: 'day', aiDifficulty: 100, players: [], grid: [{ driverId, teamId: driver.teamId, playerIndex: -1, startCompound: 'medium' }],
    teams: FILM_GRID.teams, drivers: FILM_GRID.drivers, rules: { ...DEFAULT_RULES, safetyCar: 'off' }, seed: 42, ghost: null, objective: null,
  };
  const world = createWorld(config, track);
  const car = world.cars[0]!;
  requestPit(world, car.id, 'hard');
  let exit = Infinity;
  let offRoad = 0;
  const trouble: string[] = [];
  while (world.time < Math.min(400, exit + AFTER)) {
    stepWorld(world, track, [], SIM_DT);
    for (const e of world.events) {
      if (e.type === 'pitExit') exit = world.time;
      else if (e.type === 'collision' || e.type === 'trackLimits') trouble.push(`${e.type} at ${Math.round(car.phys.s)} m`);
    }
    world.events.length = 0;
    if (world.time > exit && (car.phys.surface === 'grass' || car.phys.surface === 'gravel')) offRoad += SIM_DT;
  }
  return { out: exit < Infinity, trouble, offRoad };
}

describe('every layout, both directions: a stop, and clean away from the pit exit', () => {
  for (const { id } of LAYOUTS) test(id, () => expect(afterStop(id, 'verstappen')).toEqual({ out: true, trouble: [], offRoad: 0 }), 30_000);
});

describe('where the lane ends just before slow corners, the slowest of the grid as well', () => {
  for (const id of ['las-vegas', 'yas-marina', 'miami', 'magny-cours', 'zandvoort']) {
    test(id, () => {
      for (const driver of ['hayes', 'sargeant']) expect(afterStop(id, driver)).toEqual({ out: true, trouble: [], offRoad: 0 });
    }, 30_000);
  }
});
