/** Grandstands: rows of seats behind the barriers and in the outlines of the survey, with the people in them as one record a row. */
import type { BuiltTrack } from '../../core/types';
import type { SceneryContext } from '../../render/track/context';
import type { TrackFrame } from '../../render/track/trackFrame';
import type { Ground } from '../circuit/ground';
import { standAt } from '../circuit/site';
import { areaOf, centreOf, inside, outward, type Ring } from './outline';
import { paint, type P3, type Solid } from './solid';

/** 32 bit words of a row of people: ends (x, z, x, z), height of the seats, metres along the stand, look, spare. See wgsl/crowd.wgsl. */
export const ROW_WORDS = 8;
/** Depth of a row (m). */
const STEP = .82;

/** Where the supporters of one side sit in most places, by circuit. */
const FANS: Record<string, string> = { monza: 'c8102e', imola: 'c8102e', mugello: 'c8102e', zandvoort: 'ff7a00', spa: 'ff7a00', spielberg: 'ff7a00', 'mexico-city': '0b7a4b', interlagos: 'f2c200', silverstone: 'f28a1e', melbourne: 'f28a1e', barcelona: '1a7f6b', bahrain: 'e8e8e6', jeddah: 'e8e8e6', lusail: 'e8e8e6' };

export interface Stand {
  /** Points along the front row, the lap on the left of the way from one to the next. */
  front: Ring;
  /** Unit vectors away from the lap at those points, longer in corners. */
  back: Ring;
  /** Height of the ground under the points and of the first row. */
  ground: number[];
  first: number;
  rows: number;
  rise: number;
  roof: boolean;
  /** Whether a place is on the stand: the outline may cut rows short. */
  holds?(x: number, z: number): boolean;
}

const asBits = (v: number) => new Uint32Array(Float32Array.of(v).buffer)[0];
const rgb565 = (hex: string) => { const v = parseInt(hex, 16); return v >> 19 << 11 | (v >> 10 & 63) << 5 | v >> 3 & 31; };

