/**
 * The ground of a circuit in race coordinates (x east, z south, y as the lap profile has it): one height for everything
 * that stands on it. Inside the barriers that is the road, whose profile stays as it is. Outside, the surveyed land,
 * raised or lowered beside the lap until it meets the barriers, and left alone 10 to 150 m further out.
 *
 * Plain arrays without functions, so that a worker can lay the ground: see loadGround.ts. Coordinates divide into
 * survey metres (src/geo) by `scale`, because a season layout is stretched to its official length.
 */
import { smoothstep } from '../../core/math';
import type { BuiltTrack } from '../../core/types';
import { COVER, SIZE, type Building, type Geo, type Road, type Water } from '../../geo';
import type { TerrainEdit } from '../../render/track/context';
import { applyEdits } from '../../render/track/terrain';
import { TrackFrame } from '../../render/track/trackFrame';
import { inRangeS } from '../../track/loop';
import { layQuays, type Quay } from './quays';
import { BODIES, fillPools, layStreams, surveyWater, type Brook, type Shores } from './water';

/** Node spacing of the ground beside the lap, of the surveyed land around it and of the horizon (survey metres). */
export const STEPS = [2.5, 10, 80] as const;
/** The land beside the lap is cut in tiles of this size, so that it ends on nodes of every coarser level (m). */
const TILE = 320;
/** It reaches at least this far beyond the lap (m): the longest embankment ends inside. */
const MARGIN = 190;
/** How far under the road, kerbs and run-off the drawn ground lies (m). */
const SINK = .35;
/** Ground level beside a barrier, below the road it guards (m). */
const VERGE = .03;
/** The verge keeps the height of the road this far beyond the barrier (m). */
export const SHOULDER = 3;
/** Width of an embankment per metre of height, in the country and between the walls of a street circuit, and its limits (m). */
const BANK = 3.2, STREET_BANK = 1.5, BANK_LIMITS = [10, 150] as const;
/** Between two parts of the lap at different heights the ground climbs so steeply (m per m), over this much of the way to the wall of the higher one at most (m). */
const STEEP = 2, CLIMB = 11;
/** Under a bridge the ground stays clear of the deck by this much (m). */
const DECK_CLEARANCE = 2;
/** The distance from the barriers is known this far out (m), beyond the widest quay. */
const WALLS = 45;
/** Tunnel walls stand .9 m beyond the barriers, as in render/track/landmarks.ts. The ground dips under the road up to here, so that none of it slants into the tube (m). */
const TUBE = 4.5;
/** Depth of the drawn ground there, which also marks it (m). */
export const TUBE_SINK = .6;
/**
 * Between these distances from the lap (m) the ground under woods rises to this share of the height of the trees. Out there it is
 * drawn as the dark between the trunks, and where the trees of ../flora end, as their crowns.
 */
export const CANOPY_FROM = [95, 140] as const;
export const CANOPY_RAISED = .5;

/** Nodes in rows from north to south, race metres. */
export interface Field {
  x0: number;
  z0: number;
  step: number;
  width: number;
  depth: number;
  heights: Float32Array<ArrayBuffer>;
}

export interface GroundData {
  /** Survey metres per race metre. */
  scale: number;
  /** Height of the sea. */
  sea: number;
  /** The land beside the lap, with the road at its own height. */
  corridor: Field;
  /** Depth of the drawn ground under the road at the same nodes (cm): the pavement is a mesh of its own. */
  sunk: Uint8Array<ArrayBuffer>;
  /** Distance from the barrier, or from the outside of the pit complex (m, at most 255; 0 between the barriers). */
  aside: Uint8Array<ArrayBuffer>;
  near: Field;
  far: Field;
  /** COVER values of the near and the far nodes. */
  cover: [Uint8Array, Uint8Array];
  /** Height of the trees at the near nodes (m). */
  canopy: Uint8Array;
  buildings: Building[];
  roads: Road[];
  water: Water;
  /** Shores and levels of the water at the nodes of the three fields. */
  shores: { corridor: Shores; near: Shores; far: Shores };
  /** Those beside the lap that are too narrow for the other two. */
  streams: Brook[];
  /** The built shores beside the lap, and the distance of its nodes from them (m, at most 255). */
  quays: Quay[];
  walled: Uint8Array<ArrayBuffer>;
}

