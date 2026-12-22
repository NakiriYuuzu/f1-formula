import { expect, test } from 'bun:test';
import { Matrix4, PerspectiveCamera, Vector3, WebGPUCoordinateSystem } from 'three';
import type { CarRenderState } from '../src/core/types';
import { plainSky, type Sky } from '../src/supernova/daylight';
import { SceneData, type RaceView } from '../src/supernova/pose';
import { FRAME } from '../src/supernova/render/frame';

const day = plainSky(false, false);
/** The followed car stands at (x, z), the camera 7 m behind it. */
function show(scene: SceneData, x: number, z: number, near = .2, light: Sky['light'] = day.light) {
  const target = { x, y: 0, z, yaw: .7, pitch: 0, roll: 0, speed: 0, steerAngle: 0, wheelSpin: 0, carId: 1 } as unknown as CarRenderState;
  const camera = new PerspectiveCamera(75, 16 / 9, near, 6500);
  camera.coordinateSystem = WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  camera.position.set(x - 7 * Math.sin(.7), 2, z - 7 * Math.cos(.7));
  camera.lookAt(x, 3, z);
  camera.updateMatrixWorld();
  const view = { target, camera, sky: { ...day, light }, time: 0, dt: 0, wet: 0, rain: 0, lit: 0, line: 'off' } as unknown as RaceView;
  scene.update([], view, 2560, 1440);
  return { camera, light: new Matrix4().fromArray(scene.frame, FRAME.lightClip) };
}

test('the sky stands still to a fifth of a pixel 2 km from the origin, even for the camera on the nose', () => {
  const scene = new SceneData(new Float32Array()), pixel = 2 * Math.tan(75 * Math.PI / 360) / 1440;
  for (let i = 0; i < 200; i++) {
    const { camera } = show(scene, 1700 + .013 * i, 1300 + .011 * i, .03);
    // As viewRay() in common.wgsl does it, in 32-bit floats.
    const m = scene.frame.subarray(FRAME.unproject, FRAME.unproject + 16), corner = [.31, .42, 1, 1];
    const ray = new Vector3(...[0, 1, 2].map(row => corner.reduce((sum, v, k) => Math.fround(sum + Math.fround(m[4 * k + row] * Math.fround(v))), 0))).normalize();
    const exact = new Vector3(.31, .42, .5).applyMatrix4(camera.projectionMatrixInverse).transformDirection(camera.matrixWorld);
    expect(ray.distanceTo(exact)).toBeLessThan(.2 * pixel);
  }
});

test('shadows keep to whole texels of the map in use while the car moves', () => {
  for (const size of [1024, 2048, 4096]) {
    const scene = new SceneData(new Float32Array(), undefined, undefined, size);
    const corner = (i: number) => new Vector3().applyMatrix4(show(scene, 900 + .13 * i, -400 + .09 * i).light);
    const first = corner(0);
    for (let i = 1; i < 40; i++) {
      const moved = corner(i).sub(first).multiplyScalar(size / 2);
      expect(Math.abs(moved.x - Math.round(moved.x))).toBeLessThan(.01);
      expect(Math.abs(moved.y - Math.round(moved.y))).toBeLessThan(.01);
    }
    expect(corner(40).distanceTo(first)).toBeGreaterThan(.01);
  }
});

test('the shadow map holds the ground it covers and what shades it, at noon as at sunset', () => {
  const scene = new SceneData(new Float32Array());
  for (const degrees of [60, 28, 10, 3.5]) {
    const e = degrees * Math.PI / 180, sun = new Vector3(Math.cos(e), Math.sin(e), 0);
    const { light } = show(scene, 500, 500, .2, sun.toArray());
    // The middle of the map on the ground, then along the ground to its edges, away from the sun and towards it.
    const middle = new Vector3(500 + 28 * Math.sin(.7), 0, 500 + 28 * Math.cos(.7)), reach = .99 * 68 / Math.sin(e);
    for (const ground of [-reach, -reach / 2, 0]) {
      const p = middle.clone().add(new Vector3(ground, 0, 0)).applyMatrix4(light);
      expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThanOrEqual(1);
      expect(p.z).toBeGreaterThan(0);
      expect(p.z).toBeLessThan(1);
    }
    // The top of a stand 25 m high whose shadow falls on the middle.
    expect(middle.clone().addScaledVector(sun, 25 / sun.y).applyMatrix4(light).z).toBeGreaterThan(0);
  }
  // The gap between a surface and its own shadow is the same length at every hour.
  const gap = (y: number) => {
    const { light } = show(scene, 0, 0, .2, [Math.sqrt(1 - y * y), y, 0]);
    return scene.frame[FRAME.shadowBias] / new Vector3(light.elements[2], light.elements[6], light.elements[10]).length();
  };
  expect(gap(.06)).toBeCloseTo(gap(.8), 3);
});
