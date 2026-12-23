/**
 * What stands beside the lap for the marshals and for the cars that leave the road: posts with their light panel, brake
 * markers of foam and the soft blocks in front of a barrier. Only places here; render/layers/props.ts draws them.
 */
import type { BuiltTrack } from '../../core/types';
import type { TrackFrame } from '../../render/track/trackFrame';
import { inRangeS, indexAtS, sampleAt, signedDeltaS, wrapS } from '../../track/loop';
import { barrierLimits, poseAt } from '../../track/project';

export interface Place { x: number; y: number; z: number; yaw: number; s: number; side: 1 | -1 }
export interface Post extends Place {
  sector: number;
  /** metres from the middle of the road to its barrier */
  wall: number;
  /** the fence stands on this barrier: the panel hangs in front of it */
  fenced: boolean;
}
export interface Board extends Place { metres: 50 | 100 | 150; corner: number }
export interface Block extends Place { corner: number; tint: number }
export interface Furniture {
  /** where a recovery vehicle waits, behind the barrier and next to an opening in it */
  bays: Place[];
  posts: Post[];
  boards: Board[];
  blocks: Block[];
  /** where the chequered flag is waved */
  finish: Place;
}

/** Every so many metres a post, from the first one on. */
const POST_GAP = 260, FIRST_POST = 120;
/** A corner has to be braked for by this much to get markers and soft blocks (m/s). */
const BRAKING = 18;
/** Room beside the road that a marker needs, and that a row of blocks leaves (m). */
const MARKER_ROOM = 3.4, BLOCK_ROOM = 7;
/** Most blocks in the row of one corner. */
const ROW = 44;
/** The land behind the barriers: how high it is, and whether something is built there. */
export interface Site { heightAt(x: number, z: number): number; taken(x: number, z: number): boolean }
/** The gravel that vehicles stand on lies this much over the land (m). */
export const PAD = .06;
export const BLOCK = { long: 1.5, deep: .9, high: 1.16 } as const;
const BOARD = 1.35;

type Tunnels = readonly { s0: number; s1: number }[];
const covered = (t: BuiltTrack, tunnels: Tunnels, s: number) => t.deck[indexAtS(t, s)] > 0 || tunnels.some(({ s0, s1 }) => inRangeS(t, s, s0 - 12, s1 + 12));

/** Corners that are braked for, with the speed they are approached at. */
const braked = (t: BuiltTrack) => t.corners.filter(({ startS, minSpeed }) => {
  let approach = 0;
  for (let d = 40; d <= 320; d += 20) approach = Math.max(approach, sampleAt(t, t.speedProfile, startS - d));
  return approach - minSpeed > BRAKING;
});

/** Markers of foam at the side of the road, where there is room for them. circuit/markers.ts hangs a plate on the barrier elsewhere. */
export function foamBoards(t: BuiltTrack, tunnels: Tunnels = []): Board[] {
  const boards: Board[] = [];
  for (const corner of braked(t)) for (const metres of [150, 100, 50] as const) {
    const s = wrapS(t, corner.startS - metres), i = indexAtS(t, s), side = -corner.direction as 1 | -1;
    const kerb = (side > 0 ? t.kerbRight : t.kerbLeft)[i], room = (side > 0 ? t.runoffRight : t.runoffLeft)[i];
    if (room - kerb < MARKER_ROOM || covered(t, tunnels, s)) continue;
    // The second part of a chicane has no braking zone of its own.
    if (t.corners.some(c => c !== corner && inRangeS(t, c.apexS, s, corner.startS))) continue;
    // Not on the way into or out of the pits, and not in the middle of another corner.
    if (side === t.pit.side && inRangeS(t, s, t.pit.entry - 60, t.pit.exit + 60)) continue;
    if (t.corners.some(c => c !== corner && inRangeS(t, s, c.startS, c.endS))) continue;
    const at = poseAt(t, s, side * (t.halfWidth[i] + kerb + BOARD));
    if (boards.some(b => Math.hypot(b.x - at.x, b.z - at.z) < 8)) continue;
    boards.push({ ...at, s, side, metres, corner: t.corners.indexOf(corner) });
  }
  return boards;
}

