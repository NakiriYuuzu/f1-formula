import { expect, test } from 'bun:test';
import { Box3, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { HALF_WIDTH, LENGTH, pointAt, sampleRoad } from '../../src/supernova/circuit';
import { buildCircuit } from '../../src/supernova/circuit/scenery';

const lamps: number[] = [];
const parts = buildCircuit(lamps);
const material = new MeshBasicMaterial();
const meshes = parts.map(part => {
  const mesh = new Mesh(part.geometry, material);
  mesh.name = part.name;
  return mesh;
});
const ground = meshes.filter((_, i) => ['asphalt', 'grass', 'kerb'].includes(parts[i].finish ?? ''));
const ray = new Raycaster(new Vector3(), new Vector3(0, -1, 0));

function cast(s: number, lateral: number, targets = ground) {
  const { x, z } = pointAt(s, lateral);
  ray.ray.origin.set(x, 4, z);
  const hit = ray.intersectObjects(targets, false)[0];
  if (!hit) throw new Error(`Gap or reversed winding at s=${s}, lateral=${lateral}`);
  return { part: hit.object.name, y: hit.point.y, surface: sampleRoad(x, z, false) };
}

test('named triangle batches have finite bounds, valid indices and unit normals', () => {
  const bounds = new Box3();
  let triangles = 0;
  expect(new Set(parts.map(p => p.name)).size).toBe(parts.length);
  expect(parts.some(p => p.finish === 'lamp')).toBe(true);
  expect(parts.some(p => p.finish === 'glass')).toBe(true);
  for (const { geometry, name, finish } of parts) {
    const pos = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
    expect(name.length).toBeGreaterThan(0);
    expect(finish).not.toBe('paint');
    expect(pos.count).toBeGreaterThan(0);
    expect(normal.count).toBe(pos.count);
    expect(pos.array.every(Number.isFinite)).toBe(true);
    let normalError = 0;
    for (let i = 0; i < normal.count; i++) {
      const lengthSq = normal.getX(i) ** 2 + normal.getY(i) ** 2 + normal.getZ(i) ** 2;
      normalError = Math.max(normalError, Math.abs(1 - lengthSq));
    }
    expect(normalError).toBeLessThan(1e-5);
    const index = geometry.getIndex();
    if (index) expect(index.array.every(v => v < pos.count)).toBe(true);
    const count = index?.count ?? pos.count;
    expect(count % 3).toBe(0);
    triangles += count / 3;
    geometry.computeBoundingBox();
    if (geometry.boundingBox) bounds.union(geometry.boundingBox);
  }
  expect(triangles).toBeLessThan(240_000);
  expect(bounds.containsPoint(new Vector3(-HALF_WIDTH, 0, -76))).toBe(true);
  expect(bounds.containsPoint(new Vector3(152 + HALF_WIDTH, 0, 436))).toBe(true);
});

test('one light centre per mast sits inside its emitting panel, not on the support pole', () => {
  const emitters = meshes.filter((_, i) => parts[i].finish === 'lamp');
  const up = new Raycaster(new Vector3(), new Vector3(0, 1, 0));
  const centres = new Set<string>();
  expect(lamps.length).toBe(28 * 3);
  for (let i = 0; i < lamps.length; i += 3) {
    const [x, y, z] = lamps.slice(i, i + 3);
    centres.add(`${x},${z}`);
    expect(y).toBe(12.76);
    up.ray.origin.set(x, y - 1, z);
    const panel = up.intersectObjects(emitters, false)[0];
    expect(panel.point.y).toBeCloseTo(y - 0.13, 5);
  }
  expect(centres.size).toBe(28);
});

test('the right-hand probe hits the raised red block between white blocks', () => {
  const probe = cast(320, 8.25, meshes);
  expect(probe.part).toBe('Red kerb blocks');
  expect(probe.y).toBeCloseTo(0.06, 7);
  expect(cast(317, 8.25).part).toBe('White kerb blocks');
  expect(cast(322, 8.25).part).toBe('White kerb blocks');
});

test('front-facing road, kerb and grass triangles follow contact across tapers, bends and joins', () => {
  const half = LENGTH / 2;
  for (const s of [0, 10.7, 52.8, 192, 300.6, 302.35, 320, 349.6, 360, 410.87, 491.25, half - 0.1,
    half, half + 51.8, half + 301.4, half + 360, half + 476.44, LENGTH - 0.1]) {
    for (const side of [-1, 1]) {
      for (const l of [1, 7.45, 7.64, 7.91, 8.24, 8.62, 8.93, 9.17, 12.4]) {
        const { part, y, surface } = cast(s, side * l);
        expect(parts.find(p => p.name === part)?.finish).toBe(surface.kind);
        expect(Math.abs(y - surface.height)).toBeLessThan(0.00006);
      }
    }
  }
});

test('the racing lanes have clearance below the lighting bridges around the full lap', () => {
  for (let i = 0; i < 120; i++) {
    for (const l of [-6.5, 0, 6.5]) {
      const { y } = cast(i * LENGTH / 120, l, meshes);
      expect(Math.abs(y)).toBeLessThan(0.005);
    }
  }
});
