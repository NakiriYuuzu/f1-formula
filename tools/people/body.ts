/** The naked body in the rest pose of src/supernova/people/skeleton.ts, and what each vertex of it follows. */
import { REST, JOINTS, type Joint } from '../../src/supernova/people/skeleton';
import { applyTarget, jointsOf, readObj, readWeights, type Shape, type V3 } from './makehuman';
import { BONES, FINGERS, type Bone } from '../../src/supernova/people/bones';

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: V3, b: V3, k = 1): V3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: V3) => Math.hypot(...a);
export const unit = (a: V3): V3 => mul(a, 1 / (len(a) || 1));
const mix = (a: V3, b: V3, k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
export const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** x -> at + M (x - from) */
interface Affine { m: [V3, V3, V3]; from: V3; to: V3 }
const apply = ({ m, from, to }: Affine, p: V3): V3 => { const d = sub(p, from); return [to[0] + dot(m[0], d), to[1] + dot(m[1], d), to[2] + dot(m[2], d)]; };
type M3 = [V3, V3, V3];
const times = (a: M3, b: M3): M3 => a.map(r => [0, 1, 2].map(j => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]) as V3) as M3;
const flip = (a: M3): M3 => [0, 1, 2].map(i => [a[0][i], a[1][i], a[2][i]] as V3) as M3;
/** The smallest turn that takes direction a to b. */
function turnTo(a: V3, b: V3): M3 {
  const u = unit(a), v = unit(b), c = dot(u, v), w = cross(u, v), k = 1 / (1 + c);
  return [[c + k * w[0] * w[0], k * w[0] * w[1] - w[2], k * w[0] * w[2] + w[1]], [k * w[0] * w[1] + w[2], c + k * w[1] * w[1], k * w[1] * w[2] - w[0]], [k * w[0] * w[2] - w[1], k * w[1] * w[2] + w[0], c + k * w[2] * w[2]]];
}
/** Scales by `along` in the direction d and by `across` at right angles to it. */
const stretch = (d: V3, along: number, across: number): M3 => [0, 1, 2].map(i => [0, 1, 2].map(j => (i === j ? across : 0) + (along - across) * d[i] * d[j]) as V3) as M3;
/** A turn that takes the frame (a, b) to (c, d): first axes exactly, second ones as near as they get. */
function frameTo(a: V3, b: V3, c: V3, d: V3): M3 {
  const frame = (x: V3, y: V3): M3 => { const u = unit(x), w = unit(cross(u, y)); return [u, cross(w, u), w]; };
  return times(flip(frame(c, d)), frame(a, b));
}

/** Weights of one vertex: bones with their shares, largest first. */
export type Weights = Map<number, number>;
const boneIndex = new Map(BONES.map(({ name }, i) => [name, i]));
export const bone = (name: Bone) => boneIndex.get(name)!;

/** Which of our bones a bone of MakeHuman's default rig is. */
function ours(name: string): [Bone, number][] {
  const m = /^(.*)\.([LR])$/.exec(name), stem = m?.[1] ?? name, s = (m?.[2] ?? 'L') as 'L' | 'R';
  const finger = /^finger(\d)-(\d)$/.exec(stem);
  if (finger) {
    const [, f, k] = finger.map(Number);
    if (f === 1) return [[k === 1 ? `thumb${s}` : k === 2 ? `thumbMid${s}` : `thumbTip${s}`, 1]];
    const row = { 2: [`index${s}`, `indexTip${s}`, `indexEnd${s}`], 3: [`middle${s}`, `middleTip${s}`, `middleEnd${s}`],
      4: [`ring${s}`, `ringTip${s}`, `ringEnd${s}`], 5: [`little${s}`, `littleTip${s}`, `littleEnd${s}`] }[f] as Bone[];
    return [[row[k - 1], 1]];
  }
  if (stem.startsWith('metacarpal') || stem === 'wrist') return [[`hand${s}`, 1]];
  if (stem.startsWith('toe')) return [[`toe${s}`, 1]];
  if (stem === 'foot') return [[`foot${s}`, 1]];
  if (stem.startsWith('lowerleg')) return [[`shin${s}`, 1]];
  if (stem === 'upperleg02') return [[`thigh${s}`, 1]];
  if (stem === 'upperleg01') return [[`thighRoot${s}`, 1]];
  if (stem === 'lowerarm02') return [[`foreArmEnd${s}`, 1]];
  if (stem === 'lowerarm01') return [[`foreArm${s}`, 1]];
  if (stem === 'upperarm02') return [[`upperArm${s}`, 1]];
  if (stem === 'upperarm01') return [[`upperArmRoot${s}`, 1]];
  if (stem === 'shoulder01') return [[`upperArmRoot${s}`, .45], [`clavicle${s}`, .55]];
  if (stem === 'clavicle') return [[`clavicle${s}`, 1]];
  if (/^(root|pelvis|spine|breast|neck)/.test(stem)) return [['pelvis', 1]]; // shared out by height below
  return [['head', 1]];
}
const TORSO = ['pelvis', 'spine', 'chest', 'neck', 'head'].map(name => bone(name as Bone));

