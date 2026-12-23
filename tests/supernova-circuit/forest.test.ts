import { expect, test } from 'bun:test';
import { TRACK_DEFS, getLayout } from '../../src/data/tracks';
import { TrackFrame } from '../../src/render/track/trackFrame';
import { buildLayout, circuits } from '../../src/supernova/circuit/catalog';
import { groundOf } from '../../src/supernova/circuit/ground';
import { siteOf, standAt } from '../../src/supernova/circuit/site';
import { HEIGHT_STEP, plantWoods, spreadOf } from '../../src/supernova/flora/planting';
import { buildPlant, PLANT_VERTEX } from '../../src/supernova/flora/shapes';
import { floraOf, plantsOf, seasonOf, SPECIES, speciesOf, SPRAY_COUNT, type SpeciesName } from '../../src/supernova/flora/species';
import { landOf } from './land';

const real = new Set(circuits.map(c => c.id));
const tracks = [...real, ...TRACK_DEFS.map(d => d.id).filter(id => !real.has(id))];

for (const id of tracks) test(`${id}: plants stand on free land, clear of the barriers, roads, buildings and water`, async () => {
  const track = real.has(id) ? buildLayout(id) : getLayout(id), { data, woods } = await landOf(track), { trees, plants, chunks } = woods;
  const floats = new Float32Array(trees.buffer), count = trees.length / 4, frame = new TrackFrame(track), { heightAt } = groundOf(data), { ctx } = siteOf(track);
  // The desert that exists nowhere is bare.
  if (id === 'mirage-sands') { expect(count).toBe(0); return; }
  expect(count).toBeGreaterThan(1000);
  // Fewer than what one byte and five bits hold.
  expect(plants.length).toBeLessThanOrEqual(32);

  const cells = new Map<number, number[]>(), cell = 20, key = (x: number, z: number) => Math.floor(x / cell) * 65536 + Math.floor(z / cell);
  let near = 0, over = 0, off = 0;
  for (let i = 0; i < count; i++) {
    const x = floats[4 * i], z = floats[4 * i + 1], word = trees[4 * i + 3], height = (word & 255) * HEIGHT_STEP, { name } = plants[(word >>> 19) & 31];
    if (!height || height > speciesOf(name).tallest + HEIGHT_STEP) throw Error(`${name} of ${height} m`);
    if (i % 5 === 0 && Math.abs(woods.base + woods.step * (trees[4 * i + 2] & 65535) - heightAt(x, z)) > .1) off++;
    if (frame.nearestWithin(x, z, 90)) {
      near++;
      if (!frame.isClear(x, z, spreadOf(name) * height * (.5 + .8 / 15 * ((word >>> 15) & 15)))) over++;
    }
    const k = key(x * data.scale, z * data.scale), list = cells.get(k);
    if (list) list.push(i); else cells.set(k, [i]);
  }
  expect(near).toBeGreaterThan(0);
  expect(over).toBe(0);
  expect(off).toBe(0);
  /** Plants in a box of survey metres. */
  function* within(x0: number, z0: number, x1: number, z1: number) {
    for (let a = Math.floor(x0 / cell); a <= Math.floor(x1 / cell); a++) for (let b = Math.floor(z0 / cell); b <= Math.floor(z1 / cell); b++) {
      for (const i of cells.get(a * 65536 + b) ?? []) yield [floats[4 * i] * data.scale, floats[4 * i + 1] * data.scale] as const;
    }
  }
  const crosses = (ring: ArrayLike<number>, x: number, z: number) => {
    let inside = false;
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      if (ring[i + 1] > z !== ring[j + 1] > z && x < ring[i] + (z - ring[i + 1]) * (ring[j] - ring[i]) / (ring[j + 1] - ring[i + 1])) inside = !inside;
    }
    return inside;
  };
  for (const { ring, holes } of [...data.buildings, ...data.water.polygons]) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < ring.length; i += 2) { x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]); z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]); }
    for (const [x, z] of within(x0, z0, x1, z1)) if (crosses(ring, x, z) && !holes.some(hole => crosses(hole, x, z))) throw Error(`Plant in a building or in water at ${x}, ${z}`);
  }
  for (const { line, width, tunnel } of data.roads) for (let i = 0; !tunnel && i + 3 < line.length; i += 2) {
    const [ax, az, bx, bz] = [line[i], line[i + 1], line[i + 2], line[i + 3]], r = width / 2, dx = bx - ax, dz = bz - az;
    for (const [x, z] of within(Math.min(ax, bx) - r, Math.min(az, bz) - r, Math.max(ax, bx) + r, Math.max(az, bz) + r)) {
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - t * dx, z - az - t * dz) < r) throw Error(`Plant on a road at ${x}, ${z}`);
    }
  }
  // Nor in a stand.
  for (let i = 0; i < track.count; i += 3) {
    const side = i % 2 ? -1 : 1, out = side * (frame.occupiedTo(i, side) + 9), x = track.px[i] + track.rx[i] * out, z = track.pz[i] + track.rz[i] * out;
    if (!standAt(ctx, i, side) || !frame.isClear(x, z, 7)) continue;
    const [cx, cz] = [x * data.scale, z * data.scale];
    for (const [u, v] of within(cx - 6, cz - 6, cx + 6, cz + 6)) if (Math.hypot(u - cx, v - cz) < 6) throw Error(`Plant in a stand at ${u}, ${v}`);
  }

  // Every plant is in one square, and inside the sphere its square is culled by.
  let next = 0;
  for (let c = 0; c < chunks.length; c += 6) {
    const [first, many, x, y, z, radius] = chunks.subarray(c, c + 6);
    expect(first).toBe(next);
    next += many;
    for (let i = first; i < next; i += 7) {
      const foot = woods.base + woods.step * (trees[4 * i + 2] & 65535), top = foot + HEIGHT_STEP * (trees[4 * i + 3] & 255);
      for (const h of [foot, top]) if (Math.hypot(floats[4 * i] - x, h - y, floats[4 * i + 1] - z) > radius) throw Error('Plant outside its square');
    }
  }
  expect(next).toBe(count);
}, 30000);

