import { Color, Matrix4, Quaternion, Vector3 } from 'three';
import { COMPOUND_INFO } from '../../../core/defaults';
import type { CarRenderState } from '../../../core/types';
import { loosen, type Loose } from '../../car/pieces';
import { directions, GATE, marshalsOf, OPENING, type Furniture } from '../../circuit/furniture';
import { PANEL, propMeshes, type PropName } from '../../circuit/propMeshes';
import { held, type Task } from '../../effects/marshal';
import { SIGNAL, type Signals } from '../../effects/signals';
import type { Wreckage } from '../../effects/wreckage';
import type { Truck } from '../../effects/recovery';
import type { Mesh, Models } from '../../mesh';
import { Standing } from '../../people/motion/standing';
import { before, passing } from '../../people/motion/watch';
import type { Kit, Person } from '../../people/person';
import { createFigure } from '../../people/skeleton';
import { bindings } from '../bindings';
import { MESH_VERTEX, uploadMesh, type DrawMesh } from '../buffers';
import type { FrameView, SceneGpu, SceneLayer, Sees } from '../layer';
import { CASTING, FINISHES, LIGHTING } from '../shaders';
import { shared } from '../shared';
import propSource from '../wgsl/props.wgsl?raw';

/** Floats of a Prop in wgsl/props.wgsl. */
const PROP = 24;
/** The most there can be beside the soft blocks. */
const LOOSE = 1400;
/** Seen up to so many metres at tier.debrisReach 1. Pieces on the road by their size. */
const REACH = { marshal: 240, stand: 450, board: 420, block: 600, panel: 1400, scrap: 380, truck: 700 };
type Colour = readonly [number, number, number];
const WHITE: Colour = [1, 1, 1];
/** Who waves the last flag wears dark blue. */
const STARTER: Kit = { suit: new Color(.03, .035, .05), second: new Color(.03, .035, .05), trim: new Color(.4, .4, .42), helmet: new Color(.03, .035, .05) };
/** The soft blocks stand in groups of two colours. */
const BLOCKS: readonly Colour[] = [[.42, .035, .03], [.56, .57, .56]];

/** The same in every race. */
let things: ReturnType<typeof propMeshes> | undefined;
const apart = new WeakMap<Mesh, Map<number, Loose>>();
/** The pieces of the cars as meshes of their own. Those of every team are taken out here: the frame of a crash has no time for it. */
export function loosePieces(models: Models) {
  const pieces = new Map([...models.race?.cars ?? []].flatMap(([id, { mid }]) => {
    if (!mid) return [];
    const known = apart.get(mid) ?? loosen(mid);
    apart.set(mid, known);
    return [[id, known] as const];
  }));
  return Object.assign((id: number, piece: number) => pieces.get(id)?.get(piece), { all: () => [...new Set(pieces.values())].flatMap(car => [...car.values()]) });
}

/** The meshes of what stands or lies beside the track, and of every piece that a car can lose. */
const createShapes = shared((device: GPUDevice, loose: ReturnType<typeof loosePieces>) => {
  const uploaded = new Map<Mesh, DrawMesh>();
  const upload = (mesh: Mesh) => {
    const draw = uploaded.get(mesh) ?? uploadMesh(device, mesh);
    uploaded.set(mesh, draw);
    return draw;
  };
  const shapes = new Map([...things ??= propMeshes()].map(([name, mesh]) => [name, upload(mesh)] as const));
  for (const { mesh } of loose.all()) upload(mesh);
  return { upload, shapes, dispose() { for (const mesh of uploaded.values()) mesh.destroy(); } };
});

/** A place on the ground with a turn about the vertical. */
const standing = ({ x, y, z }: { x: number; y: number; z: number }, yaw: number) => new Matrix4().makeRotationY(yaw).setPosition(x, y, z);

