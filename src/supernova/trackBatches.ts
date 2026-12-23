import { Box3, Sphere, Vector3 } from 'three';
import { VERTEX_FLOATS, finishes, type Mesh } from './mesh';

/** Finishes with holes go through their own pipelines, and so does the road. It and the ground throw no shadow. Everything else is solid. */
const groups = { solid: [], ground: [finishes.grass, finishes.terrain], road: [finishes.asphalt, finishes.kerb, finishes.roadPaint, finishes.gravelBed], leaves: [finishes.leaves], fence: [finishes.meshFence], crowd: [finishes.spectator] };
export type BatchGroup = keyof typeof groups;
const names = Object.keys(groups) as BatchGroup[];
const groupOf = new Map(names.flatMap(name => groups[name].map((finish): [number, BatchGroup] => [finish, name])));

// Bin whole triangles once, by group and then by 160 m cell. Bounds include all three corners, even for long bridges across cells.
export function batchTrack({ vertices, indices }: Mesh) {
  const bins = new Map<number, { group: BatchGroup; box: Box3; elements: number[] }>();
  const point = new Vector3();
  for (let i = 0; i < indices.length; i += 3) {
    const v = indices[i] * VERTEX_FLOATS;
    const group = groupOf.get(vertices[v + 11]) ?? 'solid';
    const cell = Math.floor(vertices[v] / 160) * 65536 + Math.floor(vertices[v + 2] / 160);
    const key = cell * names.length + names.indexOf(group);
    let bin = bins.get(key);
    if (!bin) {
      bin = { group, box: new Box3(), elements: [] };
      bins.set(key, bin);
    }
    for (let j = i; j < i + 3; j++) {
      bin.elements.push(indices[j]);
      bin.box.expandByPoint(point.fromArray(vertices, indices[j] * VERTEX_FLOATS));
    }
  }
  const ordered = new Uint32Array(indices.length);
  let start = 0;
  const batches = Array.from(bins.values(), ({ group, box, elements }) => {
    ordered.set(elements, start);
    const batch = { group, start, count: elements.length, sphere: box.getBoundingSphere(new Sphere()) };
    start += elements.length;
    return batch;
  });
  return { vertices, indices: ordered, batches };
}
