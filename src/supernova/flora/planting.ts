/**
 * Where every tree and bush around a circuit stands: the canopy height of src/geo says how high something grows on each
 * 10 m square, this puts plants of that height there. None on the lap, its run-off and stands, on water, roads or buildings,
 * and no crown reaches over a barrier. No DOM, no three: it runs in the worker that lays the ground.
 */
import { clamp01, smoothstep } from '../../core/math';
import { COVER, SIZE } from '../../geo';
import { groundOf, rough, STEPS, type GroundData } from '../circuit/ground';
import { floraOf, plantsOf, speciesOf, type Flora, type SpeciesName } from './species';
import type { Biome } from '../../core/types';

/** Plants are sorted into squares of this size (m), so that a view can leave out most of them at once. */
export const CHUNK = 160;
/** Steps of the packed values of a plant: height (m), its bits below. Shared with wgsl/forestCull.wgsl and wgsl/plants.wgsl. */
export const HEIGHT_STEP = .2;
/** Metres between the trunk of a tree and the barrier or the edge of what else it stands beside. */
const TRUNK_FREE = 4, KERBSIDE = 1.6, WALLSIDE = 2.2, SHORE = 1.5;
/** Edge of the squares that hold at most one tree each (survey metres), and of those for what grows on the ground of a wood. */
const PLOT = 5;
/** Undergrowth is planted this far from the lap (m). */
const UNDERGROWTH = 75;
/** Thickets on open ground: edge of the squares that hold at most one bush each, and as far as that beside the ground of the lap (m). */
const HEATH = 3.6, HEATH_REACH = 280;
/** Cells of the map of what is not free (survey metres). */
const CELL = STEPS[0], CELLS = (SIZE - 1) * STEPS[1] / CELL;
const HALF_CELL = CELL * Math.SQRT1_2;

export interface Woods {
  /** What grows here: a species and which build of it. Plants refer to it by index. */
  plants: { name: SpeciesName; seed: number }[];
  /**
   * Four words a plant, chunk by chunk: x and z as floats, then
   * height of the ground in 16 bits (base + step * n), its slope in x and z in 5 bits each, how closed the wood around it is in 3,
   * how much light of street lamps falls on it in 3 (lightWoods),
   * and height of the plant in 8 bits, turn in 7, width in 4, index in `plants` in 5, a random number in 8.
   */
  trees: Uint32Array<ArrayBuffer>;
  base: number; step: number;
  /** Per chunk: first plant, count, then the sphere around its plants: x, y, z, radius. */
  chunks: Float32Array<ArrayBuffer>;
}

/** Three random numbers for a place on a lattice, the same every time. */
function dice(i: number, j: number, salt: number) {
  let h = Math.imul(i + 1, 0x9E3779B1) ^ Math.imul(j + 1, 0x85EBCA77) ^ Math.imul(salt + 1, 0xC2B2AE3D);
  const next = () => { h = Math.imul(h ^ (h >>> 15), 0x2C1B3C6D); h = Math.imul(h ^ (h >>> 12), 0x297A2D39); h ^= h >>> 15; return (h >>> 0) / 4294967296; };
  return next;
}

