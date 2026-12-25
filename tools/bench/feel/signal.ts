/** Numbers out of recordings. */
export const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
export const maxAbs = (xs: readonly number[]): number => xs.reduce((a, b) => Math.max(a, Math.abs(b)), 0);
/** The value a share `q` of |xs| stays below. */
export function quantile(xs: readonly number[], q: number): number {
  const sorted = xs.map(Math.abs).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0;
}
export const rate = (xs: readonly number[], dt: number): number[] => xs.slice(1).map((x, i) => (x - xs[i]) / dt);

/** Gaussian of `sigma` seconds to both sides in time, so that nothing is late; beyond the ends the signal goes on as it was there. */
export function smooth(xs: readonly number[], dt: number, sigma: number): number[] {
  const n = Math.ceil((3 * sigma) / dt), w = Array.from({ length: 2 * n + 1 }, (_, i) => Math.exp(-0.5 * (((i - n) * dt) / sigma) ** 2)), sum = w.reduce((a, b) => a + b, 0);
  return xs.map((_, i) => w.reduce((a, k, j) => a + k * xs[Math.max(0, Math.min(xs.length - 1, i + j - n))], 0) / sum);
}
export const rms = (xs: readonly number[]): number => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };
/** What of a signal goes to and fro faster than about once a second (rms): no bend asks for that. (With a `sigma` of .02 s: ten times a second.) */
export function restless(xs: readonly number[], dt: number, sigma = 0.2): number {
  const slow = smooth(xs, dt, sigma);
  return Math.sqrt(mean(xs.map((x, i) => (x - slow[i]) ** 2)));
}

/** Turns of a signal that go back by more than `gap` (steering reversals as SAE J2944 counts them). */
export function reversals(xs: readonly number[], gap: number): number {
  let count = 0, way = 0, extreme = xs[0] ?? 0;
  for (const x of xs) {
    if (way === 0) {
      if (Math.abs(x - extreme) > gap) { way = Math.sign(x - extreme); extreme = x; }
    } else if ((x - extreme) * way > 0) extreme = x;
    else if ((extreme - x) * way > gap) { count++; way = -way; extreme = x; }
  }
  return count;
}

/** Amplitude and phase (rad, behind = negative) of `xs` at `hz`; pass whole periods. */
export function tone(xs: readonly number[], dt: number, hz: number): { size: number; phase: number } {
  let c = 0, s = 0;
  xs.forEach((x, i) => { const a = 2 * Math.PI * hz * i * dt; c += x * Math.cos(a); s += x * Math.sin(a); });
  return { size: (2 * Math.hypot(c, s)) / xs.length, phase: Math.atan2(c, s) };
}

/** Natural frequency (Hz) and damping ratio of a decaying signal, from the second-order difference equation that fits it best. */
export function decay(xs: readonly number[], dt: number): { hz: number; damping: number } {
  let a = 0, b = 0, c = 0, p = 0, q = 0;
  for (let i = 2; i < xs.length; i++) {
    const [y, u, v] = [xs[i], xs[i - 1], xs[i - 2]];
    a += u * u; b += u * v; c += v * v; p += y * u; q += y * v;
  }
  const det = a * c - b * b || 1e-30;
  const k1 = (p * c - q * b) / det, k2 = (q * a - p * b) / det;
  const inside = k1 * k1 + 4 * k2;
  if (inside < 0) {
    const size = Math.sqrt(-k2), re = Math.log(size) / dt, im = Math.acos(Math.max(-1, Math.min(1, k1 / (2 * size)))) / dt;
    const w = Math.hypot(re, im);
    return { hz: w / (2 * Math.PI), damping: -re / w };
  }
  const roots = [(k1 + Math.sqrt(inside)) / 2, (k1 - Math.sqrt(inside)) / 2].map((z) => Math.log(Math.max(1e-6, z)) / dt);
  const w = Math.sqrt(Math.max(1e-9, roots[0] * roots[1]));
  return { hz: w / (2 * Math.PI), damping: -(roots[0] + roots[1]) / (2 * w) };
}

/** Seeded random numbers: every run of the bench drives the same laps. */
export function dice(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, normal: (sd = 1): number => sd * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()) };
}
export const seedOf = (text: string): number => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
