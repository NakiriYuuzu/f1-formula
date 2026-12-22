import { describe, expect, test } from 'bun:test';
import { buildLayout } from '../src/supernova/circuit/catalog';
import { COVER, decodeBuildings, decodeGrid, gunzip, SIZE } from '../src/geo/codec';
import { hasGeo, loadGeo, type Geo } from '../src/geo';
import { GEO_CREDITS, geoCreditsText } from '../src/geo/credits';
import meta from '../src/geo/meta.json';
import surveys from '../src/geo/surveys.json';
import centres from '../tools/supernova/projections.json';

const zigzag = (v: number) => { v = v << 16 >> 16; return (v << 1 ^ v >> 15) & 0xffff; };
const planes = (words: number[]) => [...words.map(w => w >> 8), ...words.map(w => w & 255)];
const u16 = (values: number[]) => values.flatMap(v => [v & 255, v >> 8]);
const u32 = (values: number[]) => values.flatMap(v => [v & 255, v >> 8 & 255, v >> 16 & 255, v >>> 24]);

function encodeGrid(steps: Uint16Array) {
  const at = (row: number, column: number) => row < 0 || column < 0 ? 0 : steps[row * SIZE + column];
  return new Uint8Array(planes(Array.from(steps, (v, i) => {
    const row = Math.floor(i / SIZE), column = i % SIZE;
    return zigzag(v - at(row, column - 1) - at(row - 1, column) + at(row - 1, column - 1));
  })));
}

describe('codec', () => {
  test('a height grid survives its predictor, over the whole uint16 range', () => {
    const steps = Uint16Array.from({ length: SIZE * SIZE }, (_, i) =>
      i % 97 === 0 ? 65535 : i % 89 === 0 ? 0 : Math.round(3000 + 2500 * Math.sin(i / 700)));
    const heights = decodeGrid(encodeGrid(steps), -27, .1);
    let worst = 0;
    for (let i = 0; i < steps.length; i++) worst = Math.max(worst, Math.abs(heights[i] - (-27 + steps[i] * .1)));
    expect(worst).toBeLessThan(.001);
    expect(() => decodeGrid(new Uint8Array(10), 0, 1)).toThrow();
  });

  test('buildings keep courtyards, undersides and footprints on opposite edges of the ring', () => {
    // In 0.2 m steps from the centre. The jump between the two outlines is wider than a signed 16-bit word.
    const rings = [[[-19000, -19000], [-18900, -19000], [-18900, -18900]], [[-18950, -18980], [-18940, -18980], [-18940, -18960]],
      [[19000, 19000], [19100, 19000], [19100, 19100], [19000, 19100]]];
    const dx: number[] = [], dz: number[] = [];
    let start = [0, 0];
    for (const ring of rings) {
      let last = start;
      for (const p of ring) { dx.push(p[0] - last[0]); dz.push(p[1] - last[1]); last = p; }
      start = ring[0];
    }
    const bytes = new Uint8Array([...'GB01'].map(c => c.charCodeAt(0)).concat(u32([2, 3, 10]), [2, 1], [0, 4], [2, 8], [1, 0],
      u16([3, 3, 4]), u16([1470, 45]), u16([0, 35]), planes(dx.map(zigzag)), planes(dz.map(zigzag))));
    const [court, roof] = decodeBuildings(bytes, 100, -50);
    expect(court).toMatchObject({ height: 147, base: 0, source: 'survey', kind: 'apartments', roof: 'flat' });
    expect(court.holes).toHaveLength(1);
    expect(court.ring[0]).toBeCloseTo(100 - 3800, 3);
    expect(court.holes[0][5]).toBeCloseTo(-50 - 18960 * .2, 3);
    expect(roof).toMatchObject({ height: 4.5, base: 3.5, source: 'estimate', kind: 'roof', holes: [] });
    expect(roof.ring[7]).toBeCloseTo(-50 + 19100 * .2, 3);
    expect(() => decodeBuildings(bytes.slice(0, -1), 0, 0)).toThrow();
  });

  test('a body that the server has already unpacked is left alone', async () => {
    const plain = new Uint8Array([0, 0, 31, 139, 7]);
    expect(await gunzip(plain)).toEqual(plain);
    expect(await gunzip(new Uint8Array(Bun.gzipSync(plain)))).toEqual(plain);
  });
});

