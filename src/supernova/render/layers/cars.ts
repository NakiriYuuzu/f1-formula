import { lodAt } from '../../car';
import { EXCHANGE } from '../../car/pieces';
import { finishes, VERTEX_FLOATS, type Mesh, type Models } from '../../mesh';
import type { DrawCar } from '../../pose';
import { uploadMesh, type DrawMesh } from '../buffers';
import type { FrameView, Sees } from '../layer';

/** Radius of a sphere around a car, wings and all. */
export const CAR_RADIUS = 3.2;
/** The wheels of a crew are never farther than this from the middle of its box. */
const SET_RADIUS = 14;
/** Cars farther from the followed one than this do not show in its paint (m). */
const MIRRORED = 26;
/** Entry points of car.wgsl. Each draws the triangles of its own finishes. */
export const CAR_PARTS = ['carPaint', 'carCarbon', 'carWing', 'carTyre', 'carWheel', 'carBody'] as const;
type CarPart = typeof CAR_PARTS[number];
/** Finishes of wings. Like the body they are bare carbon where their metalness is that of `carbon` in car/geometry.ts, else painted. */
const WINGS: number[] = [finishes.flap, finishes.frontWing, finishes.rearWing];
const isGhost = (car: DrawCar) => 'ghost' in car && car.ghost;
const isHidden = (car: DrawCar) => 'visible' in car && !car.visible;

/** Which of the CAR_PARTS draws a vertex. */
function partOf(vertices: Float32Array, vertex: number) {
  const at = vertex * VERTEX_FLOATS, metal = vertices[at + 10], finish = vertices[at + 11], joint = vertices[at + 12];
  if (finish === finishes.rubber) return 3;
  if (joint >= 2 && joint <= 5) return 4;
  const wing = WINGS.includes(finish), painted = finish === finishes.paint;
  if ((wing || painted || finish === finishes.carbon) && Math.abs(metal - .12) < .005) return 1;
  return painted ? 0 : wing ? 2 : 5;
}
/** The same triangles, those of each part together. `starts`: the index at which each part begins, and the end. */
export function byPart({ vertices, indices }: Mesh) {
  const parts = Uint8Array.from({ length: indices.length / 3 }, (_, i) => partOf(vertices, indices[3 * i]));
  const starts = [0], sorted = new Uint32Array(indices.length);
  for (let part = 0; part < CAR_PARTS.length; part++) starts.push(starts[part] + 3 * parts.reduce((n, p) => n + Number(p === part), 0));
  const next = [...starts];
  indices.forEach((index, i) => { sorted[next[parts[Math.floor(i / 3)]]++] = index; });
  return { mesh: { vertices, indices: sorted }, starts };
}
/** `part`: only the triangles that belong to this entry point. */
const partly = (draw: (pass: GPURenderPassEncoder, instances: number, first: number, from: number, to?: number) => void, starts: readonly number[]) =>
  (pass: GPURenderPassEncoder, instances: number, first: number, part?: CarPart) => {
    const n = part ? CAR_PARTS.indexOf(part) : 0;
    draw(pass, instances, first, starts[n], part && starts[n + 1]);
  };
function uploadCar(device: GPUDevice, car: Mesh) {
  const { mesh, starts } = byPart(car), whole = uploadMesh(device, mesh), { vertices } = mesh;
  const some = (keep: (vertex: number) => boolean) => { const taken = whole.part(keep, starts); return Object.assign(partly(taken, taken.starts), { destroy: taken.destroy }); };
  const pieces = (mask: number) => some(v => vertices[v + 12] === 1 && (mask >> vertices[v + 13] & 1) === 1);
  /** What is drawn when it is not on the car. */
  const loose = () => ({ wheels: some(v => vertices[v + 12] >= 2 && vertices[v + 12] <= 5), nose: pieces(EXCHANGE.nose), tail: pieces(EXCHANGE.tail) });
  return Object.assign(partly(whole, starts), { loose, destroy: whole.destroy });
}
type DrawWhole = ReturnType<typeof uploadCar>;
type Loose = ReturnType<DrawWhole['loose']>;

