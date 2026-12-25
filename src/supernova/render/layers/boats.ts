import { boatsOf, type Boat } from '../../circuit/boats';
import { HULL_FLOATS, HULLS } from '../../circuit/hulls';
import type { Models } from '../../mesh';
import type { FrameView, LayerFactory, Sees } from '../layer';
import { bindings } from '../bindings';
import { LIGHTING } from '../shaders';
import { shared } from '../shared';
import boatsSource from '../wgsl/boats.wgsl?raw';
import roadMap from '../wgsl/roadMap.wgsl?raw';

/** Neighbours are drawn together in cells of this size, by the simple mesh from the distance on, and not at all beyond the last (m). */
const CELL = 90, SIMPLE = 260, GONE = 3500;
const INSTANCE = 8;

/** The fleet of a harbour. To find where its boats can lie takes longer than a frame. */
const createFleet = shared((device: GPUDevice, { layout, land }: Models) => {
  const fleet = land && layout ? boatsOf(layout.def.id, land.data) : [], held: GPUBuffer[] = [];
  if (!fleet.length) return { draw: undefined, dispose() {} };
  const buffer = (data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, usage: number) => {
    const made = device.createBuffer({ label: 'boats', size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(made, 0, data);
    held.push(made);
    return made;
  };
  const cells = new Map<string, Boat[]>();
  for (const boat of fleet) {
    const key = [boat.kind, Math.floor(boat.x / CELL), Math.floor(boat.z / CELL)].join();
    cells.set(key, [...cells.get(key) ?? [], boat]);
  }
  const kinds = [...new Set(fleet.map(boat => boat.kind))], meshes = new Map(kinds.map(kind => [kind, [true, false].map(detail => {
    const { vertices, indices, ...size } = HULLS[kind](detail);
    return { ...size, count: indices.length, vertices: buffer(vertices, GPUBufferUsage.VERTEX), indices: buffer(indices, GPUBufferUsage.INDEX) };
  })] as const));
  let first = 0;
  const groups = [...cells.values()].map(list => {
    const [{ kind }] = list, { length, height } = meshes.get(kind)![0], middle = { x: 0, y: list[0].y + height / 2, z: 0 };
    for (const { x, z } of list) { middle.x += x / list.length; middle.z += z / list.length; }
    const radius = Math.max(...list.map(({ x, z }) => Math.hypot(x - middle.x, z - middle.z))) + 1.2 * Math.hypot(length, height) / 2;
    return { kind, first: (first += list.length) - list.length, count: list.length, middle, radius };
  });
  const places = buffer(Float32Array.from([...cells.values()].flat().flatMap(({ kind, x, y, z, yaw, scale, seed }) => [x, y, z, yaw, scale, seed, meshes.get(kind)![0].length * scale, 0])), GPUBufferUsage.VERTEX);

  return {
    draw(pass: GPURenderPassEncoder, { eye }: FrameView, sees: Sees, pipeline: GPURenderPipeline, simple: number) {
      pass.setPipeline(pipeline);
      pass.setVertexBuffer(1, places);
      let bound: unknown;
      for (const { kind, first, count, middle, radius } of groups) {
        const distance = Math.hypot(middle.x - eye.x, middle.z - eye.z) - radius;
        if (distance > GONE || !sees(middle, radius)) continue;
        const mesh = meshes.get(kind)![+(distance > simple)];
        if (mesh !== bound) { pass.setVertexBuffer(0, mesh.vertices); pass.setIndexBuffer(mesh.indices, 'uint32'); bound = mesh; }
        pass.drawIndexed(mesh.count, count, 0, 0, first);
      }
    },
    dispose() { for (const resource of held) resource.destroy(); },
  };
});

/** Yachts and small boats in the harbours of ../../circuit/boats.ts. */
export const boats: LayerFactory = async (gpu, { models, lap }) => {
  const { device } = gpu, { draw, dispose } = createFleet(device, models);
  if (!draw) return { draw: {}, dispose };
  const module = gpu.module('boats', gpu.lighting.wgsl, lap.wgsl, LIGHTING, roadMap, boatsSource), at = (shaderLocation: number, floats: number, offset: number): GPUVertexAttribute => ({ shaderLocation, offset: 4 * offset, format: `float32x${floats}` as GPUVertexFormat });
  const buffers: GPUVertexBufferLayout[] = [{ arrayStride: 4 * HULL_FLOATS, attributes: [at(0, 3, 0), at(1, 3, 3), at(2, 4, 6)] }, { arrayStride: 4 * INSTANCE, stepMode: 'instance', attributes: [at(3, 4, 0), at(4, 4, 4)] }];
  const nothing = bindings(device, 2, 'boats', {}), none = nothing.bind({});
  const [solid, mirrored] = await Promise.all([
    gpu.litPipelines('opaque', { label: 'boats', module, vertex: 'boat', fragment: 'boats', buffers }),
    gpu.pipeline('mirror', { label: 'mirrored boats', module, vertex: 'mirroredBoat', fragment: 'reflectedBoat', buffers, groups: [nothing.layout, lap.layout] }),
  ]);
  return {
    draw: {
      mirror(pass, view, sees) {
        pass.setBindGroup(2, none);
        pass.setBindGroup(3, lap.group);
        draw(pass, view, sees, mirrored, 60);
      },
      opaque: (pass, view, sees) => draw(pass, view, sees, solid[+view.floodlit], SIMPLE),
    },
    dispose,
  };
};