const base = new URL('../public/', import.meta.url).href;

test('every real circuit has its geography, and all of it together stays small', async () => {
  expect(Object.keys(meta).sort()).toEqual(Object.keys(centres).sort());
  let total = 0;
  for (const [id, { bytes }] of Object.entries(meta)) {
    const names = ['near.bin.gz', 'far.bin.gz', 'cover.bin.gz', 'canopy.bin.gz', 'buildings.bin.gz', 'water.json', 'roads.json', 'ground.webp'];
    const sizes = await Promise.all(names.map(async name => (await Bun.file(new URL(`geo/${id}/${name}`, base)).stat()).size));
    expect(sizes.reduce((a, b) => a + b)).toBe(bytes);
    expect(bytes).toBeLessThan(2e6);
    total += bytes;
  }
  expect(total).toBeLessThan(80e6);
});

test('the credits name every source, with the notices of GLO-30, and the text file is up to date', async () => {
  const text = geoCreditsText();
  expect(await Bun.file(new URL('geo/CREDITS.txt', base)).text()).toBe(text);
  expect(text).toContain('© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved');
  expect(text).toContain('The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30');
  for (const { credit, near, far } of Object.values(surveys)) {
    expect(text).toContain(credit);
    for (const id of [...near, ...far]) expect(Object.keys(centres)).toContain(id);
  }
  // Every circuit on bare ground from a survey credits it, and Japan's survey, which needs an approval, is in none.
  for (const [id, { terrain, sources }] of Object.entries(meta)) {
    expect(sources.some(name => surveys[name as keyof typeof surveys]?.near.includes(id as never)), id).toBe(terrain === 'DTM');
  }
  expect(meta.suzuka.terrain).toBe('GLO-30');
  expect(meta.suzuka.sources.filter(name => name in surveys)).toEqual([]);
  expect(GEO_CREDITS.every(({ title, notices }) => title && notices.length)).toBe(true);
});

