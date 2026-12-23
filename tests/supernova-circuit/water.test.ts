import { expect, test } from 'bun:test';
import { TrackFrame } from '../../src/render/track/trackFrame';
import { boatsOf } from '../../src/supernova/circuit/boats';
import { buildLayout } from '../../src/supernova/circuit/catalog';
import { HULL_FLOATS, HULLS, SIZES } from '../../src/supernova/circuit/hulls';
import { BODIES } from '../../src/supernova/circuit/water';
import { SIZE } from '../../src/geo';
import { BANDS, slopesAt, slopeTable, trainOf } from '../../src/supernova/render/waves';
import { landOf } from './land';

const HARBOURS = ['monaco', 'yas-marina', 'singapore', 'miami'];
for (const id of [...HARBOURS, 'zandvoort', 'montreal', 'melbourne', 'jeddah', 'baku', 'suzuka', 'spa']) test(`${id}: water lies in the ground, reaches its shores and stays off the lap`, async () => {
  const track = buildLayout(id), { data, maps, water } = await landOf(track), { corridor: { x0, z0, step, width, depth }, shores: { corridor: { shore, level, body } }, walled, quays, streams } = data;
  const nodeAt = (x: number, z: number) => Math.round((z - z0) / step) * width + Math.round((x - x0) / step);

  // The ground as it is drawn.
  const { data: values, width: across } = maps.heights[0], heights = Float32Array.from(shore, (_, k) => maps.base[0] + maps.step[0] * values[Math.floor(k / width) * across + k % width]);
  // At its rim the ground beside the lap goes over into the coarser one, which knows no pools and no streams.
  const rim = 10;
  // On a natural shore the ground passes the water between the last wet node and the first dry one.
  let wet = 0, standing = 0, crossings = 0, missed = 0;
  for (let j = rim; j < depth - rim; j++) for (let i = rim; i < width - rim; i++) {
    const k = j * width + i;
    if (shore[k] >= 0 || body[k] === BODIES.pool) continue;
    wet++;
    if (heights[k] > level[k] + maps.step[0]) standing++;
    for (const n of [k + 1, k - 1, k + width, k - width]) if (shore[n] > 0 && walled[k] > 12 && body[n] !== BODIES.pool) { crossings++; if (heights[n] < level[n] - maps.step[0]) missed++; }
  }
  expect(wet).toBeGreaterThan(100);
  expect(standing).toBe(0);
  expect(missed / crossings).toBeLessThan(.01);

  // The sheet covers every wet node, and all of it faces up.
  const covered = new Uint8Array(width * depth), { vertices, indices } = water;
  let down = 0;
  for (let t = 0; t < indices.length; t += 6) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]].map(v => 3 * v), ux = vertices[b] - vertices[a], uz = vertices[b + 2] - vertices[a + 2], vx = vertices[c] - vertices[a], vz = vertices[c + 2] - vertices[a + 2];
    if (uz * vx - ux * vz <= 0) down++;
    const i0 = Math.max(0, Math.round((vertices[a] - x0) / step)), j0 = Math.max(0, Math.round((vertices[a + 2] - z0) / step)), i1 = Math.min(width - 1, Math.round((vertices[c] - x0) / step)), j1 = Math.min(depth - 1, Math.round((vertices[c + 2] - z0) / step));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) covered[j * width + i] = 1;
  }
  expect(down).toBe(0);
  let bare = 0;
  for (let k = 0; k < shore.length; k++) if (shore[k] < 0 && !covered[k]) bare++;
  expect(bare).toBe(0);

  const frame = new TrackFrame(track);
  let flooded = 0;
  for (let i = 0; i < track.count; i += 2) for (const lateral of [2 - frame.barrierL[i], -track.halfWidth[i], 0, track.halfWidth[i], frame.barrierR[i] - 2]) if (shore[nodeAt(track.px[i] + lateral * track.rx[i], track.pz[i] + lateral * track.rz[i])] < 0) flooded++;
  expect(flooded).toBe(0);

  for (const { tops } of quays) for (const top of tops) if (!Number.isNaN(top)) expect(top).toBeGreaterThan(0);
  for (const { line } of streams) for (let n = 1; n < line.length; n++) expect(line[n][1]).toBeLessThanOrEqual(line[n - 1][1]);

  const boats = boatsOf(id, data);
  expect(boats.length > 0).toBe(HARBOURS.includes(id));
  for (const { kind, x, y, z, yaw, scale } of boats) {
    const [length, beam] = SIZES[kind];
    for (const along of [-.4, 0, .4]) {
      const px = x + Math.sin(yaw) * along * length * scale, pz = z + Math.cos(yaw) * along * length * scale, i = Math.round((px - x0) / step), j = Math.round((pz - z0) / step);
      if (i < 0 || j < 0 || i >= width || j >= depth) continue;
      expect(shore[j * width + i]).toBeLessThan(.7 * step);
      expect(level[j * width + i]).toBeCloseTo(y, 1);
    }
    // Side by side their hulls do not touch, whatever the size of the other.
    for (const other of boats) if (other.x !== x || other.z !== z) expect(Math.hypot(other.x - x, other.z - z)).toBeGreaterThan((beam * scale + SIZES[other.kind][1] * other.scale) / 2);
  }
}, 60_000);

