/** The skinning of wgsl/people.wgsl once more, on the CPU: for the tests and for pictures without a GPU. */
import { BONE_FLOATS } from '../../src/supernova/people/palette';
import { GRID, STRIDE, type readPeople } from '../../src/supernova/people/format';
import { JOINTS, type Joint } from '../../src/supernova/people/skeleton';

const s16 = (x: number) => Math.max(-1, (x << 16 >> 16) / 32767), s8 = (x: number) => Math.max(-1, (x << 24 >> 24) / 127);
/** One vertex, unpacked as `unpack` in the shader does it. */
export function unpack(words: Uint32Array, vertex: number) {
  const w = words.subarray(vertex * STRIDE, (vertex + 1) * STRIDE);
  const fold = [s16(w[3]), s16(w[3] >> 16)], z = 1 - Math.abs(fold[0]) - Math.abs(fold[1]), t = Math.max(0, -z), n = [fold[0] - Math.sign(fold[0] || 1) * t, fold[1] - Math.sign(fold[1] || 1) * t, z], l = Math.hypot(...n);
  return {
    p: [s16(w[0]) * GRID.half + GRID.middle[0], s16(w[0] >> 16) * GRID.half + GRID.middle[1], s16(w[1]) * GRID.half + GRID.middle[2]],
    heavy: [s8(w[2]) * GRID.heavy, s8(w[2] >> 8) * GRID.heavy, s8(w[2] >> 16) * GRID.heavy], n: n.map(x => x / l),
    material: w[1] >> 16 & 255, sheet: w[1] >>> 24, open: (w[2] >>> 24) / 255, uv: [(w[4] & 65535) / 65535, (w[4] >>> 16) / 65535],
    bones: [0, 1, 2, 3].map(i => w[5] >> 6 * i & 63), crease: w[5] >>> 24, weights: [0, 1, 2, 3].map(i => (w[6] >>> 8 * i & 255) / 255), to: w[7] & 65535, next: w[7] >>> 16,
  };
}
export type Unpacked = ReturnType<typeof unpack>;
const cross = (a: ArrayLike<number>, b: ArrayLike<number>) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const rotate = (r: ArrayLike<number>, v: ArrayLike<number>) => { const u = cross(r, v).map((x, k) => x + r[3] * v[k]), w = cross(r, u); return [0, 1, 2].map(k => v[k] + 2 * w[k]); };
function move(r: ArrayLike<number>, d: ArrayLike<number>, v: ArrayLike<number>) {
  const p = rotate(r, v), c = cross(r, d);
  return p.map((x, k) => x + 2 * (r[3] * d[k] - d[3] * r[k] + c[k]));
}
const HINGES: [Joint, Joint, number[]][] = [['upperArmL', 'foreArmL', [Math.SQRT1_2, -Math.SQRT1_2, 0]], ['upperArmR', 'foreArmR', [-Math.SQRT1_2, -Math.SQRT1_2, 0]], ['thighL', 'shinL', [0, -1, 0]], ['thighR', 'shinR', [0, -1, 0]]];

export function skinned(v: Unpacked, palette: Float32Array, rest: (joint: Joint) => readonly number[], heavy = 0, clamp = true) {
  const real = [0, 0, 0, 0], dual = [0, 0, 0, 0], at = (bone: number) => palette.subarray(bone * BONE_FLOATS, (bone + 1) * BONE_FLOATS), first = at(v.bones[0]);
  for (let i = 0; i < 4; i++) {
    const q = at(v.bones[i]), w = v.weights[i] * (dot(q, first) + q[3] * first[3] < 0 ? -1 : 1);
    for (let k = 0; k < 4; k++) { real[k] += w * q[k]; dual[k] += w * q[4 + k]; }
  }
  const l = Math.hypot(...real), r = real.map(x => x / l), d = dual.map(x => x / l);
  let p = move(r, d, v.p.map((x, k) => x + v.heavy[k] * heavy)), pinch = 0;
  if (v.crease && clamp) {
    const [upper, lower, along] = HINGES[(v.crease - 1) % 4], a = at(JOINTS.indexOf(upper)), b = at(JOINTS.indexOf(lower)), joint = move(b, b.subarray(4), rest(lower));
    const m = rotate(a, along).map((x, k) => x + rotate(b, along)[k]), size = Math.hypot(...m);
    if (size > .05) {
      const n = m.map(x => x / size), over = dot(p.map((x, k) => x - joint[k]), n) * (v.crease > 4 ? -1 : 1);
      if (over > 0) { p = p.map((x, k) => x - n[k] * over * (v.crease > 4 ? -1 : 1)); pinch = Math.min(1, over / .03); }
    }
  }
  return { p, n: rotate(r, v.n), pinch };
}
export type People = ReturnType<typeof readPeople>;
