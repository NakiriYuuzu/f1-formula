import { expect, test } from 'bun:test';
import { TRACK_DEFS, getLayout } from '../../src/data/tracks';
import { SIZE } from '../../src/geo';
import { TrackFrame } from '../../src/render/track/trackFrame';
import { buildLayout, circuits } from '../../src/supernova/circuit/catalog';
import { distances, groundOf, SHOULDER } from '../../src/supernova/circuit/ground';
import { bakedLight, CLIMATES, LAND, LEVELS, mapLand, PATCH } from '../../src/supernova/circuit/landMaps';
import { buffersOf } from '../../src/supernova/circuit/loadGround';
import { siteOf } from '../../src/supernova/circuit/site';
import { besideTrack } from '../../src/supernova/circuit/verge';
import { inRangeS } from '../../src/track/loop';
import { landOf } from './land';

const real = new Set(circuits.map(c => c.id));
const tracks = [...real, ...TRACK_DEFS.map(d => d.id).filter(id => !real.has(id))];

for (const id of tracks) test(`${id}: the ground meets the barriers, stays under the road and has no cracks between its levels`, async () => {
  const track = real.has(id) ? buildLayout(id) : getLayout(id);
  const { data, maps } = await landOf(track), { corridor, aside, near } = data, ground = groundOf(data);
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
    for (const lateral of [0, -track.halfWidth[i], track.halfWidth[i], -.97 * frame.barrierL[i], .97 * frame.barrierR[i]]) {
      const [x, z] = place(lateral);
      if (frame.isClearOfOther(x, z, 3, i, 40)) for (let level = 0; level < 5; level++) if (drawn(level, x, z) > track.py[i] - .04) through++;
    }
  }
  expect(feet).toBeGreaterThan(track.count / 2);
  expect(off / feet).toBeLessThan(.03);
  expect(highest).toBeLessThan(3.5);
  expect(through).toBeLessThan(3);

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

test('the ground is the survey itself away from the lap, in its own scale and height datum', async () => {
  const track = buildLayout('spielberg'), { data } = await landOf(track), ground = groundOf(data);
  expect(data.scale).toBeCloseTo(1, 3);
  const { near, corridor } = data, { x0, z0, step } = near;
  for (const [i, j] of [[20, 30], [700, 60], [100, 700]]) expect(ground.heightAt(x0 + i * step, z0 + j * step)).toBeCloseTo(near.heights[j * SIZE + i], 3);
  // The two meet without a step at the rim of the finer ground.
  for (let j = 0; j < corridor.depth; j += 9) {
    const z = corridor.z0 + j * corridor.step;
    expect(Math.abs(ground.heightAt(corridor.x0, z) - ground.heightAt(corridor.x0 - .01, z))).toBeLessThan(.02);
  }
  // Gaberl and the Seckau Alps close the valley: the far ring reaches real heights.
  expect(Math.max(...data.far.heights) - track.py[0]).toBeGreaterThan(1500);
}, 30000);

test('distances are Euclidean', () => {
  const marked = new Uint8Array(40 * 30);
  marked[5 * 40 + 7] = marked[22 * 40 + 31] = 1;
  const d = distances(marked, 40, 30);
  for (const [x, z] of [[0, 0], [20, 12], [39, 29], [31, 22]]) expect(d[z * 40 + x]).toBeCloseTo(Math.min(Math.hypot(x - 7, z - 5), Math.hypot(x - 31, z - 22)), 4);
});

test('the light of the photograph is found and divided out, whatever the hills look like', () => {
  const normals = Array.from({ length: 3000 }, (_, k) => [.5 * Math.sin(k), .5 * Math.sin(k * 1.7)] as const);
  const seen = normals.map(([x, z]) => .6 * (1 + .7 * x - .4 * z));
  const light = bakedLight(seen, k => normals[k], () => true);
  for (const [x, z] of normals.slice(0, 50)) expect(light(x, z)).toBeCloseTo(1 + .7 * x - .4 * z, 3);
  expect(bakedLight(seen, () => [0, 0], () => true)(.3, .2)).toBe(1);
});

test('land has the colours of its climate, moved towards what the photograph shows of each kind', async () => {
  const { data } = await landOf(buildLayout('zandvoort')), climate = CLIMATES.coastal, own = climate.land;
  expect(mapLand(data, climate).colours).toEqual((Object.keys(LAND) as (keyof typeof LAND)[]).map(kind => own[kind]));
  // A photograph of pale dunes everywhere.
  const photo = Uint8Array.from({ length: 4 * (SIZE - 1) ** 2 }, (_, k) => [190, 180, 150, 255][k & 3]);
  const { colours, tint } = mapLand(data, climate, photo), grass = colours[LAND.grass];
  for (const c of [0, 1, 2]) {
    expect(grass[c]).toBeGreaterThan(own.grass[c]);
    expect(grass[c]).toBeLessThan(.3);
  }
  expect(colours[LAND.water]).toEqual(own.water);
  // Every place looks like the mean of its kind, so none is tinted.
  const [near] = tint[0].mips;
  for (let k = 0; k < near.length; k += 4004) expect(near[k] * 2.5 / 255).toBeCloseTo(1, 1);
}, 30000);

test('blades grow on the verges only: not in gravel, on paved run-off, in the pit lane or in a street', () => {
  const monaco = buildLayout('monaco'), monza = buildLayout('monza'), frame = new TrackFrame(monza), streets = new TrackFrame(monaco);
  for (let i = 0; i < monaco.count; i++) for (const side of [-1, 1]) expect(besideTrack(monaco, streets, i, side, true)).not.toBe('verge');
  const kinds = new Set<string>();
  for (let i = 0; i < monza.count; i++) for (const side of [-1, 1]) {
    const kind = besideTrack(monza, frame, i, side, true), surface = (side > 0 ? monza.runoffSurfaceRight : monza.runoffSurfaceLeft)[i];
    kinds.add(kind);
    if (kind !== 'pit') expect(kind).toBe((['verge', 'gravel', 'runoff'] as const)[surface]);
    else expect(side).toBe(frame.pitSign);
  }
  expect([...kinds].sort()).toEqual(['gravel', 'pit', 'runoff', 'verge']);
});

test('a message hands every buffer over once', () => {
  const shared = new Float32Array(4), other = new Uint8Array(3);
  expect([...buffersOf({ a: shared, b: [{ c: other }, shared.subarray(1)], d: 'text', e: null })]).toEqual([shared.buffer, other.buffer]);
});