function softBlocks(t: BuiltTrack, tunnels: Tunnels): Block[] {
  const blocks: Block[] = [];
  braked(t).forEach((corner, n) => {
    const side = -corner.direction as 1 | -1, reach = signedDeltaS(t, corner.apexS, corner.startS);
    // Along the outside, where a car that brakes too late arrives.
    let row = 0;
    for (let s = corner.startS + .3 * reach - 10, end = corner.apexS + 32; s < end && row < ROW;) {
      const here = wrapS(t, s), wall = Math.abs(side > 0 ? barrierLimits(t, here, side).max : barrierLimits(t, here, side).min);
      const i = indexAtS(t, here), room = wall - t.halfWidth[i];
      // The row is longer than the road beside it on the outside of the bend.
      s += (BLOCK.long + .04) / Math.max(.4, 1 - side * wall * t.curvature[i]);
      if (room < BLOCK_ROOM || covered(t, tunnels, here)) continue;
      if (side === t.pit.side && inRangeS(t, here, t.pit.entry - 40, t.pit.exit + 40)) continue;
      const at = poseAt(t, here, side * (wall - BLOCK.deep / 2 - .06));
      if (blocks.some(b => b.corner !== n && Math.hypot(b.x - at.x, b.z - at.z) < 2)) continue;
      // Not where another stretch of the lap passes.
      const before = blocks.at(-1);
      const yaw = before && before.corner === n && Math.hypot(before.x - at.x, before.z - at.z) < 2.4 ? Math.atan2(at.x - before.x, at.z - before.z) : at.yaw;
      blocks.push({ ...at, yaw, s: here, side, corner: n, tint: row++ % 8 < 4 ? 0 : 1 });
    }
  });
  return blocks;
}

/** A recovery vehicle drives this far from the barrier along the run-off, and waits so far behind it (m). */
export const LANE = 2.4, BEHIND = 2.9;
/** The opening beside a bay: where along the lap it begins and ends, from the middle of the waiting vehicle (m). Soft blocks close it. */
export const OPENING = [4.6, 15.4] as const;
const BAY_GAP = 320, BAY_ROOM = 10;
/** Behind the barrier the ground must lie about as high as the road: at most so far below and above it (m). */
const LEVEL = [-.6, .4] as const;
/** Places behind the barriers of wide run-off areas where nobody arrives at speed. Street circuits have none. */
function recoveryBays(t: BuiltTrack, f: TrackFrame, tunnels: Tunnels, posts: readonly Post[], site?: Site): Place[] {
  const bays: Place[] = [];
  const wall = (i: number, side: number) => side > 0 ? f.barrierR[i] : f.barrierL[i];
  for (const side of [1, -1] as const) for (let s = 60, last = -Infinity; s < t.length - 60; s += 20) {
    if (s - last < BAY_GAP) continue;
    let room = Infinity;
    for (let d = -8; d <= 20; d += 4) { const i = indexAtS(t, wrapS(t, s + d)); room = Math.min(room, wall(i, side) - t.halfWidth[i] - (side > 0 ? t.kerbRight : t.kerbLeft)[i]); }
    if (room < BAY_ROOM || covered(t, tunnels, s) || (side === t.pit.side && inRangeS(t, s, t.pit.entry - 80, t.pit.exit + 80))) continue;
    // Not on the outside of a bend.
    if (t.corners.some(c => c.direction !== side && inRangeS(t, s, c.startS - 30, c.endS + 70))) continue;
    const i = indexAtS(t, s), at = poseAt(t, s, side * (wall(i, side) + BEHIND));
    if (!f.isClearOfOther(at.x, at.z, 9, i, 60) || posts.some(post => post.side === side && Math.abs(signedDeltaS(t, s + 6, post.s)) < 14)) continue;
    // Not where a stand or a bank is.
    if (site && [-5, -1, 3, 7, 11, 16].some(d => [.6, 2.4, 5].some(off => {
      const here = wrapS(t, s + d), k = indexAtS(t, here), p = poseAt(t, here, side * (wall(k, side) + off)), over = site.heightAt(p.x, p.z) - p.y;
      return over < LEVEL[0] || over > LEVEL[1] || site.taken(p.x, p.z);
    }))) continue;
    bays.push({ ...at, y: site ? site.heightAt(at.x, at.z) + PAD : at.y, s, side });
    last = s;
  }
  return bays;
}
/** The blocks that close the opening. They stand in the line of the barrier, so that it goes on for a car. */
const gate = (t: BuiltTrack, { s, side }: Place, n: number): Block[] => Array.from({ length: 7 }, (_, k) => {
  const here = wrapS(t, s + OPENING[0] + (k + .5) * (OPENING[1] - OPENING[0]) / 7), { min, max } = barrierLimits(t, here, side);
  return { ...poseAt(t, here, (side > 0 ? max : min) + side * (BLOCK.deep / 2 - .1)), s: here, side, corner: GATE + n, tint: k % 2 };
});
/** Blocks that belong to no corner but to bay n have this number plus n. */
export const GATE = 1000;

