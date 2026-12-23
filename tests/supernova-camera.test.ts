import { expect, test } from 'bun:test';
import { PerspectiveCamera } from 'three';
import type { CameraMode, CarRenderState } from '../src/core/types';
import { sanitizeSettings } from '../src/meta/save';
import { CameraMotion } from '../src/supernova/cameraMotion';

const car = (change: Partial<CarRenderState> = {}) => ({ carId: 1, x: 0, y: 0, z: 0, yaw: 0, speed: 0, surface: 'asphalt', impact: 0, visible: true, damage: { frontWing: 0, rearWing: 0 }, ...change }) as CarRenderState;
/** Drives straight ahead and tells how far the camera strays: metres and radians. */
function ride(seconds: number, state: (t: number) => Partial<CarRenderState>, mode: CameraMode = 'cockpit', hz = 60) {
  const motion = new CameraMotion(), out: { t: number; x: number; y: number; z: number; turn: number }[] = [];
  let z = 0;
  for (let i = 0; i <= seconds * hz; i++) {
    const t = i / hz, now = car(state(t)), camera = new PerspectiveCamera();
    if (i) z += now.speed / hz;
    camera.position.set(0, 1, z);
    motion.apply(camera, { ...now, z }, mode, t);
    out.push({ t, x: camera.position.x, y: camera.position.y - 1, z: camera.position.z - z, turn: 2 * Math.acos(Math.min(1, Math.abs(camera.quaternion.w))) });
  }
  return out;
}
const most = (list: { turn: number }[]) => Math.max(...list.map(s => s.turn));

test('the camera is still at rest, buzzes at speed and rattles over kerbs', () => {
  expect(most(ride(2, () => ({})))).toBeLessThan(1e-6);
  const slow = most(ride(2, () => ({ speed: 30 }))), fast = most(ride(2, () => ({ speed: 90 }))), kerb = most(ride(2, () => ({ speed: 60, surface: 'kerb' })));
  expect(slow).toBeLessThan(1e-6);
  expect(fast).toBeWithin(.0008, .006);
  expect(kerb).toBeWithin(.004, .02);
  expect(most(ride(2, () => ({ speed: 90, surface: 'gravel' }), 'tv'))).toBeLessThan(1e-6);
});

test('a blow throws the head on and it comes to rest again, at any frame rate', () => {
  const hit = (t: number) => t < .5 ? { speed: 20 } : { speed: 0, impact: 6000 * Math.exp(-5 * (t - .5)) };
  const peaks = [30, 60, 144].map(hz => {
    const run = ride(2.5, hit, 'cockpit', hz), after = run.filter(s => s.t > .5 && s.t < .62);
    expect(Math.max(...after.map(s => s.z))).toBeGreaterThan(.02);
    expect(Math.max(...run.map(s => Math.hypot(s.x, s.y, s.z)))).toBeLessThan(.1);
    expect(most(run.filter(s => s.t > 1.6))).toBeLessThan(.0005);
    return most(run);
  });
  expect(Math.max(...peaks) / Math.min(...peaks)).toBeLessThan(1.35);
});

test('nothing moves while the race is paused, and a jump of the clock is no blow', () => {
  const motion = new CameraMotion(), seen = (state: Partial<CarRenderState>, t: number) => {
    const camera = new PerspectiveCamera();
    motion.apply(camera, car(state), 'cockpit', t);
    return [...camera.position.toArray(), ...camera.quaternion.toArray()];
  };
  seen({ speed: 80 }, 10);
  const held = seen({ speed: 80, z: 1.3 }, 10 + 1 / 60);
  expect(seen({ speed: 80, z: 1.3 }, 10 + 1 / 60)).toEqual(held);
  expect(seen({ impact: 5000, z: 900 }, 300)).toEqual([0, 0, 0, 0, 0, 0, 1]);
});

test('less motion is a setting of its own', () => {
  expect(sanitizeSettings({}).reduceMotion).toBe(false);
  expect(sanitizeSettings({ reduceMotion: true }).reduceMotion).toBe(true);
  Object.assign(globalThis, { matchMedia: () => ({ matches: true }) });
  try {
    expect(sanitizeSettings({}).reduceMotion).toBe(true);
    expect(sanitizeSettings({ reduceMotion: false }).reduceMotion).toBe(false);
  } finally { Reflect.deleteProperty(globalThis, 'matchMedia'); }
});
