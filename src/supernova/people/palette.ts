/** Turns a pose of 33 joints into the bones the body is bound to, each a unit dual quaternion: 8 floats, the turn and then the shift. */
import { BONES } from './bones';
import { JOINT_FLOATS, JOINTS, PARENT, type Figure, type Joint } from './skeleton';

export const BONE_FLOATS = 8;
export const PALETTE_FLOATS = BONES.length * BONE_FLOATS;
type Quat = [number, number, number, number];
const of = (name: Joint) => JOINTS.indexOf(name);

/** How much of a turn along a limb its first or last part takes: the shoulder and the hip keep most of it from the cloth above them, the forearm hands it to the wrist. */
const SHARE = { upperArm: .35, foreArm: .6, thigh: .3 };
/** Each last joint of a finger bends so much of the one before. */
const LAST = .6;

const a: Quat = [0, 0, 0, 1], b: Quat = [0, 0, 0, 1], c: Quat = [0, 0, 0, 1];
function times(out: Quat, p: Quat, q: Quat) {
  const [px, py, pz, pw] = p, [qx, qy, qz, qw] = q;
  out[0] = pw * qx + px * qw + py * qz - pz * qy; out[1] = pw * qy - px * qz + py * qw + pz * qx;
  out[2] = pw * qz + px * qy - py * qx + pz * qw; out[3] = pw * qw - px * qx - py * qy - pz * qz;
  return out;
}
const read = (out: Quat, figure: Figure, joint: number) => { const o = joint * JOINT_FLOATS + 4; for (let k = 0; k < 4; k++) out[k] = figure[o + k]; return out; };
/** The turn of a joint as seen from another one. */
function local(out: Quat, figure: Figure, from: number, joint: number) {
  read(out, figure, from); out[0] = -out[0]; out[1] = -out[1]; out[2] = -out[2];
  times(out, out, read(c, figure, joint));
  if (out[3] < 0) for (let k = 0; k < 4; k++) out[k] = -out[k];
  return out;
}
/** So much of a turn: for one that is less than half a circle. */
function part(q: Quat, share: number) {
  const s = Math.hypot(q[0], q[1], q[2]), angle = Math.atan2(s, q[3]) * share, k = s > 1e-7 ? Math.sin(angle) / s : 0;
  q[0] *= k; q[1] *= k; q[2] *= k; q[3] = Math.cos(angle);
  return q;
}
/** Splits `q` into a turn along `axis`, which goes to `twist`, and the rest. */
function untwist(q: Quat, twist: Quat, axis: readonly number[]) {
  const d = q[0] * axis[0] + q[1] * axis[1] + q[2] * axis[2], l = Math.hypot(d, q[3]) || 1;
  twist[0] = axis[0] * d / l; twist[1] = axis[1] * d / l; twist[2] = axis[2] * d / l; twist[3] = l === 1 && !q[3] && !d ? 1 : q[3] / l;
  return times(q, q, [-twist[0], -twist[1], -twist[2], twist[3]]);
}

function store(out: Float32Array, at: number, bone: number, q: Quat, x: number, y: number, z: number) {
  const [rx, ry, rz] = BONES[bone].at, [qx, qy, qz, qw] = q, o = at + bone * BONE_FLOATS;
  // where the origin of the rest pose goes
  const ux = qy * rz - qz * ry + qw * rx, uy = qz * rx - qx * rz + qw * ry, uz = qx * ry - qy * rx + qw * rz;
  const tx = x - rx - 2 * (qy * uz - qz * uy), ty = y - ry - 2 * (qz * ux - qx * uz), tz = z - rz - 2 * (qx * uy - qy * ux);
  out[o] = qx; out[o + 1] = qy; out[o + 2] = qz; out[o + 3] = qw;
  out[o + 4] = .5 * (tx * qw + ty * qz - tz * qy); out[o + 5] = .5 * (ty * qw + tz * qx - tx * qz);
  out[o + 6] = .5 * (tz * qw + tx * qy - ty * qx); out[o + 7] = -.5 * (tx * qx + ty * qy + tz * qz);
}

