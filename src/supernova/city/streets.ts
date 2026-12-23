/** Street lamps, the light they throw on the ground, and the bridges of the roads around the lap. */
import type { BuiltTrack } from '../../core/types';
import { COVER, SIZE } from '../../geo';
import type { TrackFrame } from '../../render/track/trackFrame';
import type { Ground, GroundData } from '../circuit/ground';
import type { LandMaps } from '../circuit/landMaps';
import { paint, type P3, type Solid } from './solid';

/** Metres between lamps, and height of their posts, by kind of road. Others have none. */
const LAMPS: Partial<Record<string, readonly [spacing: number, height: number]>> = {
  motorway: [42, 11], trunk: [38, 11], primary: [34, 10], secondary: [33, 9], tertiary: [33, 8], residential: [36, 6.5], unclassified: [40, 7], living_street: [30, 5], pedestrian: [26, 4.5], service: [52, 6] };
/** Posts stand up to this far from the lap. Beyond, only their light is drawn (m). */
export const POSTS = 420;
/** What the ground and the trees under full street light get of it. Its colour lies between sodium and white lamps. */
export const STREET_LIGHT = [2.5, 1.95, 1.35] as const;
/** Lights of the country beyond the near survey, at most. */
const DISTANT = 60000;

/** Four numbers a lamp: x, height of the head, z, and height of the post above the ground + 100 * direction in 64ths of a turn + 10000 * colour (0 sodium, 1 white). Without a post: 0 high. */
export interface Lamps { near: Float32Array<ArrayBuffer>; far: Float32Array<ArrayBuffer> }

const chance = (x: number, z: number) => { const n = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return n - Math.floor(n); };

export interface Deck { ends: [number, number, number, number]; line: number[]; heights: number[]; width: number; kind: string }

/** Bridges: from the ground at one end to the ground at the other, humped where water or another road needs room below. */
export function decksOf({ roads, scale }: GroundData, ground: Ground, track: BuiltTrack, frame: TrackFrame): Deck[] {
  const decks: Deck[] = [];
  for (const { bridge, line, width, kind } of roads) {
    if (!bridge || line.length < 4) continue;
    // Points every 12 m at most.
    const points: number[] = [], at: number[] = [0];
    for (let i = 0; i + 3 < line.length; i += 2) {
      const ax = line[i] / scale, az = line[i + 1] / scale, bx = line[i + 2] / scale, bz = line[i + 3] / scale, steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 12));
      for (let k = i ? 1 : 0; k <= steps; k++) {
        const x = ax + (bx - ax) * k / steps, z = az + (bz - az) * k / steps;
        if (points.length) at.push(at[at.length - 1] + Math.hypot(x - points[points.length - 2], z - points[points.length - 1]));
        points.push(x, z);
      }
    }
    const n = points.length / 2, length = at[n - 1];
    if (length < 8) continue;
    const start = ground.heightAt(points[0], points[1]), end = ground.heightAt(points[2 * n - 2], points[2 * n - 1]);
    // Where it crosses the lap a lorry must fit under it, and a road beside the lap is not a bridge over it.
    let lift = 0, blocked = false;
    const heights = at.map((s, i) => {
      const x = points[2 * i], z = points[2 * i + 1], straight = start + (end - start) * s / length, near = frame.nearestWithin(x, z, 40), hump = 4 * s / length * (1 - s / length);
      if (near && !frame.isClear(x, z, 2 + width / 2)) {
        if (hump < .3) blocked = true; else lift = Math.max(lift, (track.py[near.index] + 7.5 - straight) / hump);
      }
      lift = Math.max(lift, hump > .5 ? (ground.heightAt(x, z) + 4.5 - straight) / hump * +(Math.abs(end - start) < 6) * +(length > 40) : 0);
      return straight;
    });
    if (blocked || lift > 14) continue;
    decks.push({ ends: [start, end, 0, 0], line: points, width: Math.max(width, 4), kind, heights: heights.map((h, i) => h + lift * 4 * at[i] / length * (1 - at[i] / length) + .12) });
  }
  return decks;
}