for (const id of Object.keys(meta)) {
  test(`${id}: finite, continuous, flat on water that neither cuts a trench nor hangs over its bank, and level with the lap`, async () => {
    const geo = await loadGeo(id, base);
    const { near, far, water, meta: { centre: [cx, cz], seaLevel, offset } } = geo;
    // Nodes read back exactly, and the ring change has no step.
    expect(geo.heightAt(near.x0 + 400 * 10, near.z0 + 300 * 10)).toBeCloseTo(near.heights[300 * SIZE + 400], 4);
    expect(geo.heightAt(far.x0 + 20 * 80, far.z0 + 700 * 80)).toBeCloseTo(far.heights[700 * SIZE + 20], 4);
    for (const [dx, dz] of [[3840, 0], [-3840, 900], [100, -3840], [3520, 3520]]) {
      expect(Math.abs(geo.heightAt(cx + dx * .9999, cz + dz * .9999) - geo.heightAt(cx + dx * 1.0001, cz + dz * 1.0001))).toBeLessThan(1);
    }
    expect(Number.isFinite(geo.heightAt(cx + 1e6, cz - 1e6))).toBe(true);
    expect(geo.canopyAt(cx + 5000, cz)).toBe(0);

    let wet = 0;
    for (const body of water.polygons) {
      expect(body.ring.length).toBeGreaterThanOrEqual(6);
      if (body.kind === 'sea') expect(body.level).toBe(seaLevel);
    }
    const levels = new Set(water.polygons.map(body => Math.round(body.level * 10)));
    for (let i = 0; i < near.cover.length; i++) {
      if (near.cover[i] !== COVER.water) continue;
      wet++;
      if (!levels.has(Math.round(near.heights[i] * 10))) throw Error(`Water node ${i} at ${near.heights[i]} is on no body's level`);
      if (geo.canopy[i]) throw Error('Trees on water');
      const row = Math.floor(i / SIZE), column = i % SIZE;
      if (Math.abs(geo.heightAt(near.x0 + column * 10, near.z0 + row * 10) - near.heights[i]) > .001) throw Error('Land over water');
    }
    expect(wet).toBeGreaterThan(100);

    // The far ring takes over at the edge without a step, except beside water, which keeps its level to the edge.
    const flooded = (i: number) => near.cover[i] === COVER.water;
    const place = (i: number) => [near.x0 + i % SIZE * 10, near.z0 + Math.floor(i / SIZE) * 10] as const;
    let step = 0;
    for (let n = 5; n < SIZE - 5; n++) for (const [i, out] of [[n, -SIZE], [n + SIZE * (SIZE - 1), SIZE], [n * SIZE, -1], [n * SIZE + SIZE - 1, 1]]) {
      if (flooded(i)) {
        expect(geo.heightAt(...place(i))).toBeCloseTo(near.heights[i], 4);
        continue;
      }
      let dry = true;
      for (let a = 0; a < 6; a++) for (let b = -5; b <= 5; b++) dry &&= !flooded(i - a * out + b * (Math.abs(out) === 1 ? SIZE : 1));
      if (!dry) continue;
      const [x, z] = place(i), far = 1 + 1e-7;
      step = Math.max(step, Math.abs(geo.heightAt(x, z) - geo.heightAt(cx + (x - cx) * far, cz + (z - cz) * far)));
    }
    expect(step).toBeLessThan(.15);

    // Trenches: the lowest land within 60 m of a shore stands far above its water. Montreal's quays and the gorge of
    // Watkins Glen are real.
    let shore = 0, trench = 0;
    for (let row = 6; row < SIZE - 6; row++) for (let column = 6; column < SIZE - 6; column++) {
      const i = row * SIZE + column;
      if (!flooded(i) || flooded(i - 1) && flooded(i + 1) && flooded(i - SIZE) && flooded(i + SIZE)) continue;
      let low = Infinity;
      for (let a = -6; a <= 6; a++) for (let b = -6; b <= 6; b++) if (!flooded(i + a * SIZE + b)) low = Math.min(low, near.heights[i + a * SIZE + b]);
      if (low === Infinity) continue;
      shore++;
      if (low - near.heights[i] > 4) trench++;
    }
    expect(trench / shore).toBeLessThan(id === 'montreal' ? .08 : id === 'watkins-glen' ? .06 : .04);
    for (const stream of water.rivers) {
      expect(stream.level).toHaveLength(stream.line.length / 2);
      expect(stream.level.every((y, i) => i === 0 || y <= stream.level[i - 1])).toBe(true);
    }

    expect(geo.buildings.length).toBeGreaterThan(500);
    for (const { ring, height, base: under, source, kind, roof } of geo.buildings) {
      if (!(height > under && height < 400 && source && kind && roof && ring.length >= 6)) throw Error('Bad building');
      if (Math.max(Math.abs(ring[0] - cx), Math.abs(ring[1] - cz)) > 4200) throw Error('Building outside the ring');
    }
    expect(geo.roads.length).toBeGreaterThan(100);
    expect(geo.roads.every(r => r.kind && r.width > 0 && r.line.length >= 4 && r.line.every(Number.isFinite))).toBe(true);

    // The offset puts the land at the height of the lap: half of it lies above the profile, half below.
    const track = buildLayout(id);
    // Land drawn blended from the road to the real ground over 150 m still holds in the water behind it.
    let over = 0;
    const seen = new Set<number>();
    for (let k = 0; k < track.count; k++) {
      const c = Math.round((track.px[k] - near.x0) / 10), r = Math.round((track.pz[k] - near.z0) / 10);
      for (let a = -15; a <= 15; a++) for (let b = -15; b <= 15; b++) if (flooded((r + a) * SIZE + c + b)) seen.add((r + a) * SIZE + c + b);
    }
    for (const i of seen) for (const j of [i - 1, i + 1, i - SIZE, i + SIZE]) {
      if (flooded(j)) continue;
      const [x, z] = place(j);
      let away = Infinity, at = 0;
      for (let k = 0; k < track.count; k++) {
        const d = Math.hypot(x - track.px[k], z - track.pz[k]);
        if (d < away) { away = d; at = k; }
      }
      if (away > 150) continue;
      const u = Math.max(0, (away - 10) / 140), s = u * u * (3 - 2 * u);
      if (near.heights[i] > (track.py[at] + offset) * (1 - s) + near.heights[j] * s + .05) over++;
    }
    // One drain at Austin leaves its pond through a low bank.
    expect(over).toBeLessThan(id === 'cota' ? 2 : 1);
    const above = Array.from(track.px, (x, i) => geo.heightAt(x, track.pz[i]) - offset > track.py[i]).filter(Boolean).length;
    expect(above / track.count).toBeGreaterThan(.45);
    expect(above / track.count).toBeLessThan(.55);
    // Map data does not stand on the road. Only the buildings over Monaco's tunnel cross the centre line at ground level.
    const inside = (ring: Float32Array, x: number, z: number) => {
      let odd = false;
      for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        if (ring[i + 1] > z !== ring[j + 1] > z && x < ring[i] + (ring[j] - ring[i]) * (z - ring[i + 1]) / (ring[j + 1] - ring[i + 1])) odd = !odd;
      }
      return odd;
    };
    const standing = geo.buildings.filter(b => b.base < 4 && track.px.some((x, i) => i % 3 === 0
      && Math.abs(x - b.ring[0]) < 200 && Math.abs(track.pz[i] - b.ring[1]) < 200 && inside(b.ring, x, track.pz[i])));
    expect(standing.length).toBeLessThan(id === 'monaco' ? 5 : 1);
  }, 30000);
}

