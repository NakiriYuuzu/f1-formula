/**
 * How a guest shows what the host drives (docs/plans/phase3-online.md §2): the other cars, the safety car, and its own
 * car while the host has it (pit lane, formation, parking). Each is a Follower:
 * - the newest Fix the host sent of it (pose, speed and how both were changing), carried along its arc — speed
 *   changing at `accel`, course at `turn` — to the time on screen, its yaw turning at `spin` (a sliding or spinning
 *   car does not point where it goes). One fix is enough, so a lost snapshot only makes the next one older; when the
 *   host is silent for longer than an arc is good for, a car driving along the Road is taken on along it;
 * - an offset from there to what is drawn. A newer fix moves the car; what was drawn stays where it was and the
 *   offset fades out (RATE, never quicker than makesUp), so a correction shows as a drift of a fraction of a second,
 *   never as a jump and never backwards. Only a car the host put somewhere else (further than it could have driven since
 *   the last fix), one too far off to make it up in a second, or a view time that was set rather than run
 *   (ClientSession), is shown at once.
 * Both stand on the Ground the guest gives it (the road's height under them: the host takes a car's from there too).
 * Pure: no world.
 */
import { SIM_DT } from '../core/defaults';
import { angleDiff, clamp, wrapAngle } from '../core/math';
import type { BuiltTrack } from '../core/types';
import { poseAt, projectToTrack, sampleAt } from '../track/track';

/** A mover as the host had it at one time. */
export interface Fix {
  /** host time (s) */
  time: number;
  x: number;
  /** (which of two roads that cross it is on) */
  y: number;
  z: number;
  yaw: number;
  speed: number;
  /** direction of travel (rad, as yaw) */
  course: number;
  /** change of speed (m/s²), of course and of yaw (rad/s) */
  accel: number;
  turn: number;
  spin: number;
}

export interface Pose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  /** direction of travel (rad, as yaw) */
  course: number;
}

/** A pose put on the ground: at the height of the road under it, on this side of the barrier and going along it there. */
export type Ground = (p: Pose) => Pose;

/** A pose `t` s later, driven along the road as the cars drive it (null: it is not driving along the road). */
export type Road = (p: Pose, t: number) => Pose | null;

/** A fix is carried along its arc at most this far (s) past its time: a host silent for longer leaves its cars standing there. */
export const MAX_CARRY = 0.6;
/** … a car driving along the road by its arc to ARC, then along the road, and stands only after this long (s): the longest stop a
 * host makes up (app/clock.ts), and the round trip its guest is ahead of it. */
export const ROAD_CARRY = 2;
const ARC = 0.25;
/** … and this far back (a view behind the newest fix: a spectator's). */
const MAX_BACK = 0.25;
/** Share of the offset removed per second. */
const RATE = 3;
/** … of a yaw offset larger than SLIDE: the car spun or was hit since the last fix, and a nose turns quicker than a car moves. */
const SPIN_RATE = 8;
/** A fix further from where the last one was heading than this (m) plus what MAX_ACCEL (m/s²) covers in the time
 * between them: the car was put there, not driven. */
const TELEPORT = 3;
const MAX_ACCEL = 60;
/** Below this turn rate (rad/s) the arc is taken as a straight with a slight bend (its closed form divides by the rate). */
const STRAIGHT = 1e-4;
/** A car whose course is further than this (rad) off its yaw is sliding. */
export const SLIDE = 0.15;
/** A sliding car slowing to this speed (m/s) stops sliding and spinning: the physics drives it kinematically below it. */
const GRIPS = 3;

/**
 * A fix carried `t` s along its arc (t < 0: back). A braking car stops, it never reverses; a braking car that slides
 * stops turning on the spot once it is slow enough to grip.
 */
