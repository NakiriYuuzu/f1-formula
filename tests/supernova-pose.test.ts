import { expect, test } from 'bun:test';
import { BoxGeometry, PerspectiveCamera, Vector3, WebGPUCoordinateSystem } from 'three';
import type { CarRenderState } from '../src/core/types';
import { cameraBar } from '../src/supernova/car/body';
import { brokenOff, harmOf, PIECE } from '../src/supernova/car/pieces';
import { plainSky } from '../src/supernova/daylight';
import { JOINTS, pack } from '../src/supernova/mesh';
import { packSlopes, POSE_FLOATS, SceneData, tyreState, unpackSlopes, type RaceView } from '../src/supernova/pose';
import { FRAME } from '../src/supernova/render/frame';
import { getLayout } from '../src/data/tracks/index';
import { axleGeometry } from '../src/physics/spec';
import { poseAt, projectToTrack } from '../src/track/project';
import { kerbRise, kerbUnder } from '../src/track/road';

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

test('lost pieces, a flat tyre and hot discs keep out of each other\'s way in the poses', () => {
  const car = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 70, brake: 1, steerAngle: 0, wheelSpin: 0, carId: 1, compound: 'soft', discs: [910, 900, 640, 650],
    damage: { frontWing: .8, rearWing: 0, suspension: .7, corner: 3 } } as unknown as CarRenderState;
  const camera = new PerspectiveCamera(), scene = new SceneData(new Float32Array());
  const view = { target: car, camera, sky: plainSky(false, false), time: 0, dt: 0, wet: 0, rain: 0, lit: 0, line: 'off', first: true } as unknown as RaceView;
  scene.update([car], view, 100, 100);
  const data = (joint: number) => [...scene.poses.subarray((1 + joint) * POSE_FLOATS + 16, (2 + joint) * POSE_FLOATS)];
  expect(JOINTS).toBe(9);
  const [gone, flat] = data(8);
  expect(gone).toBe(brokenOff(harmOf(car), 1));
  expect(gone).toBeGreaterThan(0);
  // What its crew has in hand is not on the car either.
  scene.update([{ ...car, service: { front: 0, rear: 0, off: 0, gone: 1 << PIECE.nose } } as unknown as CarRenderState], view, 100, 100);
  expect(data(8)[0]).toBe(gone | 1 << PIECE.nose);
  scene.update([car], view, 100, 100);
  // The shader compares it with the joint of the vertex.
  const tyre = pack([{ name: 'tyre', geometry: new BoxGeometry(), color: 0, roughness: 1, finish: 'rubber', group: 'wheel', corner: 3 }]);
  expect(flat).toBe(tyre.vertices[12]);
  // Degrees C, as the physics says it.
  [1, 2, 3, 4].forEach((joint, w) => expect(data(joint)[0]).toBeCloseTo([.91, .9, .64, .65][w], 6));
});

test('the shader learns how old and how worn the tyres are, and that a stop puts on new ones', () => {
  const car = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, steerAngle: 0, wheelSpin: 0, carId: 1, compound: 'soft',
    damage: { frontWing: 0, rearWing: 0 }, pitWork: { compound: 'hard' } } as unknown as CarRenderState;
  const scene = new SceneData(new Float32Array());
  // The first wheels in the hands of a crew take the poses after the car's.
  const seen = (more: Partial<CarRenderState>, first = 0) => {
    const target = { ...car, ...more }, sets = [{ carId: 1, compound: 'inter', used: { laps: 0, wear: 0 }, shown: 15, seated: 0, matrices: new Float32Array(64), x: 0, y: 0, z: 0 }];
    scene.update([target], { target, sets, camera: new PerspectiveCamera(), sky: plainSky(false, false), time: 0, dt: 0, wet: 0, rain: 0, lit: 0, line: 'off', first: true } as unknown as RaceView, 100, 100);
    const tyres = scene.poses[(1 + first + 6) * POSE_FLOATS + 19], state = Math.floor(tyres / 4); // as mesh.wgsl and rubber() in car.wgsl read it
    return { tread: tyres % 4, laps: Math.floor(state / 256) / 8, wear: state % 256 / 255 };
  };
  const tyre = { laps: 12.4, wear: .6 };
  expect(seen({ tyre }).laps).toBe(12.375);
  expect(seen({ tyre }).wear).toBeCloseTo(.6, 2);
  expect(seen({ tyre }).tread).toBe(0);
  expect(seen({ tyre, compound: 'wet' })).toEqual({ ...seen({ tyre }), tread: 2 });
  expect(seen({ tyre }, JOINTS)).toEqual({ tread: 1, laps: 0, wear: 0 });
  expect(seen({})).not.toEqual({ tread: 0, laps: 0, wear: 0 });
  // The set of the formation lap crosses the start line, where its laps count from 0 again. The next set is new.
  const laps = (tyre: { laps: number; wear: number }, carId: number) => seen({ tyre, carId }).laps;
  expect([laps({ laps: .98, wear: 0 }, 2), laps({ laps: .01, wear: .001 }, 2), laps({ laps: 1.3, wear: .05 }, 2), laps({ laps: .4, wear: 0 }, 2)]).toEqual([.875, .875, 1.25, .375]);
  // Whole numbers of 32-bit floats, however long the stint.
  const most = 4 * tyreState({ laps: 1000, wear: 1 }) + 2;
  expect(Math.fround(most)).toBe(most);
});

