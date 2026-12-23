/** Turns a pose of 33 joints into the bones the body is bound to, each a unit dual quaternion: 8 floats, the turn and then the shift. After them, how far the joints are bent. */
import { BONES } from './bones';
import { JOINT_FLOATS, JOINTS, PARENT, type Figure, type Joint } from './skeleton';

export const BONE_FLOATS = 8;
/** Angles (rad) for the folds of the overalls: chest to pelvis and three free places, then for the left and for the right side how far the arm is raised, elbow, hip and knee. */
const BENDS = BONES.length * BONE_FLOATS;
export const PALETTE_FLOATS = BENDS + 12;
type Quat = [number, number, number, number];
type Triple = [number, number, number];
const of = (name: Joint) => JOINTS.indexOf(name);

/** How much of a turn along a limb its first or last part takes: the shoulder and the hip keep most of it from the cloth above them, the forearm hands it to the wrist. */
const SHARE = { upperArm: .35, foreArm: .6, thigh: .3 };
/** Each last joint of a finger bends so much of the one before. */
const LAST = .6;

// Nothing here makes an array: it runs for everybody in every frame.
const a: Quat = [0, 0, 0, 1], b: Quat = [0, 0, 0, 1], c: Quat = [0, 0, 0, 1], start: Triple = [0, 0, 0], middle: Triple = [0, 0, 0], end: Triple = [0, 0, 0];
function times(out: Quat, p: Quat, q: Quat) {
  const px = p[0], py = p[1], pz = p[2], pw = p[3], qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  out[0] = pw * qx + px * qw + py * qz - pz * qy; out[1] = pw * qy - px * qz + py * qw + pz * qx;
  out[2] = pw * qz + px * qy - py * qx + pz * qw; out[3] = pw * qw - px * qx - py * qy - pz * qz;
  return out;
}
const read = (out: Quat, figure: Figure, joint: number) => { const o = joint * JOINT_FLOATS + 4; out[0] = figure[o]; out[1] = figure[o + 1]; out[2] = figure[o + 2]; out[3] = figure[o + 3]; return out; };
const place = (out: Triple, figure: Figure, joint: number) => { const o = joint * JOINT_FLOATS; out[0] = figure[o]; out[1] = figure[o + 1]; out[2] = figure[o + 2]; return out; };
/** The turn of a joint as seen from another one. */
function local(out: Quat, figure: Figure, from: number, joint: number) {
  read(out, figure, from); out[0] = -out[0]; out[1] = -out[1]; out[2] = -out[2];
  times(out, out, read(c, figure, joint));
  if (out[3] < 0) { out[0] = -out[0]; out[1] = -out[1]; out[2] = -out[2]; out[3] = -out[3]; }
  return out;
}
/** So much of a turn: for one that is less than half a circle. */
function part(q: Quat, share: number) {
  const s = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]), angle = Math.atan2(s, q[3]) * share, k = s > 1e-7 ? Math.sin(angle) / s : 0;
  q[0] *= k; q[1] *= k; q[2] *= k; q[3] = Math.cos(angle);
  return q;
}
/** The share of `q` that turns along `axis`, a unit vector. */
function twist(q: Quat, axis: readonly number[]) {
  const d = q[0] * axis[0] + q[1] * axis[1] + q[2] * axis[2], l = Math.sqrt(d * d + q[3] * q[3]);
  if (l) { q[0] = axis[0] * d / l; q[1] = axis[1] * d / l; q[2] = axis[2] * d / l; q[3] /= l; } else { q[0] = q[1] = q[2] = 0; q[3] = 1; }
  return q;
}

function store(out: Float32Array, at: number, bone: number, q: Quat, to: Triple) {
  const r = BONES[bone].at, rx = r[0], ry = r[1], rz = r[2], qx = q[0], qy = q[1], qz = q[2], qw = q[3], o = at + bone * BONE_FLOATS;
  // where the origin of the rest pose goes
  const ux = qy * rz - qz * ry + qw * rx, uy = qz * rx - qx * rz + qw * ry, uz = qx * ry - qy * rx + qw * rz;
  const tx = to[0] - rx - 2 * (qy * uz - qz * uy), ty = to[1] - ry - 2 * (qz * ux - qx * uz), tz = to[2] - rz - 2 * (qx * uy - qy * ux);
  out[o] = qx; out[o + 1] = qy; out[o + 2] = qz; out[o + 3] = qw;
  out[o + 4] = .5 * (tx * qw + ty * qz - tz * qy); out[o + 5] = .5 * (ty * qw + tz * qx - tx * qz);
  out[o + 6] = .5 * (tz * qw + tx * qy - ty * qx); out[o + 7] = -.5 * (tx * qx + ty * qy + tz * qz);
}
/** Where `bone` lies when it is carried by bone `by`, which lies at `at` and is turned by `q`. */
function carry(out: Triple, by: number, q: Quat, at: Triple, bone: number) {
  const r = BONES[by].at, t = BONES[bone].at, vx = t[0] - r[0], vy = t[1] - r[1], vz = t[2] - r[2], qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const ux = qy * vz - qz * vy + qw * vx, uy = qz * vx - qx * vz + qw * vy, uz = qx * vy - qy * vx + qw * vz, x = at[0], y = at[1], z = at[2];
  out[0] = x + vx + 2 * (qy * uz - qz * uy); out[1] = y + vy + 2 * (qz * ux - qx * uz); out[2] = z + vz + 2 * (qx * uy - qy * ux);
  return out;
}

