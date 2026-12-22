/**
 * Real terrain, land cover, buildings, water and roads around a circuit, for either renderer. No DOM, no three.
 *
 * Every position is in survey metres, the frame of the imported centre line (x east, z south): divide race positions by
 * track.length / earth.length first. Heights are metres above the national datum; subtract meta.offset to put them in
 * the lap profile's frame. Nothing here replaces the profile: blend to heightAt outside the track corridor.
 */
import { COVER, decodeBuildings, decodeGrid, gunzip, SIZE, type Building } from './codec';
import table from './meta.json';

export { COVER, SIZE, type Building };

export interface GeoMeta {
  /** Centre of both rings, survey metres. */
  centre: number[];
  /** Height of the sea, not 0 everywhere. */
  seaLevel: number;
  /** Median of terrain minus lap profile along the lap. */
  offset: number;
  near: { base: number };
  far: { base: number };
  /** DTM: bare ground from a national survey. GLO-30: a 30 m surface model with buildings and trees filtered out. */
  terrain: string;
  /** Ids in surveys.json, then the names of the global data sets. For players: credits.ts. */
  sources: string[];
  bytes: number;
}

/** Nodes in rows from north to south; node (0, 0) is at (x0, z0). */
export interface Grid {
  step: number;
  x0: number;
  z0: number;
  heights: Float32Array;
  cover: Uint8Array;
}

export interface WaterBody {
  /** A sloping river is cut into reaches, one body each, that step down its course. */
  kind: 'sea' | 'lake' | 'river' | 'pool';
  /**
   * The whole body is flat at this height. The terrain is exactly this high at every node inside, to the edge of the near
   * ring. Within 150 m of the lap it is blended towards the road, as the land there is. Pools are not cut into the
   * terrain and hold the height of the real ground: put them on the ground as it is drawn.
   */
  level: number;
  /** Open rings, x and z alternating. */
  ring: number[];
  holes: number[][];
}

export interface Stream {
  kind: string;
  width: number;
  line: number[];
  /** Height at each vertex, never rising downstream. Beside the lap blended like WaterBody.level. */
  level: number[];
}

export interface Water {
  polygons: WaterBody[];
  rivers: Stream[];
  coastline: number[][];
}

export interface Road {
  kind: string;
  width: number;
  bridge: boolean;
  tunnel: boolean;
  line: number[];
}

export interface Geo {
  meta: GeoMeta;
  /** 7.7 km across. Over its last 320 m the land runs into the far ring, so that the two meet at its edge. */
  near: Grid;
  /** 61 km across. Its ground curves down with the Earth beyond the near ring. */
  far: Grid;
  /** Canopy height in metres at the near nodes. */
  canopy: Uint8Array;
  buildings: Building[];
  water: Water;
  roads: Road[];
  heightAt(x: number, z: number): number;
  /** A COVER value. */
  coverAt(x: number, z: number): number;
  /** Metres, 0 outside the near ring. */
  canopyAt(x: number, z: number): number;
}

const NEAR = 10, FAR = 80, HALF = SIZE >> 1;
const metas: Record<string, GeoMeta | undefined> = table;

export const hasGeo = (id: string) => Object.hasOwn(metas, id);

function bilinear(values: ArrayLike<number>, u: number, v: number) {
  u = Math.max(0, Math.min(SIZE - 1, u));
  v = Math.max(0, Math.min(SIZE - 1, v));
  const i = Math.min(SIZE - 2, Math.floor(u)), j = Math.min(SIZE - 2, Math.floor(v)), k = j * SIZE + i;
  u -= i;
  v -= j;
  return (values[k] * (1 - u) + values[k + 1] * u) * (1 - v) + (values[k + SIZE] * (1 - u) + values[k + SIZE + 1] * u) * v;
}

function nearest(values: ArrayLike<number>, u: number, v: number) {
  const clamp = (n: number) => Math.max(0, Math.min(SIZE - 1, Math.round(n)));
  return values[clamp(v) * SIZE + clamp(u)];
}

/** base is the site root with its trailing slash, such as import.meta.env.BASE_URL. */
export async function loadGeo(id: string, base: string): Promise<Geo> {
  const meta = hasGeo(id) ? metas[id] : undefined;
  if (!meta) throw Error(`${id} 沒有地理資料`);
  const get = async (name: string) => {
    const response = await fetch(`${base}geo/${id}/${name}`);
    if (!response.ok) throw Error(`無法載入 ${id} 地理資料（${name}）`);
    return response;
  };
  const bytes = async (name: string) => gunzip(new Uint8Array(await (await get(`${name}.bin.gz`)).arrayBuffer()));
  const json = async (name: string) => (await get(`${name}.json`)).json();
  const [nearSteps, farSteps, cover, canopy, footprints, water, roads] = await Promise.all([bytes('near'), bytes('far'), bytes('cover'),
    bytes('canopy'), bytes('buildings'), json('water') as Promise<Water>, json('roads') as Promise<{ classes: string[]; roads: number[][] }>]);
  const count = SIZE * SIZE, [cx, cz] = meta.centre;
  if (cover.length !== 2 * count || canopy.length !== count) throw Error(`${id} 地表資料大小不符`);
  const ring = (step: number, heights: Float32Array, classes: Uint8Array): Grid =>
    ({ step, x0: cx - HALF * step, z0: cz - HALF * step, heights, cover: classes });
  const near = ring(NEAR, decodeGrid(nearSteps, meta.near.base, .1), cover.subarray(0, count));
  const far = ring(FAR, decodeGrid(farSteps, meta.far.base, 1), cover.subarray(count));
  return {
    meta, near, far, canopy, water,
    buildings: decodeBuildings(footprints, cx, cz),
    roads: roads.roads.map(([kind, width, flags, ...line]) =>
      ({ kind: roads.classes[kind], width, bridge: (flags & 1) > 0, tunnel: (flags & 2) > 0, line })),
    heightAt(x, z) {
      const [grid, step] = Math.max(Math.abs(x - cx), Math.abs(z - cz)) <= HALF * NEAR ? [near, NEAR] : [far, FAR];
      return bilinear(grid.heights, (x - cx) / step + HALF, (z - cz) / step + HALF);
    },
    coverAt(x, z) {
      const [grid, step] = Math.max(Math.abs(x - cx), Math.abs(z - cz)) <= HALF * NEAR ? [near, NEAR] : [far, FAR];
      return nearest(grid.cover, (x - cx) / step + HALF, (z - cz) / step + HALF);
    },
    canopyAt(x, z) {
      const u = (x - cx) / NEAR + HALF, v = (z - cz) / NEAR + HALF;
      return u < 0 || v < 0 || u > SIZE - 1 || v > SIZE - 1 ? 0 : bilinear(canopy, u, v);
    },
  };
}