export function buildBody(root: string, targets: [string, number][], { stature = 1.78 } = {}) {
  const base = readObj(`${root}/base.obj`), raw = base.p;
  for (const [name, share] of targets) applyTarget(raw, `${root}/targets/${name}.target`, share);
  const body = new Set<number>();
  const bodyGroup = base.groups.indexOf('body');
  base.group.forEach((g, i) => { if (g === bodyGroup) for (let k = 0; k < 3; k++) body.add(base.tri.v[3 * i + k]); });
  let low = Infinity, high = -Infinity;
  for (const v of body) { low = Math.min(low, raw[3 * v + 1]); high = Math.max(high, raw[3 * v + 1]); }
  const size = stature / (high - low);
  for (let i = 0; i < raw.length; i += 3) { raw[i] *= size; raw[i + 1] = (raw[i + 1] - low) * size; raw[i + 2] *= size; }

  // What MakeHuman's own weights say, in our bones. Helpers (clothes, eyes, joints) take those of the nearest body vertex when somebody asks.
  const count = raw.length / 3, weights: Weights[] = Array.from({ length: count }, () => new Map());
  for (const [name, list] of Object.entries(readWeights(`${root}/default_weights.mhw`))) {
    const mine = ours(name);
    for (const [v, w] of list) for (const [b, share] of mine) weights[v].set(bone(b), (weights[v].get(bone(b)) ?? 0) + w * share);
  }
  const J = jointsOf(base), joint = (name: string) => J.get(name)!;
  return { base, raw, weights, body, joint, size };
}
export type Body = ReturnType<typeof buildBody>;

