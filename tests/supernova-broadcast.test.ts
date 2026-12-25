import { expect, test } from 'bun:test';
import { DoubleSide, Mesh, MeshBasicMaterial, PerspectiveCamera, Raycaster, Vector3 } from 'three';
import type { CarRenderState } from '../src/core/types';
import { FILM_GRID } from '../src/data/filmGrid';
import { getLayout } from '../src/data/tracks/index';
import { axleGeometry } from '../src/physics/spec';
import { GRID_LAYOUT } from '../src/render/track/context';
import { TrackFrame } from '../src/render/track/trackFrame';
import { Director, onboard } from '../src/supernova/broadcast';
import { buildCar } from '../src/supernova/car';
import { PIECE } from '../src/supernova/car/pieces';
import { furnish } from '../src/supernova/circuit/furniture';
import { startLights } from '../src/supernova/circuit/propMeshes';
import { siteOf, skyAt } from '../src/supernova/daylight';
import { pack, VERTEX_FLOATS, type Models } from '../src/supernova/mesh';
import type { FrameView } from '../src/supernova/render/layer';
import { byPart, CAR_PARTS, createCars } from '../src/supernova/render/layers/cars';
import { Shutter } from '../src/supernova/shutter';
import { poseAt } from '../src/track/project';
import { useSeasonTracks } from './seasonFixture';

useSeasonTracks();
const axles = axleGeometry(), mounts = onboard(axles), material = new MeshBasicMaterial({ side: DoubleSide });
/** From a point of the physics' car frame to the frame car/ is built in. */
const built = ([x, y, z]: readonly [number, number, number]) => new Vector3(x, y, (z - (axles.cgToFront - axles.cgToRear) / 2) * 3.6 / axles.wheelbase);

test('the camera behind the visor is in the middle and sees both mirrors, as from the roll hoop, and from every grid slot all five start lights, past all but the pillar of its halo: two eyes would see past that as well', () => {
  expect([mounts.cockpit.at[0], mounts.cockpit.to[0]]).toEqual([0, 0]);
  const lamps = startLights().filter(p => p.startLight).map(p => {
    p.geometry.computeBoundingBox();
    return { light: p.startLight!, at: p.geometry.boundingBox!.getCenter(new Vector3()) };
  });
  expect(lamps.length).toBe(10);
  let hidden = 0;
  for (const team of [FILM_GRID.teams[0], FILM_GRID.teams.at(-1)!]) {
    const meshes = buildCar(team).filter(p => p.piece !== PIECE.head && p.piece !== PIECE.camera && p.name !== 'cockpit-screen-edge').map(p => {
      p.geometry.computeBoundingBox();
      return Object.assign(new Mesh(p.geometry, material), { name: p.name, piece: p.piece });
    });
    const ahead = meshes.filter(({ geometry: { boundingBox: box } }) => box!.max.y > .74 && box!.max.z > .3), solid = ahead.filter(m => m.piece !== PIECE.pillar);
    const first = (from: Vector3, to: Vector3, list = meshes) =>
      new Raycaster(from, to.clone().sub(from).normalize(), .02, from.distanceTo(to) + .02).intersectObjects(list, false)[0]?.object.name;
    const eye = built(mounts.cockpit.at), roof = built(mounts.tcam.at);
    for (let slot = 0; slot < 22; slot++) {
      const back = GRID_LAYOUT.firstSlot + slot * GRID_LAYOUT.spacing, across = (slot % 2 ? 1 : -1) * GRID_LAYOUT.lateral;
      const seen = (list: typeof meshes, ...eyes: number[]) => new Set(lamps.filter(({ at }) =>
        eyes.some(x => first(eye.clone().setX(x), at.clone().add(new Vector3(across, 0, back)), list) === undefined)).map(({ light }) => light)).size;
      expect(seen(solid, eye.x), `${team.id}, slot ${slot + 1}`).toBe(5);
      expect(seen(ahead, -.032, .032), `${team.id}, slot ${slot + 1}`).toBe(5);
      hidden += 5 - seen(ahead, eye.x);
    }
    for (const side of ['left', 'right']) for (const from of [eye, roof]) {
      const glass = meshes.find(m => m.name === `mirror-glass-${side}`)!.geometry.boundingBox!.getCenter(new Vector3());
      expect(first(from, glass), `${team.id} ${side}`).toBe(`mirror-glass-${side}`);
    }
  }
  // That is why the next test draws the pillar see-through.
  expect(hidden).toBeGreaterThan(0);
});

