/** Race engineers: at the screens in the garages, at the mouth of the bay and along the pit wall. They were not there before; their places are chosen, not surveyed. */
import type { BuiltTrack, CarRenderState } from '../../core/types';
import { PIT_BOX_COUNT, PIT_BOX_SPACING, TrackFrame } from '../../render/track/trackFrame';
import { indexAtS, poseAt, sampleAt, wrapS } from '../../track/track';
import type { Gather, Kit, Person } from './person';
import { Standing, type Work } from './motion/standing';
import { before, passing } from './motion/watch';
import { createFigure } from './skeleton';
import { dice } from './wardrobe';

/** Whoever stands at the wall sees the cars on the road from so far (m), whoever is in a garage those in the lane. */
const REACH = { wall: 90, bay: 32 };
/** Along the lap from the middle of the bay, outwards from its mouth (m; the cabinets stand `back` there), what they do, and whether they look in. */
const IN_BAY: readonly { along: number; out: number; back?: boolean; pose: Work; inwards?: boolean }[] = [
  { along: -4.3, out: -.82, back: true, pose: 'desk', inwards: true }, { along: -3.1, out: -.85, back: true, pose: 'desk', inwards: true }, { along: 3.7, out: -.83, back: true, pose: 'radio', inwards: true },
  { along: 4.9, out: 1.25, pose: 'watch' }, { along: -5.2, out: 1.6, pose: 'radio' },
];
const AT_WALL: readonly { along: number; pose: Work }[] = [{ along: -1.7, pose: 'desk' }, { along: -.5, pose: 'desk' }, { along: .8, pose: 'radio' }];

/** `wall`: how far the middle of the pit wall lies from the middle of the lap (m, signed). `kits` by bay. */
export function engineers(track: BuiltTrack, kits: readonly (Kit | undefined)[]): Gather {
  const frame = new TrackFrame(track), side = frame.pitSign, { box, wallOffset } = track.pit, barrier = side > 0 ? frame.barrierR : frame.barrierL;
  const people: Person[] = [], seen = new Float64Array(4), eyes = new Float64Array(4);
  let now = 0, about: CarRenderState[] = [];
  const put = (s: number, lateral: number, outwards: boolean, pose: Work, kit: Kit | undefined, turned = 0) => {
    const at = poseAt(track, wrapS(track, s), lateral), beyond = poseAt(track, wrapS(track, s), lateral + side), way = outwards ? 1 : -1, seed = (people.length * .61803399 + .29) % 1, roll = dice(seed + .4);
    const own = createFigure(), man = new Standing(pose, seed), yaw = Math.atan2(way * (beyond.x - at.x), way * (beyond.z - at.z)) + turned + .3 * (roll() - .5), { x, y, z } = at, bay = lateral * side > wallOffset * side + 1;
    const n = people.length;
    let posed = NaN;
    people.push({ x, y, z, yaw, scale: man.scale, outfit: 'engineer', seed, kit,
      // Worked out only for those who are seen.
      get figure() {
        // They move so little that 30 times a second will do.
        const tick = Math.floor(now * 30 + .37 * n);
        if (posed === tick) return own;
        posed = tick;
        passing(about, x, y, z, bay ? REACH.bay : REACH.wall, bay, seen);
        before(seen, x, y, z, yaw, bay ? 5 : 14, eyes);
        man.pose(now, own, eyes);
        return own;
      } });
  };
  for (let i = 0; i < Math.min(PIT_BOX_COUNT, kits.length); i++) {
    const s = box + (i - (PIT_BOX_COUNT - 1) / 2) * PIT_BOX_SPACING, depth = Math.min(10, frame.garageDepth[indexAtS(track, wrapS(track, s))]), kit = kits[i];
    if (depth > 2.4) for (const { along, out, back, pose, inwards } of IN_BAY) {
      const at = s + along * Math.min(1, PIT_BOX_SPACING / 12.5);
      put(at, side * (sampleAt(track, barrier, wrapS(track, at)) + (back ? Math.min(3.1, depth - 1.2) : 0) + out), !!inwards, pose, kit, inwards ? 0 : .5 * Math.sign(-along));
    }
    for (const { along, pose } of AT_WALL) put(s + along, wallOffset + side * .64, false, pose, kit);
  }
  return ({ view, cars }) => { now = view.time; about = cars.filter((car): car is CarRenderState => 'surface' in car); return people; };
}
