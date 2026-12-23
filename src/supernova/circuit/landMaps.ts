/**
 * What the GPU draws the ground from (render/layers/terrain.ts): heights for eight levels of detail, slopes, kinds of land and
 * its colour. Made once per circuit, away from the main thread where there is a worker. No DOM, no three.
 */
import { smoothstep } from '../../core/math';
import type { Biome } from '../../core/types';
import { COVER, SIZE } from '../../geo';
import { CANOPY_FROM, CANOPY_RAISED, rough, SHOULDER, STEPS, TUBE_SINK, type Field, type GroundData } from './ground';
import { layShores, SHORE_REACH } from './water';

/** Tiles of public/supernova/ground.webp from top to bottom, as tools/supernova/ground-textures.py stacks them. */
export const TILES = { turf: 0, meadow: 1, floor: 2, soil: 3, dirt: 4, sand: 5, rock: 6, paved: 7, gravel: 8, canopy: 9 } as const;
type Colour = [number, number, number];
/** Channels of LandMaps.cover: four in the first picture of a ring, four in the second. */
export const LAND = { forest: 0, grass: 1, crop: 2, built: 3, bare: 4, water: 5, rock: 6, snow: 7 } as const;
type Land = keyof typeof LAND;

export interface Climate {
  /** Mean colour of each kind of land, linear. */
  land: Record<Land, Colour>;
  /** The mown grass beside the track, or what is there instead. */
  verge: Colour;
  /** Tiles for the verge, for open grass and for bare ground. */
  tiles: [verge: number, grass: number, bare: number];
  /** Rock shows from this slope on, where nothing grows. */
  crag: number;
  /** How much grass grows on open ground between the buildings of the country: at most, and where the photograph shows none. */
  green: [number, number];
}
const { turf, meadow, dirt, sand } = TILES;
const common = { built: [.105, .102, .096], water: [.012, .03, .034], rock: [.2, .185, .16], snow: [.78, .81, .85] } satisfies Partial<Climate['land']>;
export const CLIMATES: Record<Biome, Climate> = {
  temperate: { land: { ...common, forest: [.03, .047, .017], grass: [.076, .108, .034], crop: [.13, .125, .05], bare: [.18, .145, .1] },
    verge: [.062, .09, .03], tiles: [turf, turf, dirt], crag: .8, green: [.85, .45] },
  autumn: { land: { ...common, forest: [.075, .058, .02], grass: [.1, .112, .038], crop: [.17, .14, .065], bare: [.18, .14, .095] },
    verge: [.082, .104, .032], tiles: [turf, meadow, dirt], crag: .8, green: [.85, .45] },
  tropical: { land: { ...common, forest: [.024, .046, .013], grass: [.07, .115, .03], crop: [.085, .115, .035], bare: [.23, .145, .085] },
    verge: [.058, .097, .027], tiles: [turf, turf, dirt], crag: .9, green: [.85, .45] },
  coastal: { land: { ...common, forest: [.043, .055, .025], grass: [.13, .128, .062], crop: [.17, .15, .075], bare: [.42, .355, .25], rock: [.3, .275, .225] },
    verge: [.085, .108, .036], tiles: [turf, meadow, sand], crag: .7, green: [.6, 0] },
  desert: { land: { ...common, forest: [.075, .08, .038], grass: [.2, .17, .095], crop: [.12, .13, .055], bare: [.4, .305, .2], built: [.27, .24, .2], rock: [.27, .205, .145] },
    verge: [.36, .28, .185], tiles: [sand, dirt, sand], crag: .45, green: [0, 0] },
  city: { land: { ...common, forest: [.04, .055, .022], grass: [.105, .115, .045], crop: [.14, .13, .06], bare: [.32, .255, .18], rock: [.255, .215, .17] },
    verge: [.068, .1, .03], tiles: [turf, meadow, dirt], crag: .55, green: [.5, 0] },
};
/** Singapore is a city, but one in a garden: between its houses lies turf. */
export const climateOf = ({ id, biome }: { id: string; biome: Biome }): Climate =>
  id === 'singapore' ? { ...CLIMATES.tropical, green: [.7, .25] } : CLIMATES[biome];

