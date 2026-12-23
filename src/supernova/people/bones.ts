/**
 * What the mesh is bound to: the joints of skeleton.ts, and bones that the body makes from them, so that a limb twists along its length, every
 * finger bends at three joints of its own and nothing collapses.
 */
import { JOINTS, REST, type Joint } from './skeleton';

type Side = 'L' | 'R';
const MADE = ['upperArmRoot', 'foreArmEnd', 'thighRoot', 'thumbMid', 'indexEnd', 'middle', 'middleTip', 'middleEnd', 'ring', 'ringTip', 'ringEnd', 'little', 'littleTip', 'littleEnd'] as const;
export type Bone = Joint | `${(typeof MADE)[number]}${Side}`;
type V3 = readonly [number, number, number];

/** Along the straight arm: metres from the shoulder, and forward. */
const along = (side: Side, d: number, z: number): V3 => [(side === 'L' ? 1 : -1) * (.185 + d * Math.SQRT1_2), 1.425 - d * Math.SQRT1_2, z];
/** Joints of the fingers on that line, knuckle first, and how far forward each finger lies. The knuckle is inside the palm. */
export const FINGERS = {
  index: { z: .008, at: [.64, .685, .71] }, middle: { z: -.0135, at: [.641, .69, .718] },
  ring: { z: -.034, at: [.637, .682, .709] }, little: { z: -.0525, at: [.63, .664, .684] },
} as const;
const rest = (name: Joint): V3 => REST[JOINTS.indexOf(name)];
function place(name: (typeof MADE)[number], side: Side): V3 {
  if (name === 'upperArmRoot') return rest(`upperArm${side}`);
  if (name === 'foreArmEnd') return rest(`foreArm${side}`);
  if (name === 'thighRoot') return rest(`thigh${side}`);
  if (name === 'thumbMid') return along(side, .606, .0315);
  const [, finger, part] = /^(index|middle|ring|little)(Tip|End)?$/.exec(name)!, { z, at } = FINGERS[finger as keyof typeof FINGERS];
  return along(side, at[part === 'End' ? 2 : part === 'Tip' ? 1 : 0], z);
}
/** The joints of the skeleton first, in their order. */
export const BONES: readonly { name: Bone; at: V3 }[] = [
  ...JOINTS.map((name, i) => ({ name, at: REST[i] })),
  ...(['L', 'R'] as const).flatMap(side => MADE.map(name => ({ name: `${name}${side}` as Bone, at: place(name, side) }))),
];