function marshalPosts(t: BuiltTrack, f: TrackFrame, tunnels: Tunnels): Post[] {
  const posts: Post[] = [];
  const count = Math.max(3, Math.round((t.length - FIRST_POST) / POST_GAP));
  for (let n = 0; n < count; n++) for (let side = (n % 2 ? -1 : 1) as 1 | -1, tries = 0; tries < 8; tries++, side = -side as 1 | -1) {
    // Now this side, now the other, and a little farther on each time.
    const s = wrapS(t, FIRST_POST + n * (t.length - FIRST_POST) / count + 14 * (tries >> 1)), i = indexAtS(t, s);
    if (covered(t, tunnels, s) || (side === f.pitSign && f.inPit[i])) continue;
    const wall = side > 0 ? f.barrierR[i] : f.barrierL[i], at = poseAt(t, s, side * (wall + 1.1));
    if (!f.isClearOfOther(at.x, at.z, 1.6, i, 60)) continue;
    const sector = t.sectorStarts.findLastIndex(start => s >= start);
    posts.push({ ...at, s, side, wall, sector, fenced: !!(t.def.street || f.pitStraight[i]) });
    break;
  }
  return posts;
}

/** Towards the road, and along it, at a place beside it. */
export function directions({ yaw, side }: Place) {
  const road = { x: Math.cos(yaw) * side, z: -Math.sin(yaw) * side }, way = { x: Math.sin(yaw), z: Math.cos(yaw) };
  return { road, way };
}
/** The two marshals of post number `n`: they stand on its step and look half at the cars that come, half at the road. */
export function marshalsOf(post: Place, n: number) {
  const { road, way } = directions(post), yaw = Math.atan2(road.x * .75 - way.x, road.z * .75 - way.z), seed = n * .37 + .13;
  const at = (across: number, along: number) => ({ x: post.x + road.x * across + way.x * along, y: post.y + .475, z: post.z + road.z * across + way.z * along });
  return [{ ...at(.12, -.95), yaw, seed }, { ...at(-.05, .35), yaw: yaw + .35, seed: seed + .51 }] as const;
}

export function furnish(t: BuiltTrack, f: TrackFrame, tunnels: Tunnels, site?: Site): Furniture {
  // The starter stands on the pit wall, or across the road where there is none beside the line.
  const pit = f.pitStraight[0], side = (pit ? t.pit.side : -f.pitSign) as 1 | -1;
  const at = poseAt(t, wrapS(t, 6), side * (pit ? Math.abs(t.pit.wallOffset) + .1 : (side > 0 ? f.barrierR : f.barrierL)[0] + .5));
  const posts = marshalPosts(t, f, tunnels), bays = recoveryBays(t, f, tunnels, posts, site), rows = softBlocks(t, tunnels);
  // Not where a row of blocks already stands.
  const free = bays.filter(bay => !rows.some(b => b.side === bay.side && signedDeltaS(t, bay.s, b.s) > -6 && signedDeltaS(t, bay.s, b.s) < 24));
  return { bays: free, posts, boards: foamBoards(t, tunnels), blocks: [...rows, ...free.flatMap((bay, n) => gate(t, bay, n))], finish: { ...at, y: at.y + (pit ? 1.18 : 1), s: 6, side } };
}
