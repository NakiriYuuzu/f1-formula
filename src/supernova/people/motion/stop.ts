/**
 * A change of four wheels, written for a stop of 2.0 s after the clock that .audit/film/look-people/PITSTOP.md collects. Everybody and
 * everything moves on that one script; a longer stop puts pauses into it where all hands of a corner are at rest, so a hand is never slower
 * or faster. Metres, seconds since the car stands; x left of the car, z forward from its middle, y above the ground.
 */
import type { Figure } from '../skeleton';
import { THING_FLOATS } from './body';
import { chance, Curve, excess, qBody, qMix, qMul, qVector, span } from './math';
import type { PitWork } from '../../../core/types';
import { Jobs } from './jobs';
import { grip, HANDS, legs, nearest, PACE, Plan, press, stance, swapped, type Stance } from './plan';

/** Length of the script (s); the rules allow no shorter change of tyres. */
export const SCRIPT = 2;
/** All done, before the jacks go: here everybody holds still, as at 0, when the car just stands and hands are ready. */
const DONE = 1.7;
/** The jacks go this long before the car does: the rules ask for 0.2 s. */
const DROP = 1.8;
/** Moments at which a corner may be stuck, the gun on the nut: it does not come loose, or does not bite. Front; the rear is a little later. */
const STUCK = [.26, 1.34], LATE = .09;
/** What the jacks lift the axles (m), and by how much the wheels come down on their springs meanwhile. */
const LIFT = .055;
export const DROOP = .014;
const G = 9.81;
/** The crew starts from the garage this long before the car stands, and is back at this moment of the script. */
export const CALL = 15.5, AWAY = 14;

export const FRONT = 0, REAR = 2;
/** Where the wheels are, standing on the ground: x of the middle, z, camber, radius. The left one of each axle. */
export const AXLES = [{ x: .8475, z: 1.8, camber: 3 * Math.PI / 180 }, { x: .7975, z: -1.8, camber: 1.75 * Math.PI / 180 }];
export const RADIUS = .36;
/** Half the width of the tyres, about the middle of the wheel */
const TREAD = [[-.2075, .1525], [-.2025, .2025]];

/** The things a group handles, in the order of its array. */
export const CAR = 0, HUB = 1, OLD = 2, NEW = 3, GUN = 4, TOOL = 5;
export const FRONT_BASE = 1, FRONT_HANDLE = 2, REAR_BASE = 3, REAR_HANDLE = 4, FRONT_ARM = 5, REAR_ARM = 6;
/** What is exchanged or worked with besides: the old nose or rear wing, the new one, and a point that a hand works at. */
export const NOSE_OLD = 7, NOSE_NEW = 8, TAIL_OLD = 9, TAIL_NEW = 10, WORK = 11;
const THINGS = 12;
/** While other work is done, or a penalty is served, nobody moves for the wheels: the clock stands here until the change is this near (s). */
export const HELD = -1.3;

/** Where a stop is: `u` seconds since the car stands (negative while it comes), the length of its change of tyres, and a time that never stops. */
export interface Clock {
  u: number; length: number; live: number;
  /** what is done before the wheels at the moment: seconds into it, and how long it takes */
  job?: { kind: PitWork['kind']; t: number; seconds: number; corner: number };
  /** the second of the exchange of a nose, of a rear wing: negative before it begins, running on after it */
  nose?: number; tail?: number;
}
/** Somebody who does something else than the change of wheels asks of him, and where on that plan he is. */
export interface Act { plan: Plan; time: number }

export interface Member { plan: Plan; group: number; /** -1: written for the left side, seen in a mirror */ side: 1 | -1 }

/** The height of the axles over the time of the script, and the dip of the springs afterwards. */
export function raised(t: number, rear: boolean): number {
  if (t < DROP) return LIFT * (rear ? span(t, .14, .42) : span(t, .04, .28));
  const fall = t - DROP, down = Math.sqrt(2 * LIFT / G);
  if (fall < down) return LIFT - G / 2 * fall * fall;
  const s = fall - down, w = 38;
  return -G * down / w * Math.exp(-.42 * w * s) * Math.sin(w * s);
}
/** Where on the script a stop is that has waited `wait` seconds with everything done, after `stuck` seconds at `at`. */
export function scripted(u: number, length: number, at = 0, stuck = 0): number {
  if (u <= at) return u;
  if (u < at + stuck) return at;
  const t = u - stuck, wait = length - SCRIPT - stuck;
  return t <= DONE ? t : t < DONE + wait ? DONE : t - wait;
}

