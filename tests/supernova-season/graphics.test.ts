import { expect, test } from 'bun:test';
import { Matrix4, PerspectiveCamera, Vector3, WebGPUCoordinateSystem } from 'three';
import type { CarRenderState, PitWork } from '../../src/core/types';
import { TrackFrame } from '../../src/render/track/trackFrame';
import { CORNERS } from '../../src/supernova/contract';
import { crewInstances } from '../../src/supernova/crew';
import { PitLane } from '../../src/supernova/people/motion/pitLane';
import { kitOf } from '../../src/supernova/people/person';
import { JOINT_FLOATS, JOINTS as JOINTS_OF } from '../../src/supernova/people/skeleton';
import { FILM_GRID } from '../../src/data/filmGrid';
import { axleGeometry, createCarSpec } from '../../src/physics/spec';
import { DEFAULT_SETUP } from '../../src/core/defaults';
import { poseAt, projectToTrack } from '../../src/track/project';
import { sampleAt } from '../../src/track/track';
import { CELLS } from '../../src/supernova/people/letters';
import { buildLayout } from '../../src/supernova/circuit/catalog';
import { raceDetails, SET_BACK } from '../../src/supernova/circuit/racing';
import { siteOf } from '../../src/supernova/circuit/site';
import { PitCrew, NEW, OLD, FRONT_BASE, REAR_BASE, SPARES } from '../../src/supernova/people/motion/stop';
import { THING_FLOATS } from '../../src/supernova/people/motion/body';
import { engineers } from '../../src/supernova/people/garage';
import { garages, raceCars, viewportRect } from '../../src/supernova/racing';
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

