/**
 * Maps the world's cars to the renderer's car list (pure): livery, number, team code and id, driver helmet and pit box,
 * resolved from the session's teams/drivers with the static data as fallback.
 */
import type { BuiltTrack, Livery, RenderFrame, Settings, WorldState } from '../core/types';
import { DRIVERS, TEAMS } from '../data/teams';
import type { RaceScene, RaceSceneCar, RaceSceneOptions } from '../render/RaceScene';
import { DeltaTracker } from '../ui/hud/delta';

/** How the renderer keeps up, for the graphics settings above a paused race. */
export interface RaceViewStats {
  /** GPU time of a frame (ms), where the device can tell */
  gpuMs?: number;
  /** pixels the scene is drawn at */
  width: number;
  height: number;
  /** changed settings are still being prepared */
  building: boolean;
}

/** For the display on a steering wheel. */
export interface DashReading {
  /** of the battery, 0..1 */
  charge: number;
  /** seconds behind the best lap of the session, null while there is none */
  delta: number | null;
  lap: number;
  /** seconds since it began */
  lapTime: number;
}

export type RaceView = Pick<RaceScene, 'render' | 'getCameraPosition' | 'setRacingLine' | 'dispose'> & {
  applySettings?(settings: Settings): void;
  /** Whether the refresh of the screen at `at` (ms) gets a picture. Asked once a refresh; a view without this wants all of them. */
  due?(at: number): boolean;
  /** Lets the effects look back from a moment the clock jumped to. */
  remember?(past: (time: number) => RenderFrame | null): void;
  /** Where a view from the cockpit looks up its display, once a frame. */
  dash?(read: (carId: number) => DashReading | undefined): void;
  /** Only the WebGPU view has this. */
  stats?(): RaceViewStats;
  /** The camera a view was last drawn with (the play recorder). */
  getCamera?(viewIndex: number): { matrixWorld: { elements: ArrayLike<number> } } | null;
};
export interface RaceViewOptions extends RaceSceneOptions {
  /** the race stays too slow even at the renderer's lowest resolution (or crawls): the owner may step the quality tier down */
  onStarved?: () => void;
}
/** A race view of another renderer than App's own WebGL one; null = it cannot draw this race. */
export interface RaceViewFactory {
  (track: BuiltTrack, options: RaceViewOptions): Promise<RaceView | null>;
  /** settles before the first race on whether this machine has the device */
  readonly available?: Promise<boolean>;
}

export function sceneOptionsFor(world: WorldState): Omit<RaceSceneOptions, 'settings'> {
  const { config } = world;
  return {
    cars: sceneCarsFor(world), timeOfDay: config.timeOfDay, weather: config.weather,
    ghost: config.kind === 'timeTrial' && config.ghost?.layoutId === config.layoutId,
    racingLine: config.players.find(p => p.playerIndex === 0)?.assists.racingLine ?? 'off',
    teamColors: sceneTeamColors(world),
  };
}

/** Reads for the display on a steering wheel what frames do not carry. `length`: of the lap (m). Ask it once a frame: the delta follows the lap as it is driven. */
export function dashOf(world: () => WorldState, length: number): (carId: number) => DashReading | undefined {
  const deltas = new Map<number, DeltaTracker>();
  return (carId) => {
    const { cars, time } = world(), car = cars.find((c) => c.id === carId);
    if (!car) return undefined;
    const tracker = deltas.get(carId) ?? new DeltaTracker(length, null);
    deltas.set(carId, tracker);
    const { timing, phys } = car;
    return { charge: phys.ers.charge, delta: tracker.update(timing, time, phys.s), lap: timing.lap, lapTime: timing.currentLapTime };
  };
}

function copyLivery(l: Livery): Livery {
  return {
    primary: l.primary,
    secondary: l.secondary,
    accent: l.accent,
    ...(l.pattern ? { pattern: l.pattern } : {}),
    ...(l.parts ? { parts: { ...l.parts } } : {}),
    ...(l.finish ? { finish: l.finish } : {}),
  };
}

/** Pit boxes per garage row (race/world.ts BOX_SLOTS). */
const PIT_BOXES = 12;

/** Team colours in pit-box order (race/world.ts boxSlot uses the SessionConfig.teams index). */
export function sceneTeamColors(world: WorldState): string[] {
  return world.config.teams.map((t) => t.livery.primary);
}

export function sceneCarsFor(world: WorldState): RaceSceneCar[] {
  const { teams, drivers } = world.config;
  return world.cars.map((car) => {
    const team = teams.find((t) => t.id === car.teamId) ?? TEAMS.find((t) => t.id === car.teamId);
    const driver = drivers.find((d) => d.id === car.driverId) ?? DRIVERS.find((d) => d.id === car.driverId);
    const teamIndex = teams.findIndex((t) => t.id === car.teamId);
    return {
      carId: car.id,
      livery: copyLivery(car.livery),
      number: car.number,
      teamShort: team?.shortName ?? car.abbr,
      teamId: car.teamId,
      helmet: copyLivery(driver?.helmet ?? car.livery),
      ...(teamIndex >= 0 ? { pitBox: teamIndex % PIT_BOXES } : {}),
    };
  });
}
