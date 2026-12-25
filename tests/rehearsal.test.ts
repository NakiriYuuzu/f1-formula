import { expect, test } from 'bun:test';
import { rehearse } from '../src/app/rehearsal';
import { DEFAULT_RULES, SIM_DT } from '../src/core/defaults';
import type { SessionConfig, WorldState } from '../src/core/types';
import { FILM_GRID } from '../src/data/filmGrid';
import { getLayout } from '../src/data/tracks';
import { startWreck } from '../src/physics/wreck';
import { buildRenderFrame, createWorld, stepWorld } from '../src/race';

const drivers = FILM_GRID.drivers.filter((d) => d.teamId !== '');
const config: SessionConfig = {
  mode: 'grandPrix', kind: 'race', layoutId: 'monza', laps: 3, timeLimit: null, qualifyingLaps: 0, weather: 'lightRain', dynamicWeather: true, timeOfDay: 'day', aiDifficulty: 85, players: [],
  grid: drivers.map((d) => ({ driverId: d.id, teamId: d.teamId, playerIndex: -1, startCompound: 'inter' })), teams: FILM_GRID.teams, drivers, rules: DEFAULT_RULES, seed: 7, ghost: null, objective: null,
};

test('a rehearsal leaves no trace in the race it was held for', async () => {
  const track = getLayout('monza'), start = () => {
    const world: WorldState = createWorld(config, track);
    for (let step = 0; step < 12 / SIM_DT; step++) stepWorld(world, track, [null, null, null, null], SIM_DT);
    return world;
  };
  const before = structuredClone(config), first = start();
  await rehearse(config, track);
  expect(config).toEqual(before);
  expect(start()).toEqual(first);
  expect(first.session.phase).toBe('running');
});

test('a car is shown with the same fields whatever happens to it: code compiled for one picture fits all others', () => {
  const track = getLayout('monza'), world = createWorld(config, track), [wrecked, stopped, sparking] = world.cars;
  const show = () => buildRenderFrame(world, track).cars, fields = () => [...new Set(show().map((car) => [...Object.keys(car), ...Object.keys(car.damage)].join()))];
  const onGrid = fields();
  expect(onGrid).toHaveLength(1);
  stepWorld(world, track, [null, null, null, null], SIM_DT);

  startWreck(wrecked.phys, wrecked.spec, 'barrier').rubs.push({ x: 0, z: 0, power: 1, metal: 1 });
  wrecked.phys.torn = 1;
  Object.assign(stopped.pit, { phase: 'stopped', timer: 1 });
  Object.assign(stopped.race, { pitStopTotal: 2, pitHold: 0, pitJobs: [{ kind: 'tyres', seconds: 2 }] });
  sparking.phys.internal.suspension!.skid = [1, 1];
  const [a, b, c] = show();
  expect([a.lift, a.rubs, a.damage.torn, b.pitService, b.pitWork, c.skid, c.wheels].filter((field) => field === undefined)).toEqual([]);
  expect(fields()).toEqual(onGrid);
});