const SIDES = (['L', 'R'] as const).map((side, i) => ({ arm: [(i ? -1 : 1) * Math.SQRT1_2, -Math.SQRT1_2, 0], first: JOINTS.length + i * (BONES.length - JOINTS.length) / 2,
  clavicle: of(`clavicle${side}`), upper: of(`upperArm${side}`), fore: of(`foreArm${side}`), hand: of(`hand${side}`), thumb: of(`thumb${side}`), thumbTip: of(`thumbTip${side}`),
  index: of(`index${side}`), indexTip: of(`indexTip${side}`), fingers: of(`fingers${side}`), fingersTip: of(`fingersTip${side}`), thigh: of(`thigh${side}`), shin: of(`shin${side}`) })), PELVIS = of('pelvis'), CHEST = of('chest');
const DOWN = [0, -1, 0];
/** Which way a joint now points that pointed along `axis` at rest. */
function way(out: Triple, figure: Figure, joint: number, axis: readonly number[]) {
  read(a, figure, joint);
  const x = axis[0], y = axis[1], z = axis[2], ux = a[1] * z - a[2] * y + a[3] * x, uy = a[2] * x - a[0] * z + a[3] * y, uz = a[0] * y - a[1] * x + a[3] * z;
  out[0] = x + 2 * (a[1] * uz - a[2] * uy); out[1] = y + 2 * (a[2] * ux - a[0] * uz); out[2] = z + 2 * (a[0] * uy - a[1] * ux);
  return out;
}
const between = (p: Triple, q: Triple) => Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])));
const pelvis: Triple = [0, 0, 0], chest: Triple = [0, 0, 0];

/** The first half of an upper arm or a thigh: turned with it, but less about its own length. */
function swung(figure: Figure, out: Float32Array, at: number, parent: number, joint: number, axis: readonly number[], share: number, bone: number) {
  // the whole turn, back by its twist, and on by a share of that
  twist(local(a, figure, parent, joint), axis);
  part(a, share - 1);
  store(out, at, bone, times(a, read(c, figure, joint), a), place(start, figure, joint));
}
/** The last joint of a finger bends with the one before, whose place is `from`. */
function fingertip(figure: Figure, out: Float32Array, at: number, knuckle: number, tip: number, from: Triple, joint: number, bone: number) {
  carry(end, joint, read(a, figure, tip), from, bone);
  part(local(b, figure, knuckle, tip), LAST);
  store(out, at, bone, times(a, read(c, figure, tip), b), end);
}

/** Writes PALETTE_FLOATS numbers from `at` on. Without `fingers` those stay as they are in the hand: for somebody so far away that the hand is a few pixels. */
export function writePalette(figure: Figure, out: Float32Array, at = 0, fingers = true) {
  for (let j = 0; j < JOINTS.length; j++) store(out, at, j, read(a, figure, j), place(start, figure, j));
  out[at + BENDS] = between(way(pelvis, figure, PELVIS, DOWN), way(chest, figure, CHEST, DOWN));
  for (let i = 0; i < 2; i++) {
    const { arm, upper, fore, thigh, shin } = SIDES[i], o = at + BENDS + 4 + 4 * i;
    out[o] = between(chest, way(start, figure, upper, arm)); out[o + 1] = between(start, way(middle, figure, fore, arm));
    out[o + 2] = between(pelvis, way(start, figure, thigh, DOWN)); out[o + 3] = between(start, way(middle, figure, shin, DOWN));
  }
  for (const { arm, first, clavicle, upper, fore, hand, thumb, thumbTip, index, indexTip, fingers: others, fingersTip, thigh } of SIDES) {
    swung(figure, out, at, clavicle, upper, arm, SHARE.upperArm, first);
    part(twist(local(b, figure, fore, hand), arm), SHARE.foreArm);
    store(out, at, first + 1, times(a, read(c, figure, fore), b), place(start, figure, fore));
    swung(figure, out, at, PARENT[thigh], thigh, DOWN, SHARE.thigh, first + 2);
    if (!fingers) {
      const o = at + hand * BONE_FLOATS;
      for (let bone = thumb; bone <= fingersTip; bone++) out.copyWithin(at + bone * BONE_FLOATS, o, o + BONE_FLOATS);
      for (let bone = first + 3; bone < first + 14; bone++) out.copyWithin(at + bone * BONE_FLOATS, o, o + BONE_FLOATS);
      continue;
    }
    carry(start, thumb, read(a, figure, thumb), place(start, figure, thumb), first + 3);
    store(out, at, first + 3, times(a, a, part(local(b, figure, thumb, thumbTip), .5)), start);
    fingertip(figure, out, at, index, indexTip, place(start, figure, indexTip), indexTip, first + 4);
    // The other three move as one, each from its own knuckle.
    for (let bone = first + 5; bone < first + 14; bone += 3) {
      carry(start, hand, read(a, figure, hand), place(start, figure, hand), bone);
      store(out, at, bone, read(a, figure, others), start);
      carry(middle, bone, a, start, bone + 1);
      store(out, at, bone + 1, read(a, figure, fingersTip), middle);
      fingertip(figure, out, at, others, fingersTip, middle, bone + 1, bone + 2);
    }
  }
}