test('the same circuit has the same woods every time, and the species of its country', async () => {
  const count = async (id: string) => {
    const track = buildLayout(id), { data, woods } = await landOf(track), kinds = new Map<SpeciesName, number>();
    if (id === 'zandvoort') expect(plantWoods(data, id, track.def.biome, siteOf(track).ctx).trees).toEqual(woods.trees);
    for (let i = 3; i < woods.trees.length; i += 4) { const { name } = woods.plants[(woods.trees[i] >>> 19) & 31]; kinds.set(name, (kinds.get(name) ?? 0) + 1); }
    return kinds;
  };
  const spa = await count('spa'), dunes = await count('zandvoort'), gulf = await count('bahrain');
  expect(spa.get('spruce')! + spa.get('beech')!).toBeGreaterThan(300000);
  expect(dunes.get('pine')).toBeGreaterThan(50000);
  expect([...gulf.keys()].toSorted()).toEqual(['acacia', 'datePalm', 'scrub']);
}, 30000);

test('every circuit names its trees, and no more than the renderer keeps pictures of', () => {
  for (const { id } of circuits) {
    const flora = floraOf(id, 'temperate');
    expect(flora).not.toBe(floraOf('elsewhere', 'temperate'));
    for (const trees of [flora.wood, flora.town]) expect(trees.reduce((sum, [, share]) => sum + share, 0)).toBeCloseTo(1, 6);
    expect(plantsOf(flora).length).toBeLessThanOrEqual(12);
  }
});

test('leaves turn by the date and the latitude of the race', () => {
  expect(seasonOf('spa', 'temperate').turned).toBe(0); // late July
  expect(seasonOf('cota', 'temperate').turned).toBeLessThan(.4); // October in Texas
  expect(seasonOf('melbourne', 'city').turned).toBeLessThan(.3); // March is the end of summer
  expect(seasonOf('singapore', 'city')).toEqual({ turned: 0, fresh: 0 });
  expect(seasonOf('imola', 'temperate').fresh).toBeGreaterThan(.5); // May
  for (const { id } of circuits) for (const share of Object.values(seasonOf(id, 'temperate'))) expect(share >= 0 && share <= 1).toBe(true);
});

test('plants are whole meshes with a simpler version of the same size', () => {
  for (const name of Object.keys(SPECIES) as SpeciesName[]) {
    const { vertices, indices, meshes: [near, middle], crown, extent: [half, , top] } = buildPlant(name, 1), view = new DataView(vertices.buffer), count = vertices.length / PLANT_VERTEX;
    expect([...crown, half, top].every(v => Number.isFinite(v) && v > 0)).toBe(true);
    expect(Math.abs(top / speciesOf(name).height - 1)).toBeLessThan(.65);
    // Indices have 16 bits.
    expect(count).toBeLessThan(65536);
    expect(middle.count).toBeLessThan(.6 * near.count);
    expect(near.count + middle.count).toBe(indices.length);
    const tops = [near, middle].map(({ first, count: many }) => {
      let high = 0;
      for (let i = first; i < first + many; i++) {
        if (indices[i] >= count) throw Error('Index without a vertex');
        const at = indices[i] * PLANT_VERTEX, place = [0, 4, 8].map(o => view.getFloat32(at + o, true));
        if (!place.every(Number.isFinite) || Math.hypot(place[0], place[2]) > half + .001 || vertices[at + 20] >= SPRAY_COUNT) throw Error(`Bad vertex in ${name}`);
        high = Math.max(high, place[1]);
      }
      return high;
    });
    expect(tops[1] / tops[0]).toBeGreaterThan(.85);
  }
});