export interface Ground {
  readonly data: GroundData;
  heightAt(x: number, z: number): number;
  /** A COVER value. */
  coverAt(x: number, z: number): number;
  /** Metres. None stands in water or right at its edge. */
  canopyAt(x: number, z: number): number;
}

function bilinear({ x0, z0, step, width, depth }: Omit<Field, 'heights'>, values: ArrayLike<number>, x: number, z: number) {
  const u = Math.max(0, Math.min(width - 1, (x - x0) / step)), v = Math.max(0, Math.min(depth - 1, (z - z0) / step));
  const i = Math.min(width - 2, Math.floor(u)), j = Math.min(depth - 2, Math.floor(v)), k = j * width + i, a = u - i, b = v - j;
  return (values[k] * (1 - a) + values[k + 1] * a) * (1 - b) + (values[k + width] * (1 - a) + values[k + width + 1] * a) * b;
}
const within = ({ x0, z0, step, width, depth }: Field, x: number, z: number) =>
  x >= x0 && z >= z0 && x <= x0 + (width - 1) * step && z <= z0 + (depth - 1) * step;

export function groundOf(data: GroundData): Ground {
  const { corridor, near, far, cover, canopy } = data;
  const node = (field: Field, x: number, z: number) => Math.max(0, Math.min(SIZE - 1, Math.round((z - field.z0) / field.step))) * SIZE
    + Math.max(0, Math.min(SIZE - 1, Math.round((x - field.x0) / field.step)));
  return {
    data,
    heightAt(x, z) {
      const field = within(corridor, x, z) ? corridor : within(near, x, z) ? near : far;
      return bilinear(field, field.heights, x, z);
    },
    coverAt: (x, z) => within(near, x, z) ? cover[0][node(near, x, z)] : cover[1][node(far, x, z)],
    canopyAt: (x, z) => !within(near, x, z) || within(corridor, x, z) && bilinear(corridor, data.shores.corridor.shore, x, z) < 1.5 ? 0 : bilinear(near, canopy, x, z),
  };
}

/** Four nodes out of one: a smooth surface through the nodes of `values` (Catmull-Rom), in rows of `width`. */
function refine(values: ArrayLike<number>, i0: number, j0: number, width: number, depth: number) {
  const weights = [0, 1, 2, 3].map(q => {
    const t = q / 4;
    return [-.5 * t + t * t - .5 * t ** 3, 1 - 2.5 * t * t + 1.5 * t ** 3, .5 * t + 2 * t * t - 1.5 * t ** 3, -.5 * t * t + .5 * t ** 3];
  });
  const clamp = (n: number) => Math.max(0, Math.min(SIZE - 1, n));
  const rows = (depth - 1) / 4 + 1, stretched = new Float32Array(width * (rows + 2));
  for (let r = -1; r <= rows; r++) {
    const row = clamp(j0 + r) * SIZE;
    for (let i = 0; i < width; i++) {
      const c = i0 + (i >> 2), [a, b, d, e] = weights[i & 3];
      stretched[(r + 1) * width + i] = a * values[row + clamp(c - 1)] + b * values[row + clamp(c)] + d * values[row + clamp(c + 1)] + e * values[row + clamp(c + 2)];
    }
  }
  const out = new Float32Array(width * depth);
  for (let j = 0; j < depth; j++) {
    const r = Math.min(rows - 1, j >> 2) * width, [a, b, d, e] = weights[j & 3], last = (j >> 2) + 3 < rows + 2 ? 3 * width : 2 * width;
    for (let i = 0; i < width; i++) {
      const k = r + i;
      out[j * width + i] = a * stretched[k] + b * stretched[k + width] + d * stretched[k + 2 * width] + e * stretched[k + last];
    }
  }
  return out;
}