test('montreal: the river runs down its course without the steps of its reaches', async () => {
  const { level, body, shore } = (await landOf(buildLayout('montreal'))).data.shores.near;
  const river = (k: number) => body[k] === BODIES.river && shore[k] < 0, falls: number[] = [];
  for (let k = SIZE; k < level.length; k++) if (river(k)) for (const n of [k - 1, k - SIZE]) if (river(n)) falls.push(Math.abs(level[k] - level[n]));
  expect(falls.length).toBeGreaterThan(100_000);
  // The reaches of the survey differ by up to a metre. Only the locks beside the river keep something of that.
  expect(falls.filter(fall => fall > .15).length / falls.length).toBeLessThan(.001);
});

test('waves repeat with their tiles, and grow with the wind and the open water before them', () => {
  for (const [n, band] of BANDS.entries()) {
    const train = trainOf(band, 11 + 7 * n), unit = 2 * Math.PI / band.tile;
    for (const { x, z } of train) for (const v of [x / unit, z / unit]) expect(v).toBeCloseTo(Math.round(v), 6);
    expect(train.reduce((sum, { slope }) => sum + slope ** 2 / 2, 0)).toBeCloseTo(1, 6);
  }
  const steepness = (wind: number, fetch: number) => slopesAt(wind, fetch).reduce((a, b) => a + b);
  // Clean water in a breeze: Cox and Munk measured .003 + .00512 for every m/s, half of it on ripples that are not in here.
  expect(steepness(8, 1e5)).toBeGreaterThan(.01);
  expect(steepness(8, 1e5)).toBeLessThan(.044);
  for (const fetch of [100, 1000, 1e5]) expect(steepness(9, fetch)).toBeGreaterThan(steepness(5, fetch));
  // A pond has no swell.
  expect(slopesAt(5, 100)[0]).toBeLessThan(1e-6);
  expect(slopesAt(8, 1e5)[0]).toBeGreaterThan(1e-3);
  for (const value of slopeTable(5)) expect(Number.isFinite(value)).toBe(true);
});

test('hulls: decks and roofs face the sky, and the far mesh has the size of the near one', () => {
  for (const [kind, build] of Object.entries(HULLS)) {
    const [near, far] = [build(true), build(false)];
    expect(far.indices.length).toBeLessThan(near.indices.length);
    for (const hull of [near, far]) {
      const [length, beam] = SIZES[kind as keyof typeof SIZES];
      expect([hull.length, hull.beam]).toEqual([length, beam]);
      let up = 0, wide = 0;
      for (let v = 0; v < hull.vertices.length; v += HULL_FLOATS) { up += +(hull.vertices[v + 4] > .8); wide = Math.max(wide, Math.abs(hull.vertices[v])); }
      expect(up).toBeGreaterThan(20);
      expect(wide).toBeLessThan(.53 * beam);
    }
  }
});
