/** Race engineers: at the screens in the garages, at the mouth of the bay and along the pit wall. They were not there before; their places are chosen, not surveyed. */
import type { BuiltTrack, CarRenderState } from '../../core/types';
import { SET_BACK } from '../circuit/racing';
import { PIT_BOX_COUNT, PIT_BOX_SPACING, TrackFrame } from '../../render/track/trackFrame';
import { indexAtS, poseAt, sampleAt, wrapS } from '../../track/track';
import type { Gather, Kit, Person } from './person';
import { Standing, type Desk, type Work } from './motion/standing';
import { before, passing } from './motion/watch';
import { createFigure } from './skeleton';
import { dice } from './wardrobe';

/** Whoever stands at the wall sees the cars on the road from so far (m), whoever is in a garage those in the lane. */
const REACH = { wall: 90, bay: 32 };
/** Along the lap from the middle of the bay, outwards from its mouth (m; the cabinets stand `back` there), what they do, and whether they look in. */
const IN_BAY: readonly { along: number; out: number; back?: boolean; pose: Work; inwards?: boolean }[] = [
  { along: -4.3, out: -.82, back: true, pose: 'desk', inwards: true }, { along: -3.1, out: -.85, back: true, pose: 'lean', inwards: true }, { along: 3.7, out: -.83, back: true, pose: 'radio', inwards: true },
  { along: 4.9, out: 1.25, pose: 'watch' }, { along: -5.2, out: 1.6, pose: 'radio' },
];
const AT_WALL: readonly { along: number; pose: Work }[] = [{ along: -1.7, pose: 'desk' }, { along: -.5, pose: 'lean' }, { along: .8, pose: 'radio' }, { along: 1.9, pose: 'watch' }];
/** What they stand at: the counter of the garage, .475 m deep from its middle, and the top of the wall, see circuit/racing.ts. */
const COUNTER = { top: 1.122, deep: .475 }, WALL = { top: 1.18, deep: .235 }, FROM_WALL = .6;

/** `wall`: how far the middle of the pit wall lies from the middle of the lap (m, signed). `kits` by bay. `film`: the bay of APXGP, whose console stands further in. */
export function engineers(track: BuiltTrack, kits: readonly (Kit | undefined)[], film = -1): Gather {
  const frame = new TrackFrame(track), side = frame.pitSign, { box, wallOffset } = track.pit, barrier = side > 0 ? frame.barrierR : frame.barrierL;
  const people: Person[] = [], seen = new Float64Array(4), eyes = new Float64Array(4);
  let now = 0, about: CarRenderState[] = [];
  const put = (s: number, lateral: number, outwards: boolean, pose: Work, kit: Kit | undefined, desk?: Desk, turned = 0) => {
    const at = poseAt(track, wrapS(track, s), lateral), beyond = poseAt(track, wrapS(track, s), lateral + side), way = outwards ? 1 : -1, seed = (people.length * .61803399 + .29) % 1, roll = dice(seed + .4);
    const own = createFigure(), man = new Standing(pose, seed, desk), yaw = Math.atan2(way * (beyond.x - at.x), way * (beyond.z - at.z)) + turned + (desk ? .12 : .5) * (roll() - .5), { x, y, z } = at, bay = lateral * side > wallOffset * side + 1;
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
    const s = box + (i - (PIT_BOX_COUNT - 1) / 2) * PIT_BOX_SPACING, depth = Math.min(10, frame.garageDepth[indexAtS(track, wrapS(track, s))]), kit = kits[i], cabinet = Math.min(3.1, depth - 1.2) + (i === film ? SET_BACK : 0);
    if (depth > 2.4) for (const { along, out, back, pose, inwards } of IN_BAY) {
      const at = s + along * Math.min(1, PIT_BOX_SPACING / 12.5);
      put(at, side * (sampleAt(track, barrier, wrapS(track, at)) + (back ? cabinet : 0) + out), !!inwards, pose, kit, back ? { top: COUNTER.top, edge: -out - COUNTER.deep } : undefined, inwards ? 0 : .5 * Math.sign(-along));
    }
    // Two neighbours do not stand alike: every other team has them the other way round, and one more place is left empty.
    AT_WALL.forEach(({ along, pose }, n) => { if ((i * 3 + n) % 4) put(s + along * (i % 2 ? -1 : 1), wallOffset + side * FROM_WALL, false, pose, kit, { top: WALL.top, edge: FROM_WALL - WALL.deep }); });
  }
  return ({ view, cars }) => { now = view.time; about = cars.filter((car): car is CarRenderState => 'surface' in car); return people; };
}
