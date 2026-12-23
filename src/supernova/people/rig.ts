/** Small tools to put a figure into a pose: turns from the parent, limbs that reach a place, feet flat on the ground. */
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { JOINT_FLOATS, JOINTS, PARENT, REST, type Figure, type Joint } from './skeleton';

const of = (name: Joint) => JOINTS.indexOf(name), rest = (joint: number) => REST[joint];
const q = new Quaternion(), p = new Quaternion(), u = new Vector3(), w = new Vector3(), m = new Matrix4(), n = new Matrix4(), angles = new Euler();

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
  const joint = of(name), parent = PARENT[joint];
  hang(figure, joint);
  p.setFromEuler(angles.set(x, y, z, 'ZYX'));
  if (parent >= 0) p.premultiply(turnOf(figure, parent, q));
  p.normalize().toArray(figure, joint * JOINT_FLOATS + 4);
}
/** The turn that carries one pair of directions to another: along the bone, and the way it bends. */
export function aim(out: Quaternion, along: Vector3, bend: Vector3, restAlong: Vector3, restBend: Vector3) {
  m.makeBasis(along, bend, w.crossVectors(along, bend));
  n.makeBasis(restAlong, restBend, w.crossVectors(restAlong, restBend)).transpose();
  return out.setFromRotationMatrix(m.multiply(n)).normalize();
}
const root = new Vector3(), middle = new Vector3(), end = new Vector3(), way = new Vector3(), side = new Vector3(), along = new Vector3(), bend = new Vector3(), turned = new Quaternion();
/** The three joints of each limb and the lengths between them (m). */
const LIMBS = Object.fromEntries((['armL', 'armR', 'legL', 'legR'] as const).map(limb => {
  const [first, second, last] = (limb.startsWith('arm') ? ['upperArm', 'foreArm', 'hand'] : ['thigh', 'shin', 'foot']).map(name => of(`${name}${limb[3]}` as Joint));
  const long = (i: number, k: number) => Math.hypot(rest(k)[0] - rest(i)[0], rest(k)[1] - rest(i)[1], rest(k)[2] - rest(i)[2]);
  return [limb, { first, second, last, a: long(first, second), b: long(second, last) }];
}));
const REST_ARM = { L: new Vector3(Math.SQRT1_2, -Math.SQRT1_2, 0), R: new Vector3(-Math.SQRT1_2, -Math.SQRT1_2, 0) }, REST_LEG = new Vector3(0, -1, 0), AHEAD = new Vector3(0, 0, 1), BACK = new Vector3(0, 0, -1);

/** Bends elbow or knee so that the wrist or the ankle comes to `target` (person's frame), or as near as the limb reaches. `pole`: which way the elbow or the knee points. */
export function reach(figure: Figure, limb: 'arm' | 'leg', s: 'L' | 'R', target: Vector3, pole: Vector3) {
  const { first, second, last, a, b } = LIMBS[`${limb}${s}`];
  hang(figure, first);
  placeOf(figure, first, root);
  way.subVectors(target, root);
  const d = Math.min(a + b - 1e-4, Math.max(Math.abs(a - b) + .02, way.length()));
  way.normalize();
  side.copy(pole).addScaledVector(way, -pole.dot(way));
  if (side.lengthSq() < 1e-6) side.set(0, -way.z, way.y || 1);
  side.normalize();
  const x = (a * a - b * b + d * d) / (2 * d), y = Math.sqrt(Math.max(0, a * a - x * x));
  middle.copy(root).addScaledVector(way, x).addScaledVector(side, y);
  end.copy(root).addScaledVector(way, d);
  const from = limb === 'arm' ? REST_ARM[s] : REST_LEG, over = limb === 'arm' ? AHEAD : BACK;
  // a joint bends away from its pole
  for (const [joint, to, start] of [[first, middle, root], [second, end, middle]] as const) {
    along.subVectors(to, start).normalize();
    bend.copy(side).multiplyScalar(-1).addScaledVector(along, side.dot(along)).normalize();
    aim(turned, along, bend, from, over).toArray(figure, joint * JOINT_FLOATS + 4);
    start.toArray(figure, joint * JOINT_FLOATS);
  }
  hang(figure, last);
  turnOf(figure, second, turned).toArray(figure, last * JOINT_FLOATS + 4);
}
/** Turns the foot by an angle about the vertical and lays it flat, or lifts its heel (rad). */
export function plant(figure: Figure, s: 'L' | 'R', yaw = 0, heel = 0) {
  const foot = of(`foot${s}`), toe = of(`toe${s}`);
  q.setFromAxisAngle(u.set(0, 1, 0), yaw).toArray(figure, toe * JOINT_FLOATS + 4);
  q.multiply(p.setFromAxisAngle(u.set(1, 0, 0), heel)).toArray(figure, foot * JOINT_FLOATS + 4);
  hang(figure, toe);
}