/** What lies and stands beside the lap: pieces of cars, brake markers, soft blocks, marshals with panels and flags. */
export async function createProps(gpu: SceneGpu, { furniture, wreck, signals, loose, beside = [] }: {
  furniture?: Furniture; wreck: Wreckage; signals?: Signals; loose: ReturnType<typeof loosePieces>; /** where the people of the view go */ beside?: Person[];
}): Promise<{ update(view: FrameView, eye: ArrayLike<number>): void; draw: Required<Pick<SceneLayer['draw'], 'shadow' | 'opaque'>>; dispose(): void }> {
  const { device, tier } = gpu;
  const blocks = furniture?.blocks ?? [], values = new Float32Array((blocks.length + LOOSE) * PROP);
  const storage = device.createBuffer({ label: 'props', size: values.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const seen = bindings(device, 2, 'props', { props: 'read array<Prop>' });
  const module = gpu.module('props', gpu.lighting.wgsl, gpu.casting.wgsl, seen.wgsl, FINISHES, LIGHTING, CASTING, propSource);
  // A sheet of cloth is seen from both sides, a plate of carbon as well.
  const both = { module, buffers: [MESH_VERTEX], groups: [seen.layout] };
  const [shaded, solid] = await Promise.all([
    gpu.pipeline('shadow', { ...both, label: 'prop shadows', vertex: 'thingShadow' }),
    gpu.litPipelines('opaque', { ...both, label: 'props', vertex: 'thing', fragment: 'standing' }),
  ]);
  const group = seen.bind({ props: { buffer: storage } }), { upload, shapes, dispose } = createShapes(device, loose);

  // The blocks stand first in the buffer and are written again only when one moves.
  const rows: { first: number; count: number; x: number; y: number; z: number; radius: number }[] = [];
  blocks.forEach((block, i) => {
    const row = rows.at(-1);
    if (row && blocks[i - 1].corner === block.corner && row.count < 12) row.count++;
    else rows.push({ first: i, count: 1, x: 0, y: 0, z: 0, radius: 0 });
  });
  for (const row of rows) {
    const a = blocks[row.first], b = blocks[row.first + row.count - 1];
    Object.assign(row, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + .6, z: (a.z + b.z) / 2, radius: Math.hypot(a.x - b.x, a.z - b.z) / 2 + 4 });
  }
  /** How far each opening in the barriers is free. */
  const gates: number[] = [], turned = new Matrix4();
  function writeBlock(i: number, time: number) {
    let { at: [x, y, z], yaw, tilt } = wreck.blockAt(i, time);
    const block = blocks[i], free = gates[block.corner - GATE] ?? 0;
    if (free) {
      // Pulled back out of the line first, then along behind the barrier.
      const { road, way } = directions(block), back = 1.5 * Math.min(1, free * 3), along = (OPENING[1] - OPENING[0] + .8) * Math.max(0, free * 1.4 - .4);
      x += way.x * along - road.x * back; z += way.z * along - road.z * back;
    }
    const tint = BLOCKS[block.tint], worn = .82 + .18 * Math.abs(Math.sin(i * 12.9898) * 43758.5453 % 1);
    standing({ x, y, z }, yaw).multiply(turned.makeRotationX(tilt)).toArray(values, i * PROP);
    values.set([tint[0] * worn, tint[1] * worn, tint[2] * worn, 1, 0, 0, 0, 0], i * PROP + 16);
  }
  blocks.forEach((_, i) => writeBlock(i, -1));
  if (blocks.length) device.queue.writeBuffer(storage, 0, values, 0, blocks.length * PROP);
  let moved = new Set<number>();

  // Everything else is gathered for each view, sorted by mesh.
  interface Item { matrix: Matrix4; tint: Colour; data: readonly number[]; x: number; y: number; z: number; radius: number }
  const gathered = new Map<DrawMesh, Item[]>();
  let batches: { draw: DrawMesh; first: number; items: Item[] }[] = [];
  const eye = new Vector3();
  function add(draw: DrawMesh | undefined, matrix: Matrix4, radius: number, tint: Colour = WHITE, data: readonly number[] = [0, 0, 0, 0]) {
    if (!draw) return;
    const { elements: m } = matrix, item = { matrix, tint, data, x: m[12], y: m[13], z: m[14], radius };
    const list = gathered.get(draw);
    if (list) list.push(item); else gathered.set(draw, [item]);
  }
  const shape = (name: PropName) => shapes.get(name);
  const near = ({ x, y, z }: { x: number; y: number; z: number }, reach: number) => (x - eye.x) ** 2 + (y - eye.y) ** 2 + (z - eye.z) ** 2 < (reach * tier.debrisReach) ** 2;

  const people = new Map<string, { man: Standing; figure: Person['figure'] }>(), sight = new Float64Array(4), eyes = new Float64Array(4);
  /** What somebody at a place holds. The person is drawn by people.ts. */
  function person(place: { x: number; y: number; z: number; yaw: number }, task: Task, time: number, seed: number, signal: number, cars: readonly CarRenderState[], kit?: Kit) {
    const at = standing(place, place.yaw), { pole, cloth, board, vigour } = held(task, time, seed), put = (own: Matrix4) => own.premultiply(at), grip = (pole ?? board)?.elements.slice(), { x, y, z, yaw } = place;
    const key = `${task} ${seed}`, one = people.get(key) ?? { man: new Standing(task, seed), figure: createFigure() };
    people.set(key, one);
    let posed = false;
    beside.push({ ...place, scale: one.man.scale, outfit: 'marshal', seed: seed * .618 % 1, kit, get figure() {
      if (posed) return one.figure;
      passing(cars, x, y, z, 130, false, sight);
      before(sight, x, y, z, yaw, 10, eyes);
      one.man.pose(time, one.figure, eyes, grip);
      posed = true;
      return one.figure;
    } });
    if (pole) add(shape('pole'), put(pole), 1.4);
    if (cloth) add(shape('cloth'), put(cloth), 1.2, WHITE, [signal, seed * 9, vigour, 0]);
    if (board) add(shape('board'), put(board), .8, WHITE, [16 + signal, 0, 0, 0]);
  }

  // Where the things of a post stand does not change.
  const posts = (furniture?.posts ?? []).map((post, n) => {
    const { road, way } = directions(post), at = (across: number, up: number, along = 0) => ({ x: post.x + road.x * across + way.x * along, y: post.y + up, z: post.z + road.z * across + way.z * along });
    // The front of a panel is its -Z: to the cars that come, turned a little to the road.
    const facing = Math.atan2(way.x - .22 * road.x, way.z - .22 * road.z), high = post.fenced ? 2.75 : 2.55, across = post.fenced ? 1.42 : .75;
    const panel = standing(at(across, high, 1.2), facing), foot = at(across, 0, 1.2);
    const mast = standing({ ...foot, x: foot.x + .19 * Math.sin(facing), z: foot.z + .19 * Math.cos(facing), y: foot.y - 1.6 }, facing).multiply(new Matrix4().makeScale(1, high + 1.6 + PANEL.height * .3, 1));
    const stand = standing(post, Math.atan2(-road.x, -road.z));
    return { post, panel, mast, stand, people: marshalsOf(post, n) };
  });
  const boards = (furniture?.boards ?? []).map((board, i) => ({ board, i, matrix: standing(board, board.yaw) }));

  /** Where the boom of a recovery vehicle turns: left, up, ahead of its middle. */
  const HINGE = [-.12, 1.78, -1.75] as const, HOOK = .28;
  function recover({ x, y, z, yaw, pitch, busy, raise, reach, strap }: Truck, n: number) {
    const body = standing({ x, y, z }, yaw).multiply(turned.makeRotationX(-pitch)), at = (matrix: Matrix4) => matrix.premultiply(body);
    add(shape('truck'), body, 3.4, WHITE, [+busy, n * .31, 0, 0]);
    add(shape('boom'), at(new Matrix4().makeRotationX(-raise).multiply(turned.makeScale(1, 1, reach / 5.2)).setPosition(...HINGE)), 9);
    if (!strap) return;
    const top = HINGE[1] + Math.sin(raise) * reach - HOOK, long = (top - .95) * strap;
    add(shape('mast'), at(new Matrix4().makeScale(.4, long, .4).setPosition(HINGE[0], top - long, HINGE[2] + Math.cos(raise) * reach)), 4);
  }

  const quaternion = new Quaternion(), place = new Vector3(), size = new Vector3(), compound = new Color();
  function gather({ view, cars }: FrameView) {
    const { time } = view, about = cars.filter((car): car is CarRenderState => 'surface' in car);
    if ('trucks' in view) view.trucks?.forEach((truck, n) => { if (near(truck, REACH.truck)) recover(truck, n); });
    for (const [n, { post, panel, mast, stand, people }] of posts.entries()) {
      const signal = signals?.at(post) ?? 0;
      if (near(post, REACH.panel)) { add(shape('panel'), panel, 1, WHITE, [signal, 0, 0, 0]); add(shape('mast'), mast, 5); }
      if (near(post, REACH.stand)) add(shape('stand'), stand, 2.6);
      if (!near(post, REACH.marshal)) continue;
      const slow = signal === SIGNAL.sc || signal === SIGNAL.vsc;
      // The board in front, the flag over it.
      person(people[0], slow ? 'show' : signal ? 'wave' : 'watch', time, people[0].seed, signal, about);
      if (!('away' in view && view.away?.has(n))) person(people[1], slow || signal === SIGNAL.doubleYellow ? 'wave' : 'rest', time, people[1].seed, slow ? SIGNAL.yellow : signal, about);
    }
    if (furniture && near(furniture.finish, REACH.marshal)) {
      const { finish } = furniture, { road, way } = directions(finish);
      person({ x: finish.x, y: finish.y, z: finish.z, yaw: Math.atan2(road.x * .8 - way.x, road.z * .8 - way.z) }, signals?.finished ? 'wave' : 'watch', time, .77, SIGNAL.chequered, about, STARTER);
    }
    for (const { board, i, matrix } of boards) if (near(board, REACH.board) && !wreck.boardGone(i, time)) add(shape(`marker${board.metres}`), matrix, 1.2);
    for (const { scrap, at, turn, size: scale } of wreck.lying(time)) {
      const radius = Math.hypot(...scrap.shape.half);
      if (scale <= 0 || !near({ x: at[0], y: at[1], z: at[2] }, REACH.scrap * Math.min(1, .25 + radius))) continue;
      const mesh = typeof scrap.owner === 'string' ? shape(`foam${scrap.owner}-${scrap.piece}`) : loose(scrap.owner, scrap.piece)?.mesh;
      if (!mesh) continue;
      const owner = scrap.shape.round ? cars.find(car => 'carId' in car && car.carId === scrap.owner) : undefined;
      if (owner && 'compound' in owner) compound.set(COMPOUND_INFO[owner.compound].color); else compound.set(1, 1, 1);
      add('vertices' in mesh ? upload(mesh) : mesh, new Matrix4().compose(place.set(...at), quaternion.set(...turn), size.setScalar(scale)), radius, [compound.r, compound.g, compound.b]);
    }
  }

  function update(view: FrameView, at: ArrayLike<number>) {
    const { time } = view.view;
    eye.set(at[0], at[1], at[2]);
    if (view.first) {
      const now = new Set(wreck.shoves.map(({ block }) => block));
      if ('trucks' in view.view) view.view.trucks?.forEach(({ gate }, n) => {
        if (gate !== (gates[n] ?? 0)) blocks.forEach(({ corner }, i) => { if (corner === GATE + n) now.add(i); });
        gates[n] = gate;
      });
      for (const i of new Set([...now, ...moved])) {
        writeBlock(i, time);
        device.queue.writeBuffer(storage, i * PROP * 4, values, i * PROP, PROP);
      }
      moved = now;
    }
    gathered.clear();
    beside.length = 0;
    gather(view);
    batches = [];
    let first = blocks.length;
    for (const [draw, items] of gathered) {
      items.length = Math.min(items.length, blocks.length + LOOSE - first);
      if (!items.length) break;
      items.forEach(({ matrix, tint, data }, i) => {
        const o = (first + i) * PROP;
        matrix.toArray(values, o);
        values.set(tint, o + 16);
        values.set(data, o + 20);
      });
      batches.push({ draw, first, items });
      first += items.length;
    }
    const count = first - blocks.length;
    if (count) device.queue.writeBuffer(storage, blocks.length * PROP * 4, values, blocks.length * PROP, count * PROP);
  }

  /** Neighbours in the buffer that both show go into one draw. */
  function draw(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline, sees: Sees) {
    pass.setPipeline(pipeline);
    pass.setBindGroup(2, group);
    const run = <T>(mesh: DrawMesh, things: readonly T[], shows: (thing: T) => boolean, from: (i: number) => number) => {
      for (let i = 0; i < things.length; i++) {
        if (!shows(things[i])) continue;
        const start = i;
        while (i + 1 < things.length && shows(things[i + 1])) i++;
        mesh(pass, from(i + 1) - from(start), from(start));
      }
    };
    const block = shape('block')!;
    run(block, rows, row => near(row, REACH.block) && sees(row, row.radius), i => rows[i]?.first ?? blocks.length);
    for (const { draw, first, items } of batches) run(draw, items, item => sees(item, item.radius), i => first + i);
  }
  return {
    update,
    draw: {
      // What is not two texels large leaves no shadow to see.
      shadow(pass, _, sees, { texel }) { draw(pass, shaded, (center, radius) => radius > 2 * texel && sees(center, radius)); },
      opaque(pass, view, sees) { draw(pass, solid[+view.floodlit], sees); },
    },
    dispose() { storage.destroy(); dispose(); },
  };
}