const q0 = new Float64Array(4), q1 = new Float64Array(4), v = new Float64Array(3), row = new Float64Array(8), root = new Float64Array(4);
/** A thing at x, y, z, turned about the vertical, tipped about its long axis z, rolled about x. */
export function put(things: Float64Array, at: number, x: number, y: number, z: number, yaw: number, tilt: number, spin: number): void {
  const o = at * THING_FLOATS;
  things[o] = x; things[o + 1] = y; things[o + 2] = z;
  qBody(q0, 0, yaw, 0, tilt); qVector(q1, 0, spin, 0, 0); qMul(q0, 0, q0, 0, q1, 0);
  things.set(q0, o + 3);
}
/** From where it is now to where it belongs in the axes of a walking man: `s` of the way. */
export function carried(things: Float64Array, at: number, plan: Plan, t: number, x: number, y: number, z: number, yaw: number, tilt: number, spin: number, s: number): void {
  if (s <= 0) return;
  const o = at * THING_FLOATS, a = things[o], b = things[o + 1], c = things[o + 2];
  things.copyWithin(THINGS * THING_FLOATS, o, o + THING_FLOATS);
  plan.root(t, root);
  const cos = Math.cos(root[2]), sin = Math.sin(root[2]);
  put(things, at, root[0] + x * cos + z * sin, y, root[1] + z * cos - x * sin, root[2] + yaw, tilt, spin);
  if (s >= 1) return;
  things[o] = a + (things[o] - a) * s; things[o + 1] = b + (things[o + 1] - b) * s; things[o + 2] = c + (things[o + 2] - c) * s;
  qMix(things, o + 3, things, THINGS * THING_FLOATS + 3, things, o + 3, s);
}

/** The way a wheel rolls before a man, as its turn (rad). */
export function rolling(plan: Plan, from: number, to: number): Curve {
  const keys: number[][] = [];
  let way = 0;
  plan.root(from, root);
  let x = root[0], z = root[1];
  for (let t = from; t < to + .001; t += .1) {
    plan.root(t, root);
    way += Math.hypot(root[0] - x, root[1] - z);
    [x, z] = root;
    keys.push([t, way / RADIUS]);
  }
  return new Curve(keys.map(([t, a]) => [t, a - way / RADIUS]));
}

/** Where a man on his way is, and the wheel he may roll (none: NaN), every TICK from FIRST on: x, z, x, z. */
type Way = Float32Array;
const FIRST = -14, TICK = .1, TICKS = 300;
/** He sets out at `a` and is there at `b`. wheel: one beside him, on his left or right (-1). yaw: he has turned this way at `end`, with that before him. */
function way(a: number, b: number, x0: number, z0: number, x1: number, z1: number, wheel: number, yaw?: number, end = b): Way {
  const out = new Float32Array(TICKS * 4), k = 1 / Math.hypot(x1 - x0, z1 - z0), dx = (x1 - x0) * k, dz = (z1 - z0) * k;
  for (let n = 0, o = 0, i = 1; n < TICKS; n++, o += 4) {
    const s = Math.max(0, Math.min(1, (FIRST + n * TICK - a) / (b - a)));
    while (s > PACE[i][0]) i++;
    const [u, v] = PACE[i - 1], [w, y] = PACE[i], share = v + (y - v) * (s - u) / (w - u);
    out[o] = x0 + (x1 - x0) * share; out[o + 1] = z0 + (z1 - z0) * share;
    if (!wheel || (yaw === undefined && FIRST + n * TICK < a - .6)) { out[o + 2] = NaN; continue; }
    const t = FIRST + n * TICK, along = Math.atan2(dx, dz), facing = along + (yaw === undefined ? 0 : (nearest(yaw, along) - along) * span(t, b, end));
    const before = yaw === undefined ? 0 : span(t, end - 1.1, end - .3), ahead = ROLL + (AHEAD - ROLL) * before, beside = BESIDE * wheel * (1 - before);
    out[o + 2] = out[o] + ahead * Math.sin(facing) + beside * Math.cos(facing); out[o + 3] = out[o + 1] + ahead * Math.cos(facing) - beside * Math.sin(facing);
  }
  return out;
}
/** How far two of them get into each other (m). */
function clash(p: Way, q: Way): number {
  let worst = 0;
  for (let o = 0; o < p.length; o += 4) for (let i = 0; i < 4; i += 2) for (let j = 0; j < 4; j += 2) {
    const dx = p[o + i] - q[o + j], dz = p[o + i + 1] - q[o + j + 1], room = i + j ? .84 : .68, d = dx * dx + dz * dz;
    if (d < room * room) worst = Math.max(worst, room - Math.sqrt(d));
  }
  return worst;
}

const HALF = Math.PI / 2;
/** From the man at a jack to its wheels: front, rear. */
const PULL = [1.17, 1.26];
/** The handle of the front jack turns so far to the garage while the car is up (rad). */
const SWIVEL = .85;
/** A spot of the tread: `a` from the top towards the front (rad), `x` across. The palm on it. */
const tread = (on: number, a: number, x: number) => press(on, x, RADIUS * Math.cos(a), RADIUS * Math.sin(a), 0, -Math.cos(a), -Math.sin(a), { close: .2 });
/** Where a man has the wheel: before him, ready to take it up; and beside and a little before him while it rolls. */
export const AHEAD = .8;
const BESIDE = .53, ROLL = .45;

/** Where everyone waits in the garage, between its door and the cabinets: the row, and where along it (m). Those of the lane's side, those of the other, each gun, off and on in front, the same at the rear, who steadies and
 *  who sets the wing; and those of the middle, in the order of PitCrew.people. Found by trying: so they get into each other's way the least. */
