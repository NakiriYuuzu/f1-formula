import { expect, test } from 'bun:test';
import { TRACK_DEFS, getLayout } from '../../src/data/tracks';
import { SIZE } from '../../src/geo';
import { TrackFrame } from '../../src/render/track/trackFrame';
import { layTown, WALL_WORDS } from '../../src/supernova/city';
import { ROW_WORDS } from '../../src/supernova/city/stands';
import { groundOf, SHOULDER } from '../../src/supernova/circuit/ground';
import { LEVELS, PATCH } from '../../src/supernova/circuit/landMaps';
import type { Land } from '../../src/supernova/circuit/loadGround';
import { siteOf } from '../../src/supernova/circuit/site';
import { installSeasonTracks } from '../../src/supernova/seasonTracks';
import { inRangeS } from '../../src/track/loop';
import { landOf } from './land';

// The layouts that are raced on.
installSeasonTracks();
/** The land of the circuit that the tests are at. */
let here: { id: string; land: Promise<Land> } | undefined;
const landAt = (id: string) => (here = here?.id === id ? here : { id, land: landOf(getLayout(id)) }).land;

test('all 45 circuits are here', () => { expect(TRACK_DEFS).toHaveLength(45); });

for (const { id } of TRACK_DEFS) {
test(`${id}: the ground meets the barriers, stays under the road and has no cracks between its levels`, async () => {
  const track = getLayout(id);
  const { data, maps } = await landAt(id), { corridor, aside, near } = data, ground = groundOf(data);
  const frame = new TrackFrame(track), { tunnels } = siteOf(track).ctx;

  /** Height of the triangles of a level at a place, as terrain.wgsl draws them. */
  function drawn(level: number, x: number, z: number) {
    const field = level < 2 ? corridor : near, step = corridor.step * 2 ** level, u = (x - field.x0) / step, v = (z - field.z0) / step;
    const i = Math.floor(u), j = Math.floor(v), p = u - i, q = v - j, { data: values, width } = maps.heights[level];
    const at = (a: number, b: number) => maps.base[0] + maps.step[0] * values[(j + b) * width + i + a];
    return q >= p ? at(0, 0) + q * (at(0, 1) - at(0, 0)) + p * (at(1, 1) - at(0, 1)) : at(0, 0) + p * (at(1, 0) - at(0, 0)) + q * (at(1, 1) - at(1, 0));
  }
  let feet = 0, off = 0, through = 0, highest = -Infinity;
  for (let i = 0; i < track.count; i += 2) {
    if (track.deck[i] || tunnels.some(t => inRangeS(track, track.s[i], t.s0 - 15, t.s1 + 15))) continue;
    const place = (lateral: number) => [track.px[i] + lateral * track.rx[i], track.pz[i] + lateral * track.rz[i]] as const;
    for (const side of [-1, 1] as const) {
      const [x, z] = place(side * (frame.occupiedTo(i, side) + 1.5));
      if (!frame.isClearOfOther(x, z, 8, i, 40)) continue;
      const above = ground.heightAt(x, z) - track.py[i];
      feet++;
      highest = Math.max(highest, above);
      // Beside water the barrier stands on a quay, which is a mesh of its own.
      const quay = data.walled[Math.round((z - corridor.z0) / corridor.step) * corridor.width + Math.round((x - corridor.x0) / corridor.step)] < 4;
      if (Math.abs(above) > .6 && !quay) off++;
    }
    // Also where a higher part of the lap runs right beside this one.
    for (let lateral = -frame.barrierL[i] + .05; lateral < frame.barrierR[i]; lateral += .7) {
      const [x, z] = place(lateral);
      for (let level = 0; level < 5; level++) if (drawn(level, x, z) > track.py[i] - .02) through++;
    }
  }
  expect(feet).toBeGreaterThan(track.count / 2);
  expect(off / feet).toBeLessThan(.03);
  expect(highest).toBeLessThan(3.5);
  expect(through).toBe(0);

  // Away from the lap a node has the same height in every level that has it: nothing jumps when one level takes over.
  const fine = maps.heights[0], unit = maps.step[0];
  for (const level of [1, 2, 3, 4]) {
    const { data: values, width } = maps.heights[level], every = 2 ** level, i0 = level < 2 ? 0 : Math.round((corridor.x0 - near.x0) / (corridor.step * every));
    const j0 = level < 2 ? 0 : Math.round((corridor.z0 - near.z0) / (corridor.step * every));
    for (let j = 0; j < corridor.depth; j += every * 7) for (let i = 0; i < corridor.width; i += every * 5) {
      if (aside[j * corridor.width + i] < SHOULDER + 3 + 2.5 * Math.SQRT2 * every) continue;
      const a = values[(j / every + j0) * width + i / every + i0], b = fine.data[j * fine.width + i];
      if (Math.abs(a - b) > 1) throw Error(`Level ${level} is ${(a - b) * unit} m off at ${i}, ${j}`);
    }
  }
  // Pieces know how high their ground reaches, so that none in view is left out.
  expect(maps.heights).toHaveLength(LEVELS);
  const { extents, data: values, width } = maps.heights[7], across = (SIZE - 1) / 4 / PATCH;
  expect(extents).toHaveLength(2 * across ** 2);
  const middle = maps.base[1] + maps.step[1] * values[(5 * PATCH + 8) * width + 3 * PATCH + 8], k = 2 * (5 * across + 3);
  expect(middle).toBeGreaterThanOrEqual(extents[k] - maps.step[1]);
  expect(middle).toBeLessThanOrEqual(extents[k + 1] + maps.step[1]);
}, 30000);

test(`${id}: no pier, stand or house stands between the barriers`, async () => {
  const track = getLayout(id), { walls, vertices, indices, people } = layTown(track, await landAt(id)), frame = new TrackFrame(track), { tunnels } = siteOf(track).ctx;
  const [wall, corner, row] = [walls, vertices, people].map(words => new Float32Array(words.buffer)), found = new Set<string>();
  /** The first metres over the road are for the cars, up to the garages. */
  function look(x: number, y: number, z: number, what: string) {
    const near = frame.nearestWithin(x, z, 45);
    if (!near || track.deck[near.index] || tunnels.some(t => inRangeS(track, track.s[near.index], t.s0 - 5, t.s1 + 5))) return;
    const inside = frame.occupiedTo(near.index, near.lateral < 0 ? -1 : 1) - Math.abs(near.lateral), above = y - track.py[near.index];
    if (inside > .3 && above > .2 && above < 5) found.add(`${what} at ${Math.round(track.s[near.index] / 10) * 10} m`);
  }
  // Along the edges in space: a thin column covers nearly nothing of the plan.
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map(k => corner.subarray(5 * indices[t + k], 5 * indices[t + k] + 3));
    if (!frame.nearestWithin(a[0], a[2], 90)) continue;
    const long = Math.max(...[[a, b], [b, c], [c, a]].map(([p, q]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]))), n = Math.min(80, Math.ceil(long / 1.2) || 1);
    for (let p = 0; p <= n; p++) for (let q = 0; q <= n - p; q++) { const [x, y, z] = [0, 1, 2].map(k => a[k] + (b[k] - a[k]) * p / n + (c[k] - a[k]) * q / n); look(x, y, z, 'solid'); }
  }
  for (let w = 0; w < wall.length; w += WALL_WORDS) {
    const [ax, az, bx, bz, low, high] = wall.subarray(w, w + 6), n = Math.ceil(Math.hypot(bx - ax, bz - az) / 1.2) || 1, m = Math.ceil((high - low) / 2);
    if (frame.nearestWithin(ax, az, 90)) for (let k = 0; k <= n; k++) for (let j = 0; j <= m; j++) look(ax + (bx - ax) * k / n, low + (high - low) * j / m, az + (bz - az) * k / n, 'wall');
  }
  for (let r = 0; r < row.length; r += ROW_WORDS) for (const share of [0, .5, 1]) look(row[r] + (row[r + 2] - row[r]) * share, row[r + 4], row[r + 1] + (row[r + 3] - row[r + 1]) * share, 'people');
  expect([...found]).toEqual([]);
}, 30000);
}
