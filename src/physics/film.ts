/**
 * Standing water under a tyre. The tread carries away what its grooves (a slick: the asphalt's texture) let through; the
 * water left over is a wedge that takes over part of the wheel's load: more of it with depth and with speed squared,
 * less with pressure. A wheel pressed down hard keeps its contact longest, so the light inside wheels float first.
 */
import type { TireCompound } from '../core/types';
import { clamp01 } from '../core/math';

/** Width of water (m) a tyre has to clear. */
const WIDTH = 0.355;
/** Load (N) carried by the wedge per metre of water left, (m/s)² and 1/psi. */
const WEDGE = 12_000;
/** Water (m³/s) a new tyre clears: Pirelli's 35–40 l/s for the intermediate and 85 l/s for the full wet at 300 km/h. */
const CLEARS: Readonly<Record<TireCompound, number>> = { soft: 0.003, medium: 0.003, hard: 0.003, inter: 0.0375, wet: 0.085 };
/** Share of it lost with the grooves of a worn-out set. */
const GROOVES_WORN = 0.6;

export interface Film {
  /** water on the road (m) */
  depth: number;
  /** depth the tyre clears × the speed it does it at (m²/s) */
  clears: number;
  /** tyre pressure (psi) */
  pressure: number;
}

export const DRY: Readonly<Film> = { depth: 0, clears: 1, pressure: 22 };

export function filmUnder(compound: TireCompound, wear: number, depth: number, pressure: number): Film {
  const grooved = compound === 'inter' || compound === 'wet';
  return { depth, clears: (CLEARS[compound] * (grooved ? 1 - GROOVES_WORN * clamp01(wear) : 1)) / WIDTH, pressure };
}

/** Load (N) the water takes off the contact patch at `speed`. */
export function filmLift(film: Film, speed: number): number {
  const left = film.depth - film.clears / Math.max(1, speed);
  return left > 0 ? (WEDGE * left * speed * speed) / film.pressure : 0;
}

/** Share of a wheel's grip that is left with `lift` (N) of its load on the water. */
export const contactShare = (load: number, lift: number): number => (lift > 0 ? load / (load + lift) : 1);
