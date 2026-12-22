/**
 * The tyre: how much one wheel can grip at its load, and how that grip is shared between driving, braking and cornering
 * at its slip. The one force law of the wheels (supernova/dynamics/race), of the car's limits (limits.ts) and so of
 * everything planned from them: AI, braking assist, simulated qualifying, reference laps.
 *
 * Normalised Magic Formula after Limebeer, Perantoni and Rao (Oxford, appendix A): slip ratio and slip angle, each
 * over its peak, add up to one combined slip ρ; the friction used is the peak × tyreShape(ρ), split along the slip.
 */
import { clamp } from '../core/math';

/** Wheel load (N) CarSpec.baseMu is stated at. */
export const LOAD_REF = 4000;
/** Share of the friction coefficient lost per LOAD_REF more on the wheel (−6.5e-5 per N: between the −5e-5 TUM and the −8.75e-5 Oxford publish). */
const LOAD_SENSITIVITY = 0.13;
const MU_FLOOR = 0.68;
const MU_CEIL = 1.12;

/** Drive and braking grip per unit of cornering grip (the stopping distances Brembo publishes for Monza and Bahrain). */
export const LONG_GRIP = 0.82;

/** Slip ratio of peak drive / brake force. */
export const PEAK_SLIP_RATIO = 0.1;

/** Grip of a wheel carrying `load` (N) per unit of friction coefficient at LOAD_REF: a loaded tyre gains less than its load. */
export function loadGrip(load: number): number {
  return load * clamp(1 + LOAD_SENSITIVITY * (1 - load / LOAD_REF), MU_FLOOR, MU_CEIL);
}

/**
 * Share of the peak force at combined slip ρ ≥ 0, per ρ (so that it stays finite at ρ = 0): 1 at ρ = 1, 0.91 at 2, 0.84
 * at 3, 0.68 for a locked wheel. The Magic Formula sin(1.6·atan(1.5ρ)) to within 1.5 % of the peak, written with the
 * four basic operations so that every JavaScript engine gets the same bits (host and guest of an online race).
 */
export function tyreShape(rho: number): number {
  return (2.4 + 1.5 * rho) / (1 + (0.4 + 2.5 * rho) * rho);
}

/** Combined slip (0..1) at which the tyre gives the share `use` (0..1) of its peak force: the rising side of tyreShape. */
export function slipForUse(use: number): number {
  const y = clamp(use, 0, 1);
  const a = 1.5 - 2.5 * y;
  const b = 2.4 - 0.4 * y;
  return Math.min(1, (2 * y) / (b + Math.sqrt(Math.max(0, b * b + 4 * a * y))));
}
