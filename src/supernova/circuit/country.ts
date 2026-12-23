import type { BuiltTrack } from '../../core/types';
import { COVER, SIZE, type Building, type Geo } from '../../geo';
import { rough } from './ground';

const HALF = SIZE >> 1;
/** Octaves of noise, about -1 to 1, with ever smaller features. */
function relief(x: number, z: number, octaves: number) {
  let sum = 0, share = .5;
  for (let i = 0; i < octaves; i++) { sum += share * rough(x + 31 * i, z - 17 * i); x *= 2.07; z *= 2.07; share *= .5; }
  return sum;
}

/** Land for the circuits that exist nowhere: hills around the lap, higher towards the horizon, in the form src/geo has. */
export function fictionalGeo({ def: { id, biome, street }, bounds, py }: BuiltTrack): Geo {
  const seed = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7);
  const cx = Math.round((bounds.minX + bounds.maxX) / 2), cz = Math.round((bounds.minZ + bounds.maxZ) / 2);
  const mean = py.reduce((a, b) => a + b, 0) / py.length, low = Math.min(...py);
  const [hills, mountains] = biome === 'desert' ? [14, 420] : biome === 'city' ? [10, 260] : biome === 'coastal' ? [40, 520] : [48, 700];
  const seaside = biome === 'coastal' || biome === 'tropical', angle = seed;
  function heightAt(x: number, z: number) {
    const dx = x - cx, dz = z - cz, far = Math.hypot(dx, dz), out = Math.min(1, Math.max(0, (far - 900) / 9000));
    const ridge = 1 - Math.abs(relief(dx / 9000 + seed, dz / 9000, 5));
    const land = mean + hills * relief(dx / 1300 + seed, dz / 1300, 5) * Math.min(1, far / 1200) + mountains * out * Math.max(0, ridge - .35);
    // A coast on one side: the ground falls to the sea beyond a wavy line.
    const inland = seaside ? 1500 + 500 * relief(dx / 2100, dz / 2100 + seed, 3) - dx * Math.cos(angle) - dz * Math.sin(angle) : Infinity;
    const sea = low - 9;
    return inland < 0 ? sea : seaside ? sea + (land - sea) * Math.min(1, inland / 700) ** .8 : land;
  }
  const ring = (step: number) => {
    const x0 = cx - HALF * step, z0 = cz - HALF * step, heights = new Float32Array(SIZE * SIZE), cover = new Uint8Array(SIZE * SIZE);
    for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) {
      const k = j * SIZE + i, x = x0 + i * step, z = z0 + j * step, h = heights[k] = heightAt(x, z);
      const wood = relief(x / 700 + 5, z / 700 + seed, 4), field = rough(Math.floor(x / 260), Math.floor(z / 340));
      cover[k] = seaside && h <= low - 9 ? COVER.water
        : biome === 'desert' ? (wood > .42 ? COVER.grass : COVER.bare)
        : street && Math.hypot(x - cx, z - cz) < 3500 && wood < .25 ? COVER.built
        : wood > .12 ? COVER.forest : field > .3 && step * Math.abs(relief(x / 1300, z / 1300, 3)) < 60 ? COVER.crop : COVER.grass;
    }
    return { step, x0, z0, heights, cover };
  };
  const near = ring(10), far = ring(80);
  // Out in the country a few villages stand around the lap, in the desert each in its oasis.
  const villages = street ? [] : [0, 1, 2, 3, 4].map(k => {
    const turn = seed + k * 1.9, out = 300 + 70 * (k * 3 % 5), dx = Math.cos(turn), dz = Math.sin(turn);
    const edge = Math.min((bounds.maxX - bounds.minX) / 2 / Math.abs(dx), (bounds.maxZ - bounds.minZ) / 2 / Math.abs(dz));
    return [cx + dx * (edge + out), cz + dz * (edge + out)];
  });
  const canopy = Uint8Array.from(near.cover, (value, k) => {
    const chance = (rough(k * .37, k * .011) + 1) / 2;
    if (value === COVER.forest) return 11 + 12 * chance;
    if (biome !== 'desert') return 0;
    // Date palms around the houses, scrub where the ground holds some water.
    const x = near.x0 + k % SIZE * 10, z = near.z0 + Math.floor(k / SIZE) * 10, away = Math.min(...villages.map(([a, b]) => Math.hypot(x - a, z - b)));
    return away < 150 && chance > .3 + away / 300 ? 8 + 5 * chance : relief(x / 420, z / 420 + seed, 4) > .24 && chance > .74 ? 2 : 0;
  });
  const place = (grid: typeof near, x: number, z: number) => Math.round(Math.min(SIZE - 1, Math.max(0, (z - grid.z0) / grid.step))) * SIZE
    + Math.round(Math.min(SIZE - 1, Math.max(0, (x - grid.x0) / grid.step)));
  const buildings: Building[] = [];
  if (street) for (let z = bounds.minZ - 420; z < bounds.maxZ + 420; z += 46) for (let x = bounds.minX - 420; x < bounds.maxX + 420; x += 52) {
    const w = 15 + 4 * rough(x * .37, z * .73), d = 13 + 4 * rough(x * .71, z * .29), level = heightAt(x, z);
    if (rough(x * .53, z * .47) < -.45 || level <= low - 9) continue;
    buildings.push({ height: Math.round(22 + 17 * rough(x / 190, z / 190) + 9 * rough(x * .9, z * .9)), base: 0, source: 'estimate', kind: 'apartments', roof: 'flat',
      ring: Float32Array.of(x - w, z - d, x + w, z - d, x + w, z + d, x - w, z + d), holes: [] });
  }
  for (const [x, z] of villages) for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
    const at = (n: number) => rough(x + 7.3 * i + n, z + 9.1 * j - n), turn = seed + .3 * at(1), c = Math.cos(turn), s = Math.sin(turn), u = 27 * i + 4 * at(2), v = 25 * j + 4 * at(3), w = 6.5 + 2.5 * at(4), d = 5.5 + 1.5 * at(5);
    const ring = Float32Array.from([[-w, -d], [w, -d], [w, d], [-w, d]].flatMap(([a, b]) => [x + c * (u + a) - s * (v + b), z + s * (u + a) + c * (v + b)]));
    if (at(6) < -.4 || heightAt(x + c * u - s * v, z + s * u + c * v) <= low - 8) continue;
    buildings.push({ height: Math.round(5 + 2 * at(7)), base: 0, source: 'estimate', kind: 'house', roof: biome === 'desert' ? 'flat' : 'gabled', ring, holes: [] });
  }
  const inside = (x: number, z: number) => Math.max(Math.abs(x - cx), Math.abs(z - cz)) <= HALF * 10;
  return {
    meta: { centre: [cx, cz], seaLevel: low - 9, offset: 0, near: { base: 0 }, far: { base: 0 }, terrain: 'none', sources: [], bytes: 0 },
    near, far, canopy, buildings, roads: [], water: { polygons: [], rivers: [], coastline: [] }, heightAt,
    coverAt: (x, z) => inside(x, z) ? near.cover[place(near, x, z)] : far.cover[place(far, x, z)],
    canopyAt: (x, z) => inside(x, z) ? canopy[place(near, x, z)] : 0,
  };
}
