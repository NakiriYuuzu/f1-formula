/**
 * Floor (skid-block) spark rules, pure (no three.js): how strong a burst is by the work that the physics finds between the plank's
 * skids and the road, how much of it shows per time of day (off in daylight), and a global burst budget (token bucket) that
 * rate-limits the whole field.
 */
import type { CarRenderState, TimeOfDay } from '../../core/types';
import { PLANK_FRICTION } from '../../physics/suspension';

export const FLOOR_SPARK = {
  /** friction power (W) of a burst at full intensity: some 2 kN on the skids at 330 km/h */
  fullPower: 55_000,
  /** minimum time between two bursts of one car (s) */
  carCooldown: 0.12,
  /** global budget: bursts refilled per second, and the largest bank of stored bursts */
  burstsPerSec: 14,
  burstBank: 4,
  /** sparks per burst at full intensity on a ≥ 192-spark pool (fewer on smaller pools, at dusk and in the wet) */
  perBurst: 9,
  /** cars farther than this from every camera emit none (m) */
  maxCameraDist: 150,
  /** spark life (s) and point size (m) ranges */
  life: [0.1, 0.28],
  size: [0.05, 0.11],
} as const;

/** Effect strength per time of day: off in daylight, bright at dusk / night. */
export const FLOOR_SPARK_LIGHT: Record<TimeOfDay, number> = { day: 0, dusk: 0.75, night: 1 };

/** HDR (> 1) linear colours: additive sparks clip to white-hot on screen and feed a bloom pass when present. */
export const FLOOR_SPARK_HOT: readonly [number, number, number] = [3.2, 2.3, 1.2];
export const FLOOR_SPARK_WARM: readonly [number, number, number] = [2.4, 0.95, 0.28];

/** 0..1 of a full burst, from the force on the plank's skids and the speed over the road. 0: nothing touches. */
export function floorSparkIntensity({ skid, speed }: Pick<CarRenderState, 'skid' | 'speed'>): number {
  const power = skid ? PLANK_FRICTION * (skid[0] + skid[1]) * speed : 0;
  return Number.isFinite(power) ? Math.min(1, Math.max(0, power / FLOOR_SPARK.fullPower)) : 0;
}

export interface BurstBudget {
  tokens: number;
}

/** Refill the global burst budget for `dt` seconds (capped at FLOOR_SPARK.burstBank). */
export function refillBurstBudget(b: BurstBudget, dt: number): void {
  const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
  b.tokens = Math.min(FLOOR_SPARK.burstBank, b.tokens + FLOOR_SPARK.burstsPerSec * step);
}

/** Spend one burst if the budget allows it. */
export function takeBurst(b: BurstBudget): boolean {
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}
