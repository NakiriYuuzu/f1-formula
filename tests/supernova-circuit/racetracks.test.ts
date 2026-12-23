import { expect, test } from 'bun:test';
import { TRACK_DEFS, getLayout } from '../../src/data/tracks';
import { SIZE } from '../../src/geo';
import { TrackFrame } from '../../src/render/track/trackFrame';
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
}
