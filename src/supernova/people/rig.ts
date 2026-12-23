/** Small tools to put a figure into a pose: turns from the parent, limbs that reach a place, feet flat on the ground. */
import { Matrix4, Quaternion, Vector3 } from 'three';
import { JOINT_FLOATS, JOINTS, PARENT, REST, type Figure, type Joint } from './skeleton';

const INDEX = Object.fromEntries(JOINTS.map((name, i) => [name, i])) as Record<Joint, number>, of = (name: Joint) => INDEX[name], rest = (joint: number) => REST[joint];
const q = new Quaternion(), p = new Quaternion(), u = new Vector3(), w = new Vector3(), m = new Matrix4(), n = new Matrix4();

export const turnOf = (figure: Figure, joint: number, out: Quaternion) => out.fromArray(figure, joint * JOINT_FLOATS + 4);
export const placeOf = (figure: Figure, joint: number, out: Vector3) => out.fromArray(figure, joint * JOINT_FLOATS);
/** Puts a joint where its parent carries it. The pelvis stays. */
export function hang(figure: Figure, joint: number) {
  const parent = PARENT[joint];
  if (parent < 0) return;
  // Written out: every joint of everybody comes through here.
  const a = rest(joint), b = rest(parent), o = joint * JOINT_FLOATS, f = parent * JOINT_FLOATS, x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2];
  const qx = figure[f + 4], qy = figure[f + 5], qz = figure[f + 6], qw = figure[f + 7], tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  figure[o] = figure[f] + x + qw * tx + qy * tz - qz * ty;
  figure[o + 1] = figure[f + 1] + y + qw * ty + qz * tx - qx * tz;
  figure[o + 2] = figure[f + 2] + z + qw * tz + qx * ty - qy * tx;
}
/** Hangs a joint on its parent and turns it by three angles (rad) about the parent's own axes, X first: forward, to the left, to the right side. */
export function turn(figure: Figure, name: Joint, x = 0, y = 0, z = 0) {
  const joint = INDEX[name], parent = PARENT[joint], o = joint * JOINT_FLOATS + 4;
  hang(figure, joint);
  const a = Math.cos(x / 2), b = Math.cos(y / 2), c = Math.cos(z / 2), d = Math.sin(x / 2), e = Math.sin(y / 2), f = Math.sin(z / 2);
  const qx = d * b * c - a * e * f, qy = a * e * c + d * b * f, qz = a * b * f - d * e * c, qw = a * b * c + d * e * f;
  if (parent < 0) { figure[o] = qx; figure[o + 1] = qy; figure[o + 2] = qz; figure[o + 3] = qw; return; }
  const g = parent * JOINT_FLOATS + 4, px = figure[g], py = figure[g + 1], pz = figure[g + 2], pw = figure[g + 3];
  const rx = pw * qx + px * qw + py * qz - pz * qy, ry = pw * qy - px * qz + py * qw + pz * qx, rz = pw * qz + px * qy - py * qx + pz * qw, rw = pw * qw - px * qx - py * qy - pz * qz, l = 1 / Math.sqrt(rx * rx + ry * ry + rz * rz + rw * rw);
  figure[o] = rx * l; figure[o + 1] = ry * l; figure[o + 2] = rz * l; figure[o + 3] = rw * l;
}
/** The turn that carries one pair of directions to another: along the bone, and the way it bends. */
export function aim(out: Quaternion, along: Vector3, bend: Vector3, restAlong: Vector3, restBend: Vector3) {
  m.makeBasis(along, bend, w.crossVectors(along, bend));
  n.makeBasis(restAlong, restBend, w.crossVectors(restAlong, restBend)).transpose();
  return out.setFromRotationMatrix(m.multiply(n)).normalize();
}
/** The three joints of each limb and the lengths between them (m). */
const LIMBS = Object.fromEntries((['armL', 'armR', 'legL', 'legR'] as const).map(limb => {
  const [first, second, last] = (limb.startsWith('arm') ? ['upperArm', 'foreArm', 'hand'] : ['thigh', 'shin', 'foot']).map(name => of(`${name}${limb[3]}` as Joint));
  const long = (i: number, k: number) => Math.hypot(rest(k)[0] - rest(i)[0], rest(k)[1] - rest(i)[1], rest(k)[2] - rest(i)[2]);
  return [limb, { first, second, last, a: long(first, second), b: long(second, last) }];
}));
/** Of each limb at rest: along it, against the way it bends, and across both. */
const RESTING = { armL: [Math.SQRT1_2, -Math.SQRT1_2, 0, 0, 0, 1], armR: [-Math.SQRT1_2, -Math.SQRT1_2, 0, 0, 0, 1], legL: [0, -1, 0, 0, 0, -1], legR: [0, -1, 0, 0, 0, -1] };
for (const b of Object.values(RESTING)) b.push(b[1] * b[5] - b[2] * b[4], b[2] * b[3] - b[0] * b[5], b[0] * b[4] - b[1] * b[3]);