test('WebGPU pit box: 22 people wait, serve the right car, stand still with the clock, and clear the box after release', () => {
  const kit = kitOf(FILM_GRID.teams[0].livery), lane = new PitLane(track, new TrackFrame(track), [{ cars: [3, 4], kit }]), data = crewInstances(lane, []);
  const { x, z, yaw, side } = lane.doors[0], away = 8, box = poseAt(track, 0, 0);
  const c = { ...state(3, 0), x: x - side * away * Math.cos(yaw), z: z + side * away * Math.sin(yaw), yaw, y: box.y, speed: 0 }, other = { ...c, carId: 4, z: c.z + 22 };
  function capture(kind?: PitWork['kind'], service = -2, time = 1) {
    const work = kind && { kind, progress: .5, activeSeconds: kind === 'penalty' ? 0 : 3, left: 3, corner: 2, compound: c.compound, seconds: 8, tyres: 2.5 };
    lane.update([{ ...c, pitService: kind ? service : undefined, pitWork: work }, other], time, []);
    const total = data.update();
    expect(total).toBeLessThanOrEqual(data.poses.length / 20);
    expect(data.poses.every(Number.isFinite)).toBe(true);
    expect(lane.service(4)).toBeUndefined();
    return [...data.poses.slice(0, total * 20), ...lane.people.flatMap(({ x, y, z, figure }) => [x, y, z, ...figure])];
  }
  capture();
  expect(lane.service(3)).toBeUndefined();
  expect(lane.people.length).toBe(22);
  for (const { kit: own, figure, y } of lane.people) {
    expect(own).toBe(kit);
    expect(figure.every(Number.isFinite)).toBe(true);
    // The lower foot is on the ground of the box.
    expect(Math.min(...(['footL', 'footR'] as const).map(name => figure[JOINTS_OF.indexOf(name) * JOINT_FLOATS + 1]))).toBeCloseTo(.085, 1);
    expect(Math.abs(y - lane.doors[0].y)).toBeLessThan(.12);
  }
  expect(new Set(lane.people.map(({ seed }) => seed.toFixed(3))).size).toBe(22);
  const waiting = capture('penalty');
  expect(lane.service(3)).toEqual({ front: 0, rear: 0, off: 0, gone: 0 });
  const poses = new Set([waiting.join(',')]);
  for (const job of ['frontWing', 'rearWing', 'floor', 'suspension', 'fuel'] as const) {
    const pose = capture(job);
    expect(capture(job)).toEqual(pose);
    poses.add(pose.join(','));
    expect(capture(job, -1.9, 1.25)).not.toEqual(pose);
  }
  expect(poses.size).toBe(6);
  // On the jacks, with four wheels in hands and four on the ground: on none of the hubs.
  capture('tyres', .3);
  expect(lane.service(3)!.front).toBeGreaterThan(.05);
  expect(lane.service(3)!.off).toBe(15);
  const sets = () => lane.sets.filter(({ part }) => !part);
  expect(sets().map(({ shown }) => shown)).toEqual([15, 15]);
  capture('tyres', .95, 2.6);
  expect(sets().map(({ seated }) => seated)).toEqual([0, 15]);
  capture(undefined, 0, 2.8);
  expect(lane.service(3)!.off).toBe(0);
  capture(undefined, 0, 4);
  expect(lane.service(3)).toBeUndefined();
  capture(undefined, 0, 30);
  expect(sets().map(({ shown, seated }) => [shown, seated])).toEqual([[15, 0]]);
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

/** The grid of the film with APXGP in garage `bay`, with `count` of its cars. */
function gridWith(bay: number, count = 2) {
  const teams = FILM_GRID.teams.filter(({ id }) => id !== 'apxgp');
  teams.splice(bay, 0, FILM_GRID.teams.find(({ id }) => id === 'apxgp')!);
  const cars = teams.flatMap((team, pitBox) => [0, 1].slice(0, pitBox === bay ? count : 2).map(n => ({ carId: 2 * pitBox + n, teamId: team.id, teamShort: team.shortName, number: 10 + 2 * pitBox + n, livery: team.livery, helmet: team.livery, pitBox })));
  return { cars, teamColors: teams.map(({ livery }) => livery.primary) };
}

test('the garage of APXGP is white and has its own console, wherever it stands and with one car too; the others stay as they are', () => {
  for (const id of ['silverstone', 'zandvoort']) {
    const lap = buildLayout(id), build = (crews: ReturnType<typeof garages>) => Map.groupBy(raceDetails(siteOf(lap).ctx, crews), ({ assembly }) => assembly!);
    const bytes = (parts: ReturnType<typeof raceDetails>) => parts.map(({ name, color, finish, geometry }) => [name, color, finish, Bun.hash(new Uint8Array(geometry.getAttribute('position').array.slice().buffer))].join());
    for (const [bay, count] of [[0, 2], [4, 1], [10, 2]]) {
      const crews = garages(gridWith(bay, count)), film = build(crews), plain = build(crews.map(crew => ({ ...crew, team: 'another' })));
      expect([...film.keys()].sort()).toEqual([...plain.keys()].sort());
      for (const [name, parts] of plain) if (name === `Pit-bay-${bay + 1}`) expect(bytes(film.get(name)!)).not.toEqual(bytes(parts)); else expect(bytes(film.get(name)!), name).toEqual(bytes(parts));
      // What the eye meets inside, between the skirting and the lamp over the door: how light it is on average, by area.
      const { side } = lap.pit, whiteness = (parts: ReturnType<typeof raceDetails>) => {
        let area = 0, light = 0;
        for (const { geometry, color } of parts) {
          const p = geometry.toNonIndexed().getAttribute('position'), v = [0, 1, 2].map(() => new Vector3());
          for (let i = 0; i < p.count; i += 3) {
            v.forEach((point, k) => point.fromBufferAttribute(p, i + k));
            const [a, b, c] = v, middle = a.clone().add(b).add(c).divideScalar(3), spot = projectToTrack(lap, middle.x, middle.z, undefined, middle.y), up = middle.y - spot.height, size = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
            if (up < .1 || up > 3.15 || side * spot.lateral < Math.abs(lap.pit.laneOffset) + 5) continue;
            area += size; light += size * (.2126 * (color >> 16) + .7152 * (color >> 8 & 255) + .0722 * (color & 255)) / 255;
          }
        }
        return light / area;
      }, name = `Pit-bay-${bay + 1}`;
      expect(whiteness(film.get(name)!), `${id} ${name}`).toBeGreaterThan(.7);
      expect(whiteness(plain.get(name)!)).toBeLessThan(.55);
    }
  }
}, 120000);

test('nobody of the crew, no wheel, no jack and no engineer gets into the console of APXGP, on either side of the lap', () => {
  // The front of the counter where the garage is as shallow as they get (6 m) and everywhere else: people/garage.ts has the same.
  const front = Math.min(3.1, 6 - 1.2) + SET_BACK - .475;
  const at = new Float64Array(2);
  let man = 0, thing = 0;
  for (const seed of [.05, .23, .37, .68, .97]) for (const lane of [1, -1] as const) for (const job of [{}, { nose: 0 }, { tail: 0 }]) {
    const door = 7, crew = new PitCrew(seed, lane, door), inside = (x: number) => -lane * x - door;
    for (let u = -15.5; u < 17; u += .1) {
      crew.set({ u, length: 2, live: 0, ...('nose' in job ? { nose: u + 2 } : 'tail' in job ? { tail: u + 2 } : {}) });
      crew.people.forEach((_, i) => { crew.root(i, at); man = Math.max(man, inside(at[0])); });
      for (let q = 0; q < 4; q++) for (const i of [OLD, NEW]) thing = Math.max(thing, inside((q % 2 ? -1 : 1) * crew.groups[q][i * THING_FLOATS]));
      for (const i of [FRONT_BASE, REAR_BASE, ...SPARES]) thing = Math.max(thing, inside(crew.groups[4][i * THING_FLOATS]));
    }
  }
  expect(man).toBeGreaterThan(1.5);
  expect(man + .3).toBeLessThan(front);
  expect(thing).toBeGreaterThan(1.5);
  // A wheel has a radius of .36 m.
  expect(thing + .36).toBeLessThan(front);
  for (const id of ['silverstone', 'zandvoort']) {
    const lap = buildLayout(id), teams = garages(gridWith(4)), kits = teams.map(({ kit }) => kit), view = { view: { time: 12 }, cars: [] } as never;
    const frame = new TrackFrame(lap), barrier = frame.pitSign > 0 ? frame.barrierR : frame.barrierL, inwards = (film?: number) => engineers(lap, kits, film)(view).filter(({ kit }) => kit === kits[4]).map(({ x, y, z }) => { const p = projectToTrack(lap, x, z, undefined, y); return frame.pitSign * p.lateral - Math.abs(sampleAt(lap, barrier, p.s)); });
    const [own, others] = [inwards(4), inwards()], moved = own.map((inward, i) => inward - others[i]).filter(step => Math.abs(step) > .01);
    expect(Math.max(...own)).toBeLessThan(front);
    // The three at the counter went back with it; the others stand where they stood.
    expect(moved.length).toBe(3);
    for (const step of moved) expect(step).toBeCloseTo(SET_BACK, 1);
  }
}, 60000);

test('mechanics and engineers have the letters of their team and the number of neither car', () => {
  const grid = gridWith(9);
  for (const [i, { kit, numbers, cars }] of garages(grid).entries()) {
    expect(kit.name).toBe(grid.cars[2 * i].teamShort);
    expect(kit.number ?? '').toBe('');
    expect([numbers.length, cars.length]).toEqual([2, 2]);
  }
  // Two kits for each team's drivers and one for its crew fit in the picture of the letters.
  expect(3 * 12).toBeLessThanOrEqual(CELLS ** 2);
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