export const HOMES = {
  lane: [[2, -2.2], [0, -1.1], [1, -2.2], [1, 0], [1, 1.1], [0, 0], [0, -2.2], [0, 1.1]],
  other: [[2, 3.3], [2, 2.2], [2, -4.4], [2, -3.3], [2, -1.1], [1, 4.4], [2, 1.1], [2, 0]],
  middle: [[0, 3.3], [0, 2.2], [0, 4.4], [0, -3.3], [2, 4.4], [0, -4.4]],
};

/** Somebody may have more than one: another for the time that he does something else. */
interface Went { who: number; way: Way; job?: string }
interface Corner { gunner: Plan; off: Plan; on: Plan; old: Curve; fresh: Curve; gun: Curve; coming: Curve; going: Curve; /** when the old wheel is there */ home: number; late: number; axle: typeof AXLES[number] }

export class PitCrew {
  readonly people: Member[] = [];
  readonly groups = Array.from({ length: 7 }, () => new Float64Array((THINGS + 1) * THING_FLOATS));
  readonly times = new Float64Array(7);
  /** what the front and the rear axle are lifted by (m), and how far the wheels hang */
  front = 0; rear = 0;
  /** of each corner: 0 the old wheel is on its hub, 1 none is, 2 the new one is */
  readonly fitted = new Uint8Array(4);
  /** turn of the guns' sockets (rad) */
  readonly sockets = new Float64Array(4);
  private readonly corners: Corner[] = [];
  private clock: Clock = { u: -100, length: SCRIPT, live: 0 };

  /** lane: the side (x) on which the pit lane runs; garage: from the middle of the box to the door (m). */
  constructor(readonly seed: number, readonly lane: 1 | -1, readonly garage: number) {
    // One stays in the garage and brings a rear wing if one is asked for; one is back early if there is an old nose to take home.
    for (const who of [14, 21]) {
      const { x, z } = this.home(who, 1, 4), there = { who, way: way(0, 1, x, z, x, z + .01, 0) };
      this.homeward.push(there);
      if (who === 21) this.ways.push(there);
    }
    for (let c = 0; c < 4; c++) this.corner(c);
    this.jacks();
    for (const side of [1, -1] as const) this.flank(side);
    this.person(21, 1, 4);
    this.jobs = new Jobs(this);
    for (const { plan, group } of this.people) plan.settle(u => { this.set({ u, length: SCRIPT, live: 0 }); return this.groups[group]; });
  }
  private readonly jobs: Jobs;
  /** what the men do who have other work than the wheels, by their number */
  acts: readonly (Act | undefined)[] = [];

  /** Somebody of the crew, written for `side`. */
  private person(place: number, side: 1 | -1, group: number): Plan {
    const plan = new Plan(chance(this.seed, 100 + place), this.home(place, side, group));
    this.people.push({ plan, group, side });
    return plan;
  }
  private home(place: number, side: 1 | -1, group: number): Stance {
    const r = (n: number) => chance(this.seed, place * 3 + n) - .5, own = side === this.lane ? HOMES.lane : HOMES.other;
    const [row, along] = group === 4 ? HOMES.middle[place === 21 ? 5 : place - 12] : own[place < 12 ? Math.floor(place / 6) * 3 + place % 3 : 6 + (place + 1) % 2];
    return stance('stand', -this.lane * side * (this.garage + .3 + row * .95 + r(0) * .1), along + r(1) * .06, side * (this.lane * HALF + r(2) * .7));
  }
  /** Out to his post at a jog, there at `t` or a little earlier. */
  out(plan: Plan, t: number, to: Stance, wheel = 0): Plan {
    const [a, b] = this.free(this.ways, plan, to, 1.1 + Math.hypot(to.x - plan.here.x, to.z - plan.here.z) / 2.3, t, -.15, wheel);
    return plan.go(a, b, to);
  }
  /** Back to where he came from, at a walk from `t` on or a little later. A plan that began `shift` earlier than the change of wheels has its own clock. */
  back(plan: Plan, t: number, wheel = 0, shift = 0): number {
    // A wheel stays where it has rolled to, and he turns round without it.
    const { first, here } = plan, to = wheel ? { ...first, yaw: Math.atan2(first.x - here.x, first.z - here.z) } : first, time = 1.2 + Math.hypot(to.x - here.x, to.z - here.z) / 1.7;
    const [a, b] = this.free(this.homeward, plan, to, time, t + time, .15, wheel).map(at => at + shift);
    plan.go(a, b, to);
    if (wheel) plan.hands(b, b + .5, HANDS.hang).go(b + .1, b + 1, first);
    plan.look(a, a + .7, -1, 0, -.15, 4);
    return b;
  }
  /** Home with something before the wheels are changed, past the others at their posts. */
  retire(plan: Plan, t: number): number {
    const to = { ...plan.first, yaw: Math.PI / 2 * -this.lane }, time = 1 + Math.hypot(to.x - plan.here.x, to.z - plan.here.z) / 1.8, [a, b] = this.free(this.ways, plan, to, time, t + time, .15, 0);
    plan.go(a, b, to);
    return b;
  }
  /** The exchange that is planned at the moment, and who has other ways out and home in it than for the wheels alone. */
  other: { job?: string; out: readonly number[]; home: readonly number[] } = { out: [], home: [] };
  private meets(ways: Went[], who: number, { who: him, job }: Went): boolean { return him !== who && (job ? job === this.other.job : !this.other[ways === this.ways ? 'out' : 'home'].includes(him)); }
  private readonly ways: Went[] = [];
  private readonly homeward: Went[] = [];
  /** When to go so as to run into nobody who goes already: from the moment asked for in small steps to another. */
  private free(ways: Went[], plan: Plan, to: Stance, time: number, end: number, step: number, wheel: number): readonly [number, number] {
    const who = this.people.findIndex(p => p.plan === plan || p.plan.first === plan.first), { side } = this.people[who], { here } = plan;
    let best: Way | undefined, least = Infinity, there = end;
    for (let i = 0; i < 40 && least > 0; i++) {
      // later and earlier by turns where one may; nobody leaves before the car has
      const by = step < 0 ? i * step : (i % 2 ? (i + 1) / 2 : -i / 2) * step;
      if (step > 0 && end + by - time < 2.85) continue;
      const [, a, b] = legs(end + by - time, end + by, here, to), path = way(a, b, here.x * side, here.z, to.x * side, to.z, wheel * side, wheel && step < 0 ? to.yaw * side : undefined, end + by);
      let sum = 0;
      for (const other of ways) if (this.meets(ways, who, other) && (sum += clash(path, other.way)) >= least) break;
      if (sum < least) { best = path; least = sum; there = end + by; }
    }
    ways.push({ who, way: best!, job: this.other.job });
    return [there - time, there];
  }

