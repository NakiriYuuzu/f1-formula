/**
 * The stands. Who sits there turns his head with the cars that come by; some get up for them, clap, wave or cheer, and sit down again, each at a moment of
 * his own. How near a car is to a place is told in seconds of the lap, so that a stand rises along with it and a pause holds everybody still.
 */
import type { BuiltTrack, CarRenderState } from '../../../core/types';
import { segmentAt } from '../../../track/loop';
import { projectToTrack } from '../../../track/project';
import { BONES } from '../bones';
import { RISEN, type CrowdPose } from '../poses';
import { BONE_FLOATS, PALETTE_FLOATS } from '../palette';
import { JOINTS, type Figure } from '../skeleton';
import { goals, solve, type Goal } from './body';
import { chance, ease, hump, span } from './math';
import { HANDS, STANCES } from './plan';
import { before, gaze, passing, type Car } from './watch';

/** Places on a stand in one group: they see about the same. */
const GROUP = 32;
/** From this far a car is followed with the eyes (m), and it counts for getting up from so many seconds before until so many after it goes by. */
const REACH = 170, SOON = -5, LATE = 11;
/** The share of a stand that gets up for a car on its own, how much more for a close fight, and for one that stands on the road. */
const ALONE = .1, FIGHT = .4, STOPPED = .55;
/** Seconds to get up and raise the hands, and to sit down again. */
const UP = 2, DOWN = 2.8;

/** What somebody in a stand does at a moment. */
export interface Mood {
  /** 0 sits (or stands, if that is what he does) as ever; 1 has got up; 2 cheers */
  stir: number;
  /** the head to the left (rad) */
  turn: number;
}
/** How somebody waits whose picture from afar shows him cheering. */
export const CALM: Record<CrowdPose, CrowdPose> = { sit: 'sit', lean: 'lean', phone: 'phone', folded: 'folded', stand: 'stand', shelter: 'shelter', umbrella: 'umbrella', wave: 'sit', cheer: 'stand', clap: 'stand', film: 'film' };

interface Near { late: number; moves: number; want: number }
interface Group { x: number; y: number; z: number; /** seconds of the lap */ when: number; /** seconds a metre along the road here */ slow: number; tx: number; tz: number; frame: number; near: Near[]; seen: Float64Array }
const point = new Float64Array(4);

export class Stands {
  private readonly when: Float64Array;
  private readonly lap: number;
  private readonly groups: Group[] = [];
  private readonly hints = new Map<number, number>();
  private readonly runs: (Near & { when: number })[] = [];
  private cars: readonly Car[] = [];
  private time = 0;
  private frame = 0;

  constructor(private readonly track: BuiltTrack, private readonly seats: readonly { x: number; y: number; z: number; yaw: number; seed: number }[]) {
    const { count, spacing, speedProfile } = track;
    this.when = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) this.when[i + 1] = this.when[i] + spacing / Math.max(12, speedProfile[i]);
    this.lap = this.when[count];
  }
  /** Once a frame. */
  follow(cars: readonly CarRenderState[], time: number): void {
    const { track, runs, lap } = this;
    this.cars = cars; this.time = time; this.frame++;
    runs.length = 0;
    for (const car of cars) {
      if (!car.visible || car.ghost || car.surface === 'pitlane') continue;
      const { index, s } = projectToTrack(track, car.x, car.z, this.hints.get(car.carId), car.y), { i, f } = segmentAt(track, s);
      this.hints.set(car.carId, index);
      runs.push({ when: this.when[i] + (this.when[i + 1] - this.when[i]) * f, moves: span(car.speed, 3, 16), want: 0, late: 0 });
    }
    for (const run of runs) {
      let gap = Infinity;
      for (const other of runs) if (other !== run) gap = Math.min(gap, Math.abs(wrapped(other.when - run.when, lap)));
      run.want = STOPPED + (ALONE + FIGHT * (1 - span(gap, .5, 1.6)) - STOPPED) * run.moves;
    }
  }
  private group(i: number): Group {
    const { track, seats, frame, lap } = this, n = Math.floor(i / GROUP);
    let group = this.groups[n];
    if (!group) {
      const { x, y, z } = seats[Math.min(seats.length - 1, n * GROUP + GROUP / 2)], { index } = projectToTrack(track, x, z);
      group = this.groups[n] = { x, y, z, when: this.when[index], slow: 1 / Math.max(12, track.speedProfile[index]), tx: track.tx[index], tz: track.tz[index], frame: -1, near: [], seen: new Float64Array(4) };
    }
    if (group.frame !== frame) {
      group.frame = frame; group.near.length = 0;
      for (const run of this.runs) {
        const late = wrapped(run.when - group.when, lap);
        if (late > SOON && late < LATE) group.near.push({ ...run, late });
      }
      passing(this.cars, group.x, group.y, group.z, REACH, false, group.seen);
    }
    return group;
  }
  /** The mood of whoever sits on a seat. */
  of(i: number, out: Mood): Mood {
    const { x, y, z, yaw, seed } = this.seats[i], { near, seen, ...at } = this.group(i), along = ((x - at.x) * at.tx + (z - at.z) * at.tz) * at.slow;
    const keen = chance(seed, 71), start = -.4 - 2.4 * chance(seed, 72), end = 1.2 + 4.5 * chance(seed, 73);
    out.stir = 0;
    for (const { late, moves, want } of near) {
      const t = late - along, by = moves * Math.min(1, Math.max(0, (t - start) / UP), Math.max(0, 1 - (t - end) / DOWN)) + (1 - moves) * (1 - span(Math.abs(t), 1.5, 3));
      out.stir = Math.max(out.stir, 2 * by * span(want - keen, 0, .08));
    }
    before(seen, x, y, z, yaw, 18, point);
    out.turn = Math.atan2(point[0], point[2]) * point[3] + .55 * gaze(this.time, seed) * (1 - point[3]);
    return out;
  }
}
const wrapped = (t: number, lap: number) => t - lap * Math.round(t / lap);