/** Highest ground within about 40 m. */
function summit(geo: Geo, x: number, z: number) {
  let top = -Infinity;
  for (let dx = -40; dx <= 40; dx += 10) for (let dz = -40; dz <= 40; dz += 10) top = Math.max(top, geo.heightAt(x + dx, z + dz));
  return top;
}

// Elevations from the map, not from the terrain sources.
test.each([
  ['monaco', 'Mont Gros', 686, 1356, -3175], ['monaco', 'Tête de Chien', 573, -1887, 611], ['monaco', 'Mont de la Bataille', 620, -2043, -1454],
  ['spa', 'Malchamps', 576, -3576, -3275], ['spa', 'Mont des Brumes', 534, -3405, 719],
] as const)('%s: %s stands at %d m', async (id, _name, height, x, z) => {
  expect(Math.abs(summit(await loadGeo(id, base), x, z) - height)).toBeLessThan(5);
}, 30000);

// Filtered from a 30 m surface model: single hills miss by more than the mean may.
test("Singapore's hills keep their height without their trees and buildings", async () => {
  const geo = await loadGeo('singapore', base);
  const hills = [[48, -1282, -306], [45, -2022, 697], [15, -2120, -191], [31, -2199, -1871], [29, -3352, -2702]];
  const missed = hills.map(([height, x, z]) => Math.abs(summit(geo, x, z) - height));
  expect(missed.reduce((a, b) => a + b) / hills.length).toBeLessThan(5);
  expect(Math.max(...missed)).toBeLessThan(8);
});

