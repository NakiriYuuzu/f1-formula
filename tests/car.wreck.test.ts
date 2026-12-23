/**
 * A car off its wheels as both renderers draw it (src/render/car/wreckPose.ts): the wheels go with the body, torn ones
 * hang on their tethers without sinking into the road, and the shade under the car follows its height and the way it lies.
 */
import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import type { CarRenderState } from '../src/core/types';
import { matrixOf } from '../src/core/attitude';
import { createCarModel } from '../src/render/car/carModel';
import { hangingWheel, shadeOf } from '../src/render/car/wreckPose';
import { CORNERS } from '../src/supernova/contract';
import { plainSky } from '../src/supernova/daylight';
import { POSE_FLOATS, SceneData, type RaceView } from '../src/supernova/pose';
import { installFakeDom } from './renderHarness';

installFakeDom();

const LIVERY = { primary: '#d6222a', secondary: '#f2c200', accent: '#ffffff' } as never;
const RADIUS = 0.36;

function state(over: Partial<CarRenderState>, torn = 0): CarRenderState {
  return {
    carId: 1, x: 30, y: over.lift ?? 0, z: -20, yaw: 0.6, pitch: 0, roll: 0, speed: 30, steerAngle: 0, wheelSpin: 0, throttle: 0, brake: 0, rpm: 9000, gear: 5,
    drsOpen: false, compound: 'medium', rainLight: false, limiter: false, damage: { frontWing: 0, rearWing: 0, torn }, slip: 0, lockup: 0, impact: 0,
    surface: 'asphalt', boost: false, visible: true, ghost: false, lift: 0, ...over,
  } as CarRenderState;
}

/** Middle of each wheel in the world, and the way its axle points: WebGPU's pose rows, then WebGL's model. */
function wheels(car: CarRenderState): { at: THREE.Vector3; axle: THREE.Vector3 }[][] {
  const scene = new SceneData(new Float32Array(), undefined, 1);
  const camera = new THREE.PerspectiveCamera();
  scene.update([car], { target: car, camera, sky: plainSky(false, false), time: 0, dt: 0, wet: 0, rain: 0, lit: 0, line: 'off' } as unknown as RaceView, 640, 360);
  const model = createCarModel({ livery: LIVERY, number: 7, teamShort: 'TST', helmet: LIVERY, quality: 'low' });
  model.apply(car, 0);
  model.root.updateMatrixWorld(true);
  const read = (m: THREE.Matrix4) => ({ at: new THREE.Vector3().setFromMatrixPosition(m), axle: new THREE.Vector3().setFromMatrixColumn(m, 0).normalize() });
  const out = [
    [0, 1, 2, 3].map((w) => read(new THREE.Matrix4().fromArray(scene.poses, (6 + w) * POSE_FLOATS))),
    model.nodes.wheelPivots.map((pivot) => read(pivot.matrixWorld)),
  ];
  model.dispose();
  return out;
}

const POSES: [string, Partial<CarRenderState>][] = [
  ['nose up in the air', { lift: 1.4, pitch: 0.7, roll: 0.3 }],
  ['on its side', { lift: 0.8, roll: Math.PI / 2 }],
  ['on its roof', { lift: 0.95, pitch: 0.05, roll: 3.1 }],
  ['back on the road', { lift: 0.02, roll: -0.04 }],
];

describe('the wheels of a car off them', () => {
  for (const [name, pose] of POSES) {
    test(`${name}: WebGPU and WebGL put them in the same place, torn or not, and none sinks into the road`, () => {
      const car = state(pose, 0b0101);
      const [gpu, gl] = wheels(car);
      for (let w = 0; w < 4; w++) {
        expect(gpu[w].at.distanceTo(gl[w].at)).toBeLessThan(0.06);
        expect(Math.abs(gpu[w].axle.dot(gl[w].axle))).toBeGreaterThan(0.99);
        // (the road is at height 0; a tyre reaches down by its radius, less the more it lies on its side)
        const down = RADIUS * Math.sqrt(1 - Math.min(1, gpu[w].axle.y ** 2)) + 0.15 * Math.abs(gpu[w].axle.y);
        if ((car.damage.torn! >> w) & 1) expect(gpu[w].at.y).toBeGreaterThan(down - 0.12);
      }
      // a wheel still on: where the body has it, give or take its travel
      const m = matrixOf(car);
      const hub = new THREE.Vector3(gpu[1].at.x - car.x, gpu[1].at.y - car.y, gpu[1].at.z - car.z);
      const z = hub.x * m[2] + hub.y * m[5] + hub.z * m[8];
      expect(z).toBeCloseTo(CORNERS[1].z, 1);
      expect(hub.x * m[0] + hub.y * m[3] + hub.z * m[6]).toBeCloseTo(CORNERS[1].x, 1);
      expect(Math.abs(hub.x * m[1] + hub.y * m[4] + hub.z * m[7] - RADIUS)).toBeLessThan(0.08);
    });
  }

  test('a torn wheel stays within the length of its tethers, and one still on has none', () => {
    for (const [, pose] of POSES) {
      const car = state(pose, 0b1000);
      expect(hangingWheel(car, 0, 0.8, 1.98, RADIUS, 0.15)).toBeNull();
      const { at } = hangingWheel(car, 3, -0.8, -1.62, RADIUS, 0.2)!;
      expect(Math.hypot(at[0] + 0.8 * 0.45, at[1] - 0.3, at[2] + 1.62)).toBeLessThan(0.76);
    }
  });
});

test('the shade: the whole car standing, fainter with height, narrow on its side, on the road under it', () => {
  expect(shadeOf(state({}))).toMatchObject({ length: 1, width: 1, strength: 1, tyres: 1 });
  const high = shadeOf(state({ lift: 2 }));
  expect(high.strength).toBeLessThan(0.2);
  const side = shadeOf(state({ lift: 0.9, roll: Math.PI / 2 }));
  expect(side.width).toBeLessThan(0.6);
  expect(side.strength).toBeGreaterThan(0.6);
  expect(side.tyres).toBe(0);
  const roof = shadeOf(state({ lift: 0.95, roll: Math.PI }));
  expect(roof.length).toBeCloseTo(1, 5);
  expect(roof.width).toBeCloseTo(1, 5);
  expect(roof.strength).toBeGreaterThan(0.9);
  expect(roof.tyres).toBe(0);
});
