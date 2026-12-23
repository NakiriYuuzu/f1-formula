import { expect, test } from 'bun:test';
import { WALL_WORDS } from '../../src/supernova/city';
import { buildLayout } from '../../src/supernova/circuit/catalog';
import { groundOf } from '../../src/supernova/circuit/ground';
import { settle } from '../../src/supernova/circuit/loadGround';
import { HEIGHT_STEP } from '../../src/supernova/flora/planting';

const site = new URL('../../public/', import.meta.url).href, floats = (words: Uint32Array<ArrayBuffer>) => new Float32Array(words.buffer);

for (const id of ['spa', 'yas-marina']) test(`${id}: no plant grows through a roof or a stand${id === 'spa' ? '' : ', lamps light the trees beside them, and no storeys hang over the hairpin'}`, async () => {
  const track = buildLayout(id), { data, woods: { trees, base, step }, town } = await settle(track, site), ground = groundOf(data);
  // Lowest and highest of what is built over every square metre around the lap.
  const { minX, maxX, minZ, maxZ } = track.bounds, x0 = minX - 300, z0 = minZ - 300, width = Math.ceil(maxX - minX + 600), depth = Math.ceil(maxZ - minZ + 600);
  const low = new Float32Array(width * depth).fill(Infinity), high = new Float32Array(width * depth).fill(-Infinity), at = floats(town!.vertices);
  for (let t = 0; t < town!.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map(k => at.subarray(5 * town!.indices[t + k], 5 * town!.indices[t + k] + 3)), size = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]);
    if (Math.abs(size) < .1) continue;
    for (let j = Math.max(0, Math.ceil(Math.min(a[2], b[2], c[2]) - z0)); j <= Math.min(depth - 1, Math.max(a[2], b[2], c[2]) - z0); j++) for (let i = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0]) - x0)); i <= Math.min(width - 1, Math.max(a[0], b[0], c[0]) - x0); i++) {
      const x = i + x0 - a[0], z = j + z0 - a[2], u = (x * (c[2] - a[2]) - z * (c[0] - a[0])) / size, v = (z * (b[0] - a[0]) - x * (b[2] - a[2])) / size;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const y = a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]), k = j * width + i;
      low[k] = Math.min(low[k], y);
      high[k] = Math.max(high[k], y);
    }
  }
  expect(high.filter(h => h > -Infinity).length).toBeGreaterThan(20000);
  const place = floats(trees);
  let seen = 0, through = 0, lit = 0;
  for (let k = 0; k < trees.length; k += 4) {
    const i = Math.round(place[k] - x0), j = Math.round(place[k + 1] - z0);
    if (i < 0 || j < 0 || i >= width || j >= depth || !(trees[k + 3] & 255)) continue;
    const foot = base + step * (trees[k + 2] & 65535), top = foot + (trees[k + 3] & 255) * HEIGHT_STEP;
    seen++;
    lit += +(trees[k + 2] >>> 29 > 2);
    through += +(high[j * width + i] > foot + .5 && low[j * width + i] < top);
  }
  expect(seen).toBeGreaterThan(2000);
  expect(through).toBe(0);
  if (id === 'spa') return;
  expect(lit).toBeGreaterThan(200);
  // The survey has storeys high over the hairpin, on a house whose place the lap took.
  const wall = floats(town!.walls), foot = (w: number) => wall[w + 4] - ground.heightAt(wall[w], wall[w + 1]);
  expect(Array.from({ length: wall.length / WALL_WORDS }, (_, n) => n * WALL_WORDS).filter(w => foot(w) > 10 && Math.hypot(wall[w] - 23, wall[w + 1] + 1000) < 75)).toEqual([]);
}, 60000);