// The hands of a crowd: a palm that meets the other, one that waves, a fist. Written anew for each.
const palm = (): Goal => ({ on: -1, x: 0, y: 0, z: 0, ax: 0, ay: 0, az: 0, flat: true, close: .1, fx: 0, fy: 0, fz: 0, out: .25 });
const act = [palm(), palm()], hanging = [HANDS.hang, { ...HANDS.hang, x: -HANDS.hang.x, ax: -HANDS.hang.ax }], knees = [HANDS.knee, { ...HANDS.knee, on: HANDS.knee.on - 1, x: -HANDS.knee.x }];
const nothing = new Float64Array(0), at = new Float64Array(2);
/** Height of the hips on a bench of BENCH, and where they are over the feet; the balls of the feet are so far before the seat (m). */
const SEATED = .535, FEET = .46;

/** Gets up from a bench and cheers, see Mood. `sits`: that is how he waits; or else he stands. */
export function cheering(figure: Figure, { stir, turn }: Mood, sits: boolean, time: number, seed: number): void {
  const { body, feet, hands, look } = goals, { stand } = STANCES, up = sits ? Math.min(1, stir) : 1, high = ease(Math.max(0, stir - (sits ? 1 : 0)) / (sits ? 1 : 2)), kind = chance(seed, 74), beat = (rate: number) => Math.sin(2 * Math.PI * (rate * (.92 + .16 * chance(seed, 75)) * time + chance(seed, 76)));
  // First the weight comes over the feet, then he rises.
  const over = ease(up / .75), rise = ease((up - .2) / .8), still = sits ? 0 : FEET - RISEN - stand.feet[0][1];
  body.fill(0);
  body[1] = SEATED + (stand.y - SEATED) * rise; body[2] = sits ? (FEET - .115) * over : RISEN;
  body[4] = -.08 + .11 * rise + .62 * hump(up); body[6] = .12 * (1 - rise) + .3 * hump(up); body[8] = .25 * turn * high;
  for (const i of [0, 1]) { const o = i * 5; feet[o] = i ? -.12 : .12; feet[o + 1] = 0; feet[o + 2] = FEET - still; feet[o + 3] = i ? -.12 : .12; feet[o + 4] = 0; }
  for (const i of [0, 1]) {
    const hand = hands[i], sign = i ? -1 : 1, to = act[i];
    hand.vx = hand.vy = hand.vz = 0; hand.left = hand.taken = undefined;
    const set = (x: number, y: number, z: number, flat: boolean, ax: number, ay: number, az: number, fx: number, fy: number, fz: number) => { to.x = sign * x; to.y = y - 1.22; to.z = z; to.flat = flat; to.close = flat ? .08 : 1; to.ax = sign * ax; to.ay = ay; to.az = az; to.fx = sign * fx; to.fy = fy; to.fz = fz; };
    if (kind < .5) set(.006 + .075 * (.5 + .5 * beat(2.2)), 1.23 + .02 * beat(.31), .33, true, -1, 0, 0, 0, .75, .66);
    else if (kind < .72 && !i) set(.24, .85, .05, false, -.3, 0, .95, 0, 0, 0);
    else if (kind < .72) set(.33 + .15 * beat(.95), 1.76, .16, true, 0, 0, 1, .35 * beat(.95), 1, 0);
    else set(.27, 1.74 + .09 * beat(1.35), .12, false, -1, 0, 0, 0, 1, 0);
    hand.from = high > 0 ? hanging[i] : knees[i]; hand.to = high > 0 ? to : hanging[i]; hand.s = high > 0 ? high : rise;
  }
  goals.rest = 1;
  look[0] = 4 * Math.sin(turn); look[1] = body[1] + .55; look[2] = body[2] + 4 * Math.cos(turn);
  solve(figure, 1, nothing, at);
  for (let o = 0; o < figure.length; o += 8) { figure[o] += at[0]; figure[o + 2] += at[1]; }
}