export function carry(f: Fix, t: number): Pose {
  const tt = f.accel < 0 && t > 0 ? Math.min(t, f.speed / -f.accel) : t;
  const sliding = Math.abs(angleDiff(f.yaw, f.course)) > SLIDE && f.speed > GRIPS && f.accel < 0;
  const spun = sliding && t > 0 ? Math.min(tt, (f.speed - GRIPS) / -f.accel) : tt;
  const v = Math.max(0, f.speed + f.accel * tt);
  const dist = f.speed * tt + 0.5 * f.accel * tt * tt;
  const sin0 = Math.sin(f.course);
  const cos0 = Math.cos(f.course);
  let dx: number;
  let dz: number;
  if (Math.abs(f.turn) < STRAIGHT) {
    const side = f.turn * ((f.speed * tt * tt) / 2 + (f.accel * tt * tt * tt) / 3);
    dx = sin0 * dist + cos0 * side;
    dz = cos0 * dist - sin0 * side;
  } else {
    // ∫ (speed + accel·u) · (sin, cos)(course + turn·u) du
    const w = f.turn;
    const sin1 = Math.sin(f.course + w * tt);
    const cos1 = Math.cos(f.course + w * tt);
    const v1 = f.speed + f.accel * tt;
    dx = (f.speed * cos0 - v1 * cos1) / w + (f.accel * (sin1 - sin0)) / (w * w);
    dz = (v1 * sin1 - f.speed * sin0) / w + (f.accel * (cos1 - cos0)) / (w * w);
  }
  return { x: f.x + dx, y: f.y, z: f.z + dz, yaw: wrapAngle(f.yaw + f.spin * spun), speed: v, course: f.course + f.turn * tt };
}

/** The host time a fix of `time` is shown at when the view time is `view` (within what it is carried). */
export const shownTime = (time: number, view: number): number => time + clamp(view - time, -MAX_BACK, ROAD_CARRY);

/** Where the car of a fix is `t` s after it. */
export function reach(fix: Fix, t: number, road?: Road): Pose {
  return (t > ARC && road?.(carry(fix, ARC), t - ARC)) || carry(fix, Math.min(t, MAX_CARRY));
}

/** Slower (m/s), further off the way of the line (rad) or beyond its edge (m) than this a car is not driving along it. */
const DRIVES = 1.5;
const ALONG = 0.35;
const EDGE = 1;
/** How the field changes its speed (m/s²): the brakes, and full throttle from rest falling to nothing at TOP (m/s). */
const BRAKES = 45;
const THRUST = 14;
const TOP = 95;

/**
 * The road one follower drives along: the racing line, as far beside it as the car is, at the share of the line's pace
 * the car has. Not for a car in the pit lane, beside the road, sliding, turned or about to stand; one that was driving along
 * it is off it only at twice the angle, or a car on the brink would be taken to one place and the other by turns. Its last
 * place is the next search's hint: of two roads that cross or run side by side it stays on its own.
 */
export function roadOf(track: BuiltTrack): Road {
  let index: number | undefined;
  let drives = false;
  const line = (s: number): number => sampleAt(track, track.racingLine, s);
  const pace = (s: number): number => sampleAt(track, track.speedProfile, s);
  /** The way the line goes (rad, as yaw: it falls to the right, where the line's offset grows). */
  const way = (s: number): number => poseAt(track, s, 0).yaw - Math.atan((line(s + 2) - line(s - 2)) / 4);
  return (p, t) => {
    const place = projectToTrack(track, p.x, p.z, index, p.y);
    index = place.index;
    const slack = drives ? 2 : 1;
    drives = false;
    if (place.surface === 'pitlane' || Math.abs(place.lateral) > place.halfWidth + EDGE || p.speed < DRIVES) return null;
    if (Math.abs(angleDiff(way(place.s), p.course)) > ALONG * slack || Math.abs(angleDiff(p.yaw, p.course)) > SLIDE * slack) return null;
    drives = true;
    let { s } = place;
    let { speed } = p;
    const beside = place.lateral - line(s);
    const share = Math.min(speed / pace(s), 1.05);
    for (let left = t; left > 1e-9; left -= 1 / 30) {
      const h = Math.min(left, 1 / 30);
      speed += clamp(share * pace(s + speed * h) - speed, -BRAKES * h, Math.max(0, THRUST * (1 - speed / TOP)) * h);
      // (the inside of a bend is shorter than the centre line)
      s += (speed * h) / Math.max(0.3, 1 - (line(s) + beside) * sampleAt(track, track.curvature, s));
    }
    const turned = way(s) - way(place.s);
    const edge = sampleAt(track, track.halfWidth, s) + EDGE;
    return { ...poseAt(track, s, clamp(line(s) + beside, -edge, edge)), yaw: wrapAngle(p.yaw + turned), speed, course: p.course + turned };
  };
}