// Every mapped hill in the near ring of a circuit on GLO-30, where that surface stands 0 to 10 m above the map's height.
// Outside Singapore none of them had a say in the filter.
test.each([
  ['hungaroring', 262, 3687, 2418], ['hungaroring', 325, 3021, -168], ['hungaroring', 275, 97, 407], ['hungaroring', 247, 2250, 1432],
  ['hungaroring', 243, -1547, -360], ['hungaroring', 185, -484, -1334], ['hungaroring', 326, 1098, -1385],
  ['istanbul', 220, 2662, 1029], ['istanbul', 300, 2087, -2111], ['bahrain', 122, 2792, -672], ['bahrain', 115, 3427, 442],
  ['jacarepagua', 270, -1430, -2634], ['jacarepagua', 454, -2522, -2368],
] as const)('%s: a hill of %d m that the ground filter was not chosen on stands within 10 m of it', async (id, height, x, z) => {
  expect(Math.abs(summit(await loadGeo(id, base), x, z) - height)).toBeLessThan(10);
}, 30000);

test('rivers fall with their valleys', async () => {
  // Two places on one river: beside Barcelona's lap, on the Ingeringbach, and on the Santerno.
  for (const [id, up, down, fall] of [['barcelona', [1522, -3737], [-777, 2387], 50], ['spielberg', [865, -1455], [2330, 540], 30],
    ['imola', [-1489, 906], [1665, -652], 3]] as const) {
    const { water } = await loadGeo(id, base);
    const level = ([x, z]: readonly number[]) => {
      const gap = (ring: number[]) => { let d = Infinity; for (let i = 0; i < ring.length; i += 2) d = Math.min(d, Math.hypot(ring[i] - x, ring[i + 1] - z)); return d; };
      return water.polygons.filter(b => b.kind === 'river').reduce((a, b) => gap(a.ring) < gap(b.ring) ? a : b).level;
    };
    expect(level(up) - level(down), id).toBeGreaterThan(fall);
  }
}, 30000);

test('Baku lies below the level of the ocean, beside a sea that does too', async () => {
  const geo = await loadGeo('baku', base);
  expect(geo.meta.seaLevel).toBe(-27);
  expect(geo.meta.offset).toBeLessThan(-20);
  expect(geo.water.polygons.filter(body => body.kind === 'sea').map(body => body.level)).toContain(-27);
  expect(Math.min(...geo.near.heights)).toBeCloseTo(-27, 3);
}, 30000);

test("Jacarepaguá has none of the Olympic Park that replaced it, and Miami has its stadium", async () => {
  const [rio, miami] = await Promise.all(['jacarepagua', 'miami'].map(id => loadGeo(id, base)));
  const track = buildLayout('jacarepagua');
  const [west, east] = [Math.min(...track.px), Math.max(...track.px)], [north, south] = [Math.min(...track.pz), Math.max(...track.pz)];
  const [x, z] = [(west + east) / 2, (north + south) / 2];
  expect(rio.buildings.filter(b => Math.abs(b.ring[0] - x) < 200 && Math.abs(b.ring[1] - z) < 200)).toEqual([]);
  expect(miami.buildings.some(b => b.kind === 'stand' && b.height === 48)).toBe(true);
}, 30000);

test('Monaco harbour is level sea without boats, and the far ring falls away with the Earth', async () => {
  const geo = await loadGeo('monaco', base);
  for (let x = -150; x <= 100; x += 7) for (let z = 130; z <= 330; z += 7) {
    if (geo.coverAt(x, z) === COVER.water) expect(geo.heightAt(x, z)).toBeLessThan(1.5);
  }
  expect(geo.heightAt(20, 200)).toBe(0);
  expect(geo.coverAt(20, 200)).toBe(COVER.water);
  expect(geo.coverAt(20000, 20000)).toBe(COVER.water);
  expect(geo.heightAt(21, 30000)).toBeCloseTo(-61, -1);
});

test('a circuit without data is refused before any request', async () => {
  expect(hasGeo('coast')).toBe(false);
  expect(hasGeo('toString')).toBe(false);
  await expect(loadGeo('coast', 'https://invalid.example/')).rejects.toThrow('coast');
});
