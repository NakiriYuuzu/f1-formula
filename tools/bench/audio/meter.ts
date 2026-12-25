/**
 * What decides whether a track is fit to ship, as numbers. Pure functions over samples at 48 kHz.
 * Loudness and true peak after Rec. ITU-R BS.1770, short-term loudness after EBU Tech 3341, loudness range after EBU
 * Tech 3342: `run.ts check` holds them against the test signals of these documents. Cover after ANSI S3.5 (SII).
 */
const RATE = 48000;

/** Tables 1 and 2 of BS.1770: [b0, b1, b2, a1, a2] of the head shelf and of the high-pass, for 48 kHz. */
const K_WEIGHTING = [
  [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
  [1, -2, 1, -1.99004745483398, 0.99007225036621],
] as const;

/** The 4x interpolator of BS.1770, Annex 2: phases 0 and 1. Phases 2 and 3 are the same two backwards. */
const TRUE_PEAK = [
  [0.001708984375, 0.010986328125, -0.0196533203125, 0.033203125, -0.0594482421875, 0.1373291015625, 0.97216796875, -0.102294921875, 0.047607421875, -0.026611328125, 0.014892578125, -0.00830078125],
  [-0.0291748046875, 0.029296875, -0.0517578125, 0.089111328125, -0.16650390625, 0.465087890625, 0.77978515625, -0.2003173828125, 0.1015625, -0.0582275390625, 0.0330810546875, -0.0189208984375],
];

export const toDb = (power: number): number => 10 * Math.log10(power);
const mean = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
/** LUFS of a K-weighted mean square summed over the channels */
const lufs = (z: number): number => -0.691 + toDb(z);
const power = (loudness: number): number => 10 ** ((loudness + 0.691) / 10);

/** Hops of 10 ms: the windows slide by one, the gating blocks of 400 ms by ten. */
const HOP = RATE / 100;

/** Running sum over the hops of the mean square of the K-weighted channels: the mean of any window is a difference. */
function energy(channels: readonly Float32Array[]): Float64Array {
  const sums = new Float64Array(Math.floor(channels[0].length / HOP) + 1);
  const [[b0, b1, b2, a1, a2], [c0, c1, c2, d1, d2]] = K_WEIGHTING;
  for (const samples of channels) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
    for (let h = 1, i = 0; h < sums.length; h++) {
      let sum = 0;
      for (const end = i + HOP; i < end; i++) {
        const x = samples[i];
        const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        const z = c0 * y + c1 * y1 + c2 * y2 - d1 * z1 - d2 * z2;
        x2 = x1; x1 = x; y2 = y1; y1 = y; z2 = z1; z1 = z;
        sum += z * z;
      }
      sums[h] += sum / HOP;
    }
  }
  for (let h = 1; h < sums.length; h++) sums[h] += sums[h - 1];
  return sums;
}

/** Loudness of every window of `length` hops, one each `step` hops. */
function windows(sums: Float64Array, length: number, step: number): number[] {
  const out: number[] = [];
  for (let h = length; h < sums.length; h += step) out.push(lufs(Math.max(0, sums[h] - sums[h - length]) / length));
  return out;
}

/** What is louder than -70 LUFS and than `below` LU under the mean of that, and its mean. */
function gated(blocks: readonly number[], below: number): { level: number; kept: number[] } {
  const over = (gate: number): number[] => blocks.filter((l) => l > gate);
  const level = (kept: readonly number[]): number => lufs(kept.reduce((sum, l) => sum + power(l), 0) / kept.length);
  const audible = over(-70);
  if (!audible.length) return { level: -Infinity, kept: [] };
  const kept = over(Math.max(-70, level(audible) - below));
  return { level: level(kept), kept };
}

interface Loudness {
  /** LUFS over all of it, gated */
  integrated: number;
  /** the loudest 3 s and the loudest 0.4 s (LUFS) */
  shortTerm: number;
  momentary: number;
  /** loudness range (LU): from the 10th to the 95th percentile of the short-term loudness */
  range: number;
}

/** Loudness of each window of `seconds`, one for every 10 ms (LUFS); the first ends at `seconds`. */
export const loudnessCurve = (channels: readonly Float32Array[], seconds: number): number[] => windows(energy(channels), Math.round(seconds * 100), 1);

