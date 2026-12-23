/** Closes the hands of a figure. Call it when the turn of the hand joint is set. */
import { Quaternion, Vector3 } from 'three';
import { JOINT_FLOATS, JOINTS, REST, type Figure } from './skeleton';
import { HELD, PALM } from './person';
import { aim, hang, reach, turnOf } from './rig';

const q = new Quaternion(), p = new Quaternion();
/** What a hand is made of. */
const HANDS = Object.fromEntries((['L', 'R'] as const).map(side => [side, Object.fromEntries((['hand', 'thumb', 'thumbTip', 'index', 'indexTip', 'fingers', 'fingersTip'] as const).map(name => [name, JOINTS.indexOf(`${name}${side}`)]))]));
/** Bend of the knuckle and of the middle joint (rad), and of the thumb about the forearm and towards the fingers: searched for, so that a glove lies on a bar of 35 mm and goes no more than 5 mm into it. */
export const FIST = { knuckle: 1.6, middle: .8, thumb: [.63, -.09], thumbTip: .68 } as const;

/**
 * `closed` 0 is the straight hand of the rest pose, 1 a fist around a bar of 35 mm; a hand at rest is near .25. `point`: how far the
 * index finger stays out, 0..1, for a trigger or a button.
 */
export function grip(figure: Figure, side: 'L' | 'R', closed: number, point = 0) {
  const s = side === 'L' ? 1 : -1, { hand, thumb, thumbTip, index, indexTip, fingers, fingersTip } = HANDS[side];
  /** `about`: a turn about the line of the arm that comes before the bend (rad). */
  const bend = (joint: number, parent: number, angle: number, about = 0) => {
    hang(figure, joint);
    turnOf(figure, parent, q);
    if (about) { const half = Math.sin(about / 2) * Math.SQRT1_2; q.multiply(p.set(s * half, -half, 0, Math.cos(about / 2))); }
    q.multiply(p.set(0, 0, Math.sin(-s * angle / 2), Math.cos(angle / 2))).toArray(figure, joint * JOINT_FLOATS + 4);
  };
  bend(index, hand, FIST.knuckle * closed * (1 - point)); bend(indexTip, index, FIST.middle * closed * (1 - point));
  bend(fingers, hand, FIST.knuckle * closed); bend(fingersTip, fingers, FIST.middle * closed);
  // The thumb turns until it faces the fingers, then lies down over them.
  bend(thumb, hand, FIST.thumb[1] * closed, s * FIST.thumb[0] * closed); bend(thumbTip, thumb, FIST.thumbTip * closed);
}

const along = new Vector3(), ahead = new Vector3(), wrist = new Vector3(), pole = new Vector3(), turned = new Quaternion(), restArm = new Vector3();
type Triple = readonly [number, number, number];
/**
 * Takes hold of a bar, everything in the person's frame: `at` is where the middle of the closed hand comes, `thumb` the way along the bar on the
 * side of the thumb, `fingers` roughly where the straight fingers would point, `elbow` where the elbow goes. Moves arm, hand and fingers.
 */
export function grasp(figure: Figure, side: 'L' | 'R', at: Triple, thumb: Triple, fingers: Triple, elbow: Triple, closed = 1) {
  const s = side === 'L' ? 1 : -1, hand = JOINTS.indexOf(`hand${side}`), rest = REST[hand];
  along.set(...thumb).normalize();
  ahead.set(...fingers).addScaledVector(along, -along.dot(ahead)).normalize();
  restArm.set(s * Math.SQRT1_2, -Math.SQRT1_2, 0);
  aim(turned, ahead, along, restArm.addScaledVector(HELD[side], -HELD[side].dot(restArm)).normalize(), HELD[side]);
  wrist.set(PALM[side][0] - rest[0], PALM[side][1] - rest[1], PALM[side][2] - rest[2]).applyQuaternion(turned).multiplyScalar(-1).add(pole.set(...at));
  reach(figure, 'arm', side, wrist, pole.set(...elbow));
  turned.toArray(figure, hand * JOINT_FLOATS + 4);
  grip(figure, side, closed);
}
