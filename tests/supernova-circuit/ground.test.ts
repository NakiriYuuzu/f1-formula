import { expect, test } from 'bun:test';
import { getLayout } from '../../src/data/tracks';
import { SIZE } from '../../src/geo';
import { TrackFrame } from '../../src/render/track/trackFrame';
import { buildLayout } from '../../src/supernova/circuit/catalog';
import { distances, groundOf } from '../../src/supernova/circuit/ground';
import { bakedLight, CLIMATES, LAND, mapLand } from '../../src/supernova/circuit/landMaps';
import { buffersOf, loadLand } from '../../src/supernova/circuit/loadGround';
import { besideTrack, cutEdges } from '../../src/supernova/circuit/verge';
import { landOf } from './land';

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

test('cars wear the grass down where the racing line touches the edge of a bend, and not along a straight', () => {
  const track = buildLayout('monza'), { left, right } = cutEdges(track), bends = Array.from(track.curvature, Math.abs);
  let worn = 0;
  for (let i = 0; i < track.count; i++) for (const [side, cut] of [[-1, left], [1, right]] as const) {
    expect(cut[i] >= 0 && cut[i] <= 1).toBe(true);
    const near = Array.from({ length: 7 }, (_, k) => (i + k - 3 + track.count) % track.count);
    if (near.every(k => bends[k] < 1 / 5000)) expect(cut[i]).toBeLessThan(.08);
    if (cut[i] < .7) continue;
    worn++;
    expect(Math.min(...near.map(k => track.halfWidth[k] - side * track.racingLine[k]))).toBeLessThan(2.4);
  }
  expect(worn).toBeGreaterThan(20);
  expect(worn).toBeLessThan(track.count * .3);
});

test('a message hands every buffer over once', () => {
  const shared = new Float32Array(4), other = new Uint8Array(3);
  expect([...buffersOf({ a: shared, b: [{ c: other }, shared.subarray(1)], d: 'text', e: null })]).toEqual([shared.buffer, other.buffer]);
});

test('the next session at a circuit gets the land of the last one, and land that failed is laid again', async () => {
  const sands = getLayout('mirage-sands'), first = loadLand(sands), { town } = await first;
  expect(town!.vertices.length).toBeGreaterThan(0);
  expect(loadLand(sands)).toBe(first);
  // Scripts have no site to fetch the survey of a real circuit from.
  const lost = loadLand(getLayout('spa'));
  expect(lost).not.toBe(first);
  await expect(lost).rejects.toThrow();
  const again = loadLand(getLayout('spa'));
  expect(again).not.toBe(lost);
  await expect(again).rejects.toThrow();
}, 30000);