  private corner(c: number): void {
    const side = c % 2 ? -1 : 1, rear = c > 1, axle = AXLES[rear ? 1 : 0], lane = side === this.lane, late = rear ? LATE : 0;
    const place = c * 3, z = axle.z, high = RADIUS + LIFT - DROOP;
    const j = (n: number, by: number) => (chance(this.seed, c * 17 + n) - .5) * 2 * by;
    // A little early or late, everyone in his own way. The things below go by the same moments as the hands.
    const g = late + j(0, .025), o = late + j(1, .02);

    const gunner = this.person(place, side, c), kneel = { ...stance('kneel', 2.04 + j(2, .03), z - .02, -HALF), lean: .26, bend: .2 };
    this.out(gunner, -2.5 + j(3, .1), stance('ready', 2.16, z - .3, -HALF)).go(-2.35, -1.6 + j(4, .08), kneel)
      .look(-3, -2.5, GUN).shift(-.35, .05 + (rear ? .08 : 0), { x: kneel.x - .06, lean: .36 })
      .shift(g + .29, g + .5, { x: kneel.x + .06, lean: .2, twist: -.1 }).shift(g + .84, g + 1.07, { x: kneel.x - .06, lean: .36, twist: 0 })
      .shift(g + 1.38, DONE - .02 + late * .1, { x: kneel.x + .06, lean: .18, bend: .12 });
    gunner.go(2.02 + j(5, .03), 2.72 + j(6, .1), stance('ready', lane && !rear ? 2.62 : 2.4, z - .02, -HALF, { y: .9 }), true);
    gunner.look(1.5, 1.7, CAR, .3, .5, -2.4 * -1).look(2.3, 2.8, -1, 0, -.1, 3);
    const gunKeys = [[-1.7, 1.34, 0, .05], [rear ? -.02 : -.32, 1.30, 0, 0], [rear ? .02 : -.03, rear ? 1.24 : 1.04, 0, 0], [g + .075, .93, 0, 0], [g + .30, .93, 0, 0], [g + .50, 1.49, .06, -.02], [g + .84, 1.49, .05, -.02],
      [g + 1.07, .93, 0, 0], [g + 1.38, .93, 0, 0], [g + 1.6, 1.44, .09, -.07]];
    const pistol = grip(GUN, 0, -.085, -.262, 0, .97, -.24, { close: 1 });
    const cradle = press(GUN, .01, -.045, -.15, -.25, .968, 0, { close: .5 });
    gunner.hand(1, -100, -99, pistol).hand(0, -100, -99, cradle);
    gunner.hand(0, g + 1.33, DONE - .015, HANDS.done).hand(0, 2.25 + j(7, .08), 2.6 + j(7, .08), cradle);

    const off = this.person(place + 1, side, c), wait = stance('stoop', 1.62, z - 1.14 + j(8, .04), -.5, { y: .84, lean: .5, bend: .36, idle: .5 });
    this.out(off, -2.4 + j(9, .1), wait).look(-3, -2.4, HUB)
      .go(-.24, .14 + late, stance('stoop', 1.40, z - .95, -.36))
      .go(o + .42, o + .96, stance('stoop', 1.74, z - 1.62, -.32, { y: .74 }))
      .shift(o + .96, o + 1.32, { y: .72, z: z - 1.7, lean: .95, bend: .48 })
      .shift(o + 1.36, DONE - .01, { y: .78, lean: .84 });
    off.hands(-100, -99, HANDS.reach).look(-.3, 0, HUB).look(o + .5, o + .8, OLD).look(1.5, DONE - .02, CAR, .4, .5, z);
    const top = tread(OLD, -.7, .06), low = tread(OLD, -1.45, .02);
    off.hand(0, -.2 + late, .19 + late, top, [0, .08, .06]).hand(1, -.2 + late, .17 + late, low);
    // laid down, his palms keep it there
    const rests = (y: number) => press(OLD, TREAD[+rear][0], y, -.27, 1, 0, 0);
    off.hand(0, o + 1.33, DONE - .02, rests(.13), [0, .1, 0]).hand(1, o + 1.33, DONE - .02, rests(-.13), [0, .1, 0]);
    const x = lane && !rear ? 1.98 : 1.8, flat = [o + 1.31, x, .1, z - .84, -.46, -HALF];
    const old = new Curve([[o + .32, axle.x - Math.sin(axle.camber) * RADIUS, high, z, 0, axle.camber], [o + .50, 1.15, high + .005, z - .07, -.03, 0], [o + .66, 1.27, high + .01, z - .48, -.18, -.06],
      [o + .88, 1.46, .43, z - .82, -.40, -.36], flat]);

    const on = this.person(place + 2, side, c), out = rear && !lane ? .36 : 0, hold = stance('stoop', 2.0 + out, z + 1.32, -2.36, { y: .82, lean: .56, bend: .42, idle: .3 });
    this.fetch(c, on, hold);
    on.go(o + .27, o + .78, stance('stoop', 1.68, z + .93, -2.45, { y: .74 }))
      .look(o + .1, o + .35, HUB)
      .shift(o + .80, o + 1.05, { x: 1.56, z: z + .87, lean: .86 })
      .go(o + 1.24, DONE - .02, stance('ready', rear ? 1.95 : 1.82, z + (rear ? 1.02 : 1.15), -2.3, { y: .84, lean: .32 }));
    on.hands(o + 1.14, DONE - .02, HANDS.ready, HANDS.ready, [.08, .05, 0]).look(1.4, DONE - .02, CAR, .5, .6, z);
    const wx = hold.x + Math.sin(hold.yaw) * AHEAD, wz = hold.z + Math.cos(hold.yaw) * AHEAD, turned = hold.yaw + Math.PI;
    const fresh = new Curve([[o + .28, wx, RADIUS, wz, turned, 0, 0], [o + .5, (rear ? 1.36 : 1.3) + out * .55, .395, z + .68, .5, 0, -.1], [o + .68, 1.25, high, z + .34, .2, 0, -.24], [o + .84, 1.2, high, z + .015, 0, axle.camber * .5, -.32],
      [o + 1.05, axle.x - Math.sin(axle.camber) * RADIUS, high, z, 0, axle.camber, 0]]);

    // Away: back from the car, then to the garage; the old wheel is stood up and rolled home, the lane side goes round behind.
    const away = lane && !rear ? 1.0 : .45;
    off.go(2.02, 2.5, stance('stoop', x + .06, z - 1.62, -.25, { y: .72, lean: .88, bend: .5 })).go(2.6, 3.3, stance('stoop', x - .1, z - 1.55, -.2, { y: .82, lean: .4 }));
    on.go(1.98, 2.62, stance('ready', rear ? 2.7 : 1.9 + away, z + (rear ? .74 : 1.12), -2.2, { y: .9, lean: .12 }), true);
    on.hands(2.3, 2.9, HANDS.hang).look(2.2, 2.7, -1, 0, -.1, 4);
    off.hand(0, 2.1, 2.5, top, [0, .1, 0]).hand(1, 2.45, 2.9, HANDS.hang).look(2.2, 2.6, OLD);
    const leave = 3.3 + (lane ? .7 : 0) + j(12, .2);
    this.back(on, leave); this.back(gunner, leave + .2);
    const home = this.back(off, leave + .1, 1);
    this.corners.push({ gunner, off, on, old, fresh, gun: new Curve(gunKeys), coming: rolling(on, -CALL, -2), going: rolling(off, 3.3, home), late, axle, home });
  }