interface Side { s: 1 | -1; arm: number[]; first: number; clavicle: number; upper: number; fore: number; hand: number; thumb: number; thumbTip: number; index: number; indexTip: number; fingers: number; fingersTip: number; thigh: number }
const SIDES: Side[] = (['L', 'R'] as const).map((side, i) => ({ s: i ? -1 : 1, arm: [(i ? -1 : 1) * Math.SQRT1_2, -Math.SQRT1_2, 0], first: JOINTS.length + i * (BONES.length - JOINTS.length) / 2,
  clavicle: of(`clavicle${side}`), upper: of(`upperArm${side}`), fore: of(`foreArm${side}`), hand: of(`hand${side}`), thumb: of(`thumb${side}`), thumbTip: of(`thumbTip${side}`),
  index: of(`index${side}`), indexTip: of(`indexTip${side}`), fingers: of(`fingers${side}`), fingersTip: of(`fingersTip${side}`), thigh: of(`thigh${side}`) }));
const DOWN = [0, -1, 0];

/** Writes PALETTE_FLOATS numbers from `at` on. */
export function writePalette(figure: Figure, out: Float32Array, at = 0) {
  const place = (joint: number) => { const o = joint * JOINT_FLOATS; return [figure[o], figure[o + 1], figure[o + 2]] as const; };
  /** Where a bone lies that a joint carries. */
  const carried = (joint: number, bone: number) => {
    const [x, y, z] = place(joint), r = BONES[joint].at, t = BONES[bone].at, o = joint * JOINT_FLOATS + 4, qx = figure[o], qy = figure[o + 1], qz = figure[o + 2], qw = figure[o + 3];
    const vx = t[0] - r[0], vy = t[1] - r[1], vz = t[2] - r[2], ux = qy * vz - qz * vy + qw * vx, uy = qz * vx - qx * vz + qw * vy, uz = qx * vy - qy * vx + qw * vz;
    return [x + vx + 2 * (qy * uz - qz * uy), y + vy + 2 * (qz * ux - qx * uz), z + vz + 2 * (qx * uy - qy * ux)] as const;
  };
  for (let j = 0; j < JOINTS.length; j++) store(out, at, j, read(a, figure, j), ...place(j));
  for (const { arm, first, clavicle, upper, fore, hand, thumb, thumbTip, index, indexTip, fingers, fingersTip, thigh } of SIDES) {
    const swung = (parent: number, joint: number, axis: readonly number[], share: number, bone: number) => {
      untwist(local(a, figure, parent, joint), b, axis);
      store(out, at, bone, times(a, times(a, read(c, figure, parent), a), part(b, share)), ...place(joint));
    };
    swung(clavicle, upper, arm, SHARE.upperArm, first);
    untwist(local(a, figure, fore, hand), b, arm);
    store(out, at, first + 1, times(a, read(c, figure, fore), part(b, SHARE.foreArm)), ...place(fore));
    swung(PARENT[thigh], thigh, DOWN, SHARE.thigh, first + 2);
    part(local(b, figure, thumb, thumbTip), .5);
    store(out, at, first + 3, times(a, read(c, figure, thumb), b), ...carried(thumb, first + 3));
    // The last joint of each finger, carried by the one before.
    const finger = (knuckle: number, tip: number, bones: readonly [number, number, number] | number) => {
      const own = typeof bones !== 'number';
      if (own) store(out, at, bones[0], read(a, figure, knuckle), ...carried(hand, bones[0]));
      const carry = (from: number, q: Quat, start: readonly number[], bone: number) => {
        const r = BONES[from].at, t = BONES[bone].at, vx = t[0] - r[0], vy = t[1] - r[1], vz = t[2] - r[2], [qx, qy, qz, qw] = q;
        const ux = qy * vz - qz * vy + qw * vx, uy = qz * vx - qx * vz + qw * vy, uz = qx * vy - qy * vx + qw * vz;
        return [start[0] + vx + 2 * (qy * uz - qz * uy), start[1] + vy + 2 * (qz * ux - qx * uz), start[2] + vz + 2 * (qx * uy - qy * ux)] as const;
      };
      const middle = own ? carry(bones[0], read(a, figure, knuckle), carried(hand, bones[0]), bones[1]) : place(tip), joint = own ? bones[1] : tip;
      if (own) store(out, at, joint, read(a, figure, tip), ...middle);
      const end = own ? bones[2] : bones, last = carry(joint, read(a, figure, tip), middle, end);
      part(local(b, figure, knuckle, tip), LAST);
      store(out, at, end, times(a, read(c, figure, tip), b), ...last);
    };
    finger(index, indexTip, first + 4);
    for (let k = 0; k < 3; k++) finger(fingers, fingersTip, [first + 5 + 3 * k, first + 6 + 3 * k, first + 7 + 3 * k]);
  }
}