/** The correction (m/s) a car at `speed` can be drawn to make: never so much that it goes backwards. */
const makesUp = (speed: number): number => clamp(speed / 2, 3, 20);
interface Place {
  x: number;
  z: number;
  yaw: number;
}

/** Where a car is drawn, where it was a step ago, and where the host had it last. */
export interface Drawn extends Place {
  y: number;
  speed: number;
  was: Place;
  fix: Place & { time: number };
}

/** What two cars need between their middles to be clear of each other (m; the parts of physics/hull.ts): nose to tail, a nose that
 * is past the other's gearbox and comes up to its rear tyre, side by side. */
const NOSE_TO_TAIL = 5.41;
const AT_A_WHEEL = 5.04;
const PAST_THE_TAIL = 1.52;
const WIDE = 2;
/** They are eased apart no quicker than this (m/s): a car held back by the one ahead does not jump. */
const EASES = 4;
/** Slower than this (m/s) the one ahead stands: the host has the others driven round it. */
const STANDS = 3;

/** Where `b` is, seen from `a` (m): ahead and to its right. */
function from(a: Place, b: Place): [along: number, across: number] {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const sin = Math.sin(a.yaw);
  const cos = Math.cos(a.yaw);
  return [dx * sin + dz * cos, dx * cos - dz * sin];
}

/** How deep two cars are in one another nose to tail and side by side, the one `along` ahead of the other and `across` beside it (m,
 * < 0: clear of it that way). */
const deep = ([along, across]: [number, number]): [long: number, wide: number] => [
  (Math.abs(across) < PAST_THE_TAIL ? NOSE_TO_TAIL : AT_A_WHEEL) - Math.abs(along),
  WIDE - Math.abs(across),
];

/**
 * Cars carried on each for itself do not drive into one another. They are eased apart (backwards if the host had one behind the
 * other, else the shorter way), unless it has them that deep in each other itself, or the other way round. While it is silent for
 * longer than an arc is good for, they come no deeper at all. `own` (the player's car, predicted) gives way to nobody.
 */
export function keepApart(cars: readonly Follower[], own: Drawn | null, view: number): void {
  const all: readonly (Drawn | Follower)[] = own ? [own, ...cars] : cars;
  all.forEach((a, i) => {
    for (const b of all.slice(i + 1)) {
      if (Math.hypot(b.x - a.x, b.z - a.z) > NOSE_TO_TAIL + WIDE || Math.abs(b.y - a.y) > WIDE) continue;
      const now = from(a, b);
      const [long, wide] = deep(now);
      if (long <= 0 || wide <= 0) continue;
      const had = from(a.fix, b.fix);
      const [hadLong, hadWide] = deep(had);
      const inLine = hadWide > 0 ? hadLong < hadWide : long < wide;
      if (inLine && (had[0] * now[0] < 0 || Math.min(a.speed, b.speed) < STANDS)) continue;
      const way = inLine ? 0 : 1;
      const over = (inLine ? long : wide) - Math.max(0, inLine ? hadLong : hadWide);
      if (over <= 0) continue;
      const silent = view - Math.max(a.fix.time, b.fix.time) > ARC;
      const closed = silent ? Math.max(0, Math.abs(from(a.was, b.was)[way]) - Math.abs(now[way])) : 0;
      // (m, b seen from a)
      const push = Math.sign(now[way]) * Math.min(over, closed + EASES * SIM_DT);
      const x = push * (inLine ? Math.sin(a.yaw) : Math.cos(a.yaw));
      const z = push * (inLine ? Math.cos(a.yaw) : -Math.sin(a.yaw));
      // who is behind waits; two side by side share it
      const first = a === own ? 0 : !inLine ? 0.5 : push > 0 ? 1 : 0;
      if (a !== own) (a as Follower).move(-x * first, -z * first);
      (b as Follower).move(x * (1 - first), z * (1 - first));
    }
  });
}

