/**
 * ABS and traction control: they take torque off a wheel so that it turns towards a target slip within REACTION seconds.
 * One law for both and for every level; levels differ in how much slip they hold, "off" has no control at all.
 */
import type { TractionControl } from '../core/types';

export interface SlipHold {
  /** combined slip (1 = the tyre's peak) the wheel is held at */
  hold: number;
  /** how much a sliding aside counts against it: at `hold / bias` nothing is left for the pedals … */
  bias: number;
  /** … but this share of the peak slip */
  floor: number;
}

/**
 * The rear keeps some of its cornering grip under braking, and under power more than its share of it, as in the original game:
 * with a key held and the foot flat its tyres stay short of their peak aside.
 */
export const ABS: { front: SlipHold; rear: SlipHold } = {
  front: { hold: 0.88, bias: 1, floor: 0.25 },
  rear: { hold: 0.65, bias: 1, floor: 0.05 },
};
export const TRACTION: Record<TractionControl, SlipHold | null> = {
  off: null,
  medium: { hold: 0.95, bias: 1.5, floor: 0.05 },
  full: { hold: 0.85, bias: 1.5, floor: 0.05 },
};

/** Time (s) the control takes to bring a wheel to its target slip. */
export const REACTION = 0.012;
/** Speed (m/s) under which the slip it allows no longer shrinks: a car has to stop, and to start. */
export const CONTROL_FLOOR = 1;

/** Slip along the wheel (over its peak) a control leaves it beside the slip `aside` (over its peak). */
export function allowedSlip({ hold, bias, floor }: SlipHold, aside: number): number {
  const least = floor * floor;
  const over = hold * hold - bias * bias * aside * aside - least;
  // (rounded where it meets the floor)
  return Math.sqrt(least + (over + Math.sqrt(over * over + 0.0025)) / 2);
}
