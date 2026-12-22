import type { Mesh, Models } from '../../mesh';
import type { DrawCar } from '../../pose';
import { uploadMesh, type DrawMesh } from '../buffers';
import type { FrameView, Sees } from '../layer';

/** Radius of a sphere around a car, wings and all. */
export const CAR_RADIUS = 3.2;
const isGhost = (car: DrawCar) => 'ghost' in car && car.ghost;
const isHidden = (car: DrawCar) => 'visible' in car && !car.visible;

/** Instance i of a car mesh takes the poses of cars[i]. */
export function createCars(device: GPUDevice, models: Models) {
  const teams = models.teams.map(({ car, numbers }) => ({
    car: uploadMesh(device, car), numbers: numbers.map(mesh => uploadMesh(device, mesh)),
  }));
  const entries = new Map<number, { car: DrawMesh; decals?: DrawMesh }>();
  const bodies = new Map<Mesh, DrawMesh>();
  for (const [id, entry] of models.race?.cars ?? []) {
    const car = bodies.get(entry.car) ?? uploadMesh(device, entry.car);
    bodies.set(entry.car, car);
    entries.set(id, { car, decals: entry.decals && uploadMesh(device, entry.decals) });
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
    draw(pass: GPURenderPassEncoder, { cars, view }: FrameView, sees: Sees, decals = true) {
      if (!('target' in view)) { drawTeams(pass, cars, view.team, sees, decals); return; }
      cars.forEach((car, i) => {
        if (!('carId' in car) || isHidden(car) || isGhost(car)) return;
        const entry = entries.get(car.carId);
        if (!entry || !sees(car, CAR_RADIUS)) return;
        entry.car(pass, 1, i);
        if (decals) entry.decals?.(pass, 1, i);
      });
    },
    /** `prepare` runs once, when there is a ghost to draw. */
    drawGhost(pass: GPURenderPassEncoder, { cars }: FrameView, sees: Sees, prepare: () => void) {
      cars.forEach((car, i) => {
        if (!('carId' in car) || isHidden(car) || !isGhost(car) || !sees(car, CAR_RADIUS)) return;
        prepare();
        entries.get(car.carId)?.car(pass, 1, i);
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
