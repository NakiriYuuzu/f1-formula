import type { CarEntry, PitWork } from '../core/types';
import { clamp01 } from '../core/math';

/** The crew, radio display and replay share the stop's simulation clock. */
export function pitWork(car: CarEntry): PitWork | undefined {
  if (car.pit.phase !== 'stopped') return;
  const { pitJobs, pitStopTotal } = car.race;
  let elapsed = pitStopTotal - car.pit.timer;
  const activeSeconds = Math.max(0, elapsed - (pitJobs[0]?.kind === 'penalty' ? pitJobs[0].seconds : 0));
  for (const { kind, seconds } of pitJobs) {
    // In endurance the fill and the tyre change overlap. The tyres always finish at release.
    const left = kind === 'tyres' ? car.pit.timer : seconds - elapsed;
    if (left > 1e-9) return { kind, left, activeSeconds, progress: clamp01(1 - left / seconds), corner: car.phys.damageCorner, compound: car.pit.nextCompound };
    elapsed -= seconds;
  }
}