test('each tyre stands on the ground under it: on the road, across a steep one and on a kerb', () => {
  const track = getLayout('spa'), scene = new SceneData(new Float32Array(), track), axles = axleGeometry();
  // La Source and the way down to Eau Rouge: 5 % and more of slope, and a car that slides across it.
  for (const s of [330, 700, 900]) for (const lateral of [0, 3]) for (const turned of [0, .6, 1.5]) {
    const at = poseAt(track, s, lateral), car = { ...at, yaw: at.yaw + turned, pitch: .02, roll: -.03, heave: -.01, speed: 0, steerAngle: 0, wheelSpin: 0, carId: 1, visible: true, compound: 'soft',
      damage: { frontWing: 0, rearWing: 0 } } as unknown as CarRenderState;
    scene.update([car], { target: car, axles, camera: new PerspectiveCamera(), sky: plainSky(false, false), time: 0, dt: 0, wet: 0, rain: 0, lit: 0, line: 'off', first: true } as unknown as RaceView, 100, 100);
    for (let w = 0; w < 4; w++) {
      const [x, y, z] = scene.poses.subarray((2 + w) * POSE_FLOATS + 12), sink = scene.poses[(2 + w) * POSE_FLOATS + 17];
      const hit = projectToTrack(track, x, z, undefined, at.y);
      if (Math.abs(hit.lateral) < hit.halfWidth - .5) expect(Math.abs(y - .36 + sink - hit.height)).toBeLessThan(.004);
    }
  }
  // The tread over a kerb: the plane it is pressed on leaves out nothing that is higher, and touches.
  const kerb = track.kerbRight.findIndex(width => width > 1), s = track.s[kerb], half = .2;
  for (let beside = -.3; beside < track.kerbRight[kerb] + .3; beside += .05) {
    const at = poseAt(track, s, track.halfWidth[kerb] + beside), { rise, tilt } = kerbUnder(track, projectToTrack(track, at.x, at.z, kerb), at.yaw, half);
    const gaps = Array.from({ length: 41 }, (_, i) => { const left = half * (i / 20 - 1); return rise + tilt * left - kerbRise(beside - left, track.kerbRight[kerb]); });
    expect(Math.min(...gaps)).toBeGreaterThan(-1e-3);
    expect(Math.min(...gaps)).toBeLessThan(2e-3);
  }
});

test('the slopes under a tyre survive the way to the shader', () => {
  for (const [along, across] of [[0, 0], [.18, -.09], [-.11, .14], [-.2, -.2]]) {
    const [a, b] = unpackSlopes(Math.fround(packSlopes(along, across)));
    expect(a).toBeCloseTo(along, 3);
    expect(b).toBeCloseTo(across, 3);
  }
  expect(packSlopes(0, 0)).toBe(0);
});

