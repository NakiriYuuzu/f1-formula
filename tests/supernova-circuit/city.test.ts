import { expect, test } from 'bun:test';
import { getLayout } from '../../src/data/tracks';
import { COVER } from '../../src/geo';
import { layTown, WALL_WORDS, type Town } from '../../src/supernova/city';
import { areaOf, convexPieces, inset, reversed } from '../../src/supernova/city/outline';
import { ROW_FLOATS, seatsOf } from '../../src/supernova/city/stands';
import { buildLayout } from '../../src/supernova/circuit/catalog';
import { groundOf } from '../../src/supernova/circuit/ground';
import { siteOf } from '../../src/supernova/circuit/site';
import { buildWorld } from '../../src/supernova/circuit/world';
import { inRangeS } from '../../src/track/loop';
import { poseAt, projectToTrack } from '../../src/track/project';
import { landOf } from './land';

const floats = (words: Uint32Array<ArrayBuffer>) => new Float32Array(words.buffer);
/** Both ends and the foot of every wall. */
function* wallsOf({ walls }: Town) {
  const at = floats(walls);
  for (let w = 0; w < at.length; w += WALL_WORDS) yield at.subarray(w, w + 6);
}

test('Melbourne has its surveyed buildings instead of placeholder lakes, stands on the lake shore and keeps the lap clear', async () => {
  const track = buildLayout('melbourne'), land = await landOf(track), ground = groundOf(land.data);
  expect(buildWorld(track, 'practice', ground).some(p => p.name.endsWith('-lake:water'))).toBe(false);
  // Albert Park Lake lies inside the lap.
  const middle = [(track.bounds.minX + track.bounds.maxX) / 2, (track.bounds.minZ + track.bounds.maxZ) / 2];
  let water = 0;
  for (let i = -20; i <= 20; i++) for (let j = -20; j <= 20; j++) water += +(ground.coverAt(middle[0] + 20 * i, middle[1] + 20 * j) === COVER.water);
  expect(water).toBeGreaterThan(200);

  const town = layTown(track, land);
  let nearest = Infinity, corners = 0, hanging = 0;
  for (const [ax, az, bx, bz, bottom] of wallsOf(town)) for (const [x, z] of [[ax, az], [bx, bz]]) {
    if (x < track.bounds.minX - 50 || x > track.bounds.maxX + 50 || z < track.bounds.minZ - 50 || z > track.bounds.maxZ + 50) continue;
    const { lateral, halfWidth } = projectToTrack(track, x, z);
    nearest = Math.min(nearest, Math.abs(lateral) - halfWidth);
    corners++;
    hanging += +(bottom - ground.heightAt(x, z) > -.9);
  }
  expect(corners).toBeGreaterThan(500);
  expect(nearest).toBeGreaterThan(4);
  // Walls start in the ground, except those over a passage or over the roof of a lower neighbour.
  expect(hanging / corners).toBeLessThan(.05);
}, 30000);

test('the cells of a town hold every wall and triangle once, all of it is finite, and nobody sits on the lap', async () => {
  const track = buildLayout('monza'), town = layTown(track, await landOf(track));
  let next = 0;
  for (const { walls: [first, count] } of town.cells) { expect(first).toBe(next); next += count; }
  expect(next).toBe(town.walls.length / WALL_WORDS);
  expect(next).toBeGreaterThan(100);
  expect(town.cells.reduce((n, { roofs, details }) => n + roofs[1] + details[1], 0)).toBe(town.indices.length);
  expect(floats(town.vertices).every((v, i) => i % 5 > 2 || Number.isFinite(v))).toBe(true);
  expect(town.indices.every(i => i < town.vertices.length / 5)).toBe(true);
  const seats = seatsOf(town);
  expect(seats.length).toBeGreaterThan(5000);
  for (const { x, y, z, yaw } of seats.filter((_, i) => i % 40 === 0)) {
    const { s, lateral, halfWidth, height } = projectToTrack(track, x, z), away = Math.abs(lateral) - halfWidth, there = poseAt(track, s, 0);
    expect(away).toBeGreaterThan(4);
    expect(Math.abs(y - height)).toBeLessThan(30);
    // They look at the lap.
    if (away < 40) expect(Math.sin(yaw) * (there.x - x) + Math.cos(yaw) * (there.z - z)).toBeGreaterThan(0);
  }
}, 30000);

