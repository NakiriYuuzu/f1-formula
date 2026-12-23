/**
 * Racing line: lateral offsets n[i] (+ right) within ±(halfWidth - margin) that minimise ∫|κ|³ ds of the path
 * q = p + n·right. A lap loses its time where the bends are tight, so they weigh more than in a minimum of κ² (0.5-2 %
 * of a lap slower on the real circuits). κ is linearised in the offsets and solved by projected Gauss-Seidel (exact
 * coordinate minimisation, box constraints), relinearised every REFRESH sweeps, on a coarse-to-fine hierarchy so long
 * wavelengths converge quickly. Optional `extraLeft` / `extraRight` (m per sample) widen the box on that side (the AI's kerb-use line).
 */

import { smoothClosed } from './signal';

/** Car-body margin kept from each road edge (m). */
export const RACING_LINE_MARGIN = 1.3;

/** Closest (m) the line comes to the centre of a bend as tight as the road is wide: there the nose reaches much further in than the middle of the car. */
const INSIDE_RADIUS = 4.5;

const LEVELS: readonly { stride: number; iterations: number }[] = [
  { stride: 8, iterations: 1600 },
  { stride: 4, iterations: 700 },
  { stride: 2, iterations: 300 },
  { stride: 1, iterations: 160 },
];
const RELAXATION = 1.6;
const TOLERANCE = 2e-5;
/** Sweeps between two linearisations of the curvature. */
const REFRESH = 40;
/** The weight of a sample, |κ| averaged over ± this many metres, never less than that of a 300 m bend. */
const WEIGHT_REACH = 10;
const WEIGHT_FLOOR = 1 / 300;

export function computeRacingLine(
  px: Float64Array,
  pz: Float64Array,
  rx: Float64Array,
  rz: Float64Array,
  halfWidth: Float64Array,
  margin = RACING_LINE_MARGIN,
  extraLeft?: ArrayLike<number>,
  extraRight?: ArrayLike<number>,
): Float64Array {
  const count = px.length;
  // box per sample: [-(halfWidth - margin + extraLeft), halfWidth - margin + extraRight], short of the centre of a bend
  const inside = (i: number, side: 1 | -1): number => {
    const a = (i + 1) % count;
    const turn = side * ((rx[a] - rx[i]) * (px[a] - px[i]) + (rz[a] - rz[i]) * (pz[a] - pz[i]));
    const d2 = (px[a] - px[i]) ** 2 + (pz[a] - pz[i]) ** 2;
    return turn < 0 ? Math.max(0, -d2 / turn - INSIDE_RADIUS) : Infinity;
  };
  const loAt = (i: number): number => -Math.min(inside(i, -1), Math.max(0, halfWidth[i] - margin) + (extraLeft ? Math.max(0, extraLeft[i]) : 0));
  const hiAt = (i: number): number => Math.min(inside(i, 1), Math.max(0, halfWidth[i] - margin) + (extraRight ? Math.max(0, extraRight[i]) : 0));
  let prevIdx: Int32Array | null = null;
  let prevOff: Float64Array | null = null;

  for (const level of LEVELS) {
    const m = Math.floor(count / level.stride);
    if (m < 8) continue;
    const idx = new Int32Array(m);
    for (let k = 0; k < m; k++) idx[k] = Math.floor((k * count) / m);
    const bx = new Float64Array(m);
    const bz = new Float64Array(m);
    const nx = new Float64Array(m);
    const nz = new Float64Array(m);
    const lo = new Float64Array(m);
    const hi = new Float64Array(m);
    for (let k = 0; k < m; k++) {
      const i = idx[k];
      bx[k] = px[i];
      bz[k] = pz[i];
      nx[k] = rx[i];
      nz[k] = rz[i];
      lo[k] = loAt(i);
      hi[k] = hiAt(i);
    }
    const off: Float64Array = prevIdx && prevOff ? resampleOffsets(prevIdx, prevOff, idx, count) : new Float64Array(m);
    for (let k = 0; k < m; k++) off[k] = clampRange(off[k], lo[k], hi[k]);
    relax(bx, bz, nx, nz, lo, hi, off, level.iterations);
    prevIdx = idx;
    prevOff = off;
  }

  const out = new Float64Array(count);
  if (prevIdx && prevOff) {
    const full = resampleOffsets(prevIdx, prevOff, Int32Array.from({ length: count }, (_, i) => i), count);
    for (let i = 0; i < count; i++) out[i] = clampRange(full[i], loAt(i), hiAt(i));
  }
  return out;
}

