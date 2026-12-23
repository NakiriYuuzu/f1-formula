/**
 * Digital (keyboard) axis smoothing (pure). Keys are on/off; these ramps turn them into progressive inputs.
 * Steering: the demand grows toward the key held and goes back to the centre at the same pace. A key that is tapped then asks
 * for what its taps come to; going back faster would ask for less, and the car would run wide of the bend.
 * Pedals: ramp toward 0/1 at ~8/s.
 */
import { clamp, clamp01, moveToward } from '../core/math';

/** How fast (1/s) the demand of a held key grows from the centre, and how much faster at its end. */
export const KEY_STEER_RATE = 5;
export const KEY_STEER_GAIN = 2;
/** How fast (1/s) it goes back to the centre when the key is let go or the other one is held. */
export const KEY_RELEASE_RATE = 5;
export const PEDAL_RAMP_RATE = 8;

function safeSensitivity(sensitivity: number): number {
  return Number.isFinite(sensitivity) && sensitivity > 0 ? clamp(sensitivity, 0.25, 3) : 1;
}

function safeDt(dt: number): number {
  return Number.isFinite(dt) && dt > 0 ? dt : 0;
}

/** Target steer from held keys: -1 left, +1 right, 0 none / both. */
export function digitalSteerTarget(left: boolean, right: boolean): number {
  return (right ? 1 : 0) - (left ? 1 : 0);
}

/** Advance a player's demand for turning toward the held keys (`target` -1, 0 or +1). `sensitivity` (Settings.steeringSensitivity) scales the rates. */
export function stepKeySteer(current: number, target: number, dt: number, sensitivity = 1): number {
  const cur = Number.isFinite(current) ? clamp(current, -1, 1) : 0;
  const step = safeDt(dt) * safeSensitivity(sensitivity);
  if (target === 0 || cur * target < 0) return moveToward(cur, 0, KEY_RELEASE_RATE * step);
  return moveToward(cur, Math.sign(target), (KEY_STEER_RATE + KEY_STEER_GAIN * Math.abs(cur)) * step);
}

/** Advance a smoothed pedal (0..1) toward pressed (1) / released (0). */
export function stepPedal(current: number, pressed: boolean, dt: number): number {
  const cur = Number.isFinite(current) ? clamp01(current) : 0;
  return clamp01(moveToward(cur, pressed ? 1 : 0, PEDAL_RAMP_RATE * safeDt(dt)));
}