const TURNING = (['neck', 'head'] as const).map((name, i) => ({ bone: JOINTS.indexOf(name), share: i ? 1 : .45 })), [px, py, pz] = BONES[JOINTS.indexOf('neck')].at;
/** Turns neck and head of a body to the left, in the bones that writePalette() has made. */
export function turnHead(bones: Float32Array, at: number, turn: number): void {
  const n = at + TURNING[0].bone * BONE_FLOATS, x = bones[n], y = bones[n + 1], z = bones[n + 2], w = bones[n + 3];
  // the place of the neck: the turn of its rest, and then the shift
  const ux = y * pz - z * py + w * px, uy = z * px - x * pz + w * py, uz = x * py - y * px + w * pz, a = bones[n + 4], b = bones[n + 5], c = bones[n + 6], d = bones[n + 7];
  const nx = px + 2 * (y * uz - z * uy + w * a - d * x + y * c - z * b), nz = pz + 2 * (x * uy - y * ux + w * c - d * z + x * b - y * a);
  for (const { bone, share } of TURNING) {
    const o = at + bone * BONE_FLOATS, half = turn * share / 2, sin = Math.sin(half), cos = Math.cos(half);
    // about the line up through it: t = p - R p, half of it times the turn
    const tx = nx - (nx * Math.cos(2 * half) + nz * Math.sin(2 * half)), tz = nz - (nz * Math.cos(2 * half) - nx * Math.sin(2 * half));
    const ex = .5 * (tx * cos - tz * sin), ez = .5 * (tz * cos + tx * sin);
    const [qx, qy, qz, qw, rx, ry, rz, rw] = bones.subarray(o, o + 8);
    bones[o] = cos * qx + sin * qz; bones[o + 1] = cos * qy + sin * qw; bones[o + 2] = cos * qz - sin * qx; bones[o + 3] = cos * qw - sin * qy;
    bones[o + 4] = cos * rx + sin * rz + ex * qw - ez * qy; bones[o + 5] = cos * ry + sin * rw + ez * qx - ex * qz;
    bones[o + 6] = cos * rz - sin * rx + ez * qw + ex * qy; bones[o + 7] = cos * rw - sin * ry - ex * qx - ez * qz;
  }
}
/** The bones at `at` go over to those at `to`, which lie near them. */
export function mingle(bones: Float32Array, at: number, to: number, share: number): void {
  for (let b = 0; b < PALETTE_FLOATS; b += BONE_FLOATS) {
    let dot = 0, long = 0;
    for (let k = 0; k < 4; k++) dot += bones[at + b + k] * bones[to + b + k];
    const s = dot < 0 ? -share : share, r = 1 - share;
    for (let k = 0; k < BONE_FLOATS; k++) bones[at + b + k] = r * bones[at + b + k] + s * bones[to + b + k];
    for (let k = 0; k < 4; k++) long += bones[at + b + k] ** 2;
    long = 1 / Math.sqrt(long);
    for (let k = 0; k < BONE_FLOATS; k++) bones[at + b + k] *= long;
  }
}