const COMPASS = [[1, 0], [.7, .7], [0, 1], [-.7, .7], [-1, 0], [-.7, -.7], [0, -1], [.7, -.7]] as const;
/** Marks what roads and water (1) and buildings (2) cover, with the space they need around them. */
function occupied({ near, scale, roads, buildings, water }: GroundData) {
  const taken = new Uint8Array(CELLS * CELLS), x0 = near.x0 * scale, z0 = near.z0 * scale;
  function stroke(line: ArrayLike<number>, reach: number, closed: boolean, mark: number) {
    const n = line.length / 2, r = (reach + HALF_CELL) / CELL;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const j = (i + 1) % n, ax = (line[2 * i] - x0) / CELL - .5, az = (line[2 * i + 1] - z0) / CELL - .5, bx = (line[2 * j] - x0) / CELL - .5, bz = (line[2 * j + 1] - z0) / CELL - .5;
      const dx = bx - ax, dz = bz - az, length = dx * dx + dz * dz || 1;
      const right = Math.min(CELLS - 1, Math.max(ax, bx) + r), low = Math.min(CELLS - 1, Math.max(az, bz) + r);
      for (let q = Math.max(0, Math.ceil(Math.min(az, bz) - r)); q <= low; q++) for (let p = Math.max(0, Math.ceil(Math.min(ax, bx) - r)); p <= right; p++) {
        const t = clamp01(((p - ax) * dx + (q - az) * dz) / length);
        if ((p - ax - t * dx) ** 2 + (q - az - t * dz) ** 2 < r * r) taken[q * CELLS + p] = mark;
      }
    }
  }
  function fill(rings: ArrayLike<number>[], mark: number) {
    let top = Infinity, bottom = -Infinity;
    for (let i = 1; i < rings[0].length; i += 2) { top = Math.min(top, rings[0][i]); bottom = Math.max(bottom, rings[0][i]); }
    for (let q = Math.max(0, Math.ceil((top - z0) / CELL - .5)); q <= Math.min(CELLS - 1, (bottom - z0) / CELL - .5); q++) {
      const z = z0 + (q + .5) * CELL, crossings: number[] = [];
      for (const ring of rings) for (let i = 0; i < ring.length; i += 2) {
        const j = (i + 2) % ring.length, az = ring[i + 1], bz = ring[j + 1];
        if (az > z !== bz > z) crossings.push(ring[i] + (z - az) * (ring[j] - ring[i]) / (bz - az));
      }
      crossings.sort((a, b) => a - b);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        const from = Math.max(0, Math.ceil((crossings[i] - x0) / CELL - .5)), to = Math.min(CELLS - 1, Math.floor((crossings[i + 1] - x0) / CELL - .5));
        if (to >= from) taken.fill(mark, q * CELLS + from, q * CELLS + to + 1);
      }
    }
  }
  for (const { line, width, tunnel } of roads) if (!tunnel) stroke(line, width / 2 + KERBSIDE, false, 1);
  for (const { line, width } of water.rivers) stroke(line, width / 2 + SHORE, false, 1);
  for (const [areas, reach, mark] of [[water.polygons, SHORE, 1], [buildings, WALLSIDE, 2]] as const) for (const { ring, holes } of areas) {
    fill([ring, ...holes], mark);
    for (const edge of [ring, ...holes]) stroke(edge, reach, true, mark);
  }
  return (x: number, z: number) => {
    const p = Math.floor((x * scale - x0) / CELL), q = Math.floor((z * scale - z0) / CELL);
    return p < 0 || q < 0 || p >= CELLS || q >= CELLS ? 1 : taken[q * CELLS + p];
  };
}

/** Takes away what grows where something else has come: it stays in its list, of no height. */
export function clearWoods({ trees }: Woods, taken: (x: number, z: number) => boolean) {
  const at = new Float32Array(trees.buffer);
  for (let k = 0; k < trees.length; k += 4) if (taken(at[k], at[k + 1])) trees[k + 3] = (trees[k + 3] & 0xFFFFFF00) >>> 0;
}

/** Street lamps shine into the trees beside them. `light`: at the near nodes, up to 1. */
export function lightWoods({ trees }: Woods, { near }: GroundData, light: ArrayLike<number>) {
  const at = new Float32Array(trees.buffer), node = (v: number, from: number) => Math.max(0, Math.min(SIZE - 1, Math.round((v - from) / near.step)));
  for (let k = 0; k < trees.length; k += 4) trees[k + 2] = (trees[k + 2] & 0x1FFFFFFF | Math.round(7 * Math.min(1, light[node(at[k + 1], near.z0) * SIZE + node(at[k], near.x0)])) << 29) >>> 0;
}

/** Radius of the crown of a species for each metre of its height. */
export function spreadOf(name: SpeciesName) {
  const { form, height } = speciesOf(name);
  return form.kind === 'palm' ? form.length * .8 / height : form.radius;
}
function pick(from: Flora['wood'], at: number): SpeciesName {
  let sum = 0;
  for (const [name, share] of from) if ((sum += share) > at) return name;
  return from[from.length - 1][0];
}

/** `site`: what the lap and its landmarks keep free. */
interface Site { exclusions: readonly { x: number; z: number; r: number }[]; frame: { isClear(x: number, z: number, margin: number): boolean } }