/** Levels of detail: the node spacing doubles from each to the next, from STEPS[0]. The first two exist only beside the lap. */
export const LEVELS = 8;
/** Cells along the edge of the piece of ground one instance draws. */
export const PATCH = 16;
/** Edge of the ring textures: SIZE nodes, and enough to halve them twice. */
export const RING = 772;
/** Texels along the map of local roads over the near ring, 5 m each. */
export const ROADS = 1536;
/** The largest value of LandMaps.tint. */
export const TINT = 2.5;
/** The road maps hold distances from the edge of the road up to this (m). */
export const ROAD_REACH = 8;

export interface Picture { width: number; height: number; mips: Uint8Array<ArrayBuffer>[] }
export interface Heights {
  width: number;
  height: number;
  data: Uint16Array<ArrayBuffer>;
  /** Lowest and highest point of every patch, in metres. */
  extents: Float32Array;
}
export interface LandMaps {
  /** Per level. Metres are base + step * value, of the near land for the levels up to 40 m and of the horizon beyond. */
  heights: Heights[];
  base: [number, number];
  step: [number, number];
  /** Beside the lap: slope in red and green, distance from the barrier, distance from local roads. */
  beside: Picture;
  /** Of the near and the far ring: slope, distance from the shore over SHORE_REACH, how open the place is to the sky. */
  relief: Picture[];
  /** Mean colour of each kind of land in the order of LAND, linear. */
  colours: Colour[];
  /** Near, near, far, far: the channels of LAND. */
  cover: Picture[];
  /** How the colour of a place differs from the mean of its kind of land, over TINT, near and far. Alpha: light of street lamps, see ../city/streets.ts. */
  tint: Picture[];
  roads: Picture;
  /** Direction of most streets, east and south: yards lie as they do. */
  streets: [number, number];
}

/** A slope component: fine near level ground, where the light shows it. The shader squares it. */
const lean = (v: number) => Math.round(127.5 + 127.5 * Math.sign(v) * Math.sqrt(Math.min(1, Math.abs(v))));

/** Repeats the last row and column, so that every mip level of the picture still covers all nodes. */
export function padded<T extends Uint8Array<ArrayBuffer> | Uint16Array<ArrayBuffer>>(values: T, width: number, depth: number, w: number, h: number, channels = 1): T {
  const out = new (values.constructor as { new (n: number): T })(w * h * channels);
  for (let j = 0; j < h; j++) {
    const row = Math.min(j, depth - 1) * width * channels;
    for (let i = 0; i < w; i++) for (let c = 0; c < channels; c++) out[(j * w + i) * channels + c] = values[row + Math.min(i, width - 1) * channels + c];
  }
  return out;
}
export function picture(data: Uint8Array<ArrayBuffer>, width: number, height: number, levels: number, channels = 4): Picture {
  const mips = [data];
  for (let w = width, h = height; mips.length < levels; w >>= 1, h >>= 1) {
    const from = mips[mips.length - 1], a = w >> 1, b = h >> 1, to = new Uint8Array(a * b * channels);
    for (let j = 0; j < b; j++) for (let i = 0; i < a; i++) for (let c = 0; c < channels; c++) {
      const k = (2 * j * w + 2 * i) * channels + c;
      to[(j * a + i) * channels + c] = (from[k] + from[k + channels] + from[k + w * channels] + from[k + (w + 1) * channels] + 2) >> 2;
    }
    mips.push(to);
  }
  return { width, height, mips };
}
export const mipsOf = (size: number) => Math.floor(Math.log2(size)) + 1;

/** Mean over a square of 2 r + 1 nodes. */
function blurred(values: Float32Array, width: number, depth: number, r: number) {
  const pass = (from: Float32Array, stride: number, count: number, across: number, lines: number) => {
    const to = new Float32Array(from.length);
    for (let l = 0; l < lines; l++) {
      const at = (i: number) => from[l * across + Math.max(0, Math.min(count - 1, i)) * stride];
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += at(i);
      for (let i = 0; i < count; i++) { to[l * across + i * stride] = sum / (2 * r + 1); sum += at(i + r + 1) - at(i - r); }
    }
    return to;
  };
  return pass(pass(values, 1, width, width, depth), width, depth, 1, width);
}

