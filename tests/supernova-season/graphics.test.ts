import { expect, test } from 'bun:test';
import { Color, Matrix4, PerspectiveCamera, Vector3, WebGPUCoordinateSystem } from 'three';
import type { CarRenderState, PitWork } from '../../src/core/types';
import { carDims } from '../../src/render/car/dims';
import { PitCrew } from '../../src/render/track/pitCrew';
import { CORNERS } from '../../src/supernova/contract';
import { crewInstances } from '../../src/supernova/crew';
import { crewPeople } from '../../src/supernova/people/adapter';
import { kitOf } from '../../src/supernova/people/person';
import { JOINT_FLOATS, JOINTS as JOINTS_OF } from '../../src/supernova/people/skeleton';
import type { FrameView } from '../../src/supernova/render/layer';
import { makeContext } from '../renderHarness';
import { FILM_GRID } from '../../src/data/filmGrid';
import { axleGeometry, createCarSpec } from '../../src/physics/spec';
import { DEFAULT_SETUP } from '../../src/core/defaults';
import { poseAt, projectToTrack } from '../../src/track/project';
import { buildLayout } from '../../src/supernova/circuit/catalog';
import { raceCars, viewportRect } from '../../src/supernova/racing';
import { plainSky } from '../../src/supernova/daylight';
import { RACE_CAPACITY, SAFETY_CAR, SceneData, type DrawCar, type RaceView } from '../../src/supernova/pose';
import { FRAME } from '../../src/supernova/render/frame';
import { JOINTS, VERTEX_FLOATS } from '../../src/supernova/mesh';
import { FRAME } from '../../src/supernova/render/frame';
import { smoothFrame } from '../../src/supernova/motion';
import { SIM_DT } from '../../src/core/defaults';

const track = buildLayout('spa');
function state(carId: number, s: number): CarRenderState {
  return {
    ...poseAt(track, s, 0), carId, pitch: .03, groundPitch: .01, roll: 0, speed: 50, steerAngle: 0,
    wheelSpin: Math.PI / 2, throttle: .9, brake: 0, rpm: 11000, gear: 6, drsOpen: true, compound: 'inter',
    rainLight: true, limiter: false, damage: { frontWing: .5, rearWing: .25 }, slip: 0, lockup: 0, impact: 0,
    surface: 'asphalt', boost: false, visible: true, ghost: carId === -1,
  };
}

test('WebGPU pit box: 16 mechanics wait, service the right car, pause, and clear the box after release', () => {
  const { ctx, disposer } = makeContext(track);
  ctx.teamColors = ['#f04c04'];
  const crew = new PitCrew(ctx, carDims(), new Map([[3, 0], [4, 0]]), true);
  const data = crewInstances(crew), team = new Color('#f04c04'), kit = kitOf(FILM_GRID.teams[0].livery), people = crewPeople(crew, [{ colour: [team.r, team.g, team.b], kit }]);
  const box = crew.boxInfo(0)!;
  const c = { ...state(3, 0), ...box, speed: 0 };
  const other = { ...c, carId: 4, z: c.z + 22 };
  function capture(kind?: PitWork['kind'], service = -.5, time = 1) {
    const work = kind && { kind, progress: .5, activeSeconds: kind === 'penalty' ? 0 : 1, left: 1, corner: 2, compound: c.compound };
    crew.update([{ ...c, pitService: kind ? service : undefined, pitWork: work }, other], time, []);
    const count = data.update();
    expect(count).toBeLessThanOrEqual(data.poses.length / 20);
    expect(data.poses.every(Number.isFinite)).toBe(true);
    expect(crew.liftFor(4)).toBe(0);
    return [...data.poses.slice(0, count * 20), ...people({} as FrameView).flatMap(({ x, y, z, figure }) => [x, y, z, ...figure])];
  }
  capture();
  expect(crew.liftFor(3)).toBe(0);
  // The people are bodies of their own, see render/layers/people.ts: here is only what they carry.
  expect(data.batches.some(b => b.source.name.startsWith('crewRig'))).toBe(false);
  const everybody = people({} as FrameView);
  expect(everybody.length).toBe(16);
  for (const person of everybody) {
    expect(person.kit).toBe(kit);
    expect(person.figure.every(Number.isFinite)).toBe(true);
    // The lower foot is on the ground of the box.
    const feet = (['footL', 'footR'] as const).map(name => person.figure[JOINTS_OF.indexOf(name) * JOINT_FLOATS + 1]);
    expect(Math.min(...feet)).toBeCloseTo(.085, 1);
    expect(Math.abs(person.y - box.y)).toBeLessThan(.12);
  }
  expect(new Set(everybody.map(({ seed }) => seed.toFixed(3))).size).toBe(16);
  crew.reset(); capture('penalty');
  expect(crew.boxInfo(0)?.phase).toBe('ready');
  expect(crew.liftFor(3)).toBe(0);
  const poses = new Set<string>();
  for (const job of ['frontWing', 'rearWing', 'floor', 'suspension', 'fuel'] as const) {
    crew.reset();
    const pose = capture(job);
    expect(crew.liftFor(3)).toBeGreaterThan(.05);
    expect(capture(job)).toEqual(pose);
    poses.add(pose.join(','));
    expect(capture(job, -.4, 1.05)).not.toEqual(pose);
  }
  expect(poses.size).toBe(5);
  crew.reset(); capture('tyres', .45);
  expect(data.batches.find(b => b.source.name === 'crewTyres')?.source.count).toBe(8);
  capture('tyres', .92, 1.3);
  expect(data.batches.find(b => b.source.name === 'crewTyres')?.source.count).toBe(4);
  capture(undefined, 0, 1.38);
  expect(crew.liftFor(3)).toBe(0);
  expect(crew.boxInfo(0)?.phase).toBe('release');
  crew.reset(); capture();
  expect(crew.boxInfo(0)?.phase).not.toBe('service');
  disposer.dispose();
});