test('a picture taken from the car does not show what it is taken from, only the same part of other cars', () => {
  expect(new Set(cameraBar(false).map(p => p.piece))).toEqual(new Set([PIECE.camera]));
  const cars = [1, 2].map(carId => ({ x: 9 * carId, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, steerAngle: 0, wheelSpin: 0, carId, compound: 'soft', damage: { frontWing: 0, rearWing: 0 } }) as unknown as CarRenderState);
  const gone = (from?: 'camera' | 'head') => {
    const scene = new SceneData(new Float32Array());
    scene.update(cars, { target: cars[1], from, camera: new PerspectiveCamera(), sky: plainSky(false, false), time: 0, dt: 0, wet: 0, rain: 0, lit: 0, line: 'off', first: true } as unknown as RaceView, 100, 100);
    return [0, 1].map(i => scene.poses[(1 + i * JOINTS + 8) * POSE_FLOATS + 16]);
  };
  expect(gone('camera')).toEqual([0, 1 << PIECE.camera]);
  expect(gone('head')).toEqual([0, 1 << PIECE.head]);
  expect(gone()).toEqual([0, 0]);
});

test('the load of each wheel reaches the shader: how far its tyre is pressed in, and its hub as much lower', () => {
  const loads = [2700, 5400, 8100, 27000], wheels = loads.map(load => ({ spin: 0, compression: 0, load, water: 0, slip: 0, spray: 0 }));
  const car = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 70, steerAngle: 0, wheelSpin: 0, carId: 1, compound: 'soft',
    damage: { frontWing: 0, rearWing: 0 } } as unknown as CarRenderState;
  const seen = (target: CarRenderState) => {
    const scene = new SceneData(new Float32Array());
    scene.update([target], { target, camera: new PerspectiveCamera(), sky: plainSky(false, false), time: 0, dt: 0, wet: 0, rain: 0, lit: 0, line: 'off', first: true } as unknown as RaceView, 100, 100);
    return [0, 1, 2, 3].map(w => ({ sink: scene.poses[(2 + w) * POSE_FLOATS + 17], hub: scene.poses[(6 + w) * POSE_FLOATS + 13] }));
  };
  // 270 N per mm, and never deeper than 38 mm
  for (const [w, { sink, hub }] of seen({ ...car, wheels }).entries()) {
    expect(sink).toBeCloseTo([.01, .02, .03, .038][w], 6);
    expect(hub).toBeCloseTo(.36 - sink, 6);
  }
  // a replay without wheel loads shows a resting car
  for (const { sink } of seen(car)) expect(sink).toBeCloseTo(2000 / 270_000, 6);
});

test('the shade of a car goes with it on its wheels; off them it lies on the road below, fainter with height, and its wheels stay with it', () => {
  const scene = new SceneData(new Float32Array(), undefined, 4), car = { x: 7, y: 1.4, z: -3, yaw: .3, pitch: 0, roll: 0, speed: 40, steerAngle: 0, wheelSpin: 0, carId: 9, compound: 'soft',
    damage: { frontWing: 0, rearWing: 0, suspension: 1, corner: 1 } } as unknown as CarRenderState;
  const cars = [car, { ...car, lift: 0, y: 0 }, { ...car, lift: 1.4 }];
  scene.update(cars, { target: car, camera: new PerspectiveCamera(), sky: plainSky(false, false), time: 0, dt: 0, wet: 0, rain: 0, lit: 0, line: 'off', first: true } as unknown as RaceView, 100, 100);
  const shade = (i: number) => scene.poses.subarray((scene.shades + i) * POSE_FLOATS, (scene.shades + i + 1) * POSE_FLOATS);
  expect([...shade(0)]).toEqual([...scene.poses.subarray(POSE_FLOATS, POSE_FLOATS + 16), 1, 1, 0, 0]);
  expect(shade(1)[16]).toBeCloseTo(1, 5);
  for (const i of [1, 2]) expect(shade(i)[13]).toBeCloseTo(.008, 5);
  expect(shade(2)[16]).toBeLessThan(.3);
  const gone = [0, 1, 2].map(i => scene.poses[(1 + i * JOINTS + 8) * POSE_FLOATS + 16]);
  expect(gone).toEqual([brokenOff(harmOf(car), 9), 0, 0]);
  expect(gone[0]).toBe(1 << (PIECE.wheel + 1));
});