export class Follower implements Drawn {
  /** the newest fix carried to the view time: where the host most likely has it then */
  at: Pose;
  was: Place;
  /** drawn − at, across the ground */
  private readonly offset = { x: 0, z: 0, yaw: 0 };
  /** … as the last step left it */
  private left = { x: 0, z: 0 };

  constructor(
    public fix: Fix,
    view: number,
    private readonly ground: Ground,
    private readonly road?: Road,
  ) {
    this.at = this.carryTo(view);
    this.was = { x: this.x, z: this.z, yaw: this.yaw };
  }

  get x(): number {
    return this.at.x + this.offset.x;
  }

  get y(): number {
    return this.at.y;
  }

  get z(): number {
    return this.at.z + this.offset.z;
  }

  get yaw(): number {
    return this.at.yaw + this.offset.yaw;
  }

  get speed(): number {
    return this.at.speed;
  }

  /** Drawn so far (m) from where it is, and from there on. */
  move(x: number, z: number): void {
    this.offset.x += x;
    this.offset.z += z;
  }

  /** What is drawn at the view time. */
  get drawn(): Pose {
    const o = this.offset;
    const a = this.at;
    return this.ground({ ...a, x: a.x + o.x, z: a.z + o.z, yaw: wrapAngle(a.yaw + o.yaw) });
  }

  /** A newer fix (older ones are dropped): the arc moves to it, what is drawn stays and fades over. */
  take(fix: Fix, view: number): void {
    const dt = fix.time - this.fix.time;
    if (!(dt > 0)) return;
    const expected = reach(this.fix, dt, this.road);
    const put = Math.hypot(fix.x - expected.x, fix.z - expected.z) > TELEPORT + 0.5 * MAX_ACCEL * dt * dt;
    const was = this.at;
    this.fix = fix;
    this.at = this.carryTo(view);
    // (a view the fix does not reach back to, after a stall of the guest's own: there is no way there to be drawn)
    const missed = fix.time - view > MAX_BACK;
    this.shift(was);
    // (what a fix older than an arc is good for says of now is a guess, and the next one's another: no car is put there)
    const { offset: o, left } = this;
    const lost = view - fix.time <= ARC && Math.hypot(o.x - left.x, o.z - left.z) > makesUp(this.at.speed);
    if (put || missed || lost) this.show();
  }

  /** The view time ran on one step. */
  step(view: number): void {
    this.was = { x: this.x, z: this.z, yaw: this.yaw };
    const keep = Math.exp(-RATE * SIM_DT);
    const o = this.offset;
    const nearer = Math.max(keep, 1 - (makesUp(this.at.speed) * SIM_DT) / Math.hypot(o.x, o.z));
    o.x *= nearer;
    o.z *= nearer;
    o.yaw *= Math.abs(o.yaw) > SLIDE ? Math.exp(-SPIN_RATE * SIM_DT) : keep;
    this.left = { x: o.x, z: o.z };
    this.at = this.carryTo(view);
  }

  /** The view time was set to `view` (not run there): shown where it is then, at once. */
  jump(view: number): void {
    this.at = this.carryTo(view);
    this.show();
  }

  /** Something else was drawn in this one's place until now (the own car as predicted): it goes on from there. */
  resume(drawn: { x: number; z: number }): void {
    this.show();
    this.offset.x = this.left.x = drawn.x - this.at.x;
    this.offset.z = this.left.z = drawn.z - this.at.z;
  }

  /** … it was drawn facing `yaw` (rad) until now, by something that turned it another way (a tumble): likewise. */
  face(yaw: number): void {
    this.offset.yaw = angleDiff(this.at.yaw, yaw);
  }

  /** Shown where the host has it, at once. */
  show(): void {
    const o = this.offset;
    o.x = o.z = o.yaw = 0;
  }

  private carryTo(view: number): Pose {
    return this.ground(reach(this.fix, shownTime(this.fix.time, view) - this.fix.time, this.road));
  }

  private shift(was: Pose): void {
    const o = this.offset;
    o.x += was.x - this.at.x;
    o.z += was.z - this.at.z;
    o.yaw += angleDiff(this.at.yaw, was.yaw);
  }
}
