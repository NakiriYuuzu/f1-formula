import { Box3, Sphere, Vector3 } from 'three';
import { VERTEX_FLOATS, type Mesh } from './mesh';

// Bin whole triangles once. Bounds include all three corners, even for long bridges across cells.
export function batchTrack({ vertices, indices }: Mesh) {
  const cells = new Map<number, { box: Box3; elements: number[] }>();
  const point = new Vector3();
  for (let i = 0; i < indices.length; i += 3) {
    const v = indices[i] * VERTEX_FLOATS;
    const key = Math.floor(vertices[v] / 160) * 65536 + Math.floor(vertices[v + 2] / 160);
    let cell = cells.get(key);
    if (!cell) {
      cell = { box: new Box3(), elements: [] };
      cells.set(key, cell);
    }
    for (let j = i; j < i + 3; j++) {
      cell.elements.push(indices[j]);
      cell.box.expandByPoint(point.fromArray(vertices, indices[j] * VERTEX_FLOATS));
    }
  }
  const ordered = new Uint32Array(indices.length);
  let start = 0;
  const batches = Array.from(cells.values(), ({ box, elements }) => {
    ordered.set(elements, start);
    const batch = { start, count: elements.length, sphere: box.getBoundingSphere(new Sphere()) };
    start += elements.length;
    return batch;
  });
  return { vertices, indices: ordered, batches };
}
