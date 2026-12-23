/** The built edges of the water: quays and moles, walls beside the lap, and the rims of swimming pools. */
import { COVER } from '../../geo';
import type { Part } from '../contract';
import { Batch, type Point } from './geometry';
import { distances, groundOf, type Ground, type GroundData } from './ground';
import { BODIES } from './water';

/** A place on the shore beside the lap. */
export interface Shore {
  x: number;
  z: number;
  /** away from the water */
  inland: [number, number];
  /** of the water */
  level: number;
  body: number;
  /** metres of land before the next water, up to 12 */
  land: number;
  /** metres behind the barrier of the lap, up to 45 */
  lap: number;
}
export interface Coast { places: Shore[]; closed: boolean }
/** A shore with the height of its wall over the water at every place. NaN: a natural shore. */
export interface Quay extends Coast { tops: Float32Array }

type Survey = Omit<GroundData, 'quays' | 'walled'>;
/** The shores beside the lap as lines, from the same distances that shape the ground and the water. */
export function coasts({ corridor: { x0, z0, step, width, depth }, shores: { corridor: { shore, level, body } } }: Survey, lap: Float32Array): Coast[] {
  // Marching squares. The edge from node k to the right is 2 k, the one down 2 k + 1.
  const links = new Map<number, number[]>(), wet = (k: number) => shore[k] < 0;
  const link = (a: number, b: number) => { for (const [p, q] of [[a, b], [b, a]]) { const known = links.get(p); if (known) known.push(q); else links.set(p, [q]); } };
  for (let j = 0; j < depth - 1; j++) for (let i = 0; i < width - 1; i++) {
    const k = j * width + i, a = wet(k), b = wet(k + 1), c = wet(k + width + 1), d = wet(k + width);
    if (a === b && b === c && c === d) continue;
    const top = 2 * k, right = 2 * (k + 1) + 1, bottom = 2 * (k + width), left = 2 * k + 1, cut = [a !== b && top, b !== c && right, c !== d && bottom, d !== a && left].filter(e => e !== false);
    if (cut.length === 2) link(cut[0], cut[1]);
    else if ((shore[k] + shore[k + 1] + shore[k + width] + shore[k + width + 1] < 0) === a) { link(top, right); link(bottom, left); } else { link(top, left); link(bottom, right); }
  }
  const sample = (values: ArrayLike<number>, x: number, z: number) => {
    const u = Math.max(0, Math.min(width - 1.001, (x - x0) / step)), v = Math.max(0, Math.min(depth - 1.001, (z - z0) / step)), i = Math.floor(u), j = Math.floor(v), k = j * width + i, p = u - i, q = v - j;
    return (values[k] * (1 - p) + values[k + 1] * p) * (1 - q) + (values[k + width] * (1 - p) + values[k + width + 1] * p) * q;
  };
  function place(edge: number): Shore {
    const k = edge >> 1, other = k + (edge & 1 ? width : 1), t = shore[k] / (shore[k] - shore[other]), owner = body[k] && !Number.isNaN(level[k]) ? k : other;
    const x = x0 + (k % width + (edge & 1 ? 0 : t)) * step, z = z0 + (Math.floor(k / width) + (edge & 1 ? t : 0)) * step;
    const gx = sample(shore, x + step, z) - sample(shore, x - step, z), gz = sample(shore, x, z + step) - sample(shore, x, z - step), length = Math.hypot(gx, gz) || 1;
    const inland: [number, number] = [gx / length, gz / length];
    let land = 1;
    while (land < 12 && sample(shore, x + inland[0] * land, z + inland[1] * land) > .6 * land) land++;
    return { x, z, inland, level: level[owner], body: body[owner], land, lap: sample(lap, x, z) };
  }
  const out: Coast[] = [], used = new Set<number>();
  function follow(from: number, next: number) {
    const chain = [from];
    used.add(from);
    for (let last = from, now: number | undefined = next; now !== undefined && !used.has(now);) {
      used.add(now);
      chain.push(now);
      const on: number | undefined = links.get(now)!.find(e => e !== last && !used.has(e));
      last = now;
      now = on;
    }
    return chain;
  }
  for (const start of [...[...links].filter(([, to]) => to.length === 1).map(([edge]) => edge), ...links.keys()]) {
    if (used.has(start)) continue;
    const chain = follow(start, links.get(start)![0]), closed = chain.length > 2 && links.get(chain[chain.length - 1])!.includes(start);
    if (chain.length < 4) continue;
    const places = chain.map(place), count = places.length;
    // The barriers are known by the sample of the lap, which leaves bumps in a wall beside them.
    for (let pass = 0; pass < 6; pass++) {
      const last = places.map(({ x, z }) => ({ x, z }));
      for (let i = 1; i < count - 1; i++) if (places[i].lap < 6) for (const axis of ['x', 'z'] as const) places[i][axis] = (last[i - 1][axis] + 2 * last[i][axis] + last[i + 1][axis]) / 4;
    }
    out.push({ places, closed });
  }
  return out;
}