test('live GP motion samples both split views between ticks and never blends a replacement driver', () => {
  const frame = (time: number) => ({
    time, cars: [state(0, 50), state(1, 43), state(2, 46)], startLights: { lit: 0, out: true },
    weather: { kind: 'clear' as const, rain: 0, wetness: 0 },
  });
  const previous = frame(10), next = frame(10 + SIM_DT);
  for (const car of next.cars) car.x += .6;
  next.cars[2].carId = 3;
  smoothFrame(previous, next, .25);
  expect(next.time).toBeCloseTo(10 + SIM_DT / 4, 8);
  expect(next.cars[0].x - previous.cars[0].x).toBeCloseTo(.15, 6);
  expect(next.cars[1].x - previous.cars[1].x).toBeCloseTo(.15, 6);
  expect(next.cars[2].x - previous.cars[2].x).toBeCloseTo(.6, 6);
});

test('scene meshes follow id, custom livery, driver number and helmet rather than adjacent teammates', () => {
  const [a, b] = FILM_GRID.teams;
  const entry = (carId: number, team: typeof a, number: number) => ({
    carId, teamId: team.id, teamShort: team.shortName, number, livery: team.livery, helmet: team.livery,
  });
  const cars = raceCars({ ghost: true, cars: [entry(45, a, 1), entry(3, b, 22), entry(20, a, 88),
    { ...entry(90, a, 1), livery: { ...a.livery, primary: '#04ed7c' } }, { ...entry(87, a, 1), helmet: b.livery }] });
  expect(cars.get(45)!.car).toBe(cars.get(20)!.car);
  const { car, mid, far } = cars.get(45)!;
  expect(cars.get(20)!.mid).toBe(mid!);
  expect(mid!.indices.length).toBeLessThan(car.indices.length / 3);
  expect(far!.indices.length).toBeLessThan(mid!.indices.length / 2);
  expect(cars.get(45)!.decals!.indices.length).not.toBe(cars.get(20)!.decals!.indices.length);
  expect(cars.get(45)!.decals!.vertices).not.toEqual(cars.get(87)!.decals!.vertices);
  expect(cars.get(45)!.car.vertices.some((v, i) => i % VERTEX_FLOATS === 6 && v !== cars.get(90)!.car.vertices[i])).toBe(true);
  // the endplates and all that lies on them bend with a damaged rear wing (the marker lights excepted)
  const kinds = new Set<number>();
  for (let i = 0; i < car.vertices.length; i += VERTEX_FLOATS) {
    const [x, y, z] = car.vertices.subarray(i, i + 3);
    if (car.vertices[i + 12] === 1 && Math.abs(x) > .5 && Math.abs(x) < .53 && y > .7 && z < -2.1) kinds.add(car.vertices[i + 11]);
  }
  expect([...kinds].sort()).toEqual([19, 8]);
  for (const id of [3, -1, SAFETY_CAR]) {
    const mesh = cars.get(id)!.car;
    expect(mesh.indices.length).toBeGreaterThan(3000);
    expect(mesh.vertices.every(Number.isFinite)).toBe(true);
  }
});

test('odd-sized split views share a pixel edge, with a top-left origin', () => {
  const left = viewportRect({ x: 0, y: .5, w: .5, h: .5 }, 1201, 675);
  const right = viewportRect({ x: .5, y: .5, w: .5, h: .5 }, 1201, 675);
  expect(left.x + left.w).toBe(right.x);
  expect(right.x + right.w).toBe(1201);
  expect(left.y).toBe(338);
  expect(left.y + left.h).toBe(675);
});

