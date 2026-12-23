import { expect, test } from 'bun:test';
import { Matrix4, Vector3 } from 'three';
import { FILM_GRID } from '../src/data/filmGrid';
import { DT, WATER, WHEEL_RADIUS } from '../src/supernova/contract';
import { HALF_WIDTH, LENGTH, project, sampleRoad } from '../src/supernova/circuit';
import { assist, createVehicle, stepVehicle } from '../src/supernova/dynamics';
import { Simulation } from '../src/supernova/simulation';
import { SceneData, type View } from '../src/supernova/pose';

const coast = { throttle: 0, brake: 0, steer: 0 };
const view: View = { camera: 'chase', wet: true, night: false, time: 4, dt: 1 / 60, team: 0 };
const wetSurface = (x: number, z: number) => sampleRoad(x, z, true);

test('wet right-front contact drives the corresponding wheel, upright and spray emitter in the GPU buffer', () => {
  const car = createVehicle(-7.46, 301.3, 0, 26);
  stepVehicle(car, coast, wetSurface);
  const scene = new SceneData(new Float32Array());
  scene.update([car], view, 1280, 720);
  const gpu = new DataView(scene.poses.buffer);
  // WGSL Pose: mat4x4f then vec4f. Slot 0 is track, 1 chassis, 2..5 wheels, 6..9 hubs.
  const read = (slot: number, byte: number) => gpu.getFloat32(80 * slot + byte, true);
  expect(car.wheels.map(w => w.height > .05)).toEqual([false, true, false, false]);
  expect(read(3, 52)).toBeCloseTo(WHEEL_RADIUS + .06, 5);
  expect(read(7, 52)).toBeCloseTo(read(3, 52), 6);
  expect(read(3, 64)).toBeCloseTo(car.wheels[1].spray, 6);
  expect(read(3, 68)).toBeCloseTo(.0008, 6);
  expect(read(2, 68)).toBeCloseTo(WATER.asphalt, 6);
  expect(read(3, 72)).toBeCloseTo(car.wheels[1].slip, 6);
  expect(read(3, 76)).toBeCloseTo(car.wheels[1].load, 2);
  expect(read(3, 76)).toBeGreaterThan(read(2, 76));
  expect(read(3, 20)).not.toBeCloseTo(1);
  expect(read(7, 20)).toBeCloseTo(1);
});

test('changing assists only filters controls going to the same four-wheel solver', () => {
  for (const assisted of [false, true]) {
    const sim = new Simulation();
    sim.auto = false;
    sim.assisted = assisted;
    sim.wet = true;
    const reference = structuredClone(sim.cars[0]);
    const raw = { throttle: 0, brake: 1, steer: .05 };
    for (let i = 0; i < 60; i++) stepVehicle(reference, assisted ? assist(reference, raw) : raw, wetSurface);
    sim.advance(.5, raw);
    expect(sim.cars[0]).toEqual(reference);
  }
});

test('the same input sampled at 30, 60 or 144 Hz leads to identical physics and no drift on pause', () => {
  const snapshots = [30, 60, 144].map(hz => {
    const sim = new Simulation();
    sim.reset(20);
    for (let i = 0; i < hz * 3; i++) sim.advance(1 / hz, coast);
    expect(sim.ticks).toBe(360);
    const before = structuredClone(sim.cars);
    sim.advance(0, { throttle: 0, brake: 1, steer: 1 });
    expect(sim.cars).toEqual(before);
    return sim.cars;
  });
  expect(snapshots[0]).toEqual(snapshots[1]);
  expect(snapshots[1]).toEqual(snapshots[2]);
});

test('demo driver completes dry and wet laps with assists on or off without leaving asphalt', () => {
  for (const wet of [false, true]) for (const assisted of [false, true]) {
    const sim = new Simulation();
    sim.wet = wet;
    sim.assisted = assisted;
    let laps = 0, previous = 47, deviation = 0;
    for (let i = 0; i < 65 * 120; i++) {
      sim.advance(DT, coast);
      const { x, z } = sim.cars[0];
      const { s, lateral } = project(x, z);
      if (previous > LENGTH - 2 && s < 2) laps++;
      previous = s;
      deviation = Math.max(deviation, Math.abs(lateral));
    }
    expect(deviation).toBeLessThan(HALF_WIDTH - 1);
    expect(laps).toBeGreaterThanOrEqual(1);
  }
});

test('the 22-car demonstration leaves clearance for the centre car when overtaking', () => {
  for (const wet of [false, true]) {
    const sim = new Simulation();
    sim.reset(22);
    sim.wet = wet;
    let closest = Infinity;
    for (let step = 0; step < 800; step++) {
      sim.advance(.1, coast);
      const poses = sim.cars.map(car => project(car.x, car.z));
      for (let i = 0; i < poses.length; i++) for (let j = 0; j < i; j++) {
        const gap = Math.abs(poses[i].s - poses[j].s);
        if (Math.min(gap, LENGTH - gap) < 5.5) closest = Math.min(closest, Math.abs(poses[i].lateral - poses[j].lateral));
      }
    }
    expect(Number.isFinite(closest)).toBe(true);
    expect(closest).toBeGreaterThan(2.3);
  }
});

test('a field reset drops fractional time, preserves mode and restores the grid', () => {
  const sim = new Simulation();
  sim.auto = sim.assisted = false;
  sim.wet = true;
  sim.advance(1 + DT * .6, coast);
  sim.reset(22);
  sim.advance(DT * .6, coast);
  expect(sim.ticks).toBe(0);
  expect([sim.auto, sim.assisted, sim.wet]).toEqual([false, false, true]);
  expect(sim.cars).toHaveLength(22);
  expect(sim.cars[0]).toEqual(new Simulation().cars[0]);
});

test('22 cars fit the storage array and the projection uses the canvas aspect ratio', () => {
  const sim = new Simulation();
  sim.reset(22);
  sim.advance(1, coast);
  expect(sim.cars.length).toBe(2 * FILM_GRID.teams.length);
  const scene = new SceneData(new Float32Array());
  const { x, y, z } = sim.cars[0];
  for (const [width, height] of [[1280, 720], [750, 1334]]) {
    scene.update(sim.cars, view, width, height);
    expect(scene.poses.every(Number.isFinite)).toBe(true);
    expect(scene.poses.at(-6)).toBeCloseTo(sim.cars.at(-1)!.z - 1.8, 3);
    const clip = new Matrix4().fromArray(scene.frame);
    const a = new Vector3(x, y + .5, z).applyMatrix4(clip);
    const b = new Vector3(x + 1, y + .5, z).applyMatrix4(clip);
    expect(Math.abs(a.x)).toBeLessThan(.01);
    expect(a.z).toBeGreaterThan(0);
    expect(a.z).toBeLessThan(1);
    expect(b.x).toBeLessThan(0);
    expect(Math.abs(clip.elements[5] / clip.elements[0])).toBeCloseTo(width / height, 1);
  }
});