  /** Rolls a new wheel out to where he waits. */
  fetch(c: number, on: Plan, hold: Stance): Plan {
    const there = this.out(on, -2.2, hold, -1).end;
    this.brought.set(on, there);
    return on.look(-10, -9, NEW).look(-2.4, -1.9, CAR, .9, .4, AXLES[+(c > 1)].z).hand(0, there - .9, there - .2, tread(NEW, 1.2, -.03)).hand(1, -100, -99, tread(NEW, .35, .04));
  }
  /** when each of them is there with it */
  private readonly brought = new Map<Plan, number>();

  /** The men at the jacks, the two who stand by with another jack, and the one who lets the car go. */
  private jacks(): void {
    const s = -this.lane as 1 | -1, bar = (on: number, at: number, w = .2) => [grip(on, -w, 0, at, 1, 0, 0), grip(on, w, 0, at, -1, 0, 0)] as const;
    const front = this.person(12, 1, 4), [l, r] = bar(FRONT_HANDLE, 1.15);
    this.out(front, -2.6, stance('ready', 0, 3.33 + PULL[0], Math.PI, { y: .88, lean: .16 })).hand(0, -100, -99, l).hand(1, -100, -99, r)
      .look(-3, -2, CAR, 0, .3, 3).shift(.02, .29, { y: .76, lean: .46, z: 4.44, bend: .3 }).shift(.42, .7, { y: .8, lean: .4 })
      .go(.8, 1.36, stance('ready', s * Math.sin(SWIVEL) * PULL[0], 3.33 + Math.cos(SWIVEL) * PULL[0], Math.PI + s * SWIVEL, { y: .86, lean: .26 }))
      .go(1.82, 2.62, stance('ready', s * 2.3, 4.5, Math.PI + s * 1.15, { y: .86, lean: .12 }), true)
      .look(2.3, 2.8, -1, 0, -.1, 5);
    this.back(front, 3.5);
    const rear = this.person(13, 1, 4), [a, b] = [bar(REAR_HANDLE, 1.3)[1], bar(REAR_HANDLE, 1.3)[0]];
    this.out(rear, -2.8, stance('ready', s * 1.55, -4.25, 0, { y: .9, lean: .12 })).hand(0, -100, -99, { ...a, ax: -1 }).hand(1, -100, -99, { ...b, ax: 1 })
      .look(-3, -2, CAR, 0, .3, -2.4).go(-.74, .06, stance('ready', 0, -2.72 - PULL[1], 0, { y: .88, lean: .3 }), true)
      .shift(.12, .43, { y: .76, lean: .18, z: -2.8 - PULL[1], bend: .24 }).shift(.5, .8, { z: -2.72 - PULL[1] }).go(1.84, 2.4, stance('ready', 0, -4.5, 0, { y: .9, lean: .06 }), true)
      .look(2.2, 2.8, -1, 0, -.1, 5);
    this.back(rear, 3.4);
    const spare = this.person(14, 1, 4), second = this.person(15, 1, 4), release = this.person(16, 1, 4);
    this.back(this.out(spare, -2.4, stance('stand', s * 2.7, 5.4, Math.PI + s * .5)), 3.2);
    this.back(this.out(second, -2.4, stance('stand', s * 2.4, -5.6, -s * .4)), 3.2);
    this.out(release, -1.9, stance('stand', s * 3.1, 2.55, -s * 1.1)).hands(-3, -2.4, HANDS.ready).look(-2.5, -2, CAR, 0, .4, 1.8).look(.6, .9, -1, -s * .4, -.1, -.6 * -1).look(1.4, 1.65, CAR, 0, .4, 1.8)
      .hand(s > 0 ? 1 : 0, 1.86, 2.2, HANDS.up).hands(2.7, 3.2, HANDS.hang, HANDS.hang, [0, 0, .25]);
    this.back(release, 3.1);
  }

