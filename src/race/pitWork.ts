import type { BuiltTrack, CarEntry, CarRenderState, PitWork, WorldState } from '../core/types';
import { clamp01 } from '../core/math';
import { RULEBOOK } from '../data/rulebook';
import { wrapS } from '../track/loop';
import { SUSPENSION_PIT_RESIDUAL } from './pitlane';

/** Seconds into a tyre change at which its slip shows: until then it looks like a clean one. */
export const SLIP_SHOWS = RULEBOOK.pitStop.clean.value[0];

/** The crew, radio display and replay share the stop's simulation clock. */
export function pitWork(car: CarEntry): PitWork | undefined {
  if (car.pit.phase !== 'stopped') return;
  // The crew can be seen to struggle before anybody says so, also while the fill beside it is what everybody is told of.
  const { pitJobs, pitStopTotal, pitHold } = car.race, trouble = pitJobs.at(-1)?.fault;
  let elapsed = pitStopTotal - car.pit.timer;
  const activeSeconds = Math.max(0, elapsed - (pitJobs[0]?.kind === 'penalty' ? pitJobs[0].seconds : 0));
  for (const { kind, seconds, fault } of pitJobs) {
    // In endurance the fill and the tyre change overlap. The tyres always finish at release.
    const left = kind === 'tyres' ? car.pit.timer : seconds - elapsed;
    if (left > 1e-9) {
      const work = { kind, left, activeSeconds, progress: clamp01(1 - left / seconds), corner: car.phys.damageCorner, compound: car.pit.nextCompound, seconds, tyres: pitStopTotal - pitHold, ...(trouble && { trouble }) };
      if (!fault) return work;
      const hidden = SLIP_SHOWS - (seconds - left);
      return hidden > 0 ? { ...work, left: hidden } : { ...work, fault };
    }
    elapsed -= seconds;
  }
}

/** From here on before the entry the crew knows that a car comes in (m). */
export const CALLED = 450;
/** What waits for a car that comes to its stop: the crew is out with its tools before it stands. */
export function pitNext({ config }: WorldState, track: BuiltTrack, { pit, race, penalties, phys: { damage, s } }: CarEntry): CarRenderState['pitNext'] {
  const away = wrapS(track, track.pit.entry - s);
  if (!pit.requested || !(pit.phase === 'entry' || pit.phase === 'lane' || (pit.phase === 'none' && away < CALLED)) || (pit.phase !== 'none' && race.pitStopTotal > 0)) return;
  const serves = config.kind === 'race' && penalties.timeSec > (penalties.servedSec ?? 0);
  return { compound: pit.nextCompound, held: serves || damage.frontWing > 0 || damage.rearWing > 0 || (damage.floor ?? 0) > 0 || (damage.suspension ?? 0) > SUSPENSION_PIT_RESIDUAL };
}
