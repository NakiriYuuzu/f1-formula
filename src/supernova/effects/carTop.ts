import { CORNERS, WHEEL_RADIUS } from '../contract';
import { VERTEX_FLOATS, type Mesh } from '../mesh';

/** The car from above: cells across and along it, what they cover (m), and where along the car their middle lies. */
export const TOP = { across: 48, along: 128, width: 2.04, length: 5.8, middle: .15 };
const HALF_TYRE = .16;

/** The height of a car's upper side in its own frame, row by row from its tail, 0 where there is no car: where rain lands on it. */
export function carTop({ vertices, indices }: Mesh): Float32Array<ArrayBuffer> {
  const { across, along, width, length, middle } = TOP, tops = new Float32Array(across * along);
  const column = (x: number) => (x / width + .5) * across - .5, row = (z: number) => ((z - middle) / length + .5) * along - .5;
  const raise = (u: number, v: number, y: number) => {
    if (u >= 0 && v >= 0 && u < across && v < along) tops[v * across + u] = Math.max(tops[v * across + u], y);
  };
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map(k => {
      const o = indices[i + k] * VERTEX_FLOATS;
      return { u: column(vertices[o]), y: vertices[o + 1], v: row(vertices[o + 2]), body: vertices[o + 12] === 1 };
    });
    if (!a.body) continue;
    const area = (b.u - a.u) * (c.v - a.v) - (c.u - a.u) * (b.v - a.v);
    if (Math.abs(area) < 1e-6) continue;
    for (let v = Math.ceil(Math.min(a.v, b.v, c.v)); v <= Math.max(a.v, b.v, c.v); v++) {
      for (let u = Math.ceil(Math.min(a.u, b.u, c.u)); u <= Math.max(a.u, b.u, c.u); u++) {
        const s = ((b.u - u) * (c.v - v) - (c.u - u) * (b.v - v)) / area, t = ((c.u - u) * (a.v - v) - (a.u - u) * (c.v - v)) / area;
        if (s >= -.01 && t >= -.01 && s + t <= 1.01) raise(u, v, s * a.y + t * b.y + (1 - s - t) * c.y);
      }
    }
  }
  for (const { x, z } of CORNERS) {
    for (let v = Math.ceil(row(z - WHEEL_RADIUS)); v <= row(z + WHEEL_RADIUS); v++) for (let u = Math.ceil(column(x - HALF_TYRE)); u <= column(x + HALF_TYRE); u++) {
      const off = ((v + .5) / along - .5) * length + middle - z;
      raise(u, v, WHEEL_RADIUS + Math.sqrt(Math.max(0, WHEEL_RADIUS ** 2 - off ** 2)));
    }
  }
  return tops;
}