/**
 * The photograph shows the light of the hour it was taken in: slopes towards the sun are brighter. Fits that to the woods and
 * meadows, whose own colour hardly depends on where a slope looks, and returns what to divide by at a normal.
 */
export function bakedLight(brightness: ArrayLike<number>, normal: (k: number) => readonly [number, number], use: (k: number) => boolean) {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], r = [0, 0, 0];
  for (let k = 0; k < brightness.length; k += 3) if (use(k)) {
    const row = [1, ...normal(k)];
    for (let i = 0; i < 3; i++) {
      r[i] += row[i] * brightness[k];
      for (let j = 0; j < 3; j++) m[i][j] += row[i] * row[j];
    }
  }
  const det = (a: number[][]) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const d = det(m), [a, b, c] = Math.abs(d) < 1e-6 * m[0][0] ** 3 ? [1, 0, 0] : [0, 1, 2].map(i => det(m.map((row, j) => row.map((v, q) => q === i ? r[j] : v))) / d);
  return (nx: number, nz: number) => Math.max(.45, Math.min(1.7, 1 + (b * nx + c * nz) / a));
}

/** Distance from the edge of the nearest local road for every texel, negative on it. Bridges and tunnels are not on the ground. */
function roadMap(roads: GroundData['roads'], x0: number, z0: number, step: number, width: number, height: number, centre: number) {
  const reach = new Float32Array(width * height).fill(ROAD_REACH);
  for (const { line, width: wide, bridge, tunnel } of roads) {
    if (bridge || tunnel) continue;
    const half = Math.max(wide, 3) / 2, far = half + ROAD_REACH;
    for (let i = 0; i + 3 < line.length; i += 2) {
      const ax = (line[i] - x0) / step - centre, az = (line[i + 1] - z0) / step - centre, bx = (line[i + 2] - x0) / step - centre, bz = (line[i + 3] - z0) / step - centre;
      const dx = bx - ax, dz = bz - az, length = dx * dx + dz * dz || 1, r = far / step;
      const right = Math.min(width - 1, Math.max(ax, bx) + r), low = Math.min(height - 1, Math.max(az, bz) + r);
      for (let q = Math.max(0, Math.ceil(Math.min(az, bz) - r)); q <= low; q++) for (let p = Math.max(0, Math.ceil(Math.min(ax, bx) - r)); p <= right; p++) {
        const t = Math.max(0, Math.min(1, ((p - ax) * dx + (q - az) * dz) / length)), k = q * width + p;
        const d = Math.hypot(p - ax - t * dx, q - az - t * dz) * step - half;
        if (d < reach[k]) reach[k] = d;
      }
    }
  }
  return Uint8Array.from(reach, d => Math.round(127.5 + 127.5 * Math.max(-1, Math.min(1, d / ROAD_REACH))));
}

/** The way that the most metres of streets run, or lie across. */
function streetsOf(roads: GroundData['roads']): [number, number] {
  let x = 0, z = 0;
  for (const { line } of roads) for (let i = 0; i + 3 < line.length; i += 2) {
    const dx = line[i + 2] - line[i], dz = line[i + 3] - line[i + 1], turn = 4 * Math.atan2(dz, dx), length = Math.hypot(dx, dz);
    x += length * Math.cos(turn);
    z += length * Math.sin(turn);
  }
  const turn = Math.atan2(z, x) / 4;
  return [Math.cos(turn), Math.sin(turn)];
}

