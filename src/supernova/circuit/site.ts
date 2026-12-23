import type { BuiltTrack } from '../../core/types';
import { Disposer } from '../../render/core/disposer';
import { qualityProfile } from '../../render/core/quality';
import type { SceneryContext } from '../../render/track/context';
import { layoutFeatures } from '../../render/track/features';
import { planLandmarks } from '../../render/track/landmarks';
import { TrackFrame } from '../../render/track/trackFrame';
import { sites } from './sites';

/**
 * Scenery the WebGL edition invents because it has no survey. Here the land itself has its lakes, harbours, towns and woods, and
 * ../city/landmarks.ts puts wheels, towers and domes where they stand.
 */
const SURVEYED = new Set(['ferris-wheel', 'observation-tower', 'sky-park-hotel', 'led-sphere', 'hotel-bridge', 'lake', 'marina', 'skyline', 'hillside-houses', 'fountain-lake', 'swimming-pool', 'casino-square', 'forest', 'palm-plantation']);

/** Whether a grandstand is planned beside sample i, right (1) or left (-1): opposite the pits and where the circuit has them. */
export function standAt({ track: t, frame: f, featureStands }: SceneryContext, i: number, side: number) {
  return (side !== t.pit.side && f.pitStraight[i] > 0) || featureStands.some(a => {
    const delta = Math.abs(a.k - i);
    return side === a.side && Math.min(delta, t.count - delta) * t.spacing < a.length / 2;
  });
}

/** What stands beside the lap by plan: stands, bridges, tunnels and landmarks, and the level sites they need. */
export function siteOf(track: BuiltTrack, teamColors: string[] = [], sit?: SceneryContext['sit']) {
  const { biome, street, timeOfDay } = track.def;
  const ctx: SceneryContext = {
    track, frame: new TrackFrame(track), biome, street, timeOfDay, geometryOnly: true,
    quality: qualityProfile('medium'), disposer: new Disposer(), anisotropy: 1, seed: Math.round(track.length),
    exclusions: [], lampMaterials: [], lampBase: [], lampSites: [], terrainEdits: [], featureStands: [],
    tunnels: [], pitWing: false, teamColors, sit,
  };
  const plan = planLandmarks(ctx, layoutFeatures(track, sites[track.def.id]).filter(f => !SURVEYED.has(f.name)));
  return { ctx, plan };
}
