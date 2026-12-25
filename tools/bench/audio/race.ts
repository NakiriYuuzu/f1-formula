/** Real races for the music to stand under: the game's own simulation, all cars driven by the AI. */
import { DEFAULT_RULES, SIM_DT } from '../../../src/core/defaults';
import type { GameEvent, RenderFrame, SessionConfig, WorldState } from '../../../src/core/types';
import { FILM_GRID } from '../../../src/data/filmGrid';
import { getLayout } from '../../../src/data/tracks';
import { buildRenderFrame, createWorld, forceIncident, stepWorld } from '../../../src/race/index';

export interface Moment {
  frame: RenderFrame;
  events: GameEvent[];
  world: WorldState;
}
interface Race {
  layoutId: string;
  laps: number;
  seed: number;
  /** a car stops and the safety car comes out, seconds after the start of the session */
  safetyCarAt?: number;
}

function session({ layoutId, laps, seed }: Race): SessionConfig {
  const racers = FILM_GRID.drivers.filter((d) => d.teamId !== '');
  return {
    mode: 'grandPrix', kind: 'race', layoutId, laps, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false, timeOfDay: 'day',
    aiDifficulty: 85, players: [], teams: FILM_GRID.teams, drivers: racers, rules: { ...DEFAULT_RULES, safetyCar: 'off' },
    grid: racers.map((d) => ({ driverId: d.id, teamId: d.teamId, playerIndex: -1, startCompound: 'medium' })),
    seed, ghost: null, objective: null,
  };
}

/** What the game's audio reads of the world (AudioEngine.followRace), as it is now. */
const still = (world: WorldState): WorldState => structuredClone({
  session: world.session,
  cars: world.cars.map(({ status, pit: { phase }, timing: { position, interval } }) => ({ status, pit: { phase }, timing: { position, interval } })),
}) as unknown as WorldState;

/** The race from the lights sequence on, sixty times a second: how it stands, and a way to keep that. */
export function* drive(race: Race): Generator<{ time: number; world: WorldState; keep: () => Moment }> {
  const track = getLayout(race.layoutId), world = createWorld(session(race), track);
  for (let step = 0; ; step++) {
    if (step % 2 === 0) {
      yield { time: step * SIM_DT, world, keep: () => ({ frame: structuredClone(buildRenderFrame(world, track)), events: structuredClone(world.events), world: still(world) }) };
      world.events.length = 0;
    }
    if (race.safetyCarAt !== undefined && step === Math.round(race.safetyCarAt / SIM_DT)) forceIncident(world, track, 'sc');
    stepWorld(world, track, [], SIM_DT);
  }
}
