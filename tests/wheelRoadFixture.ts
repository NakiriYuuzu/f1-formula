/** Level road of one surface under all four wheels, for tests that build a PhysicsEnv by hand (race/env.ts samples the track). */
import type { SurfaceKind } from '../src/core/types';
import type { WheelRoad } from '../src/physics/types';
import { WATER } from '../src/supernova/contract';

export function levelRoad(surface: SurfaceKind = 'asphalt', wetness = 0): WheelRoad {
  const depth = surface === 'kerb' ? WATER.kerb : surface === 'grass' || surface === 'gravel' ? WATER.grass : WATER.asphalt;
  const patch = { surface, height: 0, water: wetness * depth };
  return { grade: 0, crossGrade: 0, spring: 200_000, patches: [patch, patch, patch, patch] };
}