export function loudness(channels: readonly Float32Array[]): Loudness {
  const sums = energy(channels), max = (list: readonly number[]): number => list.reduce((a, b) => Math.max(a, b), -Infinity);
  const spread = gated(windows(sums, 300, 10), 20).kept.sort((a, b) => a - b);
  const percentile = (share: number): number => spread[Math.round(share * (spread.length - 1))] ?? 0;
  return {
    integrated: gated(windows(sums, 40, 10), 10).level,
    shortTerm: max(windows(sums, 300, 1)),
    momentary: max(windows(sums, 40, 1)),
    range: percentile(0.95) - percentile(0.1),
  };
}

/** The highest point of the waveform between the samples (dBTP). */
export function truePeak(channels: readonly Float32Array[]): number {
  let peak = 0;
  const [p0, p1] = TRUE_PEAK;
  for (const samples of channels) {
    for (let i = 0; i < samples.length + 11; i++) {
      let a = 0, b = 0, c = 0, d = 0;
      for (let k = Math.max(0, i - samples.length + 1); k < 12 && k <= i; k++) {
        const x = samples[i - k];
        a += x * p0[k];
        b += x * p1[k];
        c += x * p1[11 - k];
        d += x * p0[11 - k];
      }
      peak = Math.max(peak, Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
    }
  }
  return 20 * Math.log10(peak);
}

// ───────────────────────────── spectra ─────────────────────────────

/** Middles of the third-octave bands from 50 Hz to 16 kHz. */
export const BANDS = Array.from({ length: 26 }, (_, i) => 1000 * 2 ** ((i - 13) / 3));
const SIZE = 4096;
/** seconds between two spectra */
export const FRAME = SIZE / 2 / RATE;

/** In place, radix 2. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j], im[i], im[j]] = [re[j], re[i], im[j], im[i]];
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, angle = (-2 * Math.PI) / size;
    for (let k = 0; k < half; k++) {
      const wr = Math.cos(angle * k), wi = Math.sin(angle * k);
      for (let i = k; i < n; i += size) {
        const j = i + half, xr = re[j] * wr - im[j] * wi, xi = re[j] * wi + im[j] * wr;
        re[j] = re[i] - xr;
        im[j] = im[i] - xi;
        re[i] += xr;
        im[i] += xi;
      }
    }
  }
}

const WINDOW = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
/** the share of FFT bin `k` that lies in each band: [band, share] */
const SHARES = Array.from({ length: SIZE / 2 }, (_, k) => {
  const low = ((k - 0.5) * RATE) / SIZE, high = ((k + 0.5) * RATE) / SIZE;
  return BANDS.flatMap((middle, b) => {
    const inside = Math.min(high, middle * 2 ** (1 / 6)) - Math.max(low, middle * 2 ** (-1 / 6));
    return inside > 0 ? [[b, inside / (high - low)] as const] : [];
  });
});

/** Power in every band, summed over the channels, for each FRAME of the sound. */
export function spectra(channels: readonly Float32Array[]): Float64Array[] {
  const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
  const out: Float64Array[] = [];
  for (let at = 0; at + SIZE <= channels[0].length; at += SIZE / 2) {
    const bands = new Float64Array(BANDS.length);
    for (const samples of channels) {
      for (let i = 0; i < SIZE; i++) re[i] = samples[at + i] * WINDOW[i];
      im.fill(0);
      fft(re, im);
      for (let k = 1; k < SIZE / 2; k++) {
        // so that a sine shows its mean square: 2 sides, and 3/8 of the power gets through the window
        const p = ((re[k] ** 2 + im[k] ** 2) * 2) / (0.375 * SIZE ** 2);
        for (const [b, share] of SHARES[k]) bands[b] += p * share;
      }
    }
    out.push(bands);
  }
  return out;
}

export const average = (frames: readonly Float64Array[]): Float64Array => Float64Array.from(BANDS, (_, b) => mean(frames.map((f) => f[b])));

/** How far apart two spectra are (dB, over the bands within 50 dB of the strongest). */
function distance(a: Float64Array, b: Float64Array): number {
  const floor = Math.max(...a, ...b) * 1e-5;
  const steps = BANDS.flatMap((_, i) => (a[i] > floor || b[i] > floor ? [toDb(Math.max(a[i], floor) / Math.max(b[i], floor)) ** 2] : []));
  return Math.sqrt(mean(steps));
}

/** Slope of the average power density from 100 Hz to 4 kHz (dB per octave), as published for commercial recordings: about -5. */
export function tilt(spectrum: Float64Array): number {
  const points = BANDS.flatMap((hz, b) => (hz > 90 && hz < 4500 ? [[Math.log2(hz), toDb(spectrum[b] / hz)] as const] : []));
  const x = mean(points.map((p) => p[0])), y = mean(points.map((p) => p[1]));
  return points.reduce((sum, [a, b]) => sum + (a - x) * (b - y), 0) / points.reduce((sum, [a]) => sum + (a - x) ** 2, 0);
}

/** What differs between left and right against what they share (dB). */
export function width([left, right]: readonly Float32Array[]): number {
  let mid = 0, side = 0;
  for (let i = 0; i < left.length; i++) {
    mid += (left[i] + right[i]) ** 2;
    side += (left[i] - right[i]) ** 2;
  }
  return toDb(side / mid);
}

// ───────────────────────────── the loop point ─────────────────────────────

export interface Seam {
  /** largest step from one sample to the next within 10 ms */
  step: number;
  /** from the bar before the line to the bar after it: spectrum (dB) and loudness (LU) */
  spectrum: number;
  loudness: number;
}

/** The bar lines at `times`, each looked at over a bar of `bar` seconds to either side. */
export function seams(channels: readonly Float32Array[], times: readonly number[], bar: number): Seam[] {
  const frames = spectra(channels), sums = energy(channels);
  const around = (from: number, to: number): Float64Array => average(frames.slice(Math.ceil(from / FRAME), Math.max(Math.ceil(from / FRAME) + 1, Math.floor(to / FRAME) - 1)));
  const loud = (from: number, to: number): number => lufs((sums[Math.round(to * 100)] - sums[Math.round(from * 100)]) / Math.round((to - from) * 100));
  return times.map((t) => {
    let step = 0;
    for (const samples of channels) for (let i = Math.round((t - 0.01) * RATE); i < (t + 0.01) * RATE; i++) step = Math.max(step, Math.abs(samples[i] - samples[i - 1]));
    return { step, spectrum: distance(around(t - bar, t), around(t, t + bar)), loudness: loud(t, t + bar) - loud(t - bar, t) };
  });
}

// ───────────────────────────── cover ─────────────────────────────

/** Power gain of the K-weighting in the middle of each band. */
const K_POWER = BANDS.map((hz) => K_WEIGHTING.reduce((gain, [b0, b1, b2, a1, a2]) => {
  const w = (2 * Math.PI * hz) / RATE, size = (c0: number, c1: number, c2: number): number => (c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w)) ** 2 + (c1 * Math.sin(w) + c2 * Math.sin(2 * w)) ** 2;
  return (gain * size(b0, b1, b2)) / size(1, a1, a2);
}, 1));

/** What a sound hides in every band: its own power there, and what it spreads upwards, 10 dB less for each band. */
function hiding(bands: Float64Array): Float64Array {
  const out = new Float64Array(bands.length);
  for (let b = 0, spread = 0; b < bands.length; b++) out[b] = spread = bands[b] + spread / 10;
  return out;
}

/**
 * The share of a sound that others cover (0..1). Audible in a band = (level over the others + 15 dB) / 30 dB, from 0 to
 * 1, as in the speech intelligibility index. Each band counts by its loudness (power to the 0.3).
 * `frames` pairs the spectra of the sound with those of what plays at the same time.
 */
export function cover(frames: Iterable<readonly [wanted: Float64Array, others: Float64Array]>): number {
  let heard = 0, all = 0;
  for (const [wanted, others] of frames) {
    const hidden = hiding(others);
    for (let b = 0; b < BANDS.length; b++) {
      if (wanted[b] < 1e-10) continue;
      const weight = (wanted[b] * K_POWER[b]) ** 0.3;
      heard += weight * Math.max(0, Math.min(1, (toDb(wanted[b] / Math.max(hidden[b], 1e-12)) + 15) / 30));
      all += weight;
    }
  }
  return 1 - heard / all;
}
