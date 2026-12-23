/**
 * Tyre model: compound parameters, grip vs. water / temperature / wear / graining / blistering, and how a set wears.
 * Its temperatures are integrated in heat.ts. Pure functions — no state besides the TireState passed in.
 */
import type { SurfaceKind, TireCompound, TireState } from '../core/types';
import { clamp, clamp01 } from '../core/math';
import { WATER, type Four } from '../supernova/contract';
import { contactShare, filmLift, filmUnder } from './film';

export interface CompoundParams {
  /** dry grip relative to a fresh soft */
  dryGrip: number;
  /** wear per unit of wear work (relative) */
  wearRate: number;
  /** heating multiplier */
  heat: number;
  /** optimal carcass temperature window (°C) */
  windowLo: number;
  windowHi: number;
  /** blanket temperature when fitted (°C) */
  blanketTemp: number;
  /** grip on a wet road while the tread still reaches it: [wetness, multiplier] points (ascending, 0 and 1 included) */
  damp: readonly (readonly [number, number])[];
  /** extra wear factor on a dry track (rain tyres overheat and shred) */
  dryWearPenalty: number;
}

const SLICK_DAMP: readonly (readonly [number, number])[] = [
  [0, 1],
  [0.1, 0.92],
  [0.3, 0.84],
  [0.6, 0.72],
  [1, 0.62],
];

export const COMPOUND_PARAMS: Record<TireCompound, CompoundParams> = {
  soft: { dryGrip: 1.0, wearRate: 1.0, heat: 1.1, windowLo: 80, windowHi: 105, blanketTemp: 75, damp: SLICK_DAMP, dryWearPenalty: 0 },
  medium: { dryGrip: 0.975, wearRate: 0.64, heat: 1.0, windowLo: 85, windowHi: 110, blanketTemp: 75, damp: SLICK_DAMP, dryWearPenalty: 0 },
  hard: { dryGrip: 0.95, wearRate: 0.44, heat: 0.92, windowLo: 88, windowHi: 115, blanketTemp: 75, damp: SLICK_DAMP, dryWearPenalty: 0 },
  inter: {
    dryGrip: 1,
    wearRate: 0.6,
    heat: 0.95,
    windowLo: 45,
    windowHi: 80,
    blanketTemp: 55,
    damp: [
      [0, 0.84],
      [0.3, 0.79],
      [0.65, 0.715],
      [1, 0.67],
    ],
    dryWearPenalty: 2.5,
  },
  wet: {
    dryGrip: 1,
    wearRate: 0.55,
    heat: 0.85,
    windowLo: 35,
    windowHi: 70,
    blanketTemp: 45,
    damp: [
      [0, 0.7],
      [0.3, 0.73],
      [0.65, 0.725],
      [1, 0.69],
    ],
    dryWearPenalty: 3.5,
  },
};

/** Surface grip multipliers (kerb uses the setup-dependent spec.kerbGrip instead). */
export const SURFACE_GRIP: Record<SurfaceKind, number> = {
  asphalt: 1,
  kerb: 0.92,
  grass: 0.55,
  gravel: 0.45,
  runoff: 0.95,
  pitlane: 1,
};

/** Extra rolling drag on loose surfaces: deceleration (m/s²) at speed. */
export const SURFACE_DRAG_DECEL: Record<SurfaceKind, number> = {
  asphalt: 0,
  kerb: 0,
  grass: 2.5,
  gravel: 8,
  runoff: 0,
  pitlane: 0,
};

function sampleCurve(curve: readonly (readonly [number, number])[], x: number): number {
  const first = curve[0];
  const last = curve[curve.length - 1];
  if (!first || !last) return 1;
  if (x <= first[0]) return first[1];
  if (x >= last[0]) return last[1];
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if (!a || !b) continue;
    if (x <= b[0]) {
      const span = b[0] - a[0];
      const t = span > 1e-9 ? (x - a[0]) / span : 0;
      return a[1] + (b[1] - a[1]) * t;
    }
  }
  return last[1];
}