/** `photo`: public/geo/<id>/ground.webp, 768 x 768 RGBA. */
export function mapLand(ground: GroundData, climate: Climate, photo?: ArrayLike<number>): LandMaps {
  const { corridor, sunk, aside, near, far, scale, shores } = ground, count = SIZE * SIZE;
  const { width, depth } = corridor;
  // Where the ground beside the lap lies in the near ring.
  const i0 = Math.round((corridor.x0 - near.x0) / near.step), j0 = Math.round((corridor.z0 - near.z0) / near.step);

  const [open, closed] = CANOPY_FROM, trees = ground.canopy, forest = COVER.forest;
  const crowns = blurred(Float32Array.from(trees, (high, k) => ground.cover[0][k] === forest ? high * CANOPY_RAISED : 0), SIZE, SIZE, 1), crown = (k: number) => crowns[k];
  const nearDrawn = Float32Array.from(near.heights), fineDrawn = Float32Array.from(corridor.heights);
  // Under water lies a bed. The water itself is a sheet over it: waterMaps.ts.
  layShores(nearDrawn, near, shores.near);
  layShores(fineDrawn, corridor, shores.corridor, k => !aside[k], ground.walled);
  for (let k = 0; k < count; k++) {
    const i = k % SIZE, j = Math.floor(k / SIZE), high = crown(k) * smoothstep(2, 14, shores.near.shore[k]);
    if (high > 1) nearDrawn[k] += high * (.86 + .14 * rough(i * .83, j * .83)) * smoothstep(0, 32, Math.min(i, j, SIZE - 1 - i, SIZE - 1 - j));
  }
  // The rim of the near ring lies on the straight edges of the far one.
  for (let n = 0; n < SIZE; n++) if (n % 8) for (const [first, along] of [[0, 1], [SIZE * (SIZE - 1), 1], [0, SIZE], [SIZE - 1, SIZE]]) {
    const at = (m: number) => nearDrawn[first + m * along], from = n - n % 8;
    nearDrawn[first + n * along] = at(from) + (at(from + 8) - at(from)) * (n % 8) / 8;
  }
  for (let j = 0; j < depth; j++) for (let i = 0; i < width; i++) {
    const k = j * width + i, d = aside[k];
    if (sunk[k]) { fineDrawn[k] -= sunk[k] / 100; continue; }
    if (d < open) continue;
    const u = i / 4 + i0, v = j / 4 + j0, a = Math.min(SIZE - 2, Math.floor(u)), b = Math.min(SIZE - 2, Math.floor(v)), p = u - a, q = v - b, n = b * SIZE + a;
    const mean = (at: (k: number) => number) => (at(n) * (1 - p) + at(n + 1) * p) * (1 - q) + (at(n + SIZE) * (1 - p) + at(n + SIZE + 1) * p) * q;
    const high = mean(crown) * smoothstep(2, 14, shores.corridor.shore[k]);
    if (high > .5) fineDrawn[k] += high * (.86 + .14 * rough(u * .83, v * .83) + .07 * rough(u * 1.9 + 7, v * 1.9)) * smoothstep(open, closed, d);
    // At its rim, exactly the coarser ground that goes on from there.
    const inner = Math.min(i, j, width - 1 - i, depth - 1 - j) / 8;
    if (inner < 1) fineDrawn[k] = fineDrawn[k] * inner + mean(m => nearDrawn[m]) * (1 - inner);
  }

  // Coarser nodes beside the road go under it, so that no large triangle comes up through the pavement.
  function coarser(cells: number) {
    const w = (width - 1) / cells + 1, d = (depth - 1) / cells + 1, out = new Float32Array(w * d);
    for (let j = 0; j < d; j++) for (let i = 0; i < w; i++) out[j * w + i] = fineDrawn[j * cells * width + i * cells];
    for (let j = 0; j < depth; j++) for (let i = 0; i < width; i++) {
      const k = j * width + i, under = fineDrawn[k] - (sunk[k] ? 0 : .05);
      // From afar the hill over a tunnel shows, not the trench around the tube.
      if (aside[k] > SHOULDER || (cells > 2 && sunk[k] === 100 * TUBE_SINK)) continue;
      const left = Math.floor(i / cells), top = Math.floor(j / cells), right = Math.ceil(i / cells), bottom = Math.ceil(j / cells);
      for (const n of [top * w + left, top * w + right, bottom * w + left, bottom * w + right]) out[n] = Math.min(out[n], under);
    }
    return { out, w, d };
  }
  const drawn: { values: Float32Array; width: number; depth: number }[] = [{ values: fineDrawn, width, depth }];
  const second = coarser(2);
  drawn.push({ values: second.out, width: second.w, depth: second.d });
  for (const every of [1, 2, 4, 8]) {
    const w = (SIZE - 1) / every + 1, out = new Float32Array(w * w), beside = coarser(4 * every);
    for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) out[j * w + i] = nearDrawn[j * every * SIZE + i * every];
    // The ground beside the lap begins on nodes of the 80 m level at the latest every 320 m: see TILE in ground.ts.
    const a = i0 / every, b = j0 / every;
    for (let j = 0; j < beside.d; j++) for (let i = 0; i < beside.w; i++) out[(j + b) * w + i + a] = beside.out[j * beside.w + i];
    drawn.push({ values: out, width: w, depth: w });
  }
  // The far ring takes the ground of the near one where they overlap.
  const inner = drawn.pop()!, farDrawn = Float32Array.from(far.heights), offset = (SIZE - inner.width) / 2;
  layShores(farDrawn, far, shores.far);
  for (let j = 0; j < inner.depth; j++) farDrawn.set(inner.values.subarray(j * inner.width, (j + 1) * inner.width), (j + offset) * SIZE + offset);
  for (const every of [1, 2, 4]) {
    const w = (SIZE - 1) / every + 1, out = new Float32Array(w * w);
    for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) out[j * w + i] = farDrawn[j * every * SIZE + i * every];
    drawn.push({ values: out, width: w, depth: w });
  }
  const range = (levels: typeof drawn) => {
    let low = Infinity, high = -Infinity;
    for (const { values } of levels) for (const h of values) { if (h < low) low = h; if (h > high) high = h; }
    return [low, Math.max(high - low, 1) / 65535];
  };
  const [nearBase, nearStep] = range(drawn.slice(0, 5)), [farBase, farStep] = range(drawn.slice(5));
  const heights = drawn.map(({ values, width: w, depth: d }, level): Heights => {
    const base = level < 5 ? nearBase : farBase, unit = level < 5 ? nearStep : farStep;
    const across = (w - 1) / PATCH, down = (d - 1) / PATCH, extents = new Float32Array(2 * across * down);
    for (let q = 0; q < down; q++) for (let p = 0; p < across; p++) {
      let low = Infinity, high = -Infinity;
      for (let j = q * PATCH; j <= (q + 1) * PATCH; j++) for (let i = p * PATCH; i <= (p + 1) * PATCH; i++) {
        const h = values[j * w + i];
        if (h < low) low = h;
        if (h > high) high = h;
      }
      extents.set([low, high], 2 * (q * across + p));
    }
    const W = level < 2 ? w + (level ? 1 : 3) : RING >> (level - 2) % 3, D = level < 2 ? d + (level ? 1 : 3) : W;
    return { width: W, height: D, extents, data: padded(Uint16Array.from(values, h => Math.round((h - base) / unit)), w, d, W, D) };
  });

  const slope = (values: Float32Array, w: number, d: number, step: number, k: number): [number, number] => {
    const i = k % w, j = Math.floor(k / w), l = Math.max(0, i - 1), r = Math.min(w - 1, i + 1), t = Math.max(0, j - 1), b = Math.min(d - 1, j + 1);
    return [(values[j * w + l] - values[j * w + r]) / ((r - l) * step), (values[t * w + i] - values[b * w + i]) / ((b - t) * step)];
  };
  function relief(values: Float32Array, w: number, d: number, step: number, third: (k: number) => number, fourth: (k: number) => number, W: number, D: number) {
    const out = new Uint8Array(w * d * 4);
    for (let k = 0; k < w * d; k++) {
      const [x, z] = slope(values, w, d, step, k), length = Math.hypot(x, 1, z);
      out[4 * k] = lean(x / length);
      out[4 * k + 1] = lean(z / length);
      out[4 * k + 2] = third(k);
      out[4 * k + 3] = fourth(k);
    }
    return picture(padded(out, w, d, W, D, 4), W, D, mipsOf(Math.min(W, D)));
  }
  // Slopes show the ground as it is, not where it dips under the road.
  const level = fineDrawn.slice();
  for (let k = 0; k < level.length; k++) level[k] += sunk[k] / 100;
  const survey = STEPS[0], streets = roadMap(ground.roads, corridor.x0 * scale, corridor.z0 * scale, survey, width, depth, 0);
  const beside = relief(level, width, depth, corridor.step, k => Math.round(Math.sqrt(aside[k] / 255) * 255), k => streets[k], width + 3, depth + 3);
  const opening = (values: Float32Array, r: number, step: number) => {
    const around = blurred(values, SIZE, SIZE, r);
    return (k: number) => Math.round(255 * (1 - Math.min(.6, Math.max(0, 1.1 * (around[k] - values[k]) / (r * step)))));
  };
  // The rings do not know the streams. Their banks are damp all the same.
  const damp = Float32Array.from(shores.near.shore);
  for (const { line, width } of ground.streams) for (const [x, , z] of line) {
    const i = Math.round((x - near.x0) / near.step), j = Math.round((z - near.z0) / near.step);
    for (let b = j - 1; b <= j + 1; b++) for (let a = i - 1; a <= i + 1; a++) {
      const k = b * SIZE + a;
      damp[k] = Math.min(damp[k], Math.hypot(near.x0 + a * near.step - x, near.z0 + b * near.step - z) - width / 2);
    }
  }
  const shoreward = (shore: Float32Array, n: number) => (k: number) => Math.round(127.5 + 127.5 * Math.max(-1, Math.min(1, shore[k] / SHORE_REACH[n])));
  const reliefs = [relief(nearDrawn, SIZE, SIZE, near.step, shoreward(damp, 0), opening(nearDrawn, 5, near.step), RING, RING),
    relief(farDrawn, SIZE, SIZE, far.step, shoreward(shores.far.shore, 1), opening(farDrawn, 5, far.step), RING, RING)];

  // Kinds of land. Steep ground shows its rock.
  const kinds: Partial<Record<number, Land>> = { [COVER.forest]: 'forest', [COVER.crop]: 'crop', [COVER.built]: 'built', [COVER.bare]: 'bare', [COVER.water]: 'water', [COVER.snow]: 'snow' };
  const kindOf = (value: number): Land => kinds[value] ?? 'grass';
  const lawn = lawns(ground, climate, kindOf, photo);
  const { maps: tints, means } = colours(ground, k => slope(near.heights, SIZE, SIZE, near.step, k), kindOf, lawn, photo);
  // The photograph knows how pale the sand and how dry the grass of a place is, but it was taken through haze and in contrasts of its own.
  const colour = (Object.keys(LAND) as Land[]).map((kind, n): Colour => {
    const own = climate.land[kind], seen = means?.[n];
    return seen ? own.map((v, c) => v ** (1 - TRUST[kind]) * Math.max(.01, seen[c] - HAZE[c]) ** TRUST[kind]) as Colour : own;
  });
  const banks = ground.cover.map(classes => ashore(classes));
  const cover = [near, far].flatMap((field: Field, ring) => {
    const a = new Uint8Array(4 * count), b = new Uint8Array(4 * count);
    for (let k = 0; k < count; k++) {
      const value = banks[ring][k], land = kindOf(value), [x, z] = slope(field.heights, SIZE, SIZE, field.step, k);
      const from = climate.crag * (ring ? .75 : 1) * (land === 'bare' || land === 'built' ? .8 : land === 'forest' ? 1.5 : 1);
      const rock = smoothstep(from, from * 1.55, Math.hypot(x, z));
      const set = (kind: Land, share: number) => { const n = LAND[kind]; (n < 4 ? a : b)[4 * k + n % 4] += Math.round(255 * share); };
      const green = ring ? 0 : lawn[k];
      if (value === COVER.wetland) { set('grass', .7); set('water', .3); } else { set(land, (1 - rock) * (1 - green)); if (green) set('grass', (1 - rock) * green); }
      if (rock) set('rock', rock);
    }
    return [a, b].map(data => picture(padded(data, SIZE, SIZE, RING, RING, 4), RING, RING, mipsOf(RING)));
  });

  // Water in the photograph says nothing about the bed under it.
  for (const [ring, data] of tints.entries()) for (let k = 0; k < count; k++) if (ground.cover[ring][k] === COVER.water) data.fill(Math.round(255 / TINT), 4 * k, 4 * k + 3);
  const tint = tints.map(data => picture(padded(data, SIZE, SIZE, RING, RING, 4), RING, RING, mipsOf(RING)));
  const roads = picture(roadMap(ground.roads, near.x0 * scale, near.z0 * scale, (SIZE - 1) * STEPS[1] / ROADS, ROADS, ROADS, .5), ROADS, ROADS, 6, 1);
  return { heights, base: [nearBase, farBase], step: [nearStep, farStep], beside, relief: reliefs, colours: colour, cover, tint, roads, streets: streetsOf(ground.roads) };
}

