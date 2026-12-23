/**
 * Folds of the overalls. tools/people/cloth.ts drapes them in the four poses of LAYERS: how far each vertex moves there is in people.bin, the light in the folds in the pictures
 * "fold ...". Between the poses they are mixed, for each part of the suit by the joint next to it: see KNOTS here and foldsAt() in wgsl/people.wgsl.
 */

/** Angles in radians. elbow, knee: 0 is straight. raise: the upper arm forwards from hanging. spread: from the side of the body. hip: the thigh forwards. */
export const LAYERS = [
  { name: 'standing', pose: { elbow: .22, raise: .06, spread: .2, knee: .05, hip: .03, apart: .06, lean: 0 } },
  { name: 'bent', pose: { elbow: 1.25, raise: .75, spread: .3, knee: 1.05, hip: .85, apart: .12, lean: .4 } },
  { name: 'folded', pose: { elbow: 2.15, raise: 1.45, spread: .35, knee: 2.2, hip: 1.75, apart: .2, lean: .85 } },
  { name: 'reaching', pose: { elbow: .3, raise: 2.75, spread: .25, knee: .4, hip: .25, apart: .25, lean: -.05 } },
] as const;
const angle = (a: number, b: number) => Math.acos(Math.cos(a) * Math.cos(b));
/** At which angle between the two bones of a joint each pose has it all to itself. The last pose is there for the raised arm only. */
export const KNOTS = {
  elbow: LAYERS.slice(0, 3).map(({ pose }) => pose.elbow), knee: LAYERS.slice(0, 3).map(({ pose }) => pose.knee), lean: LAYERS.slice(0, 3).map(({ pose }) => pose.lean),
  hip: LAYERS.slice(0, 3).map(({ pose }) => angle(pose.hip, pose.apart)), raise: LAYERS.map(({ pose }) => angle(pose.raise, pose.spread)),
};
/** The pieces of the suit in the pictures: their width and height (m), and from which place across them on they are sleeves. Printed by tools/people/weave.ts. */
export const PIECES = { size: [1.64, 1.58], sleeves: .7358 } as const;
