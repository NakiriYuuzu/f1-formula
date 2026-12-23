/** How open each place of a surface is to the light from all around: rays against the triangles, for what the picture itself cannot know. */
import type { Piece } from './pieces';

/** Layers of cloth nearer than `near` (m) are one. */
export function shade({ p, n, idx }: Pick<Piece, 'p' | 'n' | 'idx'>, count: number, { near: NEAR = .022, reach: REACH = .28, rays: RAYS = 40 } = {}): Float32Array {
  const size = idx.length / 3, order = Uint32Array.from({ length: size }, (_, i) => i), middle = new Float32Array(size * 3);
  for (let i = 0; i < size; i++) for (let k = 0; k < 3; k++) middle[3 * i + k] = (p[3 * idx[3 * i] + k] + p[3 * idx[3 * i + 1] + k] + p[3 * idx[3 * i + 2] + k]) / 3;
  interface Node { box: number[]; from: number; to: number; left?: Node; right?: Node }
  const build = (from: number, to: number): Node => {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = from; i < to; i++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) { const x = p[3 * idx[3 * order[i] + c] + k]; box[k] = Math.min(box[k], x); box[3 + k] = Math.max(box[3 + k], x); }
    if (to - from <= 6) return { box, from, to };
    const axis = [0, 1, 2].reduce((a, k) => box[3 + k] - box[k] > box[3 + a] - box[a] ? k : a, 0);
    order.subarray(from, to).sort((a, b) => middle[3 * a + axis] - middle[3 * b + axis]);
    const half = (from + to) >> 1;
    return { box, from, to, left: build(from, half), right: build(half, to) };
  };
  const tree = build(0, size);
  const meets = (o: number[], d: number[]) => {
    const stack = [tree];
    while (stack.length) {
      const node = stack.pop()!;
      let near = 0, far = REACH;
      for (let k = 0; k < 3 && near <= far; k++) { const a = (node.box[k] - o[k]) / d[k], b = (node.box[3 + k] - o[k]) / d[k]; near = Math.max(near, Math.min(a, b)); far = Math.min(far, Math.max(a, b)); }
      if (near > far) continue;
      if (node.left) { stack.push(node.left, node.right!); continue; }
      for (let i = node.from; i < node.to; i++) {
        const t = 3 * order[i], a = 3 * idx[t], b = 3 * idx[t + 1], c = 3 * idx[t + 2];
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
        const hx = d[1] * vz - d[2] * vy, hy = d[2] * vx - d[0] * vz, hz = d[0] * vy - d[1] * vx, det = ux * hx + uy * hy + uz * hz;
        if (Math.abs(det) < 1e-12) continue;
        const sx = o[0] - p[a], sy = o[1] - p[a + 1], sz = o[2] - p[a + 2], u = (sx * hx + sy * hy + sz * hz) / det;
        if (u < 0 || u > 1) continue;
        const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux, v = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
        if (v < 0 || u + v > 1) continue;
        const s = (vx * qx + vy * qy + vz * qz) / det;
        if (s > NEAR && s < REACH) return s;
      }
    }
    return Infinity;
  };
  const out = new Float32Array(count);
  for (let v = 0; v < count; v++) {
    const N = [n[3 * v], n[3 * v + 1], n[3 * v + 2]], T = Math.abs(N[1]) < .9 ? [N[2], 0, -N[0]] : [0, -N[2], N[1]], l = Math.hypot(...T) || 1, t = T.map(x => x / l), b = [N[1] * t[2] - N[2] * t[1], N[2] * t[0] - N[0] * t[2], N[0] * t[1] - N[1] * t[0]];
    const o = [0, 1, 2].map(k => p[3 * v + k] + N[k] * Math.min(.003, NEAR));
    let open = 0;
    for (let i = 0; i < RAYS; i++) {
      const r = Math.sqrt((i + .5) / RAYS), a = i * 2.39996 + v * .7, x = r * Math.cos(a), y = r * Math.sin(a), z = Math.sqrt(1 - r * r);
      const hit = meets(o, [0, 1, 2].map(k => t[k] * x + b[k] * y + N[k] * z || 1e-9));
      open += Math.min(1, hit / REACH) ** .7;
    }
    out[v] = open / RAYS;
  }
  return out;
}