test('only for its own driver a car is drawn without the pillar of the halo, and that by itself', () => {
  const globals = globalThis as { GPUBufferUsage?: unknown }, before = globals.GPUBufferUsage;
  globals.GPUBufferUsage = { VERTEX: 1, INDEX: 2 };
  const device = { createBuffer: ({ size }: GPUBufferDescriptor) => ({ getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }) } as unknown as GPUDevice;
  const car = pack(buildCar(FILM_GRID.teams[0], false)), { mesh: { vertices, indices }, starts } = byPart(car);
  const cars = createCars(device, { teams: [], race: { cars: new Map([1, 2, 3].map(id => [id, { car }])) } } as unknown as Models);
  globals.GPUBufferUsage = before;
  const pillar = Array.from({ length: indices.length / 3 }, (_, i) => 3 * i).filter(i => Math.floor(vertices[indices[i] * VERTEX_FLOATS + 13]) === PIECE.pillar);
  expect(pillar.length).toBeGreaterThan(100);
  expect(pillar[0] >= starts[0] && pillar.at(-1)! < starts[1]).toBe(true);
  const fleet = [1, 2, 3].map(carId => ({ carId, x: 4 * carId, y: 0, z: 0, visible: true }) as CarRenderState);
  const seenFrom = (from?: 'head' | 'camera') => ({ cars: fleet, view: { target: fleet[1], from, camera: new PerspectiveCamera(74) } }) as unknown as FrameView;
  /** Car and first index of every triangle that is drawn. */
  const drawn = (...draws: ((pass: GPURenderPassEncoder) => void)[]) => {
    const out: string[] = [];
    const pass = { setVertexBuffer() {}, setIndexBuffer() {}, drawIndexed(count: number, instances: number, first: number, _base: number, instance: number) {
      for (let i = instance; i < instance + instances; i++) for (let k = first; k < first + count; k += 3) out.push(`${i} ${k}`);
    } } as unknown as GPURenderPassEncoder;
    for (const draw of draws) draw(pass);
    return out.sort();
  };
  const solid = (view: FrameView) => CAR_PARTS.map(part => (pass: GPURenderPassEncoder) => cars.draw(pass, view, () => true, { part }));
  const inside = seenFrom('head'), all = drawn(pass => cars.draw(pass, inside, () => true));
  // Shadows and mirrors take a car whole, the picture in parts: nothing twice, nothing missing.
  expect(all.length).toBe(indices.length);
  expect(drawn(pass => cars.drawPillar(pass, inside))).toEqual(pillar.map(i => `1 ${i}`).sort());
  expect(drawn(...solid(inside), pass => cars.drawPillar(pass, inside))).toEqual(all);
  for (const from of [undefined, 'camera'] as const) {
    expect(drawn(pass => cars.drawPillar(pass, seenFrom(from)))).toEqual([]);
    expect(drawn(...solid(seenFrom(from)))).toEqual(all);
  }
});

test('a television picture lasts seconds, keeps the car in sight and never jumps about', () => {
  for (const id of ['silverstone', 'monaco', 'singapore', 'spa']) {
    const track = getLayout(id), frame = new TrackFrame(track), { bays, blocks } = furnish(track, frame, []);
    const director = new Director(track, frame, [], bays, blocks), dt = 1 / 12;
    let s = 100, frames = 0, blind = 0, cuts = 0, flights = 0, last: Vector3 | undefined;
    while (s < track.length) {
      const speed = track.speedProfile[Math.floor(s / track.spacing) % track.count];
      const car = { ...poseAt(track, s, 0), speed } as CarRenderState, shot = director.shoot(car, !last, dt, true)!;
      const { index, lateral } = frame.nearest(shot.position.x, shot.position.z), flying = shot.position.y > car.y + 30;
      if (last && shot.position.distanceTo(last) > 20) cuts++;
      if (flying) flights++;
      // On this side of the barrier, where no grandstand can stand in the way.
      else expect(Math.abs(lateral)).toBeLessThan(frame.barrierAt(index, lateral) + .01);
      for (const { x, z } of bays) expect(flying || Math.hypot(shot.position.x - x, shot.position.z - z) > 20, `${id}: a recovery vehicle before the lens`).toBe(true);
      const steps = Math.ceil(shot.position.distanceTo(new Vector3(car.x, car.y, car.z)));
      for (let i = 1; !flying && i < steps; i++) {
        const at = shot.position.clone().lerp(new Vector3(car.x, car.y + .6, car.z), i / steps), near = frame.nearest(at.x, at.z);
        if (Math.abs(near.lateral) > frame.barrierAt(near.index, near.lateral) + 1) { blind++; break; }
      }
      last = shot.position.clone();
      s += speed * dt;
      frames++;
    }
    expect(frames * dt / (cuts + 1), id).toBeWithin(3.5, 9);
    expect(blind / frames, id).toBeLessThan(.03);
    expect(flights, id).toBeGreaterThan(0);
  }
});

test('the blur is speed times exposure: a longer one at night, none while the clock jumps, the same while the game is paused', () => {
  const day = skyAt(siteOf('silverstone'), 15, { cover: .3, rain: 0, wet: 0 }), night = skyAt(siteOf('bahrain'), 20, { cover: .3, rain: 0, wet: 0 });
  const camera = new PerspectiveCamera(20, 16 / 9), shutter = new Shutter(), car = { x: 0, y: 0, z: -30 };
  const at = (t: number, cut = false) => {
    camera.position.set(80 * t, 2, 0);
    camera.rotation.set(0, .5 * t, 0);
    camera.updateMatrixWorld();
    shutter.follow(camera, t, cut);
  };
  const look = (sky = day, options = {}) => shutter.expose(camera, sky, car, { mounted: false, long: false, strength: 1, ...options });
  at(0);
  expect(look().travel).toEqual([0, 0, 0]);
  at(1 / 60);
  const { travel, turn, focus, aperture } = look();
  expect(Math.hypot(...travel)).toBeCloseTo(80 / 250, 2);
  expect(turn[1]).toBeCloseTo(.5 / 250, 5);
  expect([focus, aperture]).toEqual([0, 0]);
  expect(Math.hypot(...look(night).travel)).toBeCloseTo(80 / 100, 1);
  expect(Math.hypot(...look(day, { mounted: true }).travel)).toBeCloseTo(80 / 800, 2);
  expect(look(day, { strength: 0 }).travel.map(Math.abs)).toEqual([0, 0, 0]);
  at(1 / 60);
  expect(look().travel).toEqual(travel);
  at(2, true);
  expect(look().travel).toEqual([0, 0, 0]);
  // Behind a long lens a far point spreads to the width of its front lens, 54 to 70 mm in photographs taken with 280 to 560 mm.
  camera.fov = 2.45;
  expect(look(day, { long: true }).aperture).toBeWithin(.054, .0701);
});