test('every car flashes its rear light four times a second at moments of its own, and burns it without a break where less motion is asked for', () => {
  const cars = Array.from({ length: 22 }, (_, carId) => ({ x: 9 * carId, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, steerAngle: 0, wheelSpin: 0, carId, compound: 'wet',
    rainLight: carId !== 5, damage: { frontWing: 0, rearWing: 0 } }) as unknown as CarRenderState);
  const lamps = (time: number, calm = false, order = cars) => {
    const scene = new SceneData(new Float32Array());
    scene.update(order, { target: order[0], calm, camera: new PerspectiveCamera(), sky: plainSky(false, false), time, dt: 0, wet: 1, rain: 1, lit: 0, line: 'off', first: true } as unknown as RaceView, 100, 100);
    return order.map((_, i) => scene.poses[(1 + i * JOINTS + 5) * POSE_FLOATS + 16]);
  };
  // 0 off, 1 dark between two flashes, 2 lit, as lampNow() and lampMean() in common.wgsl read it
  const times = Array.from({ length: 1000 }, (_, i) => 61 + i / 1000), seen = times.map(time => lamps(time));
  const begins = cars.map((_, car) => times.flatMap((time, i) => (i && seen[i][car] === 2 && seen[i - 1][car] === 1 ? [time] : [])));
  for (const [car, moments] of begins.entries()) {
    if (car === 5) { expect(new Set(seen.map(s => s[car]))).toEqual(new Set([0])); continue; }
    expect(moments.length).toBeWithin(3, 5);
    for (let i = 1; i < moments.length; i++) expect(moments[i] - moments[i - 1]).toBeCloseTo(.25, 2);
    expect(seen.filter(s => s[car] === 2).length / seen.length).toBeCloseTo(.5, 1);
  }
  // No two in step, and at any moment about half of the field is lit.
  const phases = begins.filter(b => b.length).map(([first]) => first % .25).sort((a, b) => a - b);
  for (let i = 1; i < phases.length; i++) expect(phases[i] - phases[i - 1]).toBeGreaterThan(.003);
  for (const s of seen) expect(s.filter(v => v === 2).length).toBeWithin(7, 15);
  // The same moment looks the same in a replay and to a player whose game lists the cars in another order.
  expect(lamps(61.3)).toEqual(lamps(61.3));
  expect(lamps(61.3, false, cars.toReversed())).toEqual(lamps(61.3).toReversed());
  for (const time of times.filter((_, i) => i % 50 === 0)) expect(lamps(time, true)).toEqual(cars.map(({ carId }) => (carId === 5 ? 0 : 2)));
});

test('only the lamp itself flashes, not the spray and the wet road it lights', async () => {
  const wgsl = (name: string) => Bun.file(new URL(`../src/supernova/render/wgsl/${name}.wgsl`, import.meta.url)).text();
  expect(await wgsl('common')).toContain('fn lampMean(signal: f32) -> f32 { return .5 * min(1, signal); }'); // 1 and 2 give the same
  for (const name of ['puffs', 'mirror']) {
    expect(await wgsl(name)).toContain('lampMean(');
    expect(await wgsl(name)).not.toContain('lampNow(');
  }
  // The road finds the lamp in the picture by its alpha, lit or dark, and takes the same light from it.
  expect(await wgsl('car')).toContain('if ((parts & OTHER) > 0 && in.kind == RAIN_LIGHT && in.signals.x > 0) { leaves.a = -.5 - LAMP_ALPHA; }');
  expect(await wgsl('search')).toContain('let lamp = rearLamp(here.a);');
});

test('the DRS flap takes .15 s to turn 24 degrees; a car seen for the first time or after a jump has it where it belongs', () => {
  const scene = new SceneData(new Float32Array()), car = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 80, steerAngle: 0, wheelSpin: 0, carId: 1, compound: 'soft',
    damage: { frontWing: 0, rearWing: 0 } } as unknown as CarRenderState;
  const turned = (drsOpen: boolean, dt: number, { first = true, seek = false } = {}) => {
    const target = { ...car, drsOpen };
    scene.update([target], { target, camera: new PerspectiveCamera(), sky: plainSky(false, false), time: 0, dt, wet: 0, rain: 0, lit: 0, line: 'off', first, seek } as unknown as RaceView, 100, 100);
    return scene.poses[POSE_FLOATS + 18] * 180 / Math.PI;
  };
  expect(turned(true, .05)).toBeCloseTo(24, 4);
  expect(turned(false, 0)).toBeCloseTo(24, 4);
  expect(turned(false, .075)).toBeCloseTo(12, 4);
  // the second view of a split screen shows the same moment
  expect(turned(false, .075, { first: false })).toBeCloseTo(12, 4);
  expect(turned(false, .1)).toBe(0);
  expect(turned(true, .01, { seek: true })).toBeCloseTo(24, 4);
});