export function plantWoods(data: GroundData, circuit: string, biome: Biome, { exclusions, frame }: Site): Woods {
  const flora = floraOf(circuit, biome), names = plantsOf(flora), { near, corridor, aside, canopy, cover: [cover], scale } = data, { heightAt } = groundOf(data);
  // Two builds of what is seen most, so that no two neighbours look alike from every side.
  const plants = names.flatMap(name => Array.from({ length: flora.wood.some(([wood, share]) => wood === name && share >= .3) ? 2 : 1 }, (_, seed) => ({ name, seed })));
  const builds = new Map(names.map(name => [name, plants.map((p, i) => p.name === name ? i : -1).filter(i => i >= 0)]));
  const takenBy = occupied(data);
  /** Is there no building within so many metres? Asked around and halfway, as walls stand at least that wide. */
  const airy = (x: number, z: number, reach: number) => reach < 0 || COMPASS.every(([a, b]) => takenBy(x + a * reach, z + b * reach) < 2 && takenBy(x + a * reach / 2, z + b * reach / 2) < 2);
  let low = Infinity, high = -Infinity;
  for (const h of near.heights) { if (h < low) low = h; if (h > high) high = h; }
  for (const h of corridor.heights) { if (h < low) low = h; if (h > high) high = h; }
  low -= 1;
  const step = (high + 1 - low) / 65535;

  /** Metres from the barrier or what stands behind it, 0 between the barriers. */
  function beside(x: number, z: number) {
    const i = Math.round((x - corridor.x0) / corridor.step), j = Math.round((z - corridor.z0) / corridor.step);
    return i < 0 || j < 0 || i >= corridor.width || j >= corridor.depth ? 255 : aside[j * corridor.width + i];
  }
  const xs: number[] = [], zs: number[] = [], packed: number[] = [], packed2: number[] = [];
  /** Plants one where it is allowed. `tall` in metres. */
  function plant(name: SpeciesName, x: number, z: number, tall: number, closed: number, random: () => number) {
    const free = beside(x, z), bush = speciesOf(name).form.kind === 'bush', wide = .8 + .4 * random();
    if (free <= (bush ? TRUNK_FREE - .5 : TRUNK_FREE) || takenBy(x, z)) return false;
    const crown = spreadOf(name) * tall * wide;
    // Beside the lap a crown is as wide as the barrier leaves it, and beside a house or a stand as the wall does. Twigs may touch it.
    const fits = [1, .85, .7, .55].find(share => (free > crown + 12 || free > crown * share * .85 && frame.isClear(x, z, crown * share + .5)) && airy(x, z, crown * share * .8 - WALLSIDE));
    if (!fits) return false;
    const height = Math.min(speciesOf(name).tallest, tall * Math.sqrt(fits)), width = wide * Math.sqrt(fits);
    for (const e of exclusions) if ((x - e.x) ** 2 + (z - e.z) ** 2 < (e.r + crown * fits * .7) ** 2) return false;
    const y = heightAt(x, z);
    let slopes = 16 << 5 | 16;
    if (free < 200) {
      const lean = (dx: number, dz: number) => Math.round(16 + 15 * Math.max(-1, Math.min(1, (heightAt(x + dx, z + dz) - heightAt(x - dx, z - dz)) / 3)));
      slopes = lean(1.5, 0) << 5 | lean(0, 1.5);
    }
    const kinds = builds.get(name)!;
    xs.push(x);
    zs.push(z);
    packed.push((Math.round((y - low) / step) | slopes << 16 | Math.round(7 * clamp01(closed)) << 26) >>> 0);
    packed2.push((Math.min(255, Math.max(1, Math.floor(height / HEIGHT_STEP))) | Math.floor(random() * 128) << 8 | Math.floor(15 * clamp01((width - .5) / .8)) << 15
      | kinds[Math.floor(random() * kinds.length)] << 19 | Math.floor(random() * 256) << 24) >>> 0);
    return true;
  }

  const plots = (SIZE - 1) * near.step / (PLOT / scale), edge = PLOT / scale;
  for (let j = 0; j < plots; j++) for (let i = 0; i < plots; i++) {
    const a = i + 1 >> 1, b = j + 1 >> 1, k = b * SIZE + a, wood = cover[k] === COVER.forest;
    // Woods that the canopy map has nothing for were felled or have just been planted.
    const raw = canopy[k] || (wood ? 2 : 0);
    if (!raw || a < 1 || b < 1 || a > SIZE - 2 || b > SIZE - 2 || cover[k] === COVER.water) continue;
    const random = dice(i, j, 1), x = near.x0 + (i + .5 + .76 * (random() - .5)) * edge, z = near.z0 + (j + .5 + .76 * (random() - .5)) * edge;
    let around = 0, open = 0;
    for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) { const h = canopy[k + q * SIZE + p]; around += Math.min(h, raw); if (h < 2) open++; }
    // The first trees of a wood stand in the light, those behind them do not.
    const closed = wood ? smoothstep(.5, 1, around / (9 * raw)) : .35 * around / (9 * raw);
    // Hedges and scrub, and what grows along the edge of a wood, where light reaches the ground.
    if (raw < (wood ? 3 : 4)) { if (random() < .75) plant(flora.low, x, z, raw * (.9 + .5 * random()), closed * .5, random); continue; }
    if (open && wood && random() < .5) plant(flora.low, x + (random() - .5) * 3, z + (random() - .5) * 3, 1.2 + 2.2 * random(), .3, random);
    // Stands of one species with ragged edges. What is named first grows highest on the hills.
    const size = flora.stands, u = x + .4 * size * rough(x / size * 1.7, z / size * 1.7 + 9), v = z + .4 * size * rough(x / size * 1.7 + 5, z / size * 1.7);
    const stand = random() < .84 ? dice(Math.floor(u / size), Math.floor(v / size), 7)() : random(), up = clamp01((near.heights[k] - low) / Math.max(40, high - low));
    const name = pick(wood ? flora.wood : flora.town, clamp01(stand + (wood ? .35 * (.45 - up) : 0)));
    // A square of 10 m that one crown covers in part measures lower than the tree.
    const tall = raw * (wood ? .84 + .3 * random() : 1.05 + .5 * random()), spacing = 1.5 * spreadOf(name) * tall;
    if (random() > (wood ? Math.min(1, (PLOT / spacing) ** 2 * 1.15) : Math.min(.42, (PLOT / spacing) ** 2))) continue;
    plant(name, x, z, Math.max(speciesOf(name).height * .22, tall), closed, random);
  }
  // Ferns and saplings where the driver looks into the wood.
  if (flora.floor) for (let j = 0; j < corridor.depth; j++) for (let i = 0; i < corridor.width; i++) {
    const free = aside[j * corridor.width + i];
    if (free <= TRUNK_FREE || free > UNDERGROWTH) continue;
    const random = dice(i, j, 3), x = corridor.x0 + (i + random() - .5) * corridor.step, z = corridor.z0 + (j + random() - .5) * corridor.step;
    const k = Math.round((z - near.z0) / near.step) * SIZE + Math.round((x - near.x0) / near.step);
    if (cover[k] !== COVER.forest || canopy[k] < 4 || random() > .42 * smoothstep(UNDERGROWTH, 20, free) * (.35 + 1.3 * smoothstep(-.4, .5, rough(x / 11, z / 11)))) continue;
    plant(flora.floor, x, z, speciesOf(flora.floor).height * (.6 + .8 * random()), .8, random);
  }

  if (flora.heath) {
    const across = (corridor.width * corridor.step + 2 * HEATH_REACH) / HEATH, down = (corridor.depth * corridor.step + 2 * HEATH_REACH) / HEATH;
    for (let j = 0; j < down; j++) for (let i = 0; i < across; i++) {
      const random = dice(i, j, 5), x = corridor.x0 - HEATH_REACH + (i + random()) * HEATH, z = corridor.z0 - HEATH_REACH + (j + random()) * HEATH;
      const a = Math.round((x - near.x0) / near.step), k = Math.round((z - near.z0) / near.step) * SIZE + a;
      if (canopy[k] || cover[k] === COVER.built || cover[k] === COVER.water || cover[k] === COVER.crop) continue;
      // Thick in the hollows and thin around them.
      const thick = smoothstep(-.1, .55, rough(x / 41, z / 41) + .7 * rough(x / 12 + 7, z / 12));
      if (random() < flora.heath * thick) plant(random() < .85 ? flora.low : flora.floor ?? flora.low, x, z, (.7 + 1.5 * random()) * (.6 + .5 * thick), .4 * thick, random);
    }
  }

  // Chunk by chunk, and in each by smaller squares, so that 64 in a row stand together.
  const across = Math.ceil((SIZE - 1) * near.step / CHUNK), fine = 4, keys = xs.map((x, n) => {
    const p = (x - near.x0) / CHUNK, q = (zs[n] - near.z0) / CHUNK, a = Math.floor(p), b = Math.floor(q);
    return (b * across + a) * fine * fine + Math.floor((q - b) * fine) * fine + Math.floor((p - a) * fine);
  });
  const starts = new Uint32Array(across * across * fine * fine + 1);
  for (const key of keys) starts[key + 1]++;
  for (let k = 1; k < starts.length; k++) starts[k] += starts[k - 1];
  const next = starts.slice(), trees = new Uint32Array(4 * xs.length), floats = new Float32Array(trees.buffer), chunks: number[] = [];
  keys.forEach((key, n) => {
    const at = 4 * next[key]++;
    floats[at] = xs[n];
    floats[at + 1] = zs[n];
    trees[at + 2] = packed[n];
    trees[at + 3] = packed2[n];
  });
  for (let c = 0; c < across * across; c++) {
    const first = starts[c * fine * fine], end = starts[(c + 1) * fine * fine];
    if (first === end) continue;
    let ground = Infinity, top = -Infinity;
    for (let n = first; n < end; n++) {
      const y = low + step * (trees[4 * n + 2] & 65535);
      ground = Math.min(ground, y);
      top = Math.max(top, y + HEIGHT_STEP * (trees[4 * n + 3] & 255));
    }
    chunks.push(first, end - first, near.x0 + (c % across + .5) * CHUNK, (ground + top) / 2, near.z0 + (Math.floor(c / across) + .5) * CHUNK, Math.hypot(CHUNK * Math.SQRT1_2 + 8, (top - ground) / 2 + 2));
  }
  return { plants, trees, base: low, step, chunks: Float32Array.from(chunks) };
}