/** What grows on a shore goes on under the water for a few nodes. Beyond them the bed is bare. */
function ashore(classes: Uint8Array) {
  const out = Uint8Array.from(classes);
  let rim: number[] = [];
  for (let k = 0; k < out.length; k++) if (out[k] !== COVER.water) rim.push(k);
  for (let pass = 0; pass < 3; pass++) {
    const next: number[] = [];
    for (const k of rim) for (const n of [k - 1, k + 1, k - SIZE, k + SIZE]) if (out[n] === COVER.water) { out[n] = out[k]; next.push(n); }
    rim = next;
  }
  return out.map(value => value === COVER.water ? COVER.bare : value);
}

/** How far the photograph decides the differences within one kind of land. Roofs and streets seen from space are not on the ground. */
const PHOTO: Record<Land, number> = { forest: .75, grass: .85, crop: 1, built: .5, bare: .8, water: .3, rock: .6, snow: .3 };

/** How far it decides the colour of a kind of land as a whole, and the light that haze adds to it. */
const TRUST: Record<Land, number> = { forest: .25, grass: .4, crop: .4, built: .2, bare: .4, water: 0, rock: 0, snow: 0 };
const HAZE = [.018, .02, .028];
/** Reflectance of a white pixel. The values between are proportional: Sentinel-2's true-colour pictures have no gamma. */
const WHITE = .3558;

