/**
 * Digital (keyboard) axis smoothing (pure). Keys are on/off; these ramps turn them into progressive inputs.
 * Steering: a key that goes down or comes up is a tap at first and moves the demand little; the longer it stays so, the
 * faster the demand follows. The same law holds both ways, so that a key tapped evenly keeps the turn it has. Only the
 * other key is an order from its first moment: it takes the demand back to the centre at once.
 * Pedals: ramp toward 0/1 at ~8/s.
 */
import { clamp, clamp01, moveToward } from '../core/math';

/** How fast (1/s) the demand moves when a key has just gone down or come up, how much faster (1/s²) the longer it stays so, and at most. */
export const KEY_STEER_RATE = 1.75;
export const KEY_STEER_GAIN = 35;
export const KEY_STEER_TOP = 8;
/** How fast (1/s) the other key takes it back to the centre. */
export const KEY_CROSS_RATE = 10.4;
export const PEDAL_RAMP_RATE = 8;

function safeSensitivity(sensitivity: number): number {
  return Number.isFinite(sensitivity) && sensitivity > 0 ? clamp(sensitivity, 0.25, 3) : 1;
}

function safeDt(dt: number): number {
  return Number.isFinite(dt) && dt > 0 ? dt : 0;
}

/**
 * Target steer from held keys: -1 left, +1 right, 0 none. While both are down the one that went down last (`last`, -1 or +1)
 * counts: a hand that changes sides puts the second key down before it lets the first go.
 */
export function digitalSteerTarget(left: boolean, right: boolean, last: number): number {
  return left && right ? last : (right ? 1 : 0) - (left ? 1 : 0);
}

/** A player's steering keys: the demand for turning (-1 to 1) they have come to, and for how long (s) which of them is down (-1, 0 or +1). */
export interface KeySteer {
  demand: number;
  key: number;
  since: number;
}

export const keysAtRest = (): KeySteer => ({ demand: 0, key: 0, since: 0 });

/** How far the demand has moved `t` seconds after a key went down or came up. */
function travel(t: number): number {
  const rising = Math.min(t, (KEY_STEER_TOP - KEY_STEER_RATE) / KEY_STEER_GAIN);
  return (KEY_STEER_RATE + (KEY_STEER_GAIN / 2) * rising) * rising + KEY_STEER_TOP * (t - rising);
}

/** Advance the demand toward the held keys (`target` -1, 0 or +1) and return it. `sensitivity` (Settings.steeringSensitivity) scales the rates. */
export function stepKeySteer(keys: KeySteer, target: number, dt: number, sensitivity = 1): number {
  const scale = safeSensitivity(sensitivity);
  let left = safeDt(dt);
  if (!Number.isFinite(keys.demand)) keys.demand = 0;
  if (target !== keys.key) {
    keys.key = target;
    keys.since = 0;
  }
  if (keys.demand * target < 0) {
    const back = Math.min(left, Math.abs(keys.demand) / (KEY_CROSS_RATE * scale));
    keys.demand = moveToward(keys.demand, 0, KEY_CROSS_RATE * scale * back);
    keys.since += back;
    left -= back;
  }
  keys.demand = moveToward(keys.demand, target, scale * (travel(keys.since + left) - travel(keys.since)));
  keys.since += left;
  return keys.demand;
}

/** Advance a smoothed pedal (0..1) toward pressed (1) / released (0). */
export function stepPedal(current: number, pressed: boolean, dt: number): number {
  const cur = Number.isFinite(current) ? clamp01(current) : 0;
  return clamp01(moveToward(cur, pressed ? 1 : 0, PEDAL_RAMP_RATE * safeDt(dt)));
}