function clampRange(v: number, lo: number, hi: number): number {
  return v > hi ? hi : v < lo ? lo : v;
}

function relax(
  bx: Float64Array,
  bz: Float64Array,
  nx: Float64Array,
  nz: Float64Array,
  lo: Float64Array,
  hi: Float64Array,
  off: Float64Array,
  iterations: number,
): void {
  const m = bx.length;
  // curvature k[j] of the path at node j, and its change per metre of offset of the node before, itself and the one after
  const k = new Float64Array(m);
  const before = new Float64Array(m);
  const at = new Float64Array(m);
  const after = new Float64Array(m);
  const step = new Float64Array(m);
  let weight: Float64Array = new Float64Array(m);
  const linearise = (): void => {
    let length = 0;
    for (let j = 0; j < m; j++) {
      const a = j > 0 ? j - 1 : m - 1;
      const c = j + 1 < m ? j + 1 : 0;
      const x = bx[j] + off[j] * nx[j];
      const z = bz[j] + off[j] * nz[j];
      const ax = x - bx[a] - off[a] * nx[a];
      const az = z - bz[a] - off[a] * nz[a];
      const cx = bx[c] + off[c] * nx[c] - x;
      const cz = bz[c] + off[c] * nz[c] - z;
      const h1 = Math.max(0.05, Math.sqrt(ax * ax + az * az));
      const h2 = Math.max(0.05, Math.sqrt(cx * cx + cz * cz));
      const chord = Math.max(0.05, Math.sqrt((ax + cx) ** 2 + (az + cz) ** 2));
      const ux = -(az + cz) / chord;
      const uz = (ax + cx) / chord;
      const f = 2 / (h1 + h2);
      before[j] = (f / h1) * (nx[a] * ux + nz[a] * uz);
      after[j] = (f / h2) * (nx[c] * ux + nz[c] * uz);
      at[j] = -f * (1 / h1 + 1 / h2) * (nx[j] * ux + nz[j] * uz);
      k[j] = f * ((cx / h2 - ax / h1) * ux + (cz / h2 - az / h1) * uz);
      step[j] = (h1 + h2) / 2;
      length += step[j];
    }
    weight = smoothClosed(k.map(Math.abs), Math.max(1, Math.round((WEIGHT_REACH * m) / length)));
    for (let j = 0; j < m; j++) weight[j] = (weight[j] + WEIGHT_FLOOR) * step[j];
  };
  for (let it = 0; it < iterations; it++) {
    if (it % REFRESH === 0) linearise();
    let maxChange = 0;
    for (let j = 0; j < m; j++) {
      const a = j > 0 ? j - 1 : m - 1;
      const c = j + 1 < m ? j + 1 : 0;
      const slope = weight[a] * k[a] * after[a] + weight[j] * k[j] * at[j] + weight[c] * k[c] * before[c];
      const bend = weight[a] * after[a] * after[a] + weight[j] * at[j] * at[j] + weight[c] * before[c] * before[c];
      const change = clampRange(off[j] - (RELAXATION * slope) / bend, lo[j], hi[j]) - off[j];
      if (change === 0) continue;
      off[j] += change;
      k[a] += after[a] * change;
      k[j] += at[j] * change;
      k[c] += before[c] * change;
      if (Math.abs(change) > maxChange) maxChange = Math.abs(change);
    }
    if (maxChange < TOLERANCE) break;
  }
}

/** Linear (wrap-aware) interpolation of offsets known at sample indices `from` onto indices `to`. */
function resampleOffsets(from: Int32Array, values: Float64Array, to: Int32Array, count: number): Float64Array {
  const out = new Float64Array(to.length);
  const m = from.length;
  let j = 0;
  for (let k = 0; k < to.length; k++) {
    const i = to[k];
    while (j + 1 < m && from[j + 1] <= i) j++;
    const a = from[j];
    const nextJ = (j + 1) % m;
    const b = nextJ === 0 ? from[0] + count : from[nextJ];
    const span = b - a;
    const f = span > 0 ? (i - a) / span : 0;
    out[k] = values[j] + (values[nextJ] - values[j]) * f;
  }
  return out;
}
