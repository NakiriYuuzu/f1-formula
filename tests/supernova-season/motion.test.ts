import { expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { DT } from '../../src/supernova/contract';
import { Simulation } from '../../src/supernova/simulation';
import { SceneData } from '../../src/supernova/pose';
import { FRAME } from '../../src/supernova/render/frame';
import { sampleMotion } from '../../src/supernova/motion';
import { batchTrack } from '../../src/supernova/trackBatches';
import { VERTEX_FLOATS } from '../../src/supernova/mesh';

const coast = { throttle: 0, brake: 0, steer: 0 };

test('a moving car and chase camera keep moving across fractional frames without changing physics', () => {
  const sim = new Simulation();
  const scene = new SceneData(new Float32Array());
  sim.advance(DT * 2, coast);
  const state = structuredClone(sim.cars);
  let last = 0;
  for (let i = 0; i < 4; i++) {
    if (i) sim.advance(DT / 4, coast);
    scene.update(sim.renderCars, { camera: 'chase', team: 0, night: false, wet: false, time: sim.renderTime, dt: DT / 4 }, 1280, 720);
    const cameraZ = scene.frame[50];
    if (i) expect(cameraZ - last).toBeCloseTo(state[0].speed * DT / 4, 3);
    last = cameraZ;
  }
  expect(sim.cars).toEqual(state);
  sim.reset(22);
  expect(sim.renderTime).toBe(0);
  expect(sim.renderCars.map(c => c.z)).toEqual(sim.cars.map(c => c.z));
});

test('a wheel continues rotating across a heading wrap, but a recovery snaps to the new position', () => {
  const [a] = new Simulation().cars;
  const b = structuredClone(a), out = structuredClone(a);
  a.yaw = Math.PI - .02;
  b.yaw = -Math.PI + .02;
  b.wheels[0].spin = 1.6;
  sampleMotion(out, a, b, .5);
  expect(Math.cos(out.yaw)).toBeCloseTo(-1, 6);
  expect(out.wheels[0].spin).toBeCloseTo(.8);
  b.x += 25;
  sampleMotion(out, a, b, .5);
  expect(out.x).toBe(b.x);
});

test('a night floodlight fades into view instead of turning on fully at the range limit', () => {
  const sim = new Simulation();
  const car = sim.cars[0];
  const view = { camera: 'chase', team: 0, night: true, wet: false, time: 0, dt: DT } as const;
  const scene = new SceneData(new Float32Array([0, 12, 200]));
  const brightness = (distance: number) => {
    car.z = 200 - distance + 7.15;
    scene.update(sim.cars, view, 1280, 720);
    return scene.frame[FRAME.lamps + 3];
  };
  expect(brightness(261)).toBe(0);
  expect(brightness(259.8)).toBeLessThan(.01);
  expect(brightness(180)).toBe(1);
});

test('track culling keeps each triangle intact, including faces crossing a cell boundary', () => {
  const points = [[0, 0, 0], [210, 4, 0], [210, 0, 1], [-900, 0, 0], [-898, 4, 1], [-890, 2, 1]];
  const vertices = new Float32Array(points.length * VERTEX_FLOATS);
  points.forEach((point, i) => vertices.set(point, i * VERTEX_FLOATS));
  const indices = new Uint32Array([0, 1, 2, 3, 4, 5, 0, 2, 3]);
  const mesh = batchTrack({ vertices, indices });
  const triangles: string[] = [];
  for (const { sphere, start, count } of mesh.batches) {
    for (let i = start; i < start + count; i += 3) {
      const face = mesh.indices.slice(i, i + 3);
      triangles.push(face.join(','));
      for (const index of face) expect(sphere.center.distanceTo(new Vector3(...points[index]))).toBeLessThanOrEqual(sphere.radius + 1e-6);
    }
  }
  expect(triangles.sort()).toEqual(['0,1,2', '0,2,3', '3,4,5']);
});
