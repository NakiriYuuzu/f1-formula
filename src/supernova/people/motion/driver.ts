/** What a driver does besides steering, as pure functions of the car and the time. The body takes it from here (people/poses.ts), and so does the helmet, through SceneData and wgsl/mesh.wgsl. */
import type { CarRenderState } from '../../../core/types';
import { span } from './math';

/** Of the head: turned to the left, nodding forward (rad), and shaken up (m). */
export interface Head { yaw: number; nod: number; bob: number }
/** So far the ground throws the head up and down at full speed (m). */
const SHAKE: Record<CarRenderState['surface'], number> = { asphalt: .0008, pitlane: .0004, runoff: .002, kerb: .006, grass: .008, gravel: .009 };

/** He looks into the corner before the car is there, his head goes forward when he brakes, and kerbs shake it. */
export function headOf({ steerAngle, speed, brake, throttle, surface, carId }: CarRenderState, time: number, out: Head): Head {
  const hard = Math.min(1, speed / 50), t = 2 * Math.PI * time + carId;
  out.yaw = .5 * Math.tanh(-4 * steerAngle);
  out.nod = hard * (.06 * brake - .02 * throttle);
  out.bob = SHAKE[surface] * hard * (.6 * Math.sin(9.7 * t) + .4 * Math.sin(14.3 * t + 1));
  return out;
}

/** While the wheels are changed he shows his hands, so that nobody has his fingers at a wheel that turns: 0 on the rim, 1 up. He is back on it before the car drops. */
export function handsUp({ pitService, pitWork }: Pick<CarRenderState, 'pitService' | 'pitWork'>): number {
  if (pitService === undefined || pitService < 0 || pitWork?.kind !== 'tyres') return 0;
  const { tyres } = pitWork, t = pitService * tyres;
  return span(t, .1, .5) * (1 - span(t, tyres - 1, tyres - .55));
}
