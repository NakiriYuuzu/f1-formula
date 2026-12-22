import type { BuiltTrack } from '../../core/types';
import type { TrackFrame } from '../../render/track/trackFrame';

/** What lies between the kerb and the barrier after sample i, on the right (1) or the left (-1). */
export function besideTrack(t: BuiltTrack, f: TrackFrame, i: number, side: number, racing: boolean): 'pit' | 'gravel' | 'runoff' | 'verge' {
  const next = (i + 1) % t.count, surface = side > 0 ? t.runoffSurfaceRight : t.runoffSurfaceLeft;
  if (racing && side === f.pitSign && (f.inPit[i] || f.inPit[next])) return 'pit';
  return surface[i] === 1 ? 'gravel' : surface[i] === 2 || t.def.street || t.deck[i] ? 'runoff' : 'verge';
}
