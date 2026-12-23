/**
 * The bumps of the road: a height (m) over its smooth surface at every place of the lap, the same in every session, replay and
 * online guest, because it depends on the circuit and the place alone (additions and products of whole-number noise: no clock, no
 * session's random numbers, nothing a browser could round in its own way).
 *
 * Their spectrum is that of ISO 8608: a power density G(n0)·(n / n0)^-2 with n0 = 0.1 waves per metre, straight on the usual
 * log-log paper. Waves longer than LONG are in the lap's own heights, waves under some 2 m are lost in the tyre and in the step of
 * the simulation. The two wheel tracks share the long waves; those under ACROSS differ from one lane to the next, as measured roads do.
 */
import type { BuiltTrack } from '../core/types';

/**
 * G(n0) in 1e-6 m3. ISO 8608 calls a road up to 32 class A; its middle, 16, is a good motorway. A race track is laid flatter:
 * a quarter of that is an estimate (no survey of one was found), and with the motorway's the bumps of a bend swung the nose
 * twice as often as the driver did. How the circuits stand to each other follows what drivers and circuits say:
 * Austin stands on a flood plain ("unacceptable" bumps, ground and repaved since 2019); Interlagos after new asphalt "still very bad ...
 * you would bottom out quite heavily" (RaceFans, 2024); Las Vegas "borderline" (Alonso, 2023) and Singapore are public streets, as
 * is Monaco ("the bumpiest roller coaster ride", Hamilton, 2022). Monza ran on its old asphalt until 2024 (the new one is "smoother
 * than its predecessor", Pirelli). Silverstone was laid anew in 2019 with a laser survey to take the
 * bumps out. The other new ones (built or relaid within some five years of 2023) are an estimate.
 */
const NORMAL = 4;
const ROUGH: Readonly<Record<string, number>> = {
  cota: 16, interlagos: 16, 'las-vegas': 16, singapore: 16, monaco: 12, baku: 8, monza: 8,
  silverstone: 2, zandvoort: 2, jeddah: 2, lusail: 2, miami: 2, 'yas-marina': 2, 'paul-ricard': 2,
};
export const roughnessOf = (id: string): number => ROUGH[id] ?? NORMAL;

/** Distance (m) between two heights, the longest wave, and the longest one that differs from lane to lane. */
const STEP = 0.5;
const LONG = 50;
const ACROSS = 8;
/** Width (m) of a lane with bumps of its own, and how far along the lap (heights) the next one reads the same noise. */
const LANE = 1.6;
const APART = 1237;

interface Bumps {
  count: number;
  perMetre: number;
  shared: Float32Array;
  own: Float32Array;
}
const cache = new WeakMap<BuiltTrack, Bumps>();

function lay(track: BuiltTrack): Bumps {
  const count = Math.max(1, Math.round(track.length / STEP)), step = track.length / count;
  let seed = 2166136261;
  for (const letter of track.def.id) seed = Math.imul(seed ^ letter.charCodeAt(0), 16777619);
  // (steps of a random walk, whose power density falls with the square of the wave number)
  const size = Math.PI * 0.1 * Math.sqrt(2 * roughnessOf(track.def.id) * 1e-6 * step * 12);
  const noise = (): Float32Array => Float32Array.from({ length: count }, () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5) * size;
  });
  /** a walk that forgets, so that no wave is much longer than `wave`; twice around the lap: its end meets its start */
  const walk = (keep: number, by: (i: number) => number): Float32Array => {
    const out = new Float32Array(count);
    for (let i = 0, height = 0; i < 2 * count; i++) out[i % count] = height = height * keep + by(i % count);
    return out;
  };
  /** (1 2 1) / 4: nothing is left of a wave of two heights */
  const soft = (from: Float32Array): Float32Array => from.map((height, i) => (from[(i + count - 1) % count] + 2 * height + from[(i + 1) % count]) / 4);
  const keepLong = 1 - (2 * Math.PI * STEP) / LONG, keepShort = 1 - (2 * Math.PI * STEP) / ACROSS;
  const together = noise(), alone = noise();
  const long = walk(keepLong, (i) => together[i]);
  const share = (1 - keepShort) * Math.sqrt(1 - (ACROSS / LONG) ** 2);
  return { count, perMetre: 1 / step, shared: soft(walk(keepShort, (i) => long[i] * share)), own: soft(walk(keepShort, (i) => alone[i])) };
}

/** Height (m) of the road's bumps at a place on the lap. */
export function bumpAt(track: BuiltTrack, s: number, lateral: number): number {
  let bumps = cache.get(track);
  if (!bumps) cache.set(track, bumps = lay(track));
  const { count, perMetre, shared, own } = bumps;
  // (driven the other way round it is the same road)
  const place = (((track.reverse ? track.length - s : s) * perMetre) % count + count) % count;
  const i = Math.floor(place), u = place - i, j = i + 1 < count ? i + 1 : 0;
  const lane = (track.reverse ? -lateral : lateral) / LANE + 64, k = Math.floor(lane), v = lane - k;
  const at = (n: number): number => {
    const a = (i + n * APART) % count, b = a + 1 < count ? a + 1 : 0;
    return own[a] + (own[b] - own[a]) * u;
  };
  // (halfway between two lanes that know nothing of each other the mean of both would be smoother than either)
  return shared[i] + (shared[j] - shared[i]) * u + (at(k) * (1 - v) + at(k + 1) * v) / Math.sqrt((1 - v) * (1 - v) + v * v);
}