test('nothing of Monaco stands in its tunnel or on the road, and the hotel over the tunnel is there', async () => {
  const track = buildLayout('monaco'), town = layTown(track, await landOf(track)), { frame, tunnels } = siteOf(track).ctx;
  let over = 0;
  for (const [ax, az, bx, bz, bottom, top] of wallsOf(town)) for (let k = 0, n = Math.ceil(Math.hypot(bx - ax, bz - az) / 3); k <= n; k++) {
    const x = ax + (bx - ax) * k / n, z = az + (bz - az) * k / n, at = frame.nearestWithin(x, z, 20);
    if (!at || Math.abs(at.lateral) > frame.occupiedTo(at.index, Math.sign(at.lateral) || 1) - .3) continue;
    const road = track.py[at.index];
    expect(bottom > road + 5 || top < road).toBe(true);
    over += +(bottom > road + 5 && tunnels.some(({ s0, s1 }) => inRangeS(track, track.s[at.index], s0, s1)));
  }
  expect(over).toBeGreaterThan(5);
}, 30000);

test('Suzuka has its wheel by the final corner', async () => {
  const track = buildLayout('suzuka'), land = await landOf(track), at = floats(layTown(track, land).vertices), i = Math.round(.942 * track.count);
  const x = track.px[i] - 89 * track.rx[i], z = track.pz[i] - 89 * track.rz[i], ground = groundOf(land.data).heightAt(x, z);
  let top = 0;
  for (let v = 0; v < at.length; v += 5) if (Math.hypot(at[v] - x, at[v + 2] - z) < 10) top = Math.max(top, at[v + 1] - ground);
  expect(top).toBeGreaterThan(45);
  expect(top).toBeLessThan(65);
}, 30000);

for (const id of ['mirage-sands', 'isola-verde']) test(`${id}: villages stand around the lap, in the desert each in its palms`, async () => {
  const track = getLayout(id), land = await landOf(track), { trees, plants } = land.woods, at = floats(trees), homes = [...wallsOf(layTown(track, land))];
  expect(homes.length).toBeGreaterThan(200);
  if (track.def.biome !== 'desert') return;
  const palms = Array.from({ length: trees.length / 4 }, (_, i) => 4 * i).filter(i => plants[(trees[i + 3] >>> 19) & 31].name === 'datePalm');
  expect(homes.filter(([x, z]) => palms.some(i => Math.hypot(at[i] - x, at[i + 1] - z) < 40)).length / homes.length).toBeGreaterThan(.9);
}, 30000);

for (const id of ['istanbul', 'indianapolis']) test(`${id}: the main stand rises away from the start straight`, async () => {
  const track = buildLayout(id), { rows: seats } = layTown(track, await landOf(track)), rows: [away: number, height: number][] = [];
  for (let r = 0; r < seats.length; r += ROW_FLOATS) {
    const { s, lateral, halfWidth } = projectToTrack(track, (seats[r] + seats[r + 2]) / 2, (seats[r + 1] + seats[r + 3]) / 2), away = Math.abs(lateral) - halfWidth;
    if (Math.min(s, track.length - s) < 80 && away < 70) rows.push([away, seats[r + 4]]);
  }
  expect(rows.length).toBeGreaterThan(50);
  const heights = rows.map(([, height]) => height), low = Math.min(...heights), high = Math.max(...heights), mean = (some: typeof rows) => some.reduce((sum, [away]) => sum + away, 0) / some.length;
  expect(mean(rows.filter(([, height]) => height > high - 2)) - mean(rows.filter(([, height]) => height < low + 2))).toBeGreaterThan(8);
}, 30000);

test('an outline splits into convex pieces of the same area, and a roof set back past its middle is refused', () => {
  const ring = reversed([0, 0, 20, 0, 20, 10, 10, 10, 10, 30, 0, 30]), slab = reversed([0, 0, 20, 0, 20, 10, 0, 10]);
  const pieces = convexPieces(ring)!;
  expect(pieces).toHaveLength(2);
  expect(pieces.reduce((sum, piece) => sum + areaOf(piece.ring), 0)).toBeCloseTo(areaOf(ring));
  expect(areaOf(inset(slab, 2)!)).toBeCloseTo(16 * 6);
  expect(inset(slab, 6)).toBeUndefined();
});