/** Lowest top of a wall over the sea and over water inland, highest one that is still a quay and not a cliff (m). */
const LOWEST = [1.1, .45], HIGHEST = 7;
/** Width of the paved strip that hides where the ground slants down to the water (m), of its rim of stone, and depth of the wall below the water. */
const STRIP = 4.6, RIM = .55, FOOT = 1.4;

/** Which places are the edge of something built, and how high it stands over the water. */
function quayTops({ places, closed }: Coast, { heightAt, coverAt }: Ground, street: boolean): Float32Array {
  const count = places.length, at = (i: number) => closed ? (i + count) % count : Math.max(0, Math.min(count - 1, i));
  const raw = places.map(({ x, z, inland: [a, b], land, level, lap, body }) => {
    if (body === BODIES.stream) return NaN;
    if (lap < 3) return heightAt(x + a * (lap + .4), z + b * (lap + .4)) - level;
    let high = 0;
    for (let d = 2.5; d <= Math.min(7.5, Math.max(2.5, .8 * land)); d += 2.5) high = Math.max(high, heightAt(x + a * d, z + b * d) - level);
    const cover = coverAt(x + a * 9, z + b * 9), built = cover === COVER.built || cover === COVER.other || land < 9 || street && lap < 44;
    return (built || body === BODIES.pool) && high < HIGHEST ? Math.max(high, LOWEST[body === BODIES.sea ? 0 : 1]) : NaN;
  });
  // Thirty metres of something else are no reason to end a wall, nor to begin one.
  const wall = raw.map((_, i) => {
    let sum = 0;
    for (let d = -8; d <= 8; d++) sum += +!Number.isNaN(raw[at(i + d)]);
    return places[i].body !== BODIES.stream && (sum > 8 || places[i].lap < 3 || places[i].body === BODIES.pool);
  });
  // In open country a short wall looks lost.
  if (!street) for (let i = 0, from = 0; i <= count; i++) if (i === count || !wall[i]) { if (i - from < 30 && i - from < count) wall.fill(false, from, i); from = i + 1; }
  return Float32Array.from(raw, (_, i) => {
    if (!wall[i]) return NaN;
    let sum = 0, weight = 0;
    for (let d = -6; d <= 6; d++) { const h = raw[at(i + d)], w = 7 - Math.abs(d); if (!Number.isNaN(h)) { sum += w * h; weight += w; } }
    return weight ? sum / weight : LOWEST[places[i].body === BODIES.sea ? 0 : 1];
  });
}

/**
 * The quays of a laid ground, and how far every node beside the lap is from them (m, at most 255). `lap`: metres outside the
 * barriers, at most 45.
 */
export function layQuays(data: Survey, lap: Float32Array, street: boolean): Pick<GroundData, 'quays' | 'walled'> {
  const ground = groundOf(data as GroundData), { x0, z0, step, width, depth } = data.corridor, marked = new Uint8Array(width * depth);
  const quays = coasts(data, lap).map(coast => ({ ...coast, tops: quayTops(coast, ground, street) })).filter(({ tops }) => tops.some(top => !Number.isNaN(top)));
  for (const { places, tops } of quays) for (const [n, { x, z, body }] of places.entries()) {
    if (!Number.isNaN(tops[n]) && body !== BODIES.pool) marked[Math.round((z - z0) / step) * width + Math.round((x - x0) / step)] = 1;
  }
  return { quays, walled: Uint8Array.from(distances(marked, width, depth), d => Math.min(255, Math.round(d * step))) };
}

