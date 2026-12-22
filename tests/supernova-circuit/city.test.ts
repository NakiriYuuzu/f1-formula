import { expect, test } from 'bun:test';
import { buildLayout, circuits } from '../../src/supernova/circuit/catalog';
import { buildWorld } from '../../src/supernova/circuit/world';
import type { Footprint } from '../../src/supernova/circuit/city';

const city = (id: string): Promise<Footprint[]> => Bun.file(`public/supernova/city/${id}.json`).json();

test('all mapped venues ship building rings and their local street and water map', async () => {
  for (const { id } of circuits) {
    const buildings = await city(id);
    expect(buildings.length).toBeGreaterThan(0);
    expect(buildings.every(r => r[0] > 0 && r.length >= 7 && r.length % 2 === 1 && r.every(Number.isFinite))).toBe(true);
    const bytes = await Bun.file(`public/supernova/city/${id}.png`).bytes();
    const png = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    expect([png.getUint32(16), png.getUint32(20)]).toEqual([2048, 2048]);
  }
});

test('mapped Melbourne replaces placeholder lakes, excludes trees on occupied cells and keeps the grid clear', async () => {
  const track = buildLayout('melbourne');
  const x = track.px[0], z = track.pz[0];
  const obstruction: Footprint = [200, x - 3, z - 3, x + 3, z - 3, x + 3, z + 3, x - 3, z + 3];
  const parts = buildWorld(track, 'practice', [], {
    buildings: [obstruction, ...await city('melbourne')], occupied: new Uint8Array(512 * 512).fill(1),
  });
  expect(parts.some(p => p.name.endsWith('-lake:water') || p.finish === 'leaves')).toBe(false);
  const facades = parts.filter(p => p.finish === 'facade');
  expect(facades.length).toBeGreaterThan(0);
  for (const p of facades) {
    p.geometry.computeBoundingBox();
    expect(p.geometry.boundingBox!.max.y).toBeLessThan(200);
  }
});
