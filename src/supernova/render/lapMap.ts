import type { BuiltTrack } from '../../core/types';
import { Rng } from '../../render/core/canvas';
import { tyreWork } from '../circuit/trackside';

/** Texels from edge to edge of the road, and along the lap. */
const ACROSS = 128, ALONG = 4096;
/** Metres from its edge up to which the map knows how deep inside or outside a mended place lies. As in wgsl/road.wgsl. */
const EDGE = 1.5;

/** The season the game plays, and the year the lap last got new asphalt on most of its length. From memory, not surveyed. */
const SEASON = 2023;
const LAID: Record<string, number> = {
  silverstone: 2019, hungaroring: 2016, monza: 2011, zandvoort: 2020, suzuka: 2011, 'mexico-city': 2015, spa: 2016, 'las-vegas': 2023,
  'yas-marina': 2012, bahrain: 2004, singapore: 2014, monaco: 2017, interlagos: 2014, barcelona: 2018, spielberg: 2016, cota: 2012,
  montreal: 2018, miami: 2023, jeddah: 2021, lusail: 2023, baku: 2016, imola: 2011, melbourne: 2022, shanghai: 2015, sepang: 2016,
};
/** Dust that lies beside the line, as linear colour. */
const DUST = { temperate: [.17, .145, .115], autumn: [.17, .145, .115], tropical: [.19, .155, .12], coastal: [.23, .2, .16], desert: [.3, .25, .19], city: [.19, .17, .15] } as const;

/** What the asphalt of a circuit is like as a whole. */
export function asphaltOf(t?: BuiltTrack) {
  const age = t ? SEASON - (LAID[t.def.id] ?? 2015) : 8;
  // Published albedo: .05 fresh, up to .15 aged (arXiv 2409.12242). Bitumen wears off the stones in about ten years.
  return { tar: .05 + .06 * (1 - Math.exp(-age / 7)), age: Math.min(1, age / 12), dust: DUST[t?.def.biome ?? 'temperate'] };
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const step = (a: number, b: number, x: number) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };
/** Mean over `reach` samples to both sides. */
function smoothed(values: ArrayLike<number>, reach: number) {
  const n = values.length, out = new Float64Array(n);
  let sum = 0;
  for (let k = -reach; k <= reach; k++) sum += values[(k + n) % n];
  for (let i = 0; i < n; i++) {
    out[i] = sum / (2 * reach + 1);
    sum += values[(i + reach + 1) % n] - values[(i - reach + n) % n];
  }
  return out;
}

/** Squares cut out of the road and filled again, and stretches of a night's work laid new over the whole width: middle and half size. */
function mended(t: BuiltTrack) {
  const { age } = asphaltOf(t), rng = new Rng(t.count * 31 + Math.round(t.length));
  const places: { s: number; l: number; long: number; wide: number }[] = [];
  for (let i = Math.round(t.length / 1000 * (.5 + 3.5 * age) * (t.def.street ? 2 : 1)); i > 0; i--) {
    const s = rng.range(0, t.length), k = Math.floor(s / t.spacing) % t.count, half = t.halfWidth[k], wide = rng.range(.4, 1.1);
    // Most of them where the wheels run.
    const l = rng.next() < .55 ? t.racingLine[k] + rng.pick([-.8, .8]) + rng.range(-.3, .3) : rng.range(-half, half);
    places.push({ s, l: Math.min(half - wide - .3, Math.max(wide + .3 - half, l)), long: rng.range(.7, 6.5), wide });
  }
  for (let i = Math.round(4 * age); i > 0; i--) places.push({ s: rng.range(0, t.length), l: 0, long: rng.range(30, 110), wide: 99 });
  return places;
}

/**
 * The road unrolled: from its left to its right edge, and once around. Every texel knows from the circuit data
 *   red    rubber that the tyres have laid down: around the racing line, most of it where they brake, turn and pull away
 *   green  dust and crumbs of rubber: beside the line, most of them on the outside of bends
 *   blue   how low the place lies for water: in dips of the lap, at the inside of bends, along the edges, in the ruts
 *   alpha  .5 at the edge of a mended place, more inside, 1 from EDGE metres inside it
 */
export function lapMap(t: BuiltTrack) {
  const work = tyreWork(t), { count, length, spacing } = t;
  const force = smoothed(t.curvature.map((k, i) => Math.min(1, Math.abs(k) * t.speedProfile[i] ** 2 / 34)), 5);
  const bend = smoothed(t.curvature, 5), before = smoothed(t.curvature, 22), level = smoothed(t.py, 3), around = smoothed(t.py, 16);
  const data = new Uint8Array(4 * ACROSS * ALONG);
  for (let row = 0; row < ALONG; row++) {
    const at = (row + .5) / ALONG * length / spacing, i = Math.floor(at) % count, j = (i + 1) % count, k = at - Math.floor(at);
    const mix = (values: ArrayLike<number>) => values[i] + (values[j] - values[i]) * k;
    const half = mix(t.halfWidth), line = mix(t.racingLine), used = .45 + .33 * mix(work) + .25 * mix(force);
    const turn = mix(bend), after = mix(before);
    const grade = Math.abs(level[j] - level[i]) / spacing;
    const dip = clamp((mix(around) - mix(level)) / .16) * (1 - step(.015, .05, grade)) + .16 * (1 - step(.002, .012, grade));
    for (let u = 0; u < ACROSS; u++) {
      const l = ((u + .5) / ACROSS * 2 - 1) * half, off = Math.abs(l - line), rut = Math.exp(-(((off - .82) / .32) ** 2));
      const o = 4 * (row * ACROSS + u);
      data[o] = 255 * clamp(used * (.62 * rut + .5 * Math.exp(-((off / 1.15) ** 2)) + .22 * Math.exp(-((off / 2.6) ** 2))));
      data[o + 1] = 255 * step(1.9, 4.4, off) * (.4 + .6 * clamp(90 * after * Math.sign(line - l)));
      data[o + 2] = 255 * clamp(.24 + .5 * dip + .16 * Math.sign(turn) * Math.min(1, 160 * Math.abs(turn)) * l / half + .26 * step(half - 1.5, half - .1, Math.abs(l)) + .1 * rut);
    }
  }
  for (const { s, l, long, wide } of mended(t)) {
    const metres = length / ALONG;
    for (let row = Math.floor((s - long - EDGE) / metres); row <= Math.ceil((s + long + EDGE) / metres); row++) {
      const half = t.halfWidth[Math.floor(((row + .5) * metres + length) % length / spacing) % count], along = long - Math.abs((row + .5) * metres - s);
      for (let u = 0; u < ACROSS; u++) {
        const inside = Math.min(along, wide - Math.abs(((u + .5) / ACROSS * 2 - 1) * half - l));
        const o = 4 * ((row + ALONG) % ALONG * ACROSS + u) + 3;
        data[o] = Math.max(data[o], 255 * clamp(.5 + inside / (2 * EDGE)));
      }
    }
  }
  return { width: ACROSS, height: ALONG, data };
}