/** `free` tells whether something may stand at a place. */
export function drawDeck(solid: Solid, { line, heights, width }: Deck, heightAt: Ground['heightAt'], free: (x: number, z: number) => boolean, detail: boolean) {
  const n = heights.length, tar = paint('4a4c4f', 'roofing'), concrete = paint('a8a49b', 'concrete'), rail = paint('8f9497', 'steel'), half = width / 2 + .6;
  const side = (i: number, u: number, y: number): P3 => {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), dx = line[2 * b] - line[2 * a], dz = line[2 * b + 1] - line[2 * a + 1], l = Math.hypot(dx, dz) || 1;
    return [line[2 * i] - dz / l * u, heights[i] + y, line[2 * i + 1] + dx / l * u];
  };
  // A pier at every second point, or where the lap passes below, at the last one before it and the first one after.
  const feet = Array.from({ length: n }, (_, i) => (width > 9 ? [-width * .3, width * .3] : [0]).map(u => side(i, u, -1.25))), clear = feet.map(at => at.every(([x, , z]) => free(x, z)));
  for (let i = 0; i + 1 < n; i++) {
    const j = i + 1;
    solid.face([side(i, -half, 0), side(i, half, 0), side(j, half, 0), side(j, -half, 0)], tar);
    solid.face([side(j, -half + .8, -1.3), side(j, half - .8, -1.3), side(i, half - .8, -1.3), side(i, -half + .8, -1.3)], concrete);
    for (const s of [-1, 1]) {
      const p = [side(i, s * half, .85), side(j, s * half, .85), side(j, s * half, -.35), side(i, s * half, -.35)];
      solid.face(p, concrete);
      solid.face([side(i, s * half, -.35), side(j, s * half, -.35), side(j, s * (half - .8), -1.3), side(i, s * (half - .8), -1.3)], concrete);
      if (detail) {
        solid.face([side(i, s * (half - .25), .85), side(j, s * (half - .25), .85), side(j, s * (half - .25), 0), side(i, s * (half - .25), 0)], concrete);
        solid.face([side(i, s * half, .85), side(j, s * half, .85), side(j, s * (half - .25), .85), side(i, s * (half - .25), .85)], concrete);
        solid.beam(side(i, s * (half - .12), 1.2), side(j, s * (half - .12), 1.2), .07, .07, rail);
      }
    }
    if (clear[i] && (i % 2 === 1 || (i > 0 && !clear[i - 1]) || !clear[j])) {
      const [x, y, z] = side(i, 0, -1.25), low = heightAt(x, z);
      if (y - low > 2.5) for (const [px, , pz] of feet[i]) solid.round(px, pz, [[.65, low - 1], [.65, y]], detail ? 10 : 5, concrete);
    }
  }
}