export function drawStand(solid: Solid, people: number[], { front, back, ground, first, rows, rise, roof, holds }: Stand, id: string, seed: number, colours: { seats: string; trim: string }, detailed = true) {
  const n = front.length / 2, seats = paint(colours.seats, 'seats'), concrete = paint('b3b0a8', 'concrete'), steel = paint('d9dbdb', 'steel'), dark = paint('4c5357', 'steel'), cladding = paint('c9cccb', 'cladding'), sheet = paint('e4e5e2', 'sheet'), trim = paint(colours.trim);
  const depth = rows * STEP, last = first + (rows - 1) * rise;
  const at = (i: number, d: number, y: number): P3 => [front[2 * i] + back[2 * i] * d, y, front[2 * i + 1] + back[2 * i + 1] * d];
  let along = 0;
  for (let i = 0; i + 1 < n; i++) {
    const j = i + 1, length = Math.hypot(front[2 * j] - front[2 * i], front[2 * j + 1] - front[2 * i + 1]), low = Math.min(ground[i], ground[j]) - 1;
    // The walk before the first row, with its wall and rail.
    solid.face([at(i, -1.7, low), at(i, -1.7, first), at(j, -1.7, first), at(j, -1.7, low)].reverse(), concrete);
    solid.face([at(i, -1.7, first), at(j, -1.7, first), at(j, 0, first), at(i, 0, first)].reverse(), concrete);
    solid.face([at(i, -1.72, first - .75), at(i, -1.72, first - .05), at(j, -1.72, first - .05), at(j, -1.72, first - .75)].reverse(), trim);
    if (detailed) for (const h of [.55, 1.05]) solid.beam(at(i, -1.62, first + h), at(j, -1.62, first + h), .05, .05, steel);
    let top = -1;
    for (let r = 0; r < rows; r++) {
      const y = first + r * rise, a = at(i, (r + .5) * STEP, y), b = at(j, (r + .5) * STEP, y);
      if (holds && !holds((a[0] + b[0]) / 2, (a[2] + b[2]) / 2)) { if (top >= 0) break; continue; }
      top = r;
      if (detailed) {
        solid.face([at(i, r * STEP, y - rise), at(i, r * STEP, y), at(j, r * STEP, y), at(j, r * STEP, y - rise)].reverse(), concrete);
        solid.face([at(i, r * STEP, y), at(j, r * STEP, y), at(j, (r + 1) * STEP, y), at(i, (r + 1) * STEP, y)].reverse(), concrete);
        solid.face([at(i, (r + .62) * STEP, y + .42), at(i, (r + .78) * STEP, y + .84), at(j, (r + .78) * STEP, y + .84), at(j, (r + .62) * STEP, y + .42)].reverse(), seats);
      } else if (r === 0) solid.face([at(i, 0, y), at(j, 0, y), at(j, depth, last), at(i, depth, last)].reverse(), seats);
      const p = at(i, (r + .52) * STEP, y), q = at(j, (r + .52) * STEP, y);
      people.push(asBits(p[0]), asBits(p[2]), asBits(q[0]), asBits(q[2]), asBits(y), asBits(along), (rgb565(FANS[id] ?? '2a4d8f') | (seed * 31 + r * 7) % 256 << 16 | (FANS[id] ? 120 : 30) << 24) >>> 0, 0);
    }
    if (top < 0) { along += length; continue; }
    const rear = (top + 1) * STEP, high = first + top * rise;
    // The back, open below on columns.
    const deck = Math.max(low + 1, high - 3.2);
    solid.face([at(i, rear, deck), at(j, rear, deck), at(j, rear, high + 1.2), at(i, rear, high + 1.2)].reverse(), cladding);
    solid.face([at(i, rear, high + 1.2), at(i, rear, deck), at(j, rear, deck), at(j, rear, high + 1.2)].reverse(), cladding);
    solid.face([at(i, 0, first - .35), at(j, 0, first - .35), at(j, rear, high - .35), at(i, rear, high - .35)], concrete);
    if (detailed || i % 2 === 0) {
      solid.beam(at(i, rear - .3, low), at(i, rear - .3, roof ? high + 4.9 : high + 1), .42, .42, dark);
      solid.beam(at(i, rear * .45, low), at(i, rear * .45, first + top * .45 * rise - .4), .4, .4, concrete);
    }
    if (roof) {
      const tall = high + 4.6, lift = .055 * rear, edge = -1.2, over = rear + .8;
      solid.face([at(i, over, tall), at(j, over, tall), at(j, edge, tall + lift + .3), at(i, edge, tall + lift + .3)], sheet);
      solid.face([at(i, over, tall - .22), at(i, edge, tall + lift), at(j, edge, tall + lift), at(j, over, tall - .22)], sheet);
      solid.face([at(i, edge, tall + lift - .2), at(j, edge, tall + lift - .2), at(j, edge, tall + lift + .3), at(i, edge, tall + lift + .3)].reverse(), trim);
      solid.face([at(i, edge + .6, tall + lift - .06), at(j, edge + .6, tall + lift - .06), at(j, edge + .9, tall + lift - .06), at(i, edge + .9, tall + lift - .06)], paint('fff0d8', 'neon'));
      if (detailed) {
        solid.beam(at(i, over - .6, tall - .6), at(i, edge + .4, tall + lift - .25), .16, .5, steel);
        solid.beam(at(i, rear - .3, high + 1.6), at(i, rear * .55, tall + lift * .4 - .3), .14, .14, steel);
      }
    }
    // Its two ends.
    for (const [k, turn] of [[i, i === 0], [j, j === n - 1]] as const) if (turn) {
      const side = [at(k, -1.7, low), at(k, rear, low), at(k, rear, high + 1.2), at(k, rear - STEP, high + 1.2), at(k, 0, first + .9), at(k, -1.7, first + .9)];
      solid.face(k === i ? side : side.reverse(), cladding);
    }
    along += length;
  }
}

