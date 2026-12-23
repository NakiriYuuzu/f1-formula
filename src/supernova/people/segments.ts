/** From the ten rigid segments of render/track/pitCrewRig.ts to the shared skeleton: marshals (effects/marshal.ts) are still posed that way. */
import { Matrix4, Quaternion, Vector3 } from 'three';
import { BONE } from '../../render/track/pitCrewPose';
import { hang, plant, reach } from './rig';
import { JOINT_FLOATS, JOINTS, type Figure, type Joint } from './skeleton';

type Pair = readonly [Matrix4, Matrix4];
/** In the person's frame; bones start at their upper joint and run along +Y. Left first. */
export interface Segments { torso: Matrix4; head: Matrix4; upperArm: Pair; foreArm: Pair; thigh: Pair; shin: Pair }
const of = (name: Joint) => JOINTS.indexOf(name);
const torso = new Quaternion(), pelvis = new Quaternion(), head = new Quaternion(), q = new Quaternion(), start = new Vector3(), end = new Vector3(), pole = new Vector3(), at = new Vector3();
/** Its hand joint ends in a ball that touches; ours is the wrist, so much before the middle of the palm (m). */
const PALM = .06;

export function fromSegments(figure: Figure, { torso: trunk, head: skull, upperArm, foreArm, thigh, shin }: Segments): Figure {
  const put = (name: Joint, turn: Quaternion) => { hang(figure, of(name)); turn.toArray(figure, of(name) * JOINT_FLOATS + 4); };
  const joint = (m: Matrix4, long: number, out: Vector3) => out.set(0, long, 0).applyMatrix4(m);
  torso.setFromRotationMatrix(trunk);
  head.setFromRotationMatrix(skull);
  // The back bends: the pelvis takes less of the lean than the chest.
  pelvis.identity().slerp(torso, .62);
  at.setFromMatrixPosition(trunk);
  at.y += .025;
  at.toArray(figure, 0);
  pelvis.toArray(figure, 4);
  put('spine', q.copy(pelvis).slerp(torso, .6)); put('chest', q.copy(torso)); put('neck', q.copy(torso).slerp(head, .5)); put('head', head);
  (['L', 'R'] as const).forEach((s, i) => {
    joint(upperArm[i], 0, start); joint(foreArm[i], BONE.foreArm, end);
    // A shoulder follows an arm that is lifted or stretched forward.
    const raised = Math.max(0, Math.min(1, (end.y - start.y + .25) / .8)), side = i ? -1 : 1;
    put(`clavicle${s}`, q.setFromAxisAngle(pole.set(0, 0, 1), side * .3 * raised).premultiply(torso));
    joint(upperArm[i], BONE.upperArm, pole).sub(start.lerp(end, .5));
    joint(foreArm[i], 0, at).sub(end).normalize();
    reach(figure, 'arm', s, end.addScaledVector(at, PALM), pole);
    joint(shin[i], BONE.shin, end); joint(thigh[i], BONE.thigh, pole); joint(thigh[i], 0, start);
    end.y -= .01;
    // Down on this knee: the shin lies, the heel is up.
    const lying = pole.y < .25;
    pole.sub(start.lerp(end, .5));
    reach(figure, 'leg', s, end, pole);
    plant(figure, s, side * .12, lying ? 1.25 : Math.max(0, Math.min(1, (end.y - .085) * 6)));
  });
  return figure;
}
