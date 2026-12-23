/** Who stands where, in what clothes: what the motion hands to the body for one frame. */
import { Color, Matrix4, Quaternion, Vector3 } from 'three';
import type { Livery } from '../../core/types';
import type { FrameView } from '../render/layer';
import { JOINT_FLOATS, JOINTS, REST, type Figure } from './skeleton';

/**
 * crew: fire-proof overalls, gloves and a closed helmet with a tinted visor. marshal: orange overalls with reflective strips, cap
 * and ear defenders. engineer: team shirt, dark trousers, headset. fan: whatever the seed picks.
 */
export const OUTFITS = ['crew', 'marshal', 'engineer', 'fan'] as const;
export type Outfit = (typeof OUTFITS)[number];

/** The colours of a team's clothes, linear. Made once for each livery with kitOf(). */
export interface Kit {
  /** the overalls, the shirt */
  readonly suit: Color;
  /** yoke, side panels and knees */
  readonly second: Color;
  /** piping, stripes and the belt */
  readonly trim: Color;
  readonly helmet: Color;
  /** three letters of the team and the number of the car, sewn on in plain type */
  readonly name?: string;
  readonly number?: string;
}

export interface Person {
  /** the pose, see skeleton.ts. Read while the frame is drawn, so the same array may be written again for the next one */
  figure: Figure;
  /** the ground below the origin of the figure (m, world) */
  x: number;
  y: number;
  z: number;
  /** turn about the vertical (rad): 0 faces +Z, positive to the left, as for the cars */
  yaw: number;
  /** 1 is STATURE tall. The whole figure is scaled about its origin */
  scale: number;
  outfit: Outfit;
  /** 0..1, the same for this person in every frame: build, skin, hair, face and what varies in the clothes */
  seed: number;
  /** left out: the colours of the outfit itself, such as the orange of a marshal */
  kit?: Kit;
}

/** Everybody who may be seen in a frame. Called once a frame, before its first view; those far away or out of sight cost nothing. */
export type Gather = (view: FrameView) => readonly Person[];

const luma = ({ r, g, b }: Color) => .2126 * r + .7152 * g + .0722 * b;
/** Overalls in the first colour of the car, its second colour where that shows, the accent on piping and belt. */
export function kitOf({ primary, secondary, accent }: Pick<Livery, 'primary' | 'secondary' | 'accent'>, name?: string, number?: number): Kit {
  const suit = new Color(primary), trim = new Color(accent);
  let second = new Color(secondary);
  // Two darks beside each other read as one: the yoke then takes a grey.
  if (Math.abs(luma(suit) - luma(second)) < .015) second = suit.clone().lerp(new Color(.5, .5, .5), luma(suit) < .2 ? .12 : -.25);
  // Cloth is never as saturated or as bright as paint.
  for (const colour of [suit, second, trim]) colour.lerp(new Color().setScalar(luma(colour)), .08).multiplyScalar(.86);
  return { suit, second, trim, helmet: new Color(primary), name, number: number?.toString() };
}

/** Middle of the closed hand in the rest pose (m), and the way of what it grips through there, towards the thumb: aslant across the palm, at the little finger nearer to the wrist. */
export const PALM = { L: [.578, .976, -.012], R: [-.578, .976, -.012] } as const;
export const HELD = { L: new Vector3(.205, -.215, 1).normalize(), R: new Vector3(-.205, -.215, 1).normalize() } as const;
/** Turns Z into that way. */
export const ASLANT = { L: new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), HELD.L), R: new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), HELD.R) } as const;
const hands = { L: JOINTS.indexOf('handL'), R: JOINTS.indexOf('handR') };
const REST_HANDS = { L: REST[hands.L], R: REST[hands.R] };
const at = new Vector3(), turn = new Quaternion(), yawing = new Quaternion(), up = new Vector3(0, 1, 0);

/**
 * Where a rigid thing in this hand belongs, in the world: model it around the origin, which comes into the palm, with what is gripped along Z,
 * the thumb at +Z.
 */
export function gripOf({ figure, x, y, z, yaw, scale }: Person, side: 'L' | 'R', out = new Matrix4()): Matrix4 {
  const o = hands[side] * JOINT_FLOATS, rest = REST_HANDS[side];
  turn.set(figure[o + 4], figure[o + 5], figure[o + 6], figure[o + 7]);
  at.set(PALM[side][0] - rest[0], PALM[side][1] - rest[1], PALM[side][2] - rest[2]).applyQuaternion(turn);
  at.set(figure[o] + at.x, figure[o + 1] + at.y, figure[o + 2] + at.z).multiplyScalar(scale).applyAxisAngle(up, yaw);
  turn.multiply(ASLANT[side]).premultiply(yawing.setFromAxisAngle(up, yaw));
  return out.makeRotationFromQuaternion(turn).setPosition(at.x + x, at.y + y, at.z + z);
}
