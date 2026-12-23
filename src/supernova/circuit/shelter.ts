import { finishes, VERTEX_FLOATS, type Mesh } from '../mesh';

/** What is so far above the road is a roof, and the wind carries rain so far in under its edge (m). */
const ABOVE = 1.6, BLOWN = 1.3;
/** Edge of the squares in which the road is looked up (m). */
const CELL = 4;
const ROAD: number[] = [finishes.asphalt, finishes.kerb, finishes.roadPaint];
const OPEN: number[] = [finishes.leaves, finishes.spectator, finishes.meshFence];

/**
 * Tells every vertex of the road, in its last number, which share of the rain a roof keeps from it: tunnels, bridges, stands. It belongs
 * to the circuit and not to the weather, so the road under a roof stays drier after the rain too. Read by wgsl/road.wgsl.
 */
export function shelterRoad({ vertices, indices }: Mesh) {
  const road: number[] = [];
  let left = Infinity, right = -Infinity, near = Infinity, far = -Infinity;
  for (let v = 0; v < vertices.length; v += VERTEX_FLOATS) if (ROAD.includes(vertices[v + 11])) {
    road.push(v);
    left = Math.min(left, vertices[v] - BLOWN); right = Math.max(right, vertices[v] + BLOWN);
    near = Math.min(near, vertices[v + 2] - BLOWN); far = Math.max(far, vertices[v + 2] + BLOWN);
  }
  if (!road.length) return;
  const columns = Math.floor((right - left) / CELL) + 1, rows = Math.floor((far - near) / CELL) + 1;
  // Four places around each vertex: x, z, from what height on it is a roof, the vertex.
  const cells: ({ lowest: number; places: number[] } | undefined)[] = new Array(columns * rows);
  for (const v of road) for (const [dx, dz] of [[-BLOWN, -BLOWN], [BLOWN, -BLOWN], [-BLOWN, BLOWN], [BLOWN, BLOWN]]) {
    const x = vertices[v] + dx, z = vertices[v + 2] + dz, above = vertices[v + 1] + ABOVE;
    const cell = cells[Math.floor((z - near) / CELL) * columns + Math.floor((x - left) / CELL)] ??= { lowest: above, places: [] };
    cell.lowest = Math.min(cell.lowest, above);
    cell.places.push(x, z, above, v);
  }
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * VERTEX_FLOATS, b = indices[i + 1] * VERTEX_FLOATS, c = indices[i + 2] * VERTEX_FLOATS;
    if (OPEN.includes(vertices[a + 11])) continue;
    const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2], bx = vertices[b] - ax, bz = vertices[b + 2] - az, cx = vertices[c] - ax, cz = vertices[c + 2] - az;
    const area = bx * cz - bz * cx, by = vertices[b + 1] - ay, cy = vertices[c + 1] - ay, top = ay + Math.max(0, by, cy);
    if (Math.abs(area) < 1e-6) continue;
    const x0 = Math.max(0, Math.floor((ax + Math.min(0, bx, cx) - left) / CELL)), x1 = Math.min(columns - 1, Math.floor((ax + Math.max(0, bx, cx) - left) / CELL));
    const z0 = Math.max(0, Math.floor((az + Math.min(0, bz, cz) - near) / CELL)), z1 = Math.min(rows - 1, Math.floor((az + Math.max(0, bz, cz) - near) / CELL));
    for (let row = z0; row <= z1; row++) for (let column = x0; column <= x1; column++) {
      const cell = cells[row * columns + column];
      if (!cell || top < cell.lowest) continue;
      const { places } = cell;
      for (let k = 0; k < places.length; k += 4) {
        const px = places[k] - ax, pz = places[k + 1] - az, u = (px * cz - pz * cx) / area, v = (bx * pz - bz * px) / area;
        if (u < 0 || v < 0 || u + v > 1 || ay + u * by + v * cy < places[k + 2]) continue;
        // One roof is enough.
        vertices[places[k + 3] + 13]++;
        places[k + 2] = Infinity;
      }
    }
  }
  // At the edge of a roof the wind brings the rain in, and under a lamp too.
  for (const v of road) vertices[v + 13] = Math.max(0, vertices[v + 13] - 2) / 2;
}