/** The stands the game plans beside the lap, opposite the pits and where the circuit has them, but not where the survey has one. */
export function plannedStands(track: BuiltTrack, ctx: SceneryContext, heightAt: Ground['heightAt'], taken: (x: number, z: number) => boolean) {
  const { frame } = ctx, stands: Stand[] = [], every = Math.max(2, Math.round(10 / track.spacing)), count = Math.floor(track.count / every), seated = [new Uint8Array(track.count), new Uint8Array(track.count)];
  for (const side of [-1, 1]) {
    const free = (k: number) => {
      const i = k * every % track.count;
      if (track.deck[i] || !standAt(ctx, i, side)) return false;
      const lateral = side * (frame.occupiedTo(i, side) + 9), x = track.px[i] + lateral * track.rx[i], z = track.pz[i] + lateral * track.rz[i];
      return frame.isClear(x, z, 7) && !taken(x, z) && !ctx.exclusions.some(e => Math.hypot(x - e.x, z - e.z) < 7 + e.r);
    };
    let start = 0;
    while (start < count && free(start)) start++;
    for (let k = 1, run: number[] = []; k <= count; k++) {
      const n = (start + k) % count;
      if (k < count && free(n)) { run.push(n * every % track.count); if (run.length < 14) continue; }
      if (run.length > 1) {
        stands.push(alongLap(track, frame, run, side, heightAt, stands.length));
        for (const i of run) for (let d = -every; d <= every; d++) seated[+(side > 0)][(i + d + track.count) % track.count] = 1;
      }
      run = run.length >= 14 && k < count ? [run[run.length - 1]] : [];
    }
  }
  return { stands, at: (i: number, side: number) => seated[+(side > 0)][i] > 0 };
}
function alongLap(track: BuiltTrack, frame: TrackFrame, run: number[], side: number, heightAt: Ground['heightAt'], n: number): Stand {
  // The lap lies on the left of the way along the front.
  const order = side > 0 ? run : [...run].reverse(), front: number[] = [], back: number[] = [], ground: number[] = [], reach = Math.max(...run.map(i => frame.occupiedTo(i, side))) + 3.4;
  let level = -Infinity;
  for (const i of order) {
    const nx = side * track.rx[i], nz = side * track.rz[i], x = track.px[i] + nx * reach, z = track.pz[i] + nz * reach;
    front.push(x, z);
    back.push(nx, nz);
    ground.push(heightAt(x + nx * 6, z + nz * 6));
    level = Math.max(level, track.py[i]);
  }
  return { front, back, ground, first: level + 1.7, rows: 17, rise: .44, roof: n % 5 !== 3 };
}

/** A stand of the survey: rows rise from the side that looks at the lap. Undefined for shapes that are no stand. */
export function surveyedStand(ring: Ring, height: number, lap: readonly [number, number], heightAt: Ground['heightAt'], named: boolean): Stand | undefined {
  // The front: the chain of edges that face the lap.
  const n = ring.length / 2, faces = Array.from({ length: n }, (_, k) => {
    const [nx, nz, length] = outward(ring, 2 * k), j = (2 * k + 2) % ring.length, mx = (ring[2 * k] + ring[j]) / 2, mz = (ring[2 * k + 1] + ring[j + 1]) / 2, d = Math.hypot(lap[0] - mx, lap[1] - mz) || 1;
    return { length, facing: (nx * (lap[0] - mx) + nz * (lap[1] - mz)) / d };
  });
  let best = [0, 0], most = 0;
  for (let k = 0; k < n; k++) if (faces[k].facing > .35 && faces[(k + n - 1) % n].facing <= .35) {
    let c = 0, length = 0;
    while (c < n && faces[(k + c) % n].facing > .35) length += faces[(k + c++) % n].length;
    if (length > most) { most = length; best = [k, c]; }
  }
  if (most < 7) return;
  const area = areaOf(ring), depth = Math.min(34, area / most);
  if (depth < 3) return;
  // From the corner where the front ends back to its start: the lap is then on the left.
  const corners = Array.from({ length: best[1] + 1 }, (_, c) => 2 * ((best[0] + c) % n)).reverse(), front: number[] = [], back: number[] = [], ground: number[] = [];
  for (let c = 0; c + 1 < corners.length; c++) {
    const [ax, az, bx, bz] = [ring[corners[c]], ring[corners[c] + 1], ring[corners[c + 1]], ring[corners[c + 1] + 1]], steps = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 10));
    for (let k = c ? 1 : 0; k <= steps; k++) front.push(ax + (bx - ax) * k / steps, az + (bz - az) * k / steps);
  }
  const m = front.length / 2;
  let level = -Infinity;
  for (let i = 0; i < m; i++) {
    const a = Math.max(0, i - 1), b = Math.min(m - 1, i + 1), dx = front[2 * b] - front[2 * a], dz = front[2 * b + 1] - front[2 * a + 1], l = Math.hypot(dx, dz) || 1;
    back.push(-dz / l, dx / l);
    const h = heightAt(front[2 * i], front[2 * i + 1]);
    ground.push(Math.min(h, heightAt(front[2 * i] - dz / l * depth, front[2 * i + 1] + dx / l * depth)));
    level = Math.max(level, h);
  }
  // The line starts 1.8 m inside the outline: the walk before the seats.
  for (let i = 0; i < m; i++) { front[2 * i] += back[2 * i] * 1.8; front[2 * i + 1] += back[2 * i + 1] * 1.8; }
  const rows = Math.max(3, Math.floor((depth - 2) / STEP)), roof = named && height > 9 && rows > 9, tall = Math.max(2.4, height - (roof ? 5.4 : 1.2));
  const rise = Math.max(.2, Math.min(.55, (tall - 1.2) / rows));
  return { front, back, ground, first: level + 1.2, rows, rise, roof, holds: n > 5 ? (x, z) => inside(ring, x, z) : undefined };
}