/** Instance i of a car mesh takes the poses of cars[i]. */
export function createCars(device: GPUDevice, models: Models) {
  const teams = models.teams.map(({ car, numbers }) => ({
    car: uploadCar(device, car), numbers: numbers.map(mesh => uploadMesh(device, mesh)),
  }));
  const entries = new Map<number, { full: DrawWhole; mid: DrawWhole; far: DrawWhole; decals?: DrawMesh; loose: Record<'full' | 'mid', Loose> }>();
  const bodies = new Map<Mesh, DrawWhole>();
  const body = (mesh: Mesh) => {
    const shared = bodies.get(mesh) ?? uploadCar(device, mesh);
    bodies.set(mesh, shared);
    return shared;
  };
  const loose = new Map<DrawWhole, Loose>();
  function looseOf(car: DrawWhole) {
    const known = loose.get(car) ?? car.loose();
    loose.set(car, known);
    return known;
  }
  for (const [id, { car, mid = car, far = mid, decals }] of models.race?.cars ?? []) {
    const full = body(car), middle = body(mid);
    entries.set(id, { full, mid: middle, far: body(far), decals: decals && uploadMesh(device, decals), loose: { full: looseOf(full), mid: looseOf(middle) } });
  }
  // The showroom field: two cars per team, with one body mesh for both.
  function drawTeams(pass: GPURenderPassEncoder, cars: readonly DrawCar[], first: number, sees: Sees, decals: boolean, part?: CarPart) {
    for (let i = 0; i < cars.length; i += 2) {
      const a = sees(cars[i], CAR_RADIUS);
      const b = i + 1 < cars.length && sees(cars[i + 1], CAR_RADIUS);
      if (!a && !b) continue;
      const team = teams[(first + i / 2) % teams.length];
      team.car(pass, a && b ? 2 : 1, a ? i : i + 1, part);
      if (!decals || part && part !== 'carBody') continue;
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
      if (!('target' in view)) { drawTeams(pass, cars, view.team, sees, decals, part); return; }
      cars.forEach((car, i) => {
        if (!('carId' in car) || isHidden(car) || isGhost(car)) return;
        const entry = entries.get(car.carId);
        if (!entry || !sees(car, CAR_RADIUS)) return;
        const { position: eye, fov } = view.camera;
        let lod = lodAt(Math.hypot(car.x - eye.x, car.y - eye.y, car.z - eye.z), fov);
        if (texel > .15) lod = 'far'; else if (texel > .02 && lod === 'full') lod = 'mid';
        entry[lod](pass, 1, i, part);
        if (decals && lod !== 'far' && (!part || part === 'carBody')) entry.decals?.(pass, 1, i);
      });
      view.sets?.forEach((set, i) => {
        if (!sees(set, SET_RADIUS)) return;
        const { position: eye, fov } = view.camera, near = lodAt(Math.hypot(set.x - eye.x, set.y - eye.y, set.z - eye.z), fov) === 'full' && texel <= .02;
        entries.get(set.carId)?.loose[near ? 'full' : 'mid'][set.part ?? 'wheels'](pass, 1, cars.length + i, part);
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
    /** Quads under every solid car. `first`: the pose of the first one's shade. */
    drawContact(pass: GPURenderPassEncoder, { cars }: FrameView, sees: Sees, first: number, quads = 1) {
      cars.forEach((car, i) => { if (!isHidden(car) && !isGhost(car) && sees(car, CAR_RADIUS)) pass.draw(6 * quads, 1, 0, first + i); });
    },
    dispose() {
      for (const team of teams) { team.car.destroy(); for (const number of team.numbers) number.destroy(); }
      for (const { decals } of entries.values()) decals?.destroy();
      for (const parts of loose.values()) for (const part of Object.values(parts)) part.destroy();
      for (const body of bodies.values()) body.destroy();
    },
  };
}
