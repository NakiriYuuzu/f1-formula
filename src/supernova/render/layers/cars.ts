import { lodAt } from '../../car';
import type { Mesh, Models } from '../../mesh';
import type { DrawCar } from '../../pose';
import { uploadMesh, type DrawMesh } from '../buffers';
import type { FrameView, Sees } from '../layer';

/** Radius of a sphere around a car, wings and all. */
export const CAR_RADIUS = 3.2;
/** Cars farther from the followed one than this do not show in its paint (m). */
const MIRRORED = 26;
const isGhost = (car: DrawCar) => 'ghost' in car && car.ghost;
const isHidden = (car: DrawCar) => 'visible' in car && !car.visible;

/** Instance i of a car mesh takes the poses of cars[i]. */
export function createCars(device: GPUDevice, models: Models) {
  const teams = models.teams.map(({ car, numbers }) => ({
    car: uploadMesh(device, car), numbers: numbers.map(mesh => uploadMesh(device, mesh)),
  }));
  const entries = new Map<number, { full: DrawMesh; mid: DrawMesh; far: DrawMesh; decals?: DrawMesh }>();
  const bodies = new Map<Mesh, DrawMesh>();
  const body = (mesh: Mesh) => {
    const shared = bodies.get(mesh) ?? uploadMesh(device, mesh);
    bodies.set(mesh, shared);
    return shared;
  };
  for (const [id, { car, mid = car, far = mid, decals }] of models.race?.cars ?? []) {
    entries.set(id, { full: body(car), mid: body(mid), far: body(far), decals: decals && uploadMesh(device, decals) });
  }
  // The showroom field: two cars per team, with one body mesh for both.
  function drawTeams(pass: GPURenderPassEncoder, cars: readonly DrawCar[], first: number, sees: Sees, decals: boolean) {
    for (let i = 0; i < cars.length; i += 2) {
      const a = sees(cars[i], CAR_RADIUS);
      const b = i + 1 < cars.length && sees(cars[i + 1], CAR_RADIUS);
      if (!a && !b) continue;
      const team = teams[(first + i / 2) % teams.length];
      team.car(pass, a && b ? 2 : 1, a ? i : i + 1);
      if (!decals) continue;
      if (a) team.numbers[0](pass, 1, i);
      if (b) team.numbers[1](pass, 1, i + 1);
    }
  }
  return {
    /** `scale`: size of the picture relative to the view. `texel`: that of the shadow map being drawn (m). Triangles smaller than their pixels are only slow. */
    draw(pass: GPURenderPassEncoder, { cars, view }: FrameView, sees: Sees, { scale = 1, texel = 0 } = {}) {
      const decals = !texel;
      if (!('target' in view)) { drawTeams(pass, cars, view.team, sees, decals); return; }
      cars.forEach((car, i) => {
        if (!('carId' in car) || isHidden(car) || isGhost(car)) return;
        const entry = entries.get(car.carId);
        if (!entry || !sees(car, CAR_RADIUS)) return;
        const { position: eye, fov } = view.camera;
        let lod = lodAt(Math.hypot(car.x - eye.x, car.y - eye.y, car.z - eye.z) / scale, fov);
        if (texel > .15) lod = 'far'; else if (texel > .02 && lod === 'full') lod = 'mid';
        entry[lod](pass, 1, i);
        if (decals && lod !== 'far') entry.decals?.(pass, 1, i);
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
    /** One quad under every solid car. `first`: the pose of the first one's shade. */
    drawContact(pass: GPURenderPassEncoder, { cars }: FrameView, sees: Sees, first: number) {
      cars.forEach((car, i) => { if (!isHidden(car) && !isGhost(car) && sees(car, CAR_RADIUS)) pass.draw(6, 1, 0, first + i); });
    },
    dispose() {
      for (const team of teams) { team.car.destroy(); for (const number of team.numbers) number.destroy(); }
      for (const { decals } of entries.values()) decals?.destroy();
      for (const body of bodies.values()) body.destroy();
    },
  };
}
