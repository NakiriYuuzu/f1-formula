import { expect, test } from 'bun:test';
import { PerspectiveCamera, Vector3, WebGPUCoordinateSystem } from 'three';
import type { CarRenderState } from '../src/core/types';
import { plainSky } from '../src/supernova/daylight';
import { SceneData, type RaceView } from '../src/supernova/pose';
import { FRAME } from '../src/supernova/render/frame';

/** The followed car stands at (x, z), the camera 7 m behind it. */
function show(scene: SceneData, x: number, z: number, near: number) {
  const target = { x, y: 0, z, yaw: .7, pitch: 0, roll: 0, speed: 0, steerAngle: 0, wheelSpin: 0, carId: 1 } as unknown as CarRenderState;
  const camera = new PerspectiveCamera(75, 16 / 9, near, 6500);
  camera.coordinateSystem = WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  camera.position.set(x - 7 * Math.sin(.7), 2, z - 7 * Math.cos(.7));
  camera.lookAt(x, 3, z);
  camera.updateMatrixWorld();
  const view = { target, camera, sky: plainSky(false, false), time: 0, dt: 0, wet: 0, rain: 0, lit: 0, line: 'off' } as unknown as RaceView;
  scene.update([], view, 2560, 1440);
  return camera;
}

test('the sky stands still to a fifth of a pixel 2 km from the origin, even for the camera on the nose', () => {
  const scene = new SceneData(new Float32Array()), pixel = 2 * Math.tan(75 * Math.PI / 360) / 1440;
  for (let i = 0; i < 200; i++) {
    const camera = show(scene, 1700 + .013 * i, 1300 + .011 * i, .03);
    // As viewRay() in common.wgsl does it, in 32-bit floats.
    const m = scene.frame.subarray(FRAME.unproject, FRAME.unproject + 16), corner = [.31, .42, 1, 1];
    const ray = new Vector3(...[0, 1, 2].map(row => corner.reduce((sum, v, k) => Math.fround(sum + Math.fround(m[4 * k + row] * Math.fround(v))), 0))).normalize();
    const exact = new Vector3(.31, .42, .5).applyMatrix4(camera.projectionMatrixInverse).transformDirection(camera.matrixWorld);
    expect(ray.distanceTo(exact)).toBeLessThan(.2 * pixel);
  }
});
