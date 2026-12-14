import { expect, test } from 'bun:test';
import { HALF_WIDTH, LENGTH, pointAt, project, sampleRoad } from '../../src/supernova/circuit';

const half = 360 + Math.PI * 76;
const roadAt = (s: number, lateral: number, wet = false) => {
  const { x, z } = pointAt(s, lateral);
  return sampleRoad(x, z, wet);
};

test('two 360 m straights and left-hand hairpins, with positive offsets to driver right', () => {
  expect(LENGTH).toBeCloseTo(2 * half, 10);
  expect(pointAt(100, 2)).toEqual({ x: -2, z: 100, yaw: 0 });
  expect(pointAt(half + 100, 2)).toEqual({ x: 154, z: 260, yaw: Math.PI });
  for (const [s, z, yaw] of [[360 + Math.PI * 38, 438, Math.PI / 2], [half + 360 + Math.PI * 38, -78, Math.PI * 1.5]]) {
    const p = pointAt(s, 2);
    expect(p.x).toBeCloseTo(76, 9);
    expect(p.z).toBeCloseTo(z, 9);
    expect(p.yaw).toBeCloseTo(yaw, 9);
  }
});

test('projection round trips both verges and wraps negative and multi-lap stations', () => {
  for (let i = -133; i <= 265; i++) {
    const s = i * LENGTH / 128;
    for (const offset of [-14, -HALF_WIDTH, 0, HALF_WIDTH, 14]) {
      const { x, z } = pointAt(s, offset);
      const p = project(x, z);
      expect(p.s).toBeGreaterThanOrEqual(0);
      expect(p.s).toBeLessThan(LENGTH);
      expect((p.s - s) / LENGTH).toBeCloseTo(Math.round((p.s - s) / LENGTH), 10);
      expect(p.lateral).toBeCloseTo(offset, 9);
    }
  }
  for (const [x, z] of [[76, 0], [76, 360], [76, 120], [-80, -1e-15], [500, 900]]) {
    const p = project(x, z);
    expect(p.s >= 0 && p.s < LENGTH).toBe(true);
    expect(sampleRoad(x, z, false).kind).toBe('grass');
  }
});

test('position and tangent are continuous across all joins, including the lap seam', () => {
  for (const s of [0, 360, half, half + 360]) {
    const a = pointAt(s - 0.001), b = pointAt(s + 0.001);
    expect(b.x - a.x).toBeCloseTo(0, 7);
    expect(Math.abs(b.z - a.z)).toBeCloseTo(0.002, 7);
    expect(Math.cos(b.yaw - a.yaw)).toBeCloseTo(1, 8);
    expect(roadAt(s - 0.001, 8.25).height).toBeCloseTo(roadAt(s + 0.001, 8.25).height, 7);
  }
});

test('asphalt, tapered rumble strips and grass meet at ground level', () => {
  expect(sampleRoad(-8.25, 320, false)).toEqual({ kind: 'kerb', height: 0.06, water: 0 });
  expect(roadAt(301.5, 8.25).height).toBeCloseTo(0.03, 8);
  expect(roadAt(320, -8.25).kind).toBe('grass');
  for (const side of [-1, 1]) {
    for (const s of [0, 365, 470, half, half + 410]) {
      expect(roadAt(s, side * HALF_WIDTH).kind).toBe('asphalt');
      expect(roadAt(s, side * (HALF_WIDTH + 0.25)).height).toBeCloseTo(0.03, 8);
      expect(roadAt(s, side * (HALF_WIDTH + 0.75)).kind).toBe('kerb');
      expect(roadAt(s, side * (HALF_WIDTH + 1.25)).height).toBeCloseTo(0.03, 8);
      expect(roadAt(s, side * (HALF_WIDTH + 1.51))).toEqual({ kind: 'grass', height: 0, water: 0 });
    }
    expect(roadAt(180, side * (HALF_WIDTH + 0.01)).kind).toBe('grass');
  }
});

test('rain changes water depth in metres, not the shape of the road', () => {
  for (const l of [0, 7.4, 7.8, 8.25, 11]) {
    const dry = roadAt(320, l), wet = roadAt(320, l, true);
    expect(wet.water).toBeGreaterThan(0);
    expect(wet.water).toBeLessThan(0.01);
    expect({ ...wet, water: 0 }).toEqual(dry);
  }
});