/** Grip multiplier from the compound and the wetness of the road, before any aquaplaning (film.ts). */
export function dampGrip(compound: TireCompound, wetness: number): number {
  const p = COMPOUND_PARAMS[compound];
  return p.dryGrip * sampleCurve(p.damp, clamp01(wetness));
}

/** Speed (m/s), wheel load (N) and pressure (psi) of an average corner, where wetGrip counts the aquaplaning. */
const AVERAGE = { speed: 55, load: 5500, pressure: 22 };

/** Grip multiplier from the compound and track wetness over a lap (fresh tyre, optimal temperature). */
export function wetGrip(compound: TireCompound, wetness: number): number {
  const film = filmUnder(compound, 0, clamp01(wetness) * WATER.asphalt, AVERAGE.pressure);
  return dampGrip(compound, wetness) * contactShare(AVERAGE.load, filmLift(film, AVERAGE.speed));
}

/** Temperature factor: 1 inside the window, bell-shaped fall-off outside (cold max -25 %, hot max -30 %). */
export function temperatureGrip(compound: TireCompound, temp: number): number {
  const p = COMPOUND_PARAMS[compound];
  const t = Number.isFinite(temp) ? temp : p.windowLo;
  if (t < p.windowLo) {
    const d = (p.windowLo - t) / 40;
    return 1 - 0.25 * Math.min(1, d * d);
  }
  if (t > p.windowHi) {
    const d = (t - p.windowHi) / 30;
    return 1 - 0.3 * Math.min(1, d * d);
  }
  return 1;
}

/** Wear factor: gentle linear loss to 70 % wear (-6 %), then a cliff to -30 % at 100 %. */
export function wearGrip(wear: number): number {
  const w = clamp01(Number.isFinite(wear) ? wear : 0);
  if (w <= 0.7) return 1 - 0.06 * (w / 0.7);
  const t = (w - 0.7) / 0.3;
  return 0.94 - 0.24 * Math.pow(t, 1.5);
}

/**
 * Tyre grip multiplier (≈1.0 for fresh softs in the dry at optimal temperature) for compound, wear, temperature
 * and track wetness. Used by physics, AI pace and HUD.
 */
export function tyreGrip(compound: TireCompound, wear: number, temp: number, wetness: number): number {
  const g = wetGrip(compound, wetness) * temperatureGrip(compound, temp) * wearGrip(wear);
  return Number.isFinite(g) ? clamp(g, 0.2, 1.2) : 1;
}

/** Grip lost by an axle that is grained / blistered all over. */
const GRAINING_LOSS = 0.06;
const BLISTERING_LOSS = 0.08;
/** A tread this far (°C) above the window's upper end turns greasy, by up to FLASH_LOSS over the next FLASH_RANGE. */
const FLASH_MARGIN = 15;
const FLASH_RANGE = 40;
const FLASH_LOSS = 0.06;

const surfaceGrip = (tire: TireState, axle: 0 | 1): number =>
  (1 - GRAINING_LOSS * tire.graining[axle]) * (1 - BLISTERING_LOSS * tire.blistering[axle]);

/** What the state of one wheel's rubber leaves of its grip (0 FL … 3 RR): carcass window, greasy tread, graining, blisters. */
export function wheelGrip(tire: TireState, wheel: number): number {
  const over = clamp01((tire.tread[wheel] - COMPOUND_PARAMS[tire.compound].windowHi - FLASH_MARGIN) / FLASH_RANGE);
  return temperatureGrip(tire.compound, tire.carcass[wheel]) * (1 - FLASH_LOSS * over * over) * surfaceGrip(tire, wheel < 2 ? 0 : 1);
}