  /** Between and ahead of the wheels of one side: who steadies the car, and who sets the front wing. */
  private flank(side: 1 | -1): void {
    const lane = side === this.lane, group = side > 0 ? 5 : 6, j = (n: number, by: number) => (chance(this.seed, group * 31 + n) - .5) * 2 * by;
    const steady = this.person(side > 0 ? 17 : 19, side, group);
    this.out(steady, -1.75 + j(0, .05), stance('ready', 2.9, .25, -HALF)).hands(-100, -99, HANDS.ready).look(-3, -2, CAR, .1, .8, 0)
      .go(-1.13, -.04 + j(1, .03), swapped(stance('lunge', 1.2, -.03, -HALF - .1)), true)
      .hand(0, -.36, .1 + j(2, .02), press(CAR, .318, .80, .22, -.93, -.2, 0, { fx: 0, fy: .5, fz: .4 })).hand(1, -.36, .08 + j(3, .02), press(CAR, .125, .955, -.27, -1, 0, 0))
      .hands(1.84, 2.24, HANDS.ready).go(1.84, 2.4, stance('ready', 1.52, -.36, -HALF + .3, { y: .9 }), true).hands(2.5, 3, HANDS.hang)
      .look(2.1, 2.6, -1, 0, -.1, 4);
    this.back(steady, 2.5 + (lane ? .7 : 0));
    const wing = this.person(side > 0 ? 18 : 20, side, group), at = stance('kneel', 1.36, 3.5, -2.45, { lean: .24, bend: .28 });
    const driver = grip(TOOL, 0, -.07, -.46, 0, .97, -.24), aside = stance('ready', 2.0, 3.7, -2.2, { y: .9, lean: .14 });
    this.out(wing, -2.85 + j(4, .1), stance('ready', 1.3, 4.3, -2.45)).go(-2.6, -1.5, at).hand(1, -100, -99, driver).hands(-3, -3 + .4, HANDS.ready, driver)
      .look(-2, -1.6, TOOL).shift(-.05, .2, { lean: .46 }).shift(.86, 1.06, { lean: .2 }).go(1.06, DONE - .02, aside, true)
      .go(1.98, 2.5, { ...aside, x: lane ? 2.6 : 2.3 }, true).look(1.3, 1.6, CAR, .5, .4, 2).hands(2.7, 3.2, HANDS.hang, driver);
    this.back(wing, 3.2 + (lane ? .7 : 0));
  }

