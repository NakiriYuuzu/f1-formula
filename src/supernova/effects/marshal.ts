/** How a marshal stands and waves, as a pure function of time: the joints of render/track/pitCrewPose.ts and the pole in the hands. */
import { Matrix4, Vector3 } from 'three';
import { BONE, HIP_X, ANKLE_HEIGHT, SHOULDER, solveTwoBone, type V3 } from '../../render/track/pitCrewPose';
import type { SEGMENTS } from '../../render/track/pitCrewRig';

export type Task = 'rest' | 'wave' | 'show' | 'watch';
type Segment = typeof SEGMENTS[number];
export interface Figure {
  /** ten segments in the person's frame: feet on the ground, facing +Z, +X to the left */
  segments: [Segment, Matrix4][];
  /** the pole of the flag: +Y along it */
  pole?: Matrix4;
  /** the cloth on it: +X where it flies, +Y up the pole */
  cloth?: Matrix4;
  /** a board held up, its front to -Z */
  board?: Matrix4;
  /** how hard the flag is waved, 0..1 */
  vigour: number;
}
const POLE = 1.3, HOIST = .74;
const v = (a: V3) => new Vector3(...a);

/** A bone along +Y from `a` to `b`, its front as near to `front` as it can. */
function bone(a: V3, b: V3, front: V3 = [0, 0, 1]): Matrix4 {
  const y = v(b).sub(v(a)).normalize(), z = v(front);
  z.addScaledVector(y, -z.dot(y));
  if (z.lengthSq() < 1e-4) z.set(0, -1, 0).addScaledVector(y, y.y);
  z.normalize();
  return new Matrix4().makeBasis(new Vector3().crossVectors(y, z), y, z).setPosition(...a);
}

/** Where the pole points at a moment: a wide eight in front of the body. */
function swing(t: number, wide: number): Vector3 {
  const a = wide * Math.sin(t);
  return new Vector3(Math.sin(a) * 1.05, Math.cos(a) * .9 + .15, .42 + .22 * Math.sin(2 * t + .6)).normalize();
}

export function marshal(task: Task, time: number, seed: number): Figure {
  const segments: Figure['segments'] = [], calm = task === 'rest' || task === 'watch';
  const t = time * 5.2 + seed * 40, sway = Math.sin(time * .7 + seed * 9);
  const lean = task === 'wave' ? .06 + .03 * Math.sin(2 * t) : .03, turn = task === 'wave' ? .16 * Math.sin(t - .4) : .05 * sway;
  const pelvis: V3 = [.015 * sway, .925, 0];
  const torso = new Matrix4().makeRotationX(lean).multiply(new Matrix4().makeRotationY(-turn)).setPosition(...pelvis);
  const on = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(torso).toArray() as V3;
  segments.push(['torso', torso]);
  const look = calm ? .55 * Math.sin(time * .43 + seed * 17) : -.15;
  segments.push(['head', new Matrix4().makeRotationY(look).multiply(new Matrix4().makeRotationX(.05)).setPosition(...on(0, BONE.head + .01, .02))]);

  let hands: [V3, V3] = [[.25, .83, .06 + .02 * sway], [-.25, .83, .06 - .02 * sway]];
  const out: Figure = { segments, vigour: 0 };
  if (task === 'watch') hands = [[.07, 1.02, .22], [-.05, 1.05, .23]];
  if (task === 'wave') {
    const way = swing(t, 1.15), before = swing(t - .22, 1.15), base = new Vector3(.02 + .1 * way.x, 1.13 + .05 * way.y, .33);
    const upper = base.clone().addScaledVector(way, .27);
    hands = [upper.toArray() as V3, base.toArray() as V3];
    out.pole = bone(base.clone().addScaledVector(way, -.06).toArray() as V3, upper.toArray() as V3);
    // The cloth trails behind the pole, hangs where that stops, and gives way to the wind.
    const fly = before.sub(way).multiplyScalar(3.4).add(new Vector3(.12, -.32, -.2));
    fly.addScaledVector(way, -fly.dot(way)).normalize();
    const foot = base.clone().addScaledVector(way, POLE - .07 - HOIST);
    out.cloth = new Matrix4().makeBasis(fly, way, new Vector3().crossVectors(fly, way)).setPosition(foot);
    out.vigour = Math.min(1, .35 + .65 * Math.abs(Math.cos(t)));
  }
  if (task === 'show') {
    const y = 1.62 + .02 * sway;
    hands = [[.4, y - .2, .38], [-.4, y - .2, .38]];
    // Its front is to -Z of the board, to +Z of the person.
    out.board = new Matrix4().makeRotationY(Math.PI).setPosition(0, y, .44);
  }
  for (const side of [0, 1]) {
    const sign = side ? -1 : 1, shoulder = on(sign * SHOULDER[0], SHOULDER[1], 0), elbow: V3 = [0, 0, 0], wrist: V3 = [0, 0, 0];
    solveTwoBone(shoulder, hands[side], BONE.upperArm, BONE.foreArm, [sign * .5, -1, -.35], elbow, wrist);
    segments.push(['upperArm', bone(shoulder, elbow)], ['foreArm', bone(elbow, wrist)]);
    const hip = on(sign * HIP_X, 0, 0), knee: V3 = [0, 0, 0], ankle: V3 = [0, 0, 0];
    solveTwoBone(hip, [sign * .13, ANKLE_HEIGHT, sign * .05], BONE.thigh, BONE.shin, [sign * .1, 0, 1], knee, ankle);
    segments.push(['thigh', bone(hip, knee)], ['shin', bone(knee, ankle)]);
  }
  return out;
}