/** Fills what no node knows (weight 0) from the known around it: averages over ever larger squares, then smoothed. */
function spread(values: Float32Array, known: Uint8Array, width: number, depth: number) {
  let v = values, w = new Float32Array(known), a = width, b = depth;
  const pyramid: { v: Float32Array; w: Float32Array; a: number; b: number }[] = [{ v, w, a, b }];
  while (a > 2 || b > 2) {
    const c = a + 1 >> 1, d = b + 1 >> 1, nv = new Float32Array(c * d), nw = new Float32Array(c * d);
    for (let j = 0; j < b; j++) for (let i = 0; i < a; i++) {
      const k = j * a + i;
      if (!w[k]) continue;
      const n = (j >> 1) * c + (i >> 1);
      nv[n] += v[k] * w[k];
      nw[n] += w[k];
    }
    for (let n = 0; n < nv.length; n++) if (nw[n]) { nv[n] /= nw[n]; nw[n] = Math.min(1, nw[n]); }
    pyramid.push({ v: v = nv, w: w = nw, a: a = c, b: b = d });
  }
  for (let level = pyramid.length - 2; level >= 0; level--) {
    const fine = pyramid[level], coarse = pyramid[level + 1];
    for (let j = 0; j < fine.b; j++) {
      const y = Math.max(0, Math.min(coarse.b - 1, (j - .5) / 2)), n = Math.min(coarse.b - 1, Math.floor(y)), m = Math.min(coarse.b - 1, n + 1), q = y - n;
      for (let i = 0; i < fine.a; i++) {
        const k = j * fine.a + i;
        if (fine.w[k] >= 1) continue;
        const x = Math.max(0, Math.min(coarse.a - 1, (i - .5) / 2)), l = Math.floor(x), r = Math.min(coarse.a - 1, l + 1), p = x - l;
        const around = (coarse.v[n * coarse.a + l] * (1 - p) + coarse.v[n * coarse.a + r] * p) * (1 - q)
          + (coarse.v[m * coarse.a + l] * (1 - p) + coarse.v[m * coarse.a + r] * p) * q;
        fine.v[k] = fine.v[k] * fine.w[k] + around * (1 - fine.w[k]);
      }
    }
  }
  for (let pass = 0; pass < 12; pass++) for (let j = 1; j < depth - 1; j++) for (let i = 1; i < width - 1; i++) {
    const k = j * width + i;
    if (!known[k]) values[k] = .25 * (values[k - 1] + values[k + 1] + values[k - width] + values[k + width]);
  }
}

/** Distance of every node from the nearest marked one, in nodes (Felzenszwalb and Huttenlocher, 2012). */
export function distances(marked: Uint8Array, width: number, depth: number) {
  const far = 1e9, out = new Float32Array(marked).map(m => m ? 0 : far), size = Math.max(width, depth);
  const line = new Float32Array(size), vertex = new Int32Array(size), edge = new Float32Array(size + 1);
  function pass(start: number, stride: number, count: number) {
    for (let i = 0; i < count; i++) line[i] = out[start + i * stride];
    let k = 0;
    vertex[0] = 0;
    edge[0] = -Infinity;
    edge[1] = Infinity;
    for (let i = 1; i < count; i++) {
      const cross = () => (line[i] + i * i - line[vertex[k]] - vertex[k] ** 2) / (2 * (i - vertex[k]));
      let s = cross();
      while (s <= edge[k]) { k--; s = cross(); }
      vertex[++k] = i;
      edge[k] = s;
      edge[k + 1] = Infinity;
    }
    k = 0;
    for (let i = 0; i < count; i++) {
      while (edge[k + 1] < i) k++;
      out[start + i * stride] = (i - vertex[k]) ** 2 + line[vertex[k]];
    }
  }
  for (let i = 0; i < width; i++) pass(i, width, depth);
  for (let j = 0; j < depth; j++) pass(j * width, 1, width);
  for (let k = 0; k < out.length; k++) out[k] = Math.sqrt(out[k]);
  return out;
}

