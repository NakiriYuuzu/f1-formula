/**
 * The one skeleton of every person in the scene: mechanics, marshals, spectators and the driver. The motion code writes a
 * pose, the body code skins a mesh to it. Metres; the person stands at the origin, feet on y = 0, facing +Z, +X to the left.
 *
 * Rest pose: standing, arms 45° away from the body, palms down and forward, fingers straight. At rest every joint's axes are
 * the person's own, so its rotation is the identity and `REST` alone describes it.
 */
export const JOINTS = [
  'pelvis', 'spine', 'chest', 'neck', 'head',
  'clavicleL', 'upperArmL', 'foreArmL', 'handL', 'thumbL', 'thumbTipL', 'indexL', 'indexTipL', 'fingersL', 'fingersTipL',
  'clavicleR', 'upperArmR', 'foreArmR', 'handR', 'thumbR', 'thumbTipR', 'indexR', 'indexTipR', 'fingersR', 'fingersTipR',
  'thighL', 'shinL', 'footL', 'toeL',
  'thighR', 'shinR', 'footR', 'toeR',
] as const;
export type Joint = (typeof JOINTS)[number];

/** Parent of each joint (-1: none). A parent always comes before its children. */
export const PARENT: readonly number[] = (() => {
  const of = (name: Joint) => JOINTS.indexOf(name);
  const arm = (s: 'L' | 'R') => [of('chest'), of(`clavicle${s}`), of(`upperArm${s}`), of(`foreArm${s}`),
    of(`hand${s}`), of(`thumb${s}`), of(`hand${s}`), of(`index${s}`), of(`hand${s}`), of(`fingers${s}`)];
  const leg = (s: 'L' | 'R') => [of('pelvis'), of(`thigh${s}`), of(`shin${s}`), of(`foot${s}`)];
  return [-1, 0, 1, 2, 3, ...arm('L'), ...arm('R'), ...leg('L'), ...leg('R')];
})();

/** Height the rest pose is given for (m), sole to crown without a helmet. Another person is this one scaled. */
export const STATURE = 1.78;

/** Where each joint turns, in the rest pose. */
export const REST: readonly (readonly [number, number, number])[] = (() => {
  const arm = (s: 1 | -1): [number, number, number][] => {
    const along = (d: number, z: number, down = 0): [number, number, number] =>
      [s * (0.185 + d * Math.SQRT1_2), 1.425 - d * Math.SQRT1_2 - down, z];
    return [
      [s * 0.03, 1.45, 0.02], along(0, -0.02), along(0.29, -0.02), along(0.55, -0.02), // clavicle, shoulder, elbow, wrist
      along(0.585, 0.018), along(0.625, 0.045), // thumb: its base and its last joint
      along(0.64, 0.008), along(0.685, 0.008), // index finger: knuckle and middle joint
      along(0.638, -0.03), along(0.68, -0.03), // the other three, moved as one
    ];
  };
  const leg = (s: 1 | -1): [number, number, number][] => [[s * 0.095, 0.92, 0], [s * 0.095, 0.49, 0.005], [s * 0.095, 0.085, -0.015], [s * 0.1, 0.025, 0.125]];
  return [[0, 0.95, 0], [0, 1.06, -0.012], [0, 1.22, -0.018], [0, 1.5, -0.025], [0, 1.585, -0.005], ...arm(1), ...arm(-1), ...leg(1), ...leg(-1)];
})();

/** Floats of one joint in a pose: position x, y, z, one spare, then the unit quaternion x, y, z, w. */
export const JOINT_FLOATS = 8;
export const FIGURE_FLOATS = JOINTS.length * JOINT_FLOATS;

/**
 * One person at one moment, in the person's own frame: where each joint is and how it is turned from the rest pose. Bones keep
 * their length: a joint lies where its parent's rotation carries REST, except the pelvis, which moves freely.
 * What a hand holds follows its hand joint; the feet are planted by the motion, never by the drawing.
 */
export type Figure = Float32Array;
export const createFigure = (): Figure => {
  const figure = new Float32Array(FIGURE_FLOATS);
  REST.forEach((at, i) => { figure.set(at, i * JOINT_FLOATS); figure[i * JOINT_FLOATS + 7] = 1; });
  return figure;
};
