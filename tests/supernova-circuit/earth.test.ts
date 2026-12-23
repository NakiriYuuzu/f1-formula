import { expect, test } from 'bun:test';
import { buildLayout, circuits } from '../../src/supernova/circuit/catalog';
import earth from '../../src/supernova/circuit/earth.json';
import woodland from '../../src/supernova/circuit/woodland.json';
import { SceneData } from '../../src/supernova/pose';
import { FRAME } from '../../src/supernova/render/frame';

test('every real circuit has a distinct local image covering its entire centre line', async () => {
  const photos = new Set<string>();
  expect(Object.keys(earth).sort()).toEqual(circuits.map(c => c.id).sort());
  for (const id of Object.keys(earth) as (keyof typeof earth)[]) {
    const track = buildLayout(id);
    const scene = new SceneData(new Float32Array(), track);
    const [x, z, inverseSpan, scale] = scene.frame.slice(FRAME.earth);
    expect(scene.satelliteId).toBe(id);
    expect(scale).toBeCloseTo(1, 4);
    expect(inverseSpan).toBeGreaterThan(0);
    const b = track.bounds;
    expect(Math.max(x - b.minX, b.maxX - x, z - b.minZ, b.maxZ - z) * inverseSpan).toBeLessThan(.45);
    expect(woodland[id]).toMatch(/^[a-f0-9]{4096}$/);
    const image = await Bun.file(`public/supernova/earth/${id}.jpg`).bytes();
    expect([...image.slice(0, 2)]).toEqual([255, 216]);
    photos.add(new Bun.CryptoHasher('sha256').update(image).digest('hex'));
  }
  expect(photos.size).toBe(circuits.length);
  expect(new SceneData(new Float32Array()).satelliteId).toBeUndefined();
});