/**
 * How much of the built or bare ground around a node is grass. The survey calls a node built for a path or a roof in it: the
 * photograph tells how green it is, and in the country the open ground between buildings is mostly meadow.
 */
function lawns({ cover: [cover], buildings, roads, near, scale }: GroundData, { tiles, green }: Climate, kindOf: (value: number) => Land, photo?: ArrayLike<number>) {
  const out = new Float32Array(SIZE * SIZE), town = new Float32Array(SIZE * SIZE), size = SIZE - 1;
  const node = (x: number, z: number) => {
    const i = Math.round((x / scale - near.x0) / near.step), j = Math.round((z / scale - near.z0) / near.step);
    return i < 0 || j < 0 || i >= SIZE || j >= SIZE ? -1 : j * SIZE + i;
  };
  for (const { ring } of buildings) { const k = node(ring[0], ring[1]); if (k >= 0) town[k] = 1; }
  for (const { line } of roads) for (let i = 0; i < line.length; i += 2) { const k = node(line[i], line[i + 1]); if (k >= 0) town[k] = Math.max(town[k], .2); }
  const dense = blurred(blurred(town, SIZE, SIZE, 4), SIZE, SIZE, 4);
  const greenness = (k: number) => {
    if (!photo) return 0;
    const i = Math.min(size - 1, k % SIZE), j = Math.min(size - 1, Math.floor(k / SIZE)), n = 4 * (j * size + i);
    return photo[n + 1] / Math.max(1, photo[n] + photo[n + 1] + photo[n + 2]);
  };
  // Haze and the season decide how green the meadows of a photograph are, so measure this one's.
  let sum = 0, count = 0;
  for (let k = 0; k < out.length; k += 7) if (cover[k] === COVER.grass || cover[k] === COVER.crop) { sum += greenness(k); count++; }
  const grey = .338, meadow = Math.max(.385, sum / Math.max(count, 1));
  for (let k = 0; k < out.length; k++) {
    const kind = kindOf(cover[k]);
    if (kind !== 'built' && kind !== 'bare') continue;
    const seen = photo ? Math.min(1, Math.max(0, (greenness(k) - grey) / (.55 * (meadow - grey)))) : 0;
    const open = kind === 'built' && tiles[0] !== TILES.sand ? (1 - smoothstep(.02, .07, dense[k])) * (green[1] + (green[0] - green[1]) * (photo ? smoothstep(.336, .348, greenness(k)) : 1)) : 0;
    out[k] = Math.max(seen, open);
  }
  return out;
}