  /** Sets every thing for a moment. Then the people can be posed, in any order. */
  set(clock: Clock): void {
    this.jobs.prepare(clock);
    this.clock = clock;
    const { u, length } = clock, slack = Math.max(0, length - SCRIPT);
    const centre = scripted(u, length);
    this.times.fill(centre);
    // One corner has the trouble that makes a stop long.
    const bad = Math.floor(chance(this.seed + length, 5) * 4), which = chance(this.seed + length, 6) < .45 ? 0 : 1, stuck = slack * (.55 + .4 * chance(this.seed + length, 7));
    this.front = raised(centre, false); this.rear = raised(centre, true);
    this.jobs.choose(clock, centre);
    for (let c = 0; c < 4; c++) {
      const late = c > 1 ? LATE : 0, t = this.times[c] = c === bad ? scripted(u, length, STUCK[which] + late, stuck) : centre;
      this.setCorner(c, t);
    }
    const middle = (this.front + this.rear) / 2, pitch = -(this.front - this.rear) / (AXLES[0].z - AXLES[1].z);
    for (const g of this.groups) { g[0] = 0; g[1] = middle; g[2] = 0; qBody(g, 3, 0, pitch, 0); }
    this.setJacks(centre);
    for (const side of [1, -1] as const) this.setFlank(side, centre);
    this.jobs.set(clock);
  }
  /** height of a hub, the wheel standing or hanging */
  private hub(rear: boolean): number { return RADIUS + excess((rear ? this.rear : this.front) - DROOP, .012); }

  private setCorner(c: number, t: number): void {
    const { gun, old, fresh, on, off, gunner, coming, going, axle, home } = this.corners[c], things = this.groups[c], rear = c > 1, y = this.hub(rear), high = RADIUS + LIFT - DROOP;
    const hubX = axle.x - Math.sin(axle.camber) * RADIUS;
    put(things, HUB, hubX, y, axle.z, 0, axle.camber, 0);
    this.fitted[c] = t <= old.start ? 0 : t < fresh.end ? 1 : 2;
    old.read(t, row);
    if (t <= old.start) row[1] = y;
    else {
      // it touches the ground with its lowest edge
      const edge = RADIUS * Math.abs(Math.cos(row[4])) + (row[4] < 0 ? TREAD[+rear][1] : -TREAD[+rear][0]) * Math.abs(Math.sin(row[4]));
      row[1] = edge + excess(row[1] - edge, .01);
    }
    put(things, OLD, row[0], row[1], row[2], row[3], row[4], 0);
    fresh.read(t, row);
    if (t >= fresh.end) row[1] = y;
    coming.read(t, v);
    put(things, NEW, row[0], row[1], row[2], row[3], row[4], row[5]);
    if (t < -1.9 || this.acts[c * 3 + 2]) this.roll(c, on, t, things);
    if (t > 2.6) carried(things, OLD, off, Math.min(t, home), BESIDE, RADIUS, ROLL, 0, 0, 0, span(t, 2.6, 3.3));
    this.rolls[c] = t < 0 && !this.acts[c * 3 + 2] ? v[0] : 0;
    going.read(t, v);
    this.rolls[c + 4] = t > 3 ? v[0] : 0;
    gun.read(t, row);
    // on the nut it goes up and down with the car, and trembles while it works
    const working = t > gun.start && row[0] < .935 ? Math.sin(this.clock.live * 190) * .0012 : 0;
    const o = GUN * THING_FLOATS;
    things[o] = row[0]; things[o + 1] = high + (y - high) * (1 - span(row[0], .95, 1.2)) + row[1] + working; things[o + 2] = axle.z + row[2];
    qBody(things, o + 3, -HALF, 0, 0);
    if (t < -1.6) carried(things, GUN, gunner, t, -.17, .92, .62, 0, 0, .35, 1 - span(t, -2.4, -1.6));
    if (t > 1.95) carried(things, GUN, gunner, t, -.17, .92, .62, 0, 0, .35, span(t, 1.95, 2.7));
    this.sockets[c] = -40 * span(t, STUCK[0] - .15 + LATE * +rear, STUCK[0] + .06 + LATE * +rear) + 40 * span(t, 1.08 + LATE * +rear, 1.37 + LATE * +rear);
  }
  /** A new wheel is beside its man while he runs, before him to take it up. */
  private roll(c: number, on: Plan, t: number, things: Float64Array): void {
    const { plan, time } = this.acts[c * 3 + 2] ?? { plan: on, time: t }, left = time - this.brought.get(plan)!;
    carried(things, NEW, plan, time, BESIDE * (span(left, -.75, -.1) - 1), RADIUS, ROLL + (AHEAD - ROLL) * span(left, -1.1, -.4), Math.PI, 0, 0, 1);
  }
  /** how far each wheel has rolled besides its own turn on the car (rad): the new ones, then the old ones */
  readonly rolls = new Float64Array(8);

