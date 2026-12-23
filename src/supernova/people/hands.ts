/** Closes the hands of a figure. Call it when the turn of the hand joint is set. */
import { Quaternion, Vector3 } from 'three';
import { JOINT_FLOATS, JOINTS, REST, type Figure } from './skeleton';
import { HELD, PALM } from './person';
import { aim, hang, reach } from './rig';

/** What a hand is made of. */
const HANDS = Object.fromEntries((['L', 'R'] as const).map(side => [side, Object.fromEntries((['hand', 'thumb', 'thumbTip', 'index', 'indexTip', 'fingers', 'fingersTip'] as const).map(name => [name, JOINTS.indexOf(`${name}${side}`)]))]));
/** Bend of the knuckle and of the middle joint (rad), and of the thumb about the forearm and towards the fingers: searched for, so that a glove lies on a bar of 35 mm and goes no more than 5 mm into it. */
const FIST = { knuckle: 1.6, middle: .8, thumb: [.63, -.09], thumbTip: .68 } as { knuckle: number; middle: number; thumb: readonly [number, number]; thumbTip: number };
/** The thumb of a driver lies along the front of the rim, not over the fingers. */
export const ALONG_RIM = { thumb: [.08, 1.1], thumbTip: .12 } as const;

/**
 * `closed` 0 is the straight hand of the rest pose, 1 a fist around a bar of 35 mm; a hand at rest is near .25. `point`: how far the
 * index finger stays out, 0..1, for a trigger or a button.
 */
export function grip(figure: Figure, side: 'L' | 'R', closed: number, point = 0, { thumb: lies, thumbTip: tips }: Pick<typeof FIST, 'thumb' | 'thumbTip'> = FIST) {
  const s = side === 'L' ? 1 : -1, { hand, thumb, thumbTip, index, indexTip, fingers, fingersTip } = HANDS[side];
  /** `about`: a turn about the line of the arm that comes before the bend (rad). */
  const bend = (joint: number, parent: number, angle: number, about = 0) => {
    hang(figure, joint);
    const g = parent * JOINT_FLOATS + 4, o = joint * JOINT_FLOATS + 4, half = Math.sin(about / 2) * Math.SQRT1_2, ax = s * half, ay = -half, aw = Math.cos(about / 2);
    const px = figure[g], py = figure[g + 1], pz = figure[g + 2], pw = figure[g + 3], x = pw * ax + px * aw - pz * ay, y = pw * ay + py * aw + pz * ax, z = px * ay - py * ax + pz * aw, w = pw * aw - px * ax - py * ay;
    const n = Math.sin(-s * angle / 2), c = Math.cos(angle / 2);
    figure[o] = x * c + y * n; figure[o + 1] = y * c - x * n; figure[o + 2] = z * c + w * n; figure[o + 3] = w * c - z * n;
  };
  bend(index, hand, FIST.knuckle * closed * (1 - point)); bend(indexTip, index, FIST.middle * closed * (1 - point));
  bend(fingers, hand, FIST.knuckle * closed); bend(fingersTip, fingers, FIST.middle * closed);
  // The thumb turns until it faces the fingers, then lies down over them.
  bend(thumb, hand, lies[1] * closed, s * lies[0] * closed); bend(thumbTip, thumb, tips * closed);
}

const along = new Vector3(), ahead = new Vector3(), wrist = new Vector3(), pole = new Vector3(), turned = new Quaternion(), restArm = new Vector3();
type Triple = readonly [number, number, number];
/**
 * Takes hold of a bar, everything in the person's frame: `at` is where the middle of the closed hand comes, `thumb` the way along the bar on the
 * side of the thumb, `fingers` roughly where the straight fingers would point, `elbow` where the elbow goes. Moves arm, hand and fingers.
 */
export function grasp(figure: Figure, side: 'L' | 'R', at: Triple, thumb: Triple, fingers: Triple, elbow: Triple, closed = 1, thumbs?: Parameters<typeof grip>[4]) {
  const s = side === 'L' ? 1 : -1, hand = JOINTS.indexOf(`hand${side}`), rest = REST[hand];
  along.set(...thumb).normalize();
  ahead.set(...fingers).addScaledVector(along, -along.dot(ahead)).normalize();
  restArm.set(s * Math.SQRT1_2, -Math.SQRT1_2, 0);
  aim(turned, ahead, along, restArm.addScaledVector(HELD[side], -HELD[side].dot(restArm)).normalize(), HELD[side]);
  wrist.set(PALM[side][0] - rest[0], PALM[side][1] - rest[1], PALM[side][2] - rest[2]).applyQuaternion(turned).multiplyScalar(-1).add(pole.set(...at));
  reach(figure, 'arm', side, wrist, pole.set(...elbow));
  turned.toArray(figure, hand * JOINT_FLOATS + 4);
  grip(figure, side, closed, 0, thumbs);
}