/** What the wear and the state of the rubber leave of the car's grip: the weaker axle decides. For everything that plans ahead. */
export function rubberGrip(tire: TireState): number {
  const axle = (a: 0 | 1): number =>
    (surfaceGrip(tire, a) * (temperatureGrip(tire.compound, tire.carcass[2 * a]) + temperatureGrip(tire.compound, tire.carcass[2 * a + 1]))) / 2;
  return wearGrip(tire.wear) * Math.min(axle(0), axle(1));
}

/** Wear per metre travelled and per joule of slip work (calibrated: soft ≈ 17 laps, medium ≈ 27, hard ≈ 40 on ~5 km). */
export const WEAR_PER_METER = 5.2e-6;
export const WEAR_PER_JOULE = 1.1e-8;
/** Extra wear of a set grained / blistered all over. */
const GRAINING_WEAR = 0.3;
const BLISTERING_WEAR = 0.5;

/** Graining: °C below the window that make it certain, sliding (J on the axle) that tears the surface up / that cleans it. */
const GRAIN_COLD = 12;
const GRAIN_WORK = 4e6;
const CLEAN_WORK = 3e6;
/** The wider rear tread spreads its sliding. */
const REAR_SPREAD = 0.65;
/** Blistering: °C above the window that make it certain, and the seconds it then takes to spread. */
const BLISTER_HOT = 15;
const BLISTER_TIME = 900;

/**
 * Wear a set by one step: sliding (J at each tread) and distance; worse overheated, grained or blistered, and for rain
 * tyres on a dry road. Sliding on a carcass still below its window tears the surface into grains, which wear off again
 * once it is warm; a carcass above its window boils bubbles into the tread, which stay. `wearScale` comes from the setup
 * (tyre pressure), `wearMultiplier` from the session rules (0: no wear at all). `depth` = water under the tyres (m).
 */
export function updateTyre(tire: TireState, rubbed: Readonly<Four<number>>, speed: number, depth: number, wearScale: number, wearMultiplier: number, dt: number): void {
  const wm = Number.isFinite(wearMultiplier) ? Math.max(0, wearMultiplier) : 1;
  if (wm <= 0) return;
  const p = COMPOUND_PARAMS[tire.compound];
  const w = clamp01(depth / WATER.asphalt);
  const dry = 1 - clamp01(8 * w);
  let work = 0, hot = 0;
  for (let i = 0; i < 4; i++) {
    const over = 1 + Math.max(0, tire.carcass[i] - p.windowHi) / 25;
    work += rubbed[i] * over;
    hot += over / 4;
  }
  for (const a of [0, 1] as const) {
    const left = tire.carcass[2 * a], right = tire.carcass[2 * a + 1];
    const slid = (rubbed[2 * a] + rubbed[2 * a + 1]) * (a === 0 ? 1 : REAR_SPREAD) * wm;
    const cold = clamp01((p.windowLo - (left + right) / 2) / GRAIN_COLD);
    const g = tire.graining[a], b = tire.blistering[a];
    // (in single precision, as an online guest gets them)
    tire.graining[a] = Math.fround(clamp01(g + slid * (((1 - g) * cold * dry) / GRAIN_WORK - (g * (1 - cold)) / CLEAN_WORK)));
    tire.blistering[a] = Math.fround(clamp01(b + ((1 - b) * clamp01((Math.max(left, right) - p.windowHi) / BLISTER_HOT) * wm * dt) / BLISTER_TIME));
  }
  const torn = 1 + (GRAINING_WEAR * (tire.graining[0] + tire.graining[1]) + BLISTERING_WEAR * (tire.blistering[0] + tire.blistering[1])) / 2;
  const dryPenalty = 1 + p.dryWearPenalty * (1 - w) * (1 - w);
  tire.wear = clamp01(tire.wear + p.wearRate * wearScale * wm * torn * dryPenalty * (1 - 0.35 * w) * (WEAR_PER_METER * speed * dt * hot + WEAR_PER_JOULE * work));
}