/** Bends elbow or knee so that the wrist or the ankle comes to `target` (person's frame), or as near as the limb reaches. `pole`: which way the elbow or the knee points. */
export function reach(figure: Figure, limb: 'arm' | 'leg', s: 'L' | 'R', target: Vector3, pole: Vector3) {
  // Written out: four limbs of everybody come through here.
  const name = `${limb}${s}` as keyof typeof RESTING, { first, second, last, a, b } = LIMBS[name], r = RESTING[name];
  hang(figure, first);
  const o = first * JOINT_FLOATS, rx = figure[o], ry = figure[o + 1], rz = figure[o + 2];
  let wx = target.x - rx, wy = target.y - ry, wz = target.z - rz;
  const long = Math.sqrt(wx * wx + wy * wy + wz * wz), d = Math.min(a + b - 1e-4, Math.max(Math.abs(a - b) + .02, long));
  wx /= long || 1; wy /= long || 1; wz /= long || 1;
  const on = pole.x * wx + pole.y * wy + pole.z * wz;
  let sx = pole.x - on * wx, sy = pole.y - on * wy, sz = pole.z - on * wz, l = sx * sx + sy * sy + sz * sz;
  if (l < 1e-6) { sx = 0; sy = -wz; sz = wy || 1; l = sy * sy + sz * sz; }
  l = 1 / Math.sqrt(l); sx *= l; sy *= l; sz *= l;
  const x = (a * a - b * b + d * d) / (2 * d), y = Math.sqrt(Math.max(0, a * a - x * x)), mx = rx + wx * x + sx * y, my = ry + wy * x + sy * y, mz = rz + wz * x + sz * y;
  bone(figure, first, rx, ry, rz, mx, my, mz, sx, sy, sz, r);
  bone(figure, second, mx, my, mz, rx + wx * d, ry + wy * d, rz + wz * d, sx, sy, sz, r);
  hang(figure, last);
  const g = second * JOINT_FLOATS + 4, h = last * JOINT_FLOATS + 4;
  figure[h] = figure[g]; figure[h + 1] = figure[g + 1]; figure[h + 2] = figure[g + 2]; figure[h + 3] = figure[g + 3];
}
/** Lays a bone from one place to the next. Its joint bends away from `s`, the way to the pole. */
function bone(figure: Figure, joint: number, x: number, y: number, z: number, tx: number, ty: number, tz: number, sx: number, sy: number, sz: number, r: readonly number[]) {
  let ax = tx - x, ay = ty - y, az = tz - z, l = 1 / (Math.sqrt(ax * ax + ay * ay + az * az) || 1);
  ax *= l; ay *= l; az *= l;
  const on = sx * ax + sy * ay + sz * az;
  let bx = on * ax - sx, by = on * ay - sy, bz = on * az - sz;
  l = 1 / (Math.sqrt(bx * bx + by * by + bz * bz) || 1); bx *= l; by *= l; bz *= l;
  const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
  // The matrix that takes the three ways of the limb at rest to these, as a quaternion.
  const m11 = ax * r[0] + bx * r[3] + cx * r[6], m12 = ax * r[1] + bx * r[4] + cx * r[7], m13 = ax * r[2] + bx * r[5] + cx * r[8];
  const m21 = ay * r[0] + by * r[3] + cy * r[6], m22 = ay * r[1] + by * r[4] + cy * r[7], m23 = ay * r[2] + by * r[5] + cy * r[8];
  const m31 = az * r[0] + bz * r[3] + cz * r[6], m32 = az * r[1] + bz * r[4] + cz * r[7], m33 = az * r[2] + bz * r[5] + cz * r[8], trace = m11 + m22 + m33;
  let qx: number, qy: number, qz: number, qw: number;
  if (trace > 0) { const k = .5 / Math.sqrt(trace + 1); qw = .25 / k; qx = (m32 - m23) * k; qy = (m13 - m31) * k; qz = (m21 - m12) * k; }
  else if (m11 > m22 && m11 > m33) { const k = 2 * Math.sqrt(1 + m11 - m22 - m33); qw = (m32 - m23) / k; qx = .25 * k; qy = (m12 + m21) / k; qz = (m13 + m31) / k; }
  else if (m22 > m33) { const k = 2 * Math.sqrt(1 + m22 - m11 - m33); qw = (m13 - m31) / k; qx = (m12 + m21) / k; qy = .25 * k; qz = (m23 + m32) / k; }
  else { const k = 2 * Math.sqrt(1 + m33 - m11 - m22); qw = (m21 - m12) / k; qx = (m13 + m31) / k; qy = (m23 + m32) / k; qz = .25 * k; }
  l = 1 / Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
  const o = joint * JOINT_FLOATS;
  figure[o] = x; figure[o + 1] = y; figure[o + 2] = z; figure[o + 4] = qx * l; figure[o + 5] = qy * l; figure[o + 6] = qz * l; figure[o + 7] = qw * l;
}
/** Turns the foot by an angle about the vertical and lays it flat, or lifts its heel (rad). */
export function plant(figure: Figure, s: 'L' | 'R', yaw = 0, heel = 0) {
  const foot = of(`foot${s}`), toe = of(`toe${s}`);
  q.setFromAxisAngle(u.set(0, 1, 0), yaw).toArray(figure, toe * JOINT_FLOATS + 4);
  q.multiply(p.setFromAxisAngle(u.set(1, 0, 0), heel)).toArray(figure, foot * JOINT_FLOATS + 4);
  hang(figure, toe);
}