/** The photograph over the mean of each kind of land in it, near and far, in steps of TINT / 255, and those means where there is enough of a kind. */
function colours({ cover, near, far }: GroundData, slope: (k: number) => readonly [number, number], kindOf: (value: number) => Land, lawn: Float32Array, photo?: ArrayLike<number>) {
  const count = SIZE * SIZE, size = SIZE - 1, maps = [new Uint8Array(4 * count).fill(255), new Uint8Array(4 * count).fill(255)];
  const names = Object.keys(LAND) as Land[];
  const plain = (kind: Land, x: number, z: number): Colour => {
    // Fields are parcels of one crop each, the rest varies softly.
    const parcel = kind === 'crop' ? 1.3 * rough(Math.floor(x / 230 + .4 * rough(z / 900, 3)), Math.floor(z / 310)) : 0;
    const v = 1 + .13 * rough(x / 900, z / 900) + .1 * rough(x / 260, z / 260) + .25 * parcel;
    return [v * (1 + .2 * parcel), v, v];
  };
  const [nearMap, farMap] = maps, encode = (v: number) => Math.round(255 / TINT * Math.min(TINT, v));
  let means: (Colour | undefined)[] | undefined;
  const kind = Uint8Array.from(cover[0], (value, k) => LAND[lawn[k] > .5 ? 'grass' : kindOf(value)]);
  if (photo) {
    // The mean of the four pixels around each node, without the light of the day it was taken.
    const seen = new Float32Array(3 * count), brightness = new Float32Array(count);
    for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) {
      const k = j * SIZE + i, l = Math.max(0, i - 1), r = Math.min(size - 1, i), t = Math.max(0, j - 1) * size, b = Math.min(size - 1, j) * size;
      for (let c = 0; c < 3; c++) brightness[k] += seen[3 * k + c] = (photo[4 * (t + l) + c] + photo[4 * (t + r) + c] + photo[4 * (b + l) + c] + photo[4 * (b + r) + c]) / 1020;
    }
    const normal = (k: number) => { const [x, z] = slope(k), l = Math.hypot(x, 1, z); return [x / l, z / l] as const; };
    const sums = names.map(() => [0, 0, 0, 0]);
    for (let k = 0; k < count; k++) { const s = sums[kind[k]]; s[3]++; for (let c = 0; c < 3; c++) s[c] += seen[3 * k + c]; }
    means = sums.map(([r, g, b, n]) => n > count / 200 ? [r / n * WHITE, g / n * WHITE, b / n * WHITE] : undefined);
    const mean = sums.map(([r, g, b, n]) => (r + g + b) / Math.max(n, 1));
    const light = bakedLight(brightness.map((v, k) => v / Math.max(mean[kind[k]], .01)), normal, k => kind[k] <= LAND.crop);
    // Where paths and meadow share a node, what the two look like together.
    const typical = (land: number, c: number) => sums[land][c] / Math.max(sums[land][3], 1);
    for (let k = 0; k < count; k++) {
      const shade = light(...normal(k)), power = PHOTO[names[kind[k]]], own = LAND[kindOf(cover[0][k])];
      for (let c = 0; c < 3; c++) {
        const usual = lawn[k] ? typical(own, c) * (1 - lawn[k]) + typical(LAND.grass, c) * lawn[k] : typical(own, c);
        nearMap[4 * k + c] = encode(Math.max(.35, Math.min(TINT, seen[3 * k + c] / shade / Math.max(usual, .01))) ** power);
      }
    }
  }
  for (const [map, field, values] of [[nearMap, near, cover[0]], [farMap, far, cover[1]]] as const) if (map === farMap || !photo) for (let k = 0; k < count; k++) {
    const tint = plain(kindOf(values[k]), field.x0 + k % SIZE * field.step, field.z0 + Math.floor(k / SIZE) * field.step);
    for (let c = 0; c < 3; c++) map[4 * k + c] = encode(tint[c]);
  }
  return { maps, means };
}