  private setJacks(t: number): void {
    const things = this.groups[4], s = -this.lane, [, , , , , , , , , , , , { plan: front }, { plan: rear }] = this.people, act = this.acts[12];
    // Before and after the stop a jack is where its man pulls it.
    const jack = (plan: Plan, pull: number, base: number, handle: number, arm: number, still: boolean, x: number, z: number, yaw: number, swing: number, pad: number, down: number) => {
      if (!still) {
        plan.root(t, root);
        x = root[0] + pull * Math.sin(root[2]); z = root[1] + pull * Math.cos(root[2]);
        swing = root[2] + Math.PI - yaw;
        yaw += swing * span(t, DROP, 2.3) * +(t > 0);
        if (t < 0) { yaw = root[2] + Math.PI; swing = 0; } else swing = root[2] + Math.PI - yaw;
      }
      put(things, base, x, .09, z, yaw, 0, 0);
      put(things, arm, x, .09, z, yaw, 0, Math.asin(Math.max(-.2, Math.min(.9, (pad - .09) / .36))));
      put(things, handle, x, .09, z, yaw + swing, 0, -down);
    };
    let under = .197 + this.front + (this.front - this.rear) / 3.6 * 1.18;
    let pad = Math.min(under - .004, .185 + (LIFT + .02) * span(t, .02, .28)) - .12 * span(t, DROP, DROP + .1);
    if (act) {
      act.plan.root(act.time, root);
      const x = root[0] + PULL[0] * Math.sin(root[2]), z = root[1] + PULL[0] * Math.cos(root[2]), yaw = root[2] + Math.PI;
      put(things, FRONT_BASE, x, .09, z, yaw, 0, 0); put(things, FRONT_ARM, x, .09, z, yaw, 0, Math.asin((pad - .09) / .36)); put(things, FRONT_HANDLE, x, .09, z, yaw, 0, -.84);
    } else jack(front, PULL[0], FRONT_BASE, FRONT_HANDLE, FRONT_ARM, t > -2.6 && t < 1.82, 0, 3.33, 0, s * SWIVEL * span(t, .8, 1.36), pad, .84 - .24 * span(t, .02, .28) + .24 * span(t, 1.9, 2.5));
    under = .284 + this.rear - (this.front - this.rear) / 3.6 * .6;
    pad = Math.min(under - .004, .272 + (LIFT + .015) * span(t, .12, .42)) - .14 * span(t, DROP, DROP + .1);
    jack(rear, PULL[1], REAR_BASE, REAR_HANDLE, REAR_ARM, t > .06 && t < 1.84, 0, -2.72, Math.PI, 0, pad, 1.0 - .26 * span(t, .12, .42) + .26 * span(t, 1.9, 2.4));
  }

  private setFlank(side: 1 | -1, t: number): void {
    const things = this.groups[side > 0 ? 5 : 6], wing = this.people[side > 0 ? 18 : 20].plan;
    // the tip in the adjuster of the flap, the handle towards his shoulder
    const on = span(t, -.05, .2) - span(t, .86, 1.06), x = .5 + .16 * (1 - on), y = .335 + .16 * (1 - on), z = 2.55 + .16 * (1 - on);
    const o = TOOL * THING_FLOATS;
    things[o] = x; things[o + 1] = y; things[o + 2] = z;
    qBody(things, o + 3, Math.PI + .45, .52, 0);
    if (t < -1.6) carried(things, TOOL, wing, t, -.2, .92, .72, 0, 0, .5, 1 - span(t, -2.6, -1.8));
    if (t > 1.06) carried(things, TOOL, wing, t, -.2, .92, .72, 0, 0, .5, span(t, 1.06, DONE - .02));
  }

  /** About where a member is in the box: x and z. */
  root(i: number, at: Float64Array): void {
    const { plan, group, side } = this.people[i], act = this.acts[i];
    (act?.plan ?? plan).root(act?.time ?? this.times[group], root);
    at[0] = side * root[0]; at[1] = root[1];
  }
  /** Writes the figure of one member; `at` gets x and z of its origin in the box. */
  pose(i: number, figure: Figure, at: Float64Array): void {
    const { plan, group, side } = this.people[i], act = this.acts[i];
    (act?.plan ?? plan).pose(act?.time ?? this.times[group], this.clock.live, this.groups[group], figure, at);
    if (side < 0) { mirror(figure); at[0] = -at[0]; }
  }
}

/** The other side of a figure: left for right. */
export function mirror(figure: Figure): void {
  const f = 8;
  const swap = (a: number, b: number) => {
    for (let c = 0; c < f; c++) { const t = figure[a * f + c]; figure[a * f + c] = figure[b * f + c]; figure[b * f + c] = t; }
    flip(a); flip(b);
  };
  const flip = (j: number) => { const o = j * f; figure[o] = -figure[o]; figure[o + 5] = -figure[o + 5]; figure[o + 6] = -figure[o + 6]; };
  for (let j = 0; j < 5; j++) flip(j);
  for (let j = 0; j < 10; j++) swap(5 + j, 15 + j);
  for (let j = 0; j < 4; j++) swap(25 + j, 29 + j);
}
