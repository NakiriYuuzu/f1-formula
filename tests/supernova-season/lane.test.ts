/**
 * A car on the brakes for a bend whose line sweeps across the road, another one close behind it on the inside: it takes
 * the bend on its line. Held on the outside for the car behind, it could not slow down for that and hit the wall.
 */
import { afterAll, expect, test } from 'bun:test';
import type { CarEntry, SessionConfig } from '../../src/core/types';

const { circuits } = await import('../../src/supernova/circuit/catalog');
const { installSeasonTracks } = await import('../../src/supernova/seasonTracks');
const { REAL_TRACK_DEFS, getLayout, setRealTrackDefs } = await import('../../src/data/tracks');
const previousDefs = [...REAL_TRACK_DEFS];
const previousPractice = [...circuits];
installSeasonTracks();
afterAll(() => {
  setRealTrackDefs(previousDefs);
  circuits.splice(0, circuits.length, ...previousPractice);
});

const { FILM_GRID } = await import('../../src/data/filmGrid');
const { DEFAULT_RULES, SIM_DT } = await import('../../src/core/defaults');
const { createWorld, stepWorld } = await import('../../src/race');
const { poseAt, projectToTrack, sampleAt } = await import('../../src/track/track');

test('las-vegas, the fast left-right after the back straight: no wall with a car 7-11 m behind on the inside', () => {
  const track = getLayout('las-vegas');
  const grid = ['norris', 'verstappen'].map((driverId) => ({ driverId, teamId: FILM_GRID.drivers.find((d) => d.id === driverId)!.teamId, playerIndex: -1, startCompound: 'medium' as const }));
  const config: SessionConfig = {
    mode: 'grandPrix', kind: 'race', layoutId: 'las-vegas', laps: 5, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false,
    timeOfDay: 'day', aiDifficulty: 90, players: [], grid, teams: FILM_GRID.teams, drivers: FILM_GRID.drivers,
    rules: { ...DEFAULT_RULES, safetyCar: 'off' }, seed: 5, ghost: null, objective: null,
  };
  const racing = createWorld(config, track);
  for (let i = 0; i < 20 / SIM_DT; i++) stepWorld(racing, track, [], SIM_DT);
  for (const gap of [7, 9, 11]) {
    const world = structuredClone(racing);
    const [front, behind] = world.cars as [CarEntry, CarEntry];
    const s = 3820;
    const speed = 0.97 * sampleAt(track, track.speedProfile, s);
    const line = sampleAt(track, track.racingLine, s);
    for (const [car, at, lateral] of [[front, s, line], [behind, s - gap, line - 2.8]] as const) {
      const p = car.phys;
      const { x, y, z, yaw } = poseAt(track, at, lateral);
      Object.assign(p, { x, y, z, yaw, vx: Math.sin(yaw) * speed, vz: Math.cos(yaw) * speed, vLong: speed, speed, vLat: 0, yawRate: 0 });
      p.trackIndex = projectToTrack(track, x, z).index;
      car.timing.progress = car.race.lastS = p.s = at;
    }
    let wide = 0;
    world.events.length = 0;
    for (let i = 0; i < 8 / SIM_DT; i++) {
      stepWorld(world, track, [], SIM_DT);
      wide = Math.max(wide, Math.abs(front.phys.lateral) - sampleAt(track, track.halfWidth, front.phys.s));
    }
    expect(world.events.filter((e) => e.type === 'collision')).toEqual([]);
    expect(wide).toBeLessThan(0.5);
    expect(front.phys.s).toBeGreaterThan(4100);
  }
}, 30_000);