/** `distance` tells how far a place is from the lap. Up to `always` every road has lamps, further out those between houses. */
export function lampsOf(data: GroundData, ground: Ground, frame: TrackFrame, distance: (x: number, z: number) => number, always: number, decks: readonly Deck[]) {
  const { near, far, cover, roads, scale } = data, count = SIZE * SIZE;
  // Where people live: houses within a block or two.
  const blocks = new Uint8Array(80 * 80), block = (x: number, z: number) => {
    const i = Math.floor((x - near.x0) / (SIZE * near.step) * 80), j = Math.floor((z - near.z0) / (SIZE * near.step) * 80);
    return i < 0 || j < 0 || i > 79 || j > 79 ? -1 : j * 80 + i;
  };
  for (const { ring } of data.buildings) { const k = block(ring[0] / scale, ring[1] / scale); if (k >= 0 && blocks[k] < 255) blocks[k]++; }
  const lived = (x: number, z: number) => { const k = block(x, z); return k < 0 ? 0 : blocks[k]; };
  const light = new Float32Array(count), close: number[] = [], away: number[] = [];
  function lamp(x: number, y: number, z: number, height: number, turn: number, white: number) {
    const d = distance(x, z), u = (x - near.x0) / near.step, v = (z - near.z0) / near.step;
    (d < POSTS ? close : away).push(x, y + height, z, (d < POSTS ? height : 0) + 100 * Math.round((turn / (2 * Math.PI) % 1 + 1) % 1 * 64) + 10000 * white);
    const reach = 1.4 + height * .16;
    for (let j = Math.max(0, Math.ceil(v - 2 * reach)); j <= Math.min(SIZE - 1, v + 2 * reach); j++) for (let i = Math.max(0, Math.ceil(u - 2 * reach)); i <= Math.min(SIZE - 1, u + 2 * reach); i++) {
      light[j * SIZE + i] += .42 * Math.exp(-((i - u) ** 2 + (j - v) ** 2) / (reach * reach) * 1.6);
    }
  }
  const bridges = new Map(decks.map(deck => [deck.line[0] + deck.line[1] * 7919, deck]));
  for (const { kind, line, width, tunnel, bridge } of roads) {
    const post = LAMPS[kind];
    if (!post || tunnel) continue;
    const [spacing, height] = post, major = height >= 9, both = width >= 14, deck = bridge ? bridges.get(line[0] / scale + line[1] / scale * 7919) : undefined;
    if (bridge && !deck) continue;
    let left = spacing * chance(line[0], line[1]), n = 0;
    for (let i = 0; i + 3 < line.length; i += 2) {
      const ax = line[i] / scale, az = line[i + 1] / scale, dx = line[i + 2] / scale - ax, dz = line[i + 3] / scale - az, length = Math.hypot(dx, dz);
      for (; left < length; left += spacing) {
        const mx = ax + dx * left / length, mz = az + dz * left / length, houses = lived(mx, mz);
        n++;
        if (houses < (major ? 1 : kind === 'service' ? 5 : 2) && distance(mx, mz) >= always) continue;
        for (const side of both ? [1, -1] : [n % 2 ? 1 : -1]) {
          const off = side * (width / 2 + .7), x = mx - dz / length * off, z = mz + dx / length * off;
          if (!frame.isClear(x, z, 4)) continue;
          const y = deck ? deck.heights[Math.min(deck.heights.length - 1, Math.round((n - 1) * spacing / 12))] : ground.heightAt(x, z);
          lamp(x, y, z, height, Math.atan2(dz * side, -dx * side), +(major ? chance(x, z) < .75 : chance(line[0], line[1] + 3) < .45));
        }
      }
      left -= length;
    }
  }
  // Towns beyond the near survey are a carpet of lights.
  const carpet: number[] = [], towns: number[] = [], half = (SIZE - 1) * near.step / 2, mx = near.x0 + half, mz = near.z0 + half;
  for (let k = 0; k < count; k++) {
    const x = far.x0 + k % SIZE * far.step, z = far.z0 + Math.floor(k / SIZE) * far.step;
    if (cover[1][k] === COVER.built && Math.max(Math.abs(x - mx), Math.abs(z - mz)) > half) towns.push(k);
  }
  const every = Math.max(1, towns.length / DISTANT);
  for (let q = 0; q < towns.length; q += every) {
    const k = towns[Math.floor(q)], x = far.x0 + (k % SIZE + chance(k, 1) - .5) * far.step, z = far.z0 + (Math.floor(k / SIZE) + chance(k, 2) - .5) * far.step;
    carpet.push(x, ground.heightAt(x, z) + 8, z, 10000 * +(chance(k, 3) < .4));
  }
  const farLight = new Float32Array(count);
  for (const k of towns) farLight[k] = .1 + .16 * chance(k, 5);
  return { lamps: { near: new Float32Array(close), far: new Float32Array([...away, ...carpet]) } satisfies Lamps, light, farLight };
}

/** Puts the light of the street lamps into the spare channel of the tint, which wgsl/terrain.wgsl reads at night. */
export function lightGround({ tint }: LandMaps, light: readonly Float32Array[]) {
  tint.forEach(({ width, mips }, ring) => mips.forEach((data, level) => {
    const size = width >> level, from = light[ring];
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
      let sum = 0;
      if (!level) sum = from[Math.min(j, SIZE - 1) * SIZE + Math.min(i, SIZE - 1)];
      else { const above = mips[level - 1], w = width >> level - 1, k = 4 * (2 * j * w + 2 * i) + 3; sum = (above[k] + above[k + 4] + above[k + 4 * w] + above[k + 4 * w + 4]) / 1020; }
      data[4 * (j * size + i) + 3] = Math.round(255 * Math.min(1, sum));
    }
  }));
}
