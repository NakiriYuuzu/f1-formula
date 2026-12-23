import { lodAt } from '../../car';
import { finishes, VERTEX_FLOATS, type Mesh, type Models } from '../../mesh';
import type { DrawCar } from '../../pose';
import { uploadMesh, type DrawMesh } from '../buffers';
import type { FrameView, Sees } from '../layer';

/** Radius of a sphere around a car, wings and all. */
export const CAR_RADIUS = 3.2;
/** Cars farther from the followed one than this do not show in its paint (m). */
const MIRRORED = 26;
/** Entry points of car.wgsl: cars close by in two parts, and whole cars too far off for the smallest details. */
export const CAR_PARTS = ['carBody', 'carWheel', 'carFar'] as const;
type CarPart = typeof CAR_PARTS[number];
const isGhost = (car: DrawCar) => 'ghost' in car && car.ghost;
const isHidden = (car: DrawCar) => 'visible' in car && !car.visible;

/** The same triangles, those of tyres and turning wheels last. `wheels`: the index they begin at. */
export function wheelsLast({ vertices, indices }: Mesh) {
  const finish = VERTEX_FLOATS - 3, joint = VERTEX_FLOATS - 2, sorted = new Uint32Array(indices.length);
  const turns = (i: number) => {
    const at = indices[i] * VERTEX_FLOATS;
    return vertices[at + finish] === finishes.rubber || vertices[at + joint] >= 2 && vertices[at + joint] <= 5;
  };
  let wheels = 0;
  for (let i = 0; i < indices.length; i += 3) if (!turns(i)) wheels += 3;
  for (let i = 0, body = 0, rest = wheels; i < indices.length; i += 3) {
    const to = turns(i) ? (rest += 3) - 3 : (body += 3) - 3;
    for (let k = 0; k < 3; k++) sorted[to + k] = indices[i + k];
  }
  return { mesh: { vertices, indices: sorted }, wheels };
}
function uploadCar(device: GPUDevice, car: Mesh) {
  const { mesh, wheels } = wheelsLast(car), whole = uploadMesh(device, mesh);
  /** `part`: only the triangles that belong to this entry point. */
  const draw = (pass: GPURenderPassEncoder, instances: number, first: number, part?: CarPart) =>
    whole(pass, instances, first, part === 'carWheel' ? wheels : 0, part === 'carBody' ? wheels : undefined);
  return Object.assign(draw, { destroy: whole.destroy });
}
type DrawWhole = ReturnType<typeof uploadCar>;

/** Instance i of a car mesh takes the poses of cars[i]. */
export function createCars(device: GPUDevice, models: Models) {
  const teams = models.teams.map(({ car, numbers }) => ({
    car: uploadCar(device, car), numbers: numbers.map(mesh => uploadMesh(device, mesh)),
  }));
  const entries = new Map<number, { full: DrawWhole; mid: DrawWhole; far: DrawWhole; decals?: DrawMesh }>();
  const bodies = new Map<Mesh, DrawWhole>();
  const body = (mesh: Mesh) => {
    const shared = bodies.get(mesh) ?? uploadCar(device, mesh);
    bodies.set(mesh, shared);
    return shared;
  };
  for (const [id, { car, mid = car, far = mid, decals }] of models.race?.cars ?? []) {
    entries.set(id, { full: body(car), mid: body(mid), far: body(far), decals: decals && uploadMesh(device, decals) });
  }
  // The showroom field: two cars per team, with one body mesh for both.
  function drawTeams(pass: GPURenderPassEncoder, cars: readonly DrawCar[], first: number, sees: Sees, decals: boolean, part?: CarPart) {
    for (let i = 0; i < cars.length; i += 2) {
      const a = sees(cars[i], CAR_RADIUS);
      const b = i + 1 < cars.length && sees(cars[i + 1], CAR_RADIUS);
      if (!a && !b) continue;
      const team = teams[(first + i / 2) % teams.length];
      team.car(pass, a && b ? 2 : 1, a ? i : i + 1, part);
      if (!decals || part === 'carWheel') continue;
      if (a) team.numbers[0](pass, 1, i);
      if (b) team.numbers[1](pass, 1, i + 1);
    }
  }
  return {
    /**
     * `scale`: size of the picture relative to the view. `texel`: that of the shadow map being drawn (m). Triangles smaller than their pixels are only slow.
     * `part`: only what this entry point draws, else everything.
     */
    draw(pass: GPURenderPassEncoder, { cars, view }: FrameView, sees: Sees, { scale = 1, texel = 0, part }: { scale?: number; texel?: number; part?: CarPart } = {}) {
      const decals = !texel;
      if (!('target' in view)) { if (part !== 'carFar') drawTeams(pass, cars, view.team, sees, decals, part); return; }
      cars.forEach((car, i) => {
        if (!('carId' in car) || isHidden(car) || isGhost(car)) return;
        const entry = entries.get(car.carId);
        if (!entry || !sees(car, CAR_RADIUS)) return;
        const { position: eye, fov } = view.camera;
        const distance = Math.hypot(car.x - eye.x, car.y - eye.y, car.z - eye.z) / scale;
        // The smallest details are gone before the shapes are: from 19 m at a 50 degree field of view a pixel is 12 mm wide.
        if (part && (part === 'carFar') !== (lodAt(1.5 * distance, fov) !== 'full')) return;
        let lod = lodAt(distance, fov);
        if (texel > .15) lod = 'far'; else if (texel > .02 && lod === 'full') lod = 'mid';
        entry[lod](pass, 1, i, part);
        if (decals && lod !== 'far' && part !== 'carWheel') entry.decals?.(pass, 1, i);
      });
    },
    /** The other cars around the followed one, in simple shapes. */
    drawNear(pass: GPURenderPassEncoder, { cars, focus }: FrameView) {
      cars.forEach((car, i) => {
        if (!('carId' in car) || car === focus || isHidden(car) || isGhost(car) || 'carId' in focus && car.carId === focus.carId) return;
        if (Math.hypot(car.x - focus.x, car.z - focus.z) < MIRRORED) entries.get(car.carId)?.far(pass, 1, i);
      });
    },
    /** `prepare` runs once, when there is a ghost to draw. */
    drawGhost(pass: GPURenderPassEncoder, { cars }: FrameView, sees: Sees, prepare: () => void) {
      cars.forEach((car, i) => {
        if (!('carId' in car) || isHidden(car) || !isGhost(car) || !sees(car, CAR_RADIUS)) return;
        prepare();
        entries.get(car.carId)?.full(pass, 1, i);
      });
    },
    /** One quad under every solid car. */
    drawContact(pass: GPURenderPassEncoder, { cars }: FrameView, sees: Sees) {
      cars.forEach((car, i) => { if (!isHidden(car) && !isGhost(car) && sees(car, CAR_RADIUS)) pass.draw(6, 1, 0, i); });
    },
    dispose() {
      for (const team of teams) { team.car.destroy(); for (const number of team.numbers) number.destroy(); }
      for (const { decals } of entries.values()) decals?.destroy();
      for (const body of bodies.values()) body.destroy();
    },
  };
}