test('24 cars, ghost and safety car fit; wheel telemetry overrides replay fallback; reflection plane follows the viewed car', () => {
  const target = state(301, 920);
  const camera = new PerspectiveCamera(60, 1, .1, 1200);
  camera.coordinateSystem = WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  const focus = new Vector3(target.x, target.y + .6, target.z);
  camera.position.copy(focus).add(new Vector3(0, 2, -7));
  camera.lookAt(focus);
  camera.updateMatrixWorld();
  const view: RaceView = { target, camera, time: .25, dt: .016, sky: plainSky(true, true), wet: .6, rain: .8, line: 'full', lit: 3,
    first: false, last: true, seek: false, rect: { x: 600, y: 0, w: 600, h: 600 } };
  const cars: DrawCar[] = Array.from({ length: 23 }, (_, id) => state(id, -8 * id));
  cars.push({ ...target, wheels: [{ compression: .04, spin: 0, load: 2300, water: .0012, slip: .31, spray: .77 }] });
  cars.push(state(-1, 932));
  cars.push({ ...poseAt(track, 950, 0), carId: SAFETY_CAR, speed: 20, pitch: 0, roll: 0, steerAngle: 0, wheelSpin: .4, lightsOn: true });
  const scene = new SceneData(new Float32Array(), track, RACE_CAPACITY);
  scene.update(cars, view, 600, 600);
  expect(scene.frame.every(Number.isFinite)).toBe(true);
  expect(scene.poses.every(Number.isFinite)).toBe(true);
  expect(scene.frame[60]).toBe(26);
  const probe = new Vector3().fromArray(scene.frame, FRAME.probe);
  expect(probe.distanceTo(new Vector3(target.x, target.y + .84, target.z))).toBeLessThan(.001);
  expect(scene.frame[58]).toBeCloseTo(.6);
  expect(scene.ground.distanceToPoint(new Vector3(target.x, target.y, target.z))).toBeCloseTo(0, 4);
  const projected = focus.applyMatrix4(new Matrix4().fromArray(scene.frame));
  expect(projected.x).toBeCloseTo(0, 4);
  expect(projected.z).toBeGreaterThan(0);
  expect(projected.z).toBeLessThan(1);
  const value = (car: number, joint: number, field: number) => scene.poses[(1 + car * JOINTS + joint) * 20 + field];
  // The load presses a tyre in: 270 N per mm; where none is known 2 kN stand on a wheel.
  expect(value(23, 1, 17)).toBeCloseTo(2300 / 270_000, 6);
  // Each stands on the road where it is, whatever the lean of the body and the travel of the spring say.
  const road = (car: number, joint: number) => projectToTrack(track, value(car, joint, 12), value(car, joint, 14)).height;
  expect(value(23, 1, 13)).toBeCloseTo(road(23, 1) + .36 - 2300 / 270_000, 3);
  expect(value(23, 2, 13)).toBeCloseTo(road(23, 2) + .36 - 2000 / 270_000, 3);
  expect(value(23, 2, 5)).toBeCloseTo(0);
  expect(value(25, 4, 13)).toBeCloseTo(road(25, 4) + .34, 3);
  expect(value(25, 5, 18)).toBe(2);
  scene.update(cars, { ...view, time: 0 }, 600, 600);
  expect(value(25, 5, 18)).toBe(1);
  const spec = createCarSpec(FILM_GRID.teams[0], DEFAULT_SETUP);
  const level = { ...target, yaw: 0, x: 0, z: 0, pitch: 0 };
  scene.update([level], { ...view, axles: axleGeometry() }, 600, 600);
  // the drawn tyres stand at the car's full width on both axles, the front ones leaning in by 3 degrees, the rear ones by 1.75
  for (const [w, camber] of [3, 3, 1.75, 1.75].entries()) {
    const lean = -value(0, 5 + w, 4) * Math.sign(CORNERS[w].x), height = .36 - 2000 / 270_000;
    expect(Math.asin(lean) * 180 / Math.PI).toBeCloseTo(camber, 3);
    expect(value(0, 5 + w, 12) + Math.sign(CORNERS[w].x) * lean * height).toBeCloseTo(CORNERS[w].x * axleGeometry().width / 2, 4);
  }
  expect(value(0, 1, 14)).toBeCloseTo(spec.cgToFront);
  expect(value(0, 3, 14)).toBeCloseTo(-spec.cgToRear);
  expect(value(0, 0, 10) * 3.6).toBeCloseTo(spec.wheelbase);
});
