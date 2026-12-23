/** Race engineers: at the screens in the garages, at the mouth of the bay and along the pit wall. They were not there before; their places are chosen, not surveyed. */
import type { BuiltTrack } from '../../core/types';
import { PIT_BOX_COUNT, PIT_BOX_SPACING, TrackFrame } from '../../render/track/trackFrame';
import { indexAtS, poseAt, sampleAt, wrapS } from '../../track/track';
import type { Gather, Kit, Person } from './person';
import { ENGINEER } from './poses';
import { createFigure } from './skeleton';
import { dice } from './wardrobe';

type Pose = keyof typeof ENGINEER;
/** Along the lap from the middle of the bay, outwards from its mouth (m; the cabinets stand `back` there), what they do, and whether they look in. */
const IN_BAY: readonly { along: number; out: number; back?: boolean; pose: Pose; inwards?: boolean }[] = [
  { along: -4.3, out: -.82, back: true, pose: 'desk', inwards: true }, { along: -3.1, out: -.85, back: true, pose: 'desk', inwards: true }, { along: 3.7, out: -.83, back: true, pose: 'radio', inwards: true },
  { along: 4.9, out: 1.25, pose: 'watch' }, { along: -5.2, out: 1.6, pose: 'radio' },
];
const AT_WALL: readonly { along: number; pose: Pose }[] = [{ along: -1.7, pose: 'desk' }, { along: -.5, pose: 'desk' }, { along: .8, pose: 'radio' }];

/** `wall`: how far the middle of the pit wall lies from the middle of the lap (m, signed). `kits` by bay. */
export function engineers(track: BuiltTrack, kits: readonly (Kit | undefined)[]): Gather {
  const frame = new TrackFrame(track), side = frame.pitSign, { box, wallOffset } = track.pit, barrier = side > 0 ? frame.barrierR : frame.barrierL;
  const people: Person[] = [];
  let now = 0;
  const put = (s: number, lateral: number, outwards: boolean, pose: Pose, kit: Kit | undefined, turned = 0) => {
    const at = poseAt(track, wrapS(track, s), lateral), beyond = poseAt(track, wrapS(track, s), lateral + side), way = outwards ? 1 : -1, seed = (people.length * .61803399 + .29) % 1, roll = dice(seed + .4);
    const own = createFigure();
    let posed = NaN;
    people.push({ x: at.x, y: at.y, z: at.z, yaw: Math.atan2(way * (beyond.x - at.x), way * (beyond.z - at.z)) + turned + .3 * (roll() - .5), scale: .93 + .11 * roll(), outfit: 'engineer', seed, kit,
      // Worked out only for those who are seen.
      // 30 times a second, not all in the same frame.
      get figure() { const tick = Math.floor(now * 30 + seed) / 30; if (posed !== tick) ENGINEER[pose](own, (posed = tick) + seed * 50); return own; } });
  };
  for (let i = 0; i < Math.min(PIT_BOX_COUNT, kits.length); i++) {
    const s = box + (i - (PIT_BOX_COUNT - 1) / 2) * PIT_BOX_SPACING, depth = Math.min(10, frame.garageDepth[indexAtS(track, wrapS(track, s))]), kit = kits[i];
    if (depth > 2.4) for (const { along, out, back, pose, inwards } of IN_BAY) {
      const at = s + along * Math.min(1, PIT_BOX_SPACING / 12.5);
      put(at, side * (sampleAt(track, barrier, wrapS(track, at)) + (back ? Math.min(3.1, depth - 1.2) : 0) + out), !!inwards, pose, kit, inwards ? 0 : .5 * Math.sign(-along));
    }
    for (const { along, pose } of AT_WALL) put(s + along, wallOffset + side * .64, false, pose, kit);
  }
  return ({ view }) => { now = view.time; return people; };
}