/** A stadium: a ring of tiers under a roof around a pitch. */
export function drawStadium(solid: Solid, people: number[], ring: Ring, height: number, low: number, id: string, seed: number, look: { wall: string; roof: string; seats: string }) {
  const [cx, cz] = centreOf(ring), n = ring.length / 2, size = Math.sqrt(areaOf(ring) / Math.PI);
  // Rings drawn together towards the middle: outside, edge of the roof, front row.
  const shrink = (metres: number) => { const s = Math.max(.12, 1 - metres / size); return Array.from({ length: n }, (_, i): [number, number] => [cx + (ring[2 * i] - cx) * s, cz + (ring[2 * i + 1] - cz) * s]); };
  const outer = shrink(0), lip = shrink(Math.min(34, size * .36)), pit = shrink(Math.min(46, size * .5)), top = low + height, wall = paint(look.wall, 'cladding'), roof = paint(look.roof, 'sheet'), seats = paint(look.seats, 'seats');
  const p = (r: [number, number][], i: number, y: number): P3 => [r[i % n][0], y, r[i % n][1]];
  for (let i = 0; i < n; i++) {
    const j = i + 1;
    solid.face([p(outer, i, low - 2), p(outer, j, low - 2), p(outer, j, top), p(outer, i, top)], wall);
    solid.face([p(outer, i, top), p(outer, j, top), p(lip, j, top + height * .1), p(lip, i, top + height * .1)], roof);
    solid.face([p(outer, i, top - 1), p(lip, i, top + height * .1 - .8), p(lip, j, top + height * .1 - .8), p(outer, j, top - 1)], paint('8b9093', 'steel'));
    solid.face([p(lip, i, top + height * .1 - .8), p(lip, i, top + height * .1), p(lip, j, top + height * .1), p(lip, j, top + height * .1 - .8)], paint('fff4e0', 'neon'));
    solid.face([p(outer, i, top - height * .22), p(outer, j, top - height * .22), p(pit, j, low + 1.5), p(pit, i, low + 1.5)], seats);
    const rows = Math.min(24, Math.floor(height * 1.1));
    for (let r = 0; r < rows; r++) {
      const s = (r + .5) / rows, a = [0, 1].map(k => pit[(i) % n][k] + (outer[i % n][k] - pit[i % n][k]) * s), b = [0, 1].map(k => pit[j % n][k] + (outer[j % n][k] - pit[j % n][k]) * s);
      people.push(asBits(b[0]), asBits(b[1]), asBits(a[0]), asBits(a[1]), asBits(low + 1.5 + (height * .78 - 1.5) * s), asBits(i * 11), (rgb565(FANS[id] ?? '2a4d8f') | (seed + r * 7) % 256 << 16 | 40 << 24) >>> 0, 0);
    }
  }
  solid.level(pit.flat(), [], low + .3, paint('4f7a38'));
}