const at = (name: Joint): V3 => [...REST[JOINTS.indexOf(name)]] as V3;
/** Where the bones of MakeHuman's body go so that its joints lie on ours. Thickness stays, length gives. */
export function poser({ joint }: Body) {
  const moves = new Map<number, Affine>();
  const put = (name: Bone, a: Affine) => moves.set(bone(name), a);
  const along = (from: V3, to: V3, a: V3, b: V3, across = 1): Affine => {
    const d = sub(to, from), e = sub(b, a);
    return { m: times(turnTo(d, e), stretch(unit(d), len(e) / len(d), across)), from, to: a };
  };
  const straight = (from: V3, to: V3): Affine => ({ m: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], from, to });
  // The torso keeps its shape and is stretched between hips, shoulders and neck by height.
  const hip = mul(add(joint('l-upper-leg'), joint('r-upper-leg')), .5), shoulder = mul(add(joint('l-shoulder'), joint('r-shoulder')), .5), neck = joint('neck');
  const report: Record<string, unknown> = {};
  const torso: Affine = { m: [[1, 0, 0], [0, (at('upperArmL')[1] - at('thighL')[1]) / (shoulder[1] - hip[1]), 0], [0, 0, 1]], from: hip, to: [0, at('thighL')[1], at('pelvis')[2]] };
  put('pelvis', torso);
  // The head stands on the neck: rigid.
  const skull = apply(torso, neck);
  put('head', straight(neck, [0, skull[1], at('neck')[2] + .004]));
  for (const s of ['L', 'R'] as const) {
    const l = s === 'L' ? 'l' : 'r', sign = s === 'L' ? 1 : -1;
    const S = joint(`${l}-shoulder`), E = joint(`${l}-elbow`), H = joint(`${l}-hand`);
    // the shoulder joint moves, the shoulder with it
    put(`clavicle${s}`, torso);
    put(`clavicle${s}`, { ...torso, from: S, to: at(`upperArm${s}`) });
    const upper = along(S, E, at(`upperArm${s}`), at(`foreArm${s}`)), fore = along(E, H, at(`foreArm${s}`), at(`hand${s}`));
    put(`upperArmRoot${s}`, upper); put(`upperArm${s}`, upper); put(`foreArm${s}`, fore); put(`foreArmEnd${s}`, fore);
    // the hand as a whole: fingers down the arm, thumb forward
    const d: V3 = unit([sign, -1, 0]), k = (f: number, n: number) => joint(`${l}-finger-${f}-${n}`);
    const across = sub(k(2, 1), k(5, 1)), turn = frameTo(sub(k(3, 1), H), across, d, [0, 0, 1]);
    // A hand of 185 mm (ANSUR II, men: 193). The wrist of the mesh lies a little above the joint, so that the knuckles meet theirs.
    const big = .88, wrist = add(at(`hand${s}`), d, -.006);
    const hand: Affine = { m: times(turn, stretch([1, 0, 0], big, big)), from: H, to: wrist };
    put(`hand${s}`, hand);
    // Each part of a finger is laid straight, from joint to joint, at its own thickness.
    const lay = (f: number, n: number, name: Bone, from: V3, to: V3) => {
      const a = k(f, n), b = k(f, n + 1), was = sub(apply(hand, b), apply(hand, a)), dir = unit(sub(to, from)), long = len(sub(to, from)) / len(was);
      put(name, { m: times(stretch(dir, long, 1), times(times(turnTo(was, dir), turn), stretch([1, 0, 0], big, big))), from: a, to: from });
    };
    const spot = (d: number, z: number): V3 => [sign * (.185 + d * Math.SQRT1_2), 1.425 - d * Math.SQRT1_2, z];
    ([['index', 2], ['middle', 3], ['ring', 4], ['little', 5]] as const).forEach(([name, f]) => {
      const { z, at: [, tip, end] } = FINGERS[name], web = dot(sub(apply(hand, k(f, 1)), at(`upperArm${s}`)), d);
      const last = len(sub(k(f, 4), k(f, 3))) * big;
      lay(f, 1, `${name}${s}`, spot(web, z), spot(tip, z)); lay(f, 2, `${name}Tip${s}`, spot(tip, z), spot(end, z)); lay(f, 3, `${name}End${s}`, spot(end, z), spot(end + last, z));
      report[`${name}${s}`] = [web, end + last].map(v => +v.toFixed(4));
    });
    const root = apply(hand, k(1, 1)), tip = at(`thumbTip${s}`), mid: V3 = [...BONES[bone(`thumbMid${s}`)].at] as V3, out = unit(sub(tip, mid));
    lay(1, 1, `thumb${s}`, root, mid); lay(1, 2, `thumbMid${s}`, mid, tip); lay(1, 3, `thumbTip${s}`, tip, add(tip, out, len(sub(k(1, 4), k(1, 3))) * big));
    // legs
    const U = joint(`${l}-upper-leg`), K = joint(`${l}-knee`), A = joint(`${l}-ankle`);
    const thigh = along(U, K, at(`thigh${s}`), at(`shin${s}`));
    put(`thighRoot${s}`, thigh); put(`thigh${s}`, thigh); put(`shin${s}`, along(K, A, at(`shin${s}`), at(`foot${s}`)));
    // the foot points straight ahead, its sole on the ground
    const toes = joint(`${l}-foot-2`), ahead: V3 = unit([toes[0] - A[0], 0, toes[2] - A[2]]);
    const flat = frameTo(ahead, [0, 1, 0], [sign * .04, 0, 1], [0, 1, 0]);
    put(`foot${s}`, { m: flat, from: A, to: at(`foot${s}`) }); put(`toe${s}`, { m: flat, from: A, to: at(`foot${s}`) });
  }
  report.joints = Object.fromEntries(['pelvis', 'spine-1', 'spine-2', 'spine-3', 'spine-4', 'neck', 'head', 'head-2', 'l-clavicle', 'l-shoulder', 'l-elbow', 'l-hand', 'l-upper-leg', 'l-knee', 'l-ankle', 'l-foot-1', 'l-foot-2'].map(n => [n, joint(n)?.map(v => +v.toFixed(3))]));
  const pose = (p: V3, w: Weights): V3 => {
    const out: V3 = [0, 0, 0];
    let total = 0;
    for (const [b, share] of w) { const move = moves.get(b); if (!move) continue; const q = apply(move, p); for (let i = 0; i < 3; i++) out[i] += share * q[i]; total += share; }
    return total ? mul(out, 1 / total) : p;
  };
  return { pose, report };
}

/** Shares the torso out by height around our own joints, and drops what is less than a hundredth. Four bones at most, sum 1. */
export function settle(w: Weights, p: V3): [number, number][] {
  let torso = 0;
  const rest = new Map<number, number>();
  for (const [b, share] of w) if (b === TORSO[0]) torso += share; else rest.set(b, (rest.get(b) ?? 0) + share);
  if (torso > 0) {
    const y = p[1], spine = smooth(1.0, 1.13, y), chest = smooth(1.14, 1.31, y), neck = smooth(1.462, 1.532, y), head = smooth(1.555, 1.615, y);
    const parts = [1 - spine, spine * (1 - chest), chest * (1 - neck), neck * (1 - head), head];
    parts.forEach((share, i) => { if (share > 0) rest.set(TORSO[i], (rest.get(TORSO[i]) ?? 0) + torso * share); });
  }
  const list = [...rest].filter(([, share]) => share > .01).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = list.reduce((s, [, share]) => s + share, 0);
  if (!sum) throw Error(`A vertex at ${p} follows nothing`);
  return list.map(([b, share]) => [b, share / sum]);
}
export { mix };