export function buildQuays(ground: Ground): Part[] {
  const stone = new Batch('Quay wall', 0x99948a, .86, 'barrier'), tide = new Batch('Tide mark', 0x3d423a, .5, 'barrier'), rim = new Batch('Quay rim', 0xb7b2a6, .8);
  const paving = new Batch('Quay', 0x8f8b84, .88, 'terrain'), iron = new Batch('Bollards', 0x24282b, .5, undefined, .6), tiles = new Batch('Pool rim', 0xdcdbd3, .6), basin = new Batch('Pool wall', 0x7fc3d6, .4);
  for (const { places, closed, tops } of ground.data.quays) {
    const count = places.length, pool = places[0].body === BODIES.pool;
    // Straight walls need few corners.
    const corners: number[] = [];
    for (let i = 0; i < count; i++) {
      const last = corners[corners.length - 1];
      if (last !== undefined && i < count - 1 && !Number.isNaN(tops[i]) && !Number.isNaN(tops[last]) && !Number.isNaN(tops[i + 1]) && i - last < 6) {
        const a = places[last], b = places[i + 1], length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        let straight = Math.abs(tops[i + 1] - tops[last]) < .25;
        for (let m = last + 1; straight && m <= i; m++) straight = Math.abs((places[m].x - a.x) * (b.z - a.z) - (places[m].z - a.z) * (b.x - a.x)) / length < .06 && Math.abs(tops[m] - (tops[last] + tops[i + 1]) / 2) < .2;
        if (straight) continue;
      }
      corners.push(i);
    }
    if (closed) corners.push(corners[0]);
    let since = 0;
    for (let c = 0; c + 1 < corners.length; c++) {
      const i = corners[c], j = corners[c + 1];
      if (Number.isNaN(tops[i]) || Number.isNaN(tops[j])) continue;
      const ends = [i, j].map(n => {
        const { x, z, inland: [a, b], level, land, lap } = places[n], top = level + tops[n];
        const at = (d: number, y: number): Point => [x + a * d, y, z + b * d];
        const height = (d: number) => ground.heightAt(x + a * d, z + b * d);
        // The paving is level and ends where the ground has come up to it, or slants down to it.
        let wide = lap < STRIP ? Math.max(RIM + .1, lap + .25) : Math.max(RIM + .1, Math.min(STRIP, land - .5)), end = lap < STRIP || land < STRIP ? top : Math.max(level + .1, height(wide) + .03);
        if (lap >= STRIP && land >= STRIP) for (let d = 1.5; d <= Math.min(9, land - .5, lap); d += .5) if (height(d) >= top - .03) { [wide, end] = [d + .3, top]; break; }
        return { at, level, top, wide, end: at(wide, end) };
      });
      // Seen from the water the wall runs to the right.
      const a = places[i], b = places[j], turned = (b.x - a.x) * a.inland[1] - (b.z - a.z) * a.inland[0] < 0, [p, q] = turned ? ends : [ends[1], ends[0]];
      const strip = (batch: Batch, d0: number, y0: (e: typeof p) => number, d1: number, y1: (e: typeof p) => number) => batch.quad(p.at(d0, y0(p)), q.at(d0, y0(q)), q.at(d1, y1(q)), p.at(d1, y1(p)));
      if (pool) {
        strip(basin, 0, e => e.level - FOOT, 0, e => e.top + .06);
        strip(tiles, 0, e => e.top + .06, RIM, e => e.top + .06);
        tiles.quad(p.at(RIM, p.top + .06), q.at(RIM, q.top + .06), q.end, p.end);
        continue;
      }
      strip(tide, 0, e => e.level - FOOT, 0, e => Math.min(e.top - .2, e.level + .32));
      strip(stone, 0, e => Math.min(e.top - .2, e.level + .32), 0, e => e.top - .2);
      strip(rim, -.07, e => e.top - .24, -.07, e => e.top + .02);
      strip(rim, -.07, e => e.top + .02, RIM, e => e.top + .02);
      paving.quad(p.at(RIM, p.top + .01), q.at(RIM, q.top + .01), q.end, p.end);
      // Between two corners the ground may sag away from the edge.
      paving.quad(p.end, q.end, [q.end[0], q.end[1] - 1, q.end[2]], [p.end[0], p.end[1] - 1, p.end[2]]);
      since += Math.hypot(b.x - a.x, b.z - a.z);
      if (since > 11 && a.body === BODIES.sea && a.lap > 5) {
        since = 0;
        const [x, , z] = ends[0].at(.32, 0);
        iron.taper(x, z, ends[0].top, ends[0].top + .42, .13, .11, 6);
        iron.taper(x, z, ends[0].top + .42, ends[0].top + .52, .2, .17, 6);
      }
    }
  }
  return [stone, tide, rim, paving, iron, tiles, basin].flatMap(batch => { batch.flush('Quays'); return batch.parts; });
}