const lattice = (i: number, j: number) => {
  const n = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
  return n - Math.floor(n);
};
/** Value noise, -1 to 1. */
export function rough(x: number, z: number) {
  const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v);
  return 2 * ((lattice(i, j) * (1 - a) + lattice(i + 1, j) * a) * (1 - b) + (lattice(i, j + 1) * (1 - a) + lattice(i + 1, j + 1) * a) * b) - 1;
}

export interface Works {
  /** stretches of the lap under the ground */
  tunnels: readonly { s0: number; s1: number }[];
  /** level sites of large buildings */
  terrainEdits: readonly TerrainEdit[];
  /** whether a grandstand needs level ground behind the barrier of sample i, on the right (1) or the left (-1) */
  stands(i: number, side: number): boolean;
}
/** Depth of the level ground under a grandstand (m). */
const STAND = 18;

export function layGround(track: BuiltTrack, geo: Geo, scale: number, { tunnels, terrainEdits, stands }: Works = { tunnels: [], terrainEdits: [], stands: () => false }): GroundData {
  const frame = new TrackFrame(track), { count, px, py, pz, rx, rz, tx, tz, spacing, bounds } = track;
  const { offset, seaLevel } = geo.meta;
  const land = ({ x0, z0, step, heights }: Geo['near']): Field =>
    ({ x0: x0 / scale, z0: z0 / scale, step: step / scale, width: SIZE, depth: SIZE, heights: heights.map(h => h - offset) });
  const near = land(geo.near), far = land(geo.far);

  const [fine, coarse] = STEPS, tile = TILE / coarse;
  const from = (low: number, origin: number) => Math.max(0, Math.floor(((low - MARGIN) * scale - origin) / TILE)) * tile;
  const to = (high: number, origin: number) => Math.min((SIZE - 1) / tile, Math.ceil(((high + MARGIN) * scale - origin) / TILE)) * tile;
  const i0 = from(bounds.minX, geo.near.x0), j0 = from(bounds.minZ, geo.near.z0);
  const width = (to(bounds.maxX, geo.near.x0) - i0) * coarse / fine + 1, depth = (to(bounds.maxZ, geo.near.z0) - j0) * coarse / fine + 1;
  const step = fine / scale, x0 = near.x0 + i0 * near.step, z0 = near.z0 + j0 * near.step;
  const heights = refine(near.heights, i0, j0, width, depth), nodes = width * depth;

  // Which part of the lap covers a node: 1 the shoulder, 2 the ground behind the barriers, 3 the road between them.
  const zone = new Uint8Array(nodes), tube = new Uint8Array(nodes), level = new Float32Array(nodes), nearest = new Float32Array(nodes).fill(Infinity);
  const under = tunnels.length ? track.s.map(s => +tunnels.some(t => inRangeS(track, s, t.s0, t.s1))) : undefined;
  function cover(i: number, reach: (side: number) => number, visit: (k: number, side: 1 | -1, lateral: number, height: number) => void) {
    const { curvature } = track, slope = (py[(i + 1) % count] - py[(i + count - 1) % count]) / (2 * spacing);
    const left = frame.occupiedTo(i, -1) + reach(-1), right = frame.occupiedTo(i, 1) + reach(1);
    const along = (lateral: number) => .75 * spacing * (1 + Math.abs(lateral * curvature[i])) + .3;
    const slack = along(Math.max(left, right));
    const ends = [-left, right].flatMap(l => [-slack, slack].map(a => [px[i] + l * rx[i] + a * tx[i], pz[i] + l * rz[i] + a * tz[i]]));
    const low = (axis: number, origin: number) => Math.max(0, Math.floor((Math.min(...ends.map(p => p[axis])) - origin) / step));
    const high = (axis: number, origin: number, size: number) => Math.min(size - 1, Math.ceil((Math.max(...ends.map(p => p[axis])) - origin) / step));
    for (let j = low(1, z0), last = high(1, z0, depth); j <= last; j++) for (let n = low(0, x0), end = high(0, x0, width); n <= end; n++) {
      const dx = x0 + n * step - px[i], dz = z0 + j * step - pz[i], a = dx * tx[i] + dz * tz[i], lateral = dx * rx[i] + dz * rz[i];
      if (lateral < -left || lateral > right || Math.abs(a) > along(lateral)) continue;
      visit(j * width + n, lateral < 0 ? -1 : 1, Math.abs(lateral), py[i] + slope * a);
    }
  }
  for (let i = 0; i < count; i++) {
    if (frame.deck[i]) continue;
    const tunnel = under?.[i];
    cover(i, side => tunnel ? TUBE : stands(i, side) ? STAND : SHOULDER, (k, side, lateral, height) => {
      const barrier = side > 0 ? frame.barrierR[i] : frame.barrierL[i], edge = frame.occupiedTo(i, side);
      const kind = lateral < barrier || tunnel ? 3 : lateral < edge ? 2 : 1, y = kind === 3 ? height : height - VERGE;
      if (tunnel) tube[k] = 1;
      // Where two sections of the lap cover a node, the lower one decides, and a shoulder never covers a road.
      if (kind > 1) {
        level[k] = zone[k] > 1 ? Math.min(level[k], y) : y;
        zone[k] = Math.max(zone[k], kind);
      } else if (zone[k] < 2 && lateral - edge < nearest[k]) {
        nearest[k] = lateral - edge;
        level[k] = y;
        zone[k] = 1;
      }
    });
  }
  // Below a higher part of the lap the ground stays down as far as the first nodes outside the barriers: a triangle from one of them up
  // to the other road would slant through this one. From there it climbs to the wall of the higher part, which reaches down to it: see
  // pavement() in world.ts. Under the road behind that wall it lies as low, or it would slant out through the wall.
  const flat = step * Math.SQRT2, lid = new Float32Array(nodes).fill(Infinity), climb = new Float32Array(nodes).fill(Infinity);
  for (let i = 0; i < count; i++) if (!frame.deck[i] && !under?.[i]) cover(i, () => CLIMB, (k, side, lateral, height) => {
    const beyond = lateral - frame.occupiedTo(i, side) - flat;
    climb[k] = Math.min(climb[k], height - VERGE + STEEP * Math.max(0, beyond));
    if (beyond < 0) lid[k] = Math.min(lid[k], height - VERGE);
  });
  for (let k = 0; k < nodes; k++) if (zone[k]) level[k] = Math.min(level[k], zone[k] === 3 ? lid[k] : climb[k]);
  for (let k = width + 1; k < nodes - width - 1; k++) if (zone[k] === 1 || zone[k] === 2) for (const row of [-width, 0, width]) for (const n of [k + row - 1, k + row, k + row + 1]) {
    if (zone[n] === 3 && level[k] < level[n] - .5) level[n] = Math.min(level[n], climb[n]);
  }

  // Lakes and the sea keep their level right up to a wall beside the road.
  const known = new Uint8Array(nodes), shift = new Float32Array(nodes), classes = geo.near.cover, lap = new Float32Array(nodes).fill(WALLS);
  const surveyed = (k: number) => (j0 + (Math.floor(k / width) + 2 >> 2)) * SIZE + i0 + (k % width + 2 >> 2);
  for (let i = 0; i < count; i++) if (!frame.deck[i]) cover(i, () => WALLS, (k, side, lateral) => { lap[k] = Math.min(lap[k], lateral - frame.occupiedTo(i, side)); });
  const survey = surveyWater(geo, near, far, scale), beside = survey.beside({ x0, z0, step, width, depth }, lap);
  const wet = (k: number) => beside.shore[k] < 0 && beside.body[k] !== BODIES.pool;
  for (let k = 0; k < SIZE * SIZE; k++) if (classes[k] === COVER.water && survey.near.shore[k] < 0) near.heights[k] = survey.near.level[k];
  for (let k = 0; k < nodes; k++) {
    if (zone[k] === 1 && wet(k)) zone[k] = 0;
    if (!zone[k] && wet(k)) { known[k] = 1; heights[k] = beside.level[k]; }
    if (zone[k]) { known[k] = 1; shift[k] = level[k] - heights[k]; }
  }
  // Beside a tunnel the ground keeps its own height too.
  if (under) for (let i = 0; i < count; i++) if (under[i]) cover(i, () => TUBE + 8, k => { if (!zone[k]) { known[k] = 1; shift[k] = 0; } });
  spread(shift, known, width, depth);
  const outside = distances(zone, width, depth), bank = track.def.street ? STREET_BANK : BANK;
  const sunk = new Uint8Array(nodes), aside = new Uint8Array(nodes), rim = 40 / fine;
  for (let j = 0; j < depth; j++) for (let i = 0; i < width; i++) {
    const k = j * width + i, d = outside[k] * step;
    aside[k] = zone[k] > 1 ? 0 : Math.max(1, Math.min(255, Math.round(zone[k] ? SHOULDER : d + SHOULDER)));
    if (zone[k]) {
      heights[k] = level[k];
      if (zone[k] === 3) sunk[k] = 100 * (tube[k] ? TUBE_SINK : SINK);
      continue;
    }
    const run = Math.max(BANK_LIMITS[0], Math.min(BANK_LIMITS[1], bank * Math.abs(shift[k]))), x = x0 + i * step, z = z0 + j * step;
    // At its rim this ground is exactly the coarser one that goes on from there.
    const edge = smoothstep(0, rim, Math.min(i, j, width - 1 - i, depth - 1 - j));
    if (edge < 1) heights[k] = heights[k] * edge + bilinear(near, near.heights, x, z) * (1 - edge);
    if (wet(k)) continue;
    // Swells too small for the survey. Nobody has rolled the land away from the track.
    const wild = classes[surveyed(k)] === COVER.built ? 0 : smoothstep(3, 25, d) * edge;
    heights[k] += shift[k] * (1 - smoothstep(0, run, d - step)) * edge + (wild && wild * (.22 * rough(x / 17, z / 17) + .09 * rough(x / 6, z / 6)));
  }
  // A site may lie far above or below another part of the lap that passes it.
  for (const e of terrainEdits) for (let j = 0; j < depth; j++) for (let i = 0; i < width; i++) {
    const k = j * width + i, x = x0 + i * step, z = z0 + j * step;
    if (zone[k] || wet(k) || Math.abs(x - e.cx) + Math.abs(z - e.cz) > 2 * (e.hx + e.hz + e.blend)) continue;
    const change = applyEdits([e], x, z, heights[k]) - heights[k];
    heights[k] += change * smoothstep(0, Math.max(BANK_LIMITS[0], bank * Math.abs(change)), (outside[k] - 1) * step);
  }
  for (let k = 0; k < nodes; k++) heights[k] = Math.min(heights[k], lid[k]);
  if (frame.hasDeck) for (let i = 0; i < count; i++) if (frame.deck[i]) {
    cover(i, () => 1, (k, _side, _lateral, height) => { heights[k] = Math.min(heights[k], height - DECK_CLEARANCE); });
  }
  const streams = layStreams(geo.water, scale, { x0, z0, step, width, depth, heights }, beside, lap);
  fillPools(heights, beside, width, depth);
  const data: Omit<GroundData, 'quays' | 'walled'> = { scale, sea: seaLevel - offset, corridor: { x0, z0, step, width, depth, heights }, sunk, aside, near, far,
    shores: { corridor: { shore: beside.shore, level: beside.level, body: beside.body }, near: survey.near, far: survey.far }, streams,
    cover: [geo.near.cover, geo.far.cover], canopy: geo.canopy, buildings: geo.buildings, roads: geo.roads, water: geo.water };
  return { ...data, ...layQuays(data, lap, !!track.def.street) };
}
