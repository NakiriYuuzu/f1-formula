import type { BuiltTrack } from '../../core/types';
import type { TrackFrame } from '../../render/track/trackFrame';

const near = (a: number, b: number, x: number) => { const k = Math.min(1, Math.max(0, (b - x) / (b - a))); return k * k * (3 - 2 * k); };
/**
 * How much cars run over each edge of the road, 0..1 a sample: where the racing line comes close to it, at the inside of a bend and where
 * they leave it wide. No grass lasts behind the kerb there.
 */
export function cutEdges(t: BuiltTrack) {
  const over = (side: number) => {
    const raw = Float64Array.from(t.racingLine, (l, i) => near(1.3, 3.1, t.halfWidth[i] - side * l) * Math.min(1, Math.abs(t.curvature[i]) * 260));
    return raw.map((_, i) => { let most = 0; for (let k = -3; k <= 3; k++) most += raw[(i + k + t.count) % t.count] / 7; return Math.min(1, most * 1.25); });
  };
  return { left: over(-1), right: over(1) };
}

/** What lies between the kerb and the barrier after sample i, on the right (1) or the left (-1). */
export function besideTrack(t: BuiltTrack, f: TrackFrame, i: number, side: number, racing: boolean): 'pit' | 'gravel' | 'runoff' | 'verge' {
  const next = (i + 1) % t.count, surface = side > 0 ? t.runoffSurfaceRight : t.runoffSurfaceLeft;
  if (racing && side === f.pitSign && (f.inPit[i] || f.inPit[next])) return 'pit';
  return surface[i] === 1 ? 'gravel' : surface[i] === 2 || t.def.street || t.deck[i] ? 'runoff' : 'verge';
}
