import { expect, test } from 'bun:test';
import { COVER } from '../../src/geo';
import { buildLayout } from '../../src/supernova/circuit/catalog';
import { buildWorld } from '../../src/supernova/circuit/world';
import { projectToTrack } from '../../src/track/project';
import { groundFor } from './land';

test('Melbourne has its surveyed buildings instead of placeholder lakes, stands on the lake shore and keeps the lap clear', async () => {
  const track = buildLayout('melbourne'), ground = await groundFor(track);
  const parts = buildWorld(track, 'practice', ground);
  expect(parts.some(p => p.name.endsWith('-lake:water'))).toBe(false);
  // Albert Park Lake lies inside the lap.
  const middle = [(track.bounds.minX + track.bounds.maxX) / 2, (track.bounds.minZ + track.bounds.maxZ) / 2];
  let water = 0;
  for (let i = -20; i <= 20; i++) for (let j = -20; j <= 20; j++) water += +(ground.coverAt(middle[0] + 20 * i, middle[1] + 20 * j) === COVER.water);
  expect(water).toBeGreaterThan(200);
  const facades = parts.filter(p => p.finish === 'facade');
  expect(facades.length).toBeGreaterThan(0);
  let nearest = Infinity;
  const corners = new Map<string, number>();
  for (const { geometry } of facades) {
    const at = geometry.attributes.position;
    for (let i = 0; i < at.count; i++) {
      const { lateral, halfWidth } = projectToTrack(track, at.getX(i), at.getZ(i));
      nearest = Math.min(nearest, Math.abs(lateral) - halfWidth);
      const corner = `${at.getX(i)} ${at.getZ(i)}`;
      corners.set(corner, Math.min(corners.get(corner) ?? Infinity, at.getY(i) - ground.heightAt(at.getX(i), at.getZ(i))));
    }
  }
  expect(nearest).toBeGreaterThan(4);
  // Walls start in the ground, except those of the few parts that hang over a passage.
  expect([...corners.values()].filter(y => y > -.9).length / corners.size).toBeLessThan(.05);
}, 30000);
