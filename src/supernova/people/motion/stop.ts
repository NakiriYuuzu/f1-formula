/**
 * A change of four wheels, written for a stop of 2.0 s after the clock that .audit/film/look-people/PITSTOP.md collects. Everybody and
 * everything moves on that one script; a longer stop puts pauses into it where all hands of a corner are at rest, so a hand is never slower
 * or faster. Metres, seconds since the car stands; x left of the car, z forward from its middle, y above the ground.
 */
import type { Figure } from '../skeleton';
import { THING_FLOATS, type Goal } from './body';
import { chance, Curve, excess, qBody, qMix, qMul, qVector, span } from './math';
import type { PitFault, PitWork } from '../../../core/types';
import { Faults, OUT } from './faults';
import { Jobs } from './jobs';
import { FOLDED, grip, HANDS, legs, nearest, PACE, Plan, press, stance, swapped, type More, type Stance } from './plan';
import { gaze } from './watch';

/** Length of the script (s); the rules allow no shorter change of tyres. */
export const SCRIPT = 2;
/** All done, before the jacks go: here everybody holds still, as at 0, when the car just stands and hands are ready. */
export const DONE = 1.7;
/** The jacks go this long before the car does: the rules ask for 0.2 s. */
const DROP = 1.8;
/** Moments at which a corner may be stuck, the gun on the nut: it does not come loose, or does not bite. Front; the rear is a little later. */
const STUCK = [.26, 1.34], LATE = .09;
/** What the jacks lift the axles (m), and by how much the wheels come down on their springs meanwhile. */
const LIFT = .055;
export const DROOP = .014;
const G = 9.81;
/** The crew starts from the garage this long before the car stands, and is back at this moment of the script. */
export const CALL = 15.5, AWAY = 16;
/** The time of a crew that has nothing to do. */
export const IDLE = -100;
/** The last of them is there (s). */
const HOME = AWAY - 1.4;

export const FRONT = 0, REAR = 2;
/** Where the wheels are, standing on the ground: x of the middle, z, camber, radius. The left one of each axle. */
export const AXLES = [{ x: .8475, z: 1.8, camber: 3 * Math.PI / 180 }, { x: .7975, z: -1.8, camber: 1.75 * Math.PI / 180 }];
export const RADIUS = .36;
/** Half the width of the tyres, about the middle of the wheel */
const TREAD = [[-.2075, .1525], [-.2025, .2025]];

/** The things a group handles, in the order of its array. */
export const CAR = 0, HUB = 1, OLD = 2, NEW = 3, GUN = 4, TOOL = 5;
/** Of a corner: the gun that has jammed there. GUN is the one that its gunner has instead. */
export const SPENT = 5;
export const FRONT_BASE = 1, FRONT_HANDLE = 2, REAR_BASE = 3, REAR_HANDLE = 4, FRONT_ARM = 5, REAR_ARM = 6;
/** What is exchanged or worked with besides: the old nose or rear wing, the new one, and a point that a hand works at. */
export const NOSE_OLD = 7, NOSE_NEW = 8, TAIL_OLD = 9, TAIL_NEW = 10, WORK = 11;
/** The jacks that stand by at the front and at the rear: each its base, its handle and its arm. */
export const SPARES = [12, 15];
const THINGS = 18;
/** While other work is done, or a penalty is served, nobody moves for the wheels: the clock stands here until the change is this near (s). */
export const HELD = -1.3;

/** Where a stop is: `u` seconds since the car stands (negative while it comes), the length of its change of tyres, and a time that never stops. */
export interface Clock {
  u: number; length: number; live: number;
  /** what is done before the wheels at the moment: seconds into it, and how long it takes */
  job?: { kind: PitWork['kind']; t: number; seconds: number; corner: number };
  /** the second of the exchange of a nose, of a rear wing: negative before it begins, running on after it */
  nose?: number; tail?: number;
  /** what goes wrong with the change of tyres */
  fault?: PitFault;
  /** how long the car has stood on in its box after its stop, and how long it has been gone: without them it goes at once */
  stood?: number; gone?: number;
}
/** Somebody who does something else than the change of wheels asks of him, and where on that plan he is. */
export interface Act { plan: Plan; time: number }

export interface Member { plan: Plan; /** what he does with his hands while he waits, if they are empty */ rest?: readonly [Goal, Goal]; group: number; /** -1: written for the left side, seen in a mirror */ side: 1 | -1 }

/** The height of the axles over the time of the script, and the dip of the springs afterwards. */
export function raised(t: number, rear: boolean): number {
  if (t < DROP) return LIFT * (rear ? span(t, .14, .42) : span(t, .04, .28));
  const fall = t - DROP, down = Math.sqrt(2 * LIFT / G);
  if (fall < down) return LIFT - G / 2 * fall * fall;
  const s = fall - down, w = 38;
  return -G * down / w * Math.exp(-.42 * w * s) * Math.sin(w * s);
}
/** A car may stand on after its stop, for as long as its driver likes: nobody goes home before it has gone. The clock of the crew slows down from this long after the stop on, and stands still at a moment at which all of them
 *  are clear of the car and have both feet on the ground. Once the car goes it gathers way again, within about so many seconds. */
const SLOWS = .25, HOLDS = .96, GATHERS = .25;
/** The man at the rear jack would stand between that car and the camera behind it, and the two who have put the wheels on stand where others drive past: so long after the stop they make room, which takes so long, and go home from there. */
const YIELDS = 1.7, ASIDE = 1.9;
/** Those on the side of the lane stand so far from the middle of a car that stands on (m): one on the lane begins at 3, the car itself comes as far as 2.1 when it goes. */
export const CLEAR = 2.5;
/** How far the script has gone on after the stop: `since` seconds after it, for a car that stood on for `stood` seconds. */
export function onward(since: number, stood: number): number {
  if (Math.min(since, stood) <= SLOWS) return since;
  const t = Math.min(since, stood), ahead = Math.max(0, 2 * HOLDS - SLOWS - t), rate = ahead / (2 * (HOLDS - SLOWS)), gone = since - t;
  return HOLDS - ahead * rate / 2 + gone - (1 - rate) * GATHERS * (1 - Math.exp(-gone / GATHERS));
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

/** The same for a gun that he has before him in both hands. */
export const armed = (things: Float64Array, at: number, plan: Plan, t: number, s: number) => carried(things, at, plan, t, .13, 1.08, .71, -.08, -.335, .05, s);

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

/** Where a man on his way is, and the wheel he may roll or the jack he pulls (none: NaN), every TICK from FIRST on: x, z, x, z. Up to tick `from` and after tick `to` nothing of it moves. */
interface Way { at: Float32Array; from: number; to: number }
const FIRST = -14, TICK = .1, TICKS = 300;
/** What somebody has with him instead of a wheel: a jack, always before him. */
export const JACK = 2;
/** How far round somebody goes if he has to (m). */
const BOWS = [0, .6, -.6, 1.2, -1.2];
/** Room about the middle of a man, of a wheel, of a jack (m). */
const MAN = .34, WHEEL = .5, TROLLEY = .45;
/** He sets out at `a` and is there at `b`. wheel: one beside him, on his left or right (-1). yaw: he has turned this way at `end`, with that before him. With a jack he begins to turn from yaw0 at `begin`. bow: see Plan.go. */
function way(a: number, b: number, x0: number, z0: number, x1: number, z1: number, wheel: number, yaw?: number, end = b, yaw0 = 0, begin = a, bow = 0): Way {
  const out = new Float32Array(TICKS * 4), d = Math.hypot(x1 - x0, z1 - z0), dx = (x1 - x0) / d, dz = (z1 - z0) / d;
  const tick = (t: number) => Math.round((t - FIRST) / TICK), from = tick(Math.min(a - .6, begin, end - 1.1)) - 1, to = tick(Math.max(b, end)) + 1;
  for (let n = 0, o = 0, i = 1; n < TICKS; n++, o += 4) {
    if (n && (n <= from || n > to)) { for (let c = o; c < o + 4; c++) out[c] = out[c - 4]; continue; }
    const s = Math.max(0, Math.min(1, (FIRST + n * TICK - a) / (b - a)));
    while (s > PACE[i][0]) i++;
    const [u, v] = PACE[i - 1], [w, y] = PACE[i], share = v + (y - v) * (s - u) / (w - u);
    const off = bow * 4 * share * (1 - share);
    out[o] = x0 + (x1 - x0) * share + dz * off; out[o + 1] = z0 + (z1 - z0) * share - dx * off;
    if (!wheel || (yaw === undefined && FIRST + n * TICK < a - .6)) { out[o + 2] = NaN; continue; }
    const t = FIRST + n * TICK, along = Math.atan2(dx, dz) + (bow ? Math.atan(bow * 4 / d * (1 - 2 * share)) : 0), facing = along + (yaw === undefined ? 0 : (nearest(yaw, along) - along) * span(t, b, end)) + (wheel === JACK ? (nearest(yaw0, along) - along) * (1 - span(t, begin, a)) : 0);
    if (wheel === JACK) { out[o + 2] = out[o] + PULL[0] * Math.sin(facing); out[o + 3] = out[o + 1] + PULL[0] * Math.cos(facing); continue; }
    const before = yaw === undefined ? 0 : span(t, end - 1.1, end - .3), ahead = ROLL + (AHEAD - ROLL) * before, beside = BESIDE * wheel * (1 - before);
    out[o + 2] = out[o] + ahead * Math.sin(facing) + beside * Math.cos(facing); out[o + 3] = out[o + 1] + ahead * Math.cos(facing) - beside * Math.sin(facing);
  }
  return { at: out, from, to };
}
/** How far two of them get into each other (m), with what they have. It does not go on beyond `most`. */
function clash({ way: p, has: a }: Went, { way: q, has: b }: Went, most: number): number {
  let worst = 0;
  for (let n = 0; n < TICKS; n++) {
    // While both stand it is as it was a tick ago.
    if (n && (n <= p.from || n > p.to) && (n <= q.from || n > q.to)) continue;
    const o = 4 * n;
    for (let i = 0; i < 4; i += 2) for (let j = 0; j < 4; j += 2) {
      const dx = p.at[o + i] - q.at[o + j], dz = p.at[o + i + 1] - q.at[o + j + 1], room = Math.min(.84, (i ? a : MAN) + (j ? b : MAN)), d = dx * dx + dz * dz;
      if (d < room * room && (worst = Math.max(worst, room - Math.sqrt(d))) >= most) return worst;
    }
  }
  return worst;
}

const HALF = Math.PI / 2, ROLLED = -.55;
/** From the man at a jack to its wheels: front, rear. */
const PULL = [1.04, 1.16];
/** The handle of the front jack turns so far to the garage while the car is up (rad). */
const SWIVEL = .85;
/** Where he waits with it before the nose, and how he leans on its bar to lift the car. */
export const AT_NOSE = stance('ready', 0, 3.33 + PULL[0], Math.PI, { y: .88, lean: .16 }), PUSHES: Partial<Stance> = { y: .76, lean: .46, z: 3.27 + PULL[0], bend: .3 };
/** A spot of the tread: `a` from the top towards the front (rad), `x` across. The palm on it, the fingers `turned` from straight across to around it (rad; none: as the arm likes it, and so it may turn there). */
const tread = (on: number, a: number, x: number, out: number, turned?: number) => {
  const across = Math.cos(turned ?? 0), around = Math.sin(turned ?? 0), cos = Math.cos(a), sin = Math.sin(a);
  return press(on, x, RADIUS * cos, RADIUS * sin, 0, -cos, -sin, { close: .03 + .09 * around * around, out, ...(turned !== undefined && { fx: across, fy: -around * sin, fz: around * cos }) });
};
// Found by trying, with the glove as it is drawn: where nothing of a hand is in the rubber and no wrist bent too far, all the way.
/** The hand that rolls the new wheel beside him; the two that hold it and put it on; those that take the old one off and lay it down, and the one that rolls it home. */
const BY = tread(NEW, -.2, .09, .4, 4.55), PUT = [tread(NEW, 1.97, -.02, .24, 2.04), tread(NEW, -.17, .09, .56, 3.64)] as const;
const TAKE = [tread(OLD, -.5, .08, 0), tread(OLD, -1.79, -.09, 0)] as const, HOMEWARD = tread(OLD, -.88, .05, .75, 6.05);
/** The hands at a gun: the right one on its pistol, the other on its body, from above. */
export const pistol = (on: number) => grip(on, 0, -.135, -.274, 0, .97, .24, { close: .87, fx: .12, fy: -.24, fz: .96 });
export const cradle = (on: number) => press(on, .008, .049, -.185, -.16, -.99, 0, { close: .125, fx: -.4, fy: .065, fz: .914, out: .1 });
/** Where a man has the wheel: before him, ready to take it up; and beside and a little before him while it rolls. */
export const AHEAD = .8;
const BESIDE = .53, ROLL = .45;

/** Where everyone waits in the garage, between its door and the cabinets: the row, and where along it (m). Those of the lane's side, those of the other, each gun, off and on in front, the same at the rear, who steadies and
 *  who sets the wing; and those of the middle, in the order of PitCrew.people. Found by trying: so they get into each other's way the least. */
export const HOMES = {
  lane: [[1, -1.1], [2, -2.2], [1, -4.4], [2, -4.4], [1, 1.1], [0, 0], [1, 0], [0, 1.1]],
  other: [[1, 3.3], [2, 1.1], [2, 2.2], [2, -1.1], [2, -3.3], [1, 4.4], [2, 0], [2, 4.4]],
  middle: [[0, 2.2], [0, -2.2], [0, 4.4], [0, -4.4], [2, 3.3], [0, -1.1]],
};

const WAITING = [FOLDED, FOLDED, [HANDS.hips, HANDS.hips], [HANDS.hang, HANDS.hang], [HANDS.hips, HANDS.hang]] as const;

/** Somebody may have more than one: another for the time that he does something else. */
interface Went { who: number; way: Way; /** the room of what he has with him */ has: number; job?: string }
interface Corner { gunner: Plan; off: Plan; on: Plan; old: Curve; fresh: Curve; gun: Curve; coming: Curve; going: Curve; /** when the old wheel is there */ home: number; late: number; axle: typeof AXLES[number] }

const glance: More = { look: new Float64Array(4) };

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
  private waits = false;
  private clock: Clock = { u: -100, length: SCRIPT, live: 0 };
  get now(): Clock { return this.clock; }

  /** lane: the side (x) on which the pit lane runs; garage: from the middle of the box to the door (m). */
  constructor(readonly seed: number, readonly lane: 1 | -1, readonly garage: number) {
    // One stays in the garage and brings a rear wing if one is asked for; one is back early if there is an old nose to take home.
    for (const who of [14, 21]) {
      const { x, z } = this.home(who, 1, 4), there: Went = { who, way: way(0, 1, x, z, x, z + .01, 0), has: 0 };
      this.homeward.push(there);
      if (who === 21) this.ways.push(there);
    }
    for (let c = 0; c < 4; c++) this.corner(c);
    // Those who cross before the car go first; the jacks find their way between all others.
    const home = ([1, -1] as const).map(side => this.flank(side));
    this.jacks();
    for (const go of home) go();
    this.person(21, 1, 4, true);
    this.jobs = new Jobs(this);
    this.faults = new Faults(this);
    for (const { plan, group } of this.people) plan.settle(u => { this.set({ u, length: SCRIPT, live: 0 }); return this.groups[group]; });
    this.jobs.exchanges();
    this.faults.write();
    const { plan } = this.people[13], s = -this.lane;
    const aside = plan.branch(SCRIPT + HOLDS).go(.2, .9, stance('ready', s * .3, -5.2, s * .1, { y: .9, lean: .06 }), true).go(.9, ASIDE, stance('ready', s * 1.9, -5.2, s * .55, { y: .9, lean: .06 }), true);
    this.asides = [{ who: 13, plan: aside, leaves: 3.4 }, ...(this.lane > 0 ? [2, 8] : [5, 11]).map(who => {
      const { plan: { first, end }, plan } = this.people[who], closer = plan.branch(SCRIPT + HOLDS), { here } = closer.go(.2, .9, { ...closer.here, x: CLEAR }, true);
      // Home by when he would be in any case: that way is free.
      return { who, plan: closer, leaves: end - 1.2 - Math.hypot(first.x - here.x, first.z - here.z) / 1.7 };
    })];
    for (const { who, plan, leaves } of this.asides) {
      this.other = { job: 'aside', out: [], home: [13, who] };
      this.back(plan, leaves, who === 13 ? JACK : 0, ASIDE - leaves, this.people[who].plan.first);
    }
  }
  /** What some of them do while a car stands on, and when on the script they go home from there. */
  private readonly asides: readonly { who: number; plan: Plan; leaves: number }[];
  readonly jobs: Jobs;
  readonly faults: Faults;
  /** what the men do who have other work than the wheels, by their number */
  acts: readonly (Act | undefined)[] = [];

  /** Somebody of the crew, written for `side`. */
  private person(place: number, side: 1 | -1, group: number, empty = false): Plan {
    const rest = empty ? place === 21 ? FOLDED : WAITING[Math.floor(chance(this.seed, 130 + place) * WAITING.length)] : undefined, plan = new Plan(chance(this.seed, 100 + place), this.home(place, side, group), rest);
    this.people[place] = { plan, rest, group, side };
    return plan;
  }
  private home(place: number, side: 1 | -1, group: number): Stance {
    const r = (n: number) => chance(this.seed, place * 3 + n) - .5, own = side === this.lane ? HOMES.lane : HOMES.other;
    const [row, along] = group === 4 ? HOMES.middle[place === 21 ? 5 : place - 12] : own[place < 12 ? Math.floor(place / 6) * 3 + place % 3 : 6 + (place + 1) % 2];
    // Those with the jacks face along the front of the garage, to the nearer end of it: so the jack is in nobody's way.
    const yaw = group === 4 && place < 16 ? Math.PI * (place % 2) + r(2) * .2 : side * (this.lane * HALF + r(2) * 1.1);
    return stance('stand', -this.lane * side * (this.garage + .3 + row * .95 + r(0) * .1), along + r(1) * .06, yaw, { feet: [[.13 + .06 * r(3), .11 + .1 * r(4), .15, 0], [-.13 + .06 * r(5), .12 - .1 * r(4), -.15 + .2 * r(6), 0]] });
  }
  /** Out to his post at a jog, there at `t` or a little earlier. */
  out(plan: Plan, t: number, to: Stance, wheel = 0): Plan {
    const [a, b, bow] = this.free(this.ways, plan, to, 1.1 + Math.hypot(to.x - plan.here.x, to.z - plan.here.z) / 2.3, t, -.15, wheel);
    if (this.restOf(plan)) plan.hand(0, a - .6, a, HANDS.hang).hand(1, a - .6, a, wheel < 0 ? BY : HANDS.hang);
    return plan.go(a, b, to, false, bow);
  }
  /** Back to where he came from, at a walk from `t` on or a little later. A plan that began `shift` earlier than the change of wheels has its own clock, and one that began at his post a home that is not its first place. */
  back(plan: Plan, t: number, wheel = 0, shift = 0, first = plan.first, speed = 1.7): number {
    // A wheel stays where it has rolled to, and he turns round without it.
    const { here } = plan, rolls = wheel === 1, to = rolls ? { ...first, yaw: Math.atan2(first.x - here.x, first.z - here.z) } : first, time = 1.2 + Math.hypot(to.x - here.x, to.z - here.z) / speed;
    const [leave, there, bow] = this.free(this.homeward, plan, to, time, t + time, .15, wheel, Math.max(2.85, plan.end - shift + .02)), a = leave + shift, b = there + shift;
    plan.go(a, b, to, false, bow);
    if (rolls) plan.hands(b, b + .5, HANDS.hang).go(b + .1, b + 1, first);
    const rest = this.restOf(plan), at = b + (rolls ? .9 : .1);
    if (rest) plan.hands(at, at + .8, ...rest);
    plan.look(a, a + .7, -1, 0, -.15, 4);
    return b;
  }
  private restOf(plan: Plan) { return this.people.find(p => p?.plan.seed === plan.seed)?.rest; }
  /** Home with something before the wheels are changed, past the others at their posts. */
  retire(plan: Plan, t: number): number {
    const to = { ...plan.first, yaw: Math.PI / 2 * -this.lane }, time = 1 + Math.hypot(to.x - plan.here.x, to.z - plan.here.z) / 1.8, [a, b, bow] = this.free(this.ways, plan, to, time, t + time, .15, 0);
    plan.go(a, b, to, false, bow);
    return b;
  }
  /** The exchange that is planned at the moment, and who has other ways out and home in it than for the wheels alone. Whoever goes aside does so in every one of them. */
  other: { job?: string; out: readonly number[]; home: readonly number[] } = { out: [], home: [] };
  private meets(ways: Went[], who: number, { who: him, job }: Went): boolean { return him !== who && (job ? job === this.other.job || this.other.job === 'aside' : !this.other[ways === this.ways ? 'out' : 'home'].includes(him)); }
  private readonly ways: Went[] = [];
  private readonly homeward: Went[] = [];
  /** When to go so as to run into nobody who goes already, from the moment asked for in small steps to another, and how far round (m). */
  private free(ways: Went[], plan: Plan, to: Stance, time: number, end: number, step: number, wheel: number, since = -Infinity): readonly [number, number, number] {
    const who = this.people.findIndex(p => p?.plan.seed === plan.seed), { side } = this.people[who], { here } = plan;
    const others = ways.filter(other => this.meets(ways, who, other));
    let best: Went | undefined, least = Infinity, there = end, round = 0;
    const bows = BOWS.filter(bow => Math.abs(bow) < .17 * Math.hypot(to.x - here.x, to.z - here.z));
    for (let i = 0; i < (step < 0 ? 40 : 80) && least > 0; i++) {
      // later and earlier by turns where one may; nobody leaves before the car has
      const by = step < 0 ? i * step : (i % 2 ? (i + 1) / 2 : -i / 2) * step;
      if (end + by - time < since || end + by > HOME) continue;
      const [, a, b] = legs(end + by - time, end + by, here, to), jack = wheel === JACK;
      for (const bow of bows) {
        const path: Went = { who, job: this.other.job, has: jack ? TROLLEY : WHEEL,
          way: way(a, b, here.x * side, here.z, to.x * side, to.z, jack ? JACK : wheel * side, jack || (wheel && step < 0) ? to.yaw * side : undefined, end + by, here.yaw * side, end + by - time, bow * side) };
        let sum = 0;
        // Whoever was in the way now is asked first the next time.
        for (let k = 0; k < others.length; k++) if ((sum += clash(path, others[k], least - sum)) >= least) { others.unshift(...others.splice(k, 1)); break; }
        if (sum < least) { best = path; least = sum; there = end + by; round = bow; }
        if (!least) break;
      }
    }
    ways.push(best!);
    return [there - time, there, round];
  }

  private corner(c: number): void {
    const side = c % 2 ? -1 : 1, rear = c > 1, axle = AXLES[rear ? 1 : 0], lane = side === this.lane, late = rear ? LATE : 0;
    const place = c * 3, z = axle.z, high = RADIUS + LIFT - DROOP;
    const j = (n: number, by: number) => (chance(this.seed, c * 17 + n) - .5) * 2 * by;
    // A little early or late, everyone in his own way. The things below go by the same moments as the hands.
    const g = late + j(0, .025), o = late + j(1, .02);

    const gunner = this.person(place, side, c), kneel = stance('kneel', 2.11 + j(2, .02), z - .075, .035 - HALF, { y: .54, lean: .6, bend: .32, twist: .05 }), drawn = { x: kneel.x + .01, y: .515, lean: .56, bend: .26, twist: .06 }, bent = { x: kneel.x - .05, y: .575, lean: .86, bend: .13, twist: .18 };
    this.out(gunner, -2.5 + j(3, .1), stance('ready', 2.16, z - .3, -HALF)).go(-2.35, -1.6 + j(4, .08), rear && !lane ? { ...kneel, ...drawn } : kneel)
      .look(-3, -2.5, GUN).shift(rear && !lane ? -.7 : -.35, .05 + (rear ? .08 : 0), bent)
      .shift(g + .29, g + .5, drawn).shift(g + .84, g + 1.07, bent)
      .shift(g + 1.38, DONE - .02 + late * .1, { ...drawn, lean: .4, twist: 0 });
    gunner.go(2.02 + j(5, .03), 2.72 + j(6, .1), stance('ready', lane && !rear ? 2.62 : 2.4, z - .02, -HALF, { y: .9 }), true);
    gunner.look(1.5, 1.7, CAR, .3, .5, -2.4 * -1).look(2.3, 2.8, -1, 0, -.1, 3);
    const gunKeys = [[-1.7, rear && !lane ? 1.46 : 1.34, rear && !lane ? .08 : 0, .05], [rear ? -.02 : -.32, 1.30, 0, 0], [rear ? .02 : -.03, rear ? 1.24 : 1.04, 0, 0], [g + .075, .93, 0, 0], [g + .30, .93, 0, 0], [g + .50, 1.49, .08, -.02], [g + .84, 1.49, .08, -.02],
      [g + 1.07, .93, 0, 0], [g + 1.38, .93, 0, 0], [g + 1.6, 1.44, .09, -.07]];
    gunner.hand(1, -100, -99, pistol(GUN)).hand(0, -100, -99, cradle(GUN));
    gunner.hand(0, g + 1.33, DONE - .015, HANDS.done).hand(0, 2.4 + j(7, .08), 2.9 + j(7, .08), cradle(GUN), [0, .12, .04]);

    const off = this.person(place + 1, side, c, true), wait = stance('stoop', rear && !lane ? 1.76 : 1.62, z - 1.14 + j(8, .04), -.5, { y: .84, lean: .5, bend: .36, idle: .5 });
    this.out(off, -2.4 + j(9, .1), wait).look(-3, -2.4, HUB)
      .go(-.24, .14 + late, stance('stoop', 1.41, z - .93, -.36, { y: .72, lean: .77, bend: .17 }))
      .go(o + .42, o + .96, stance('stoop', 1.74, z - 1.62, -.32, { y: .74 }))
      .shift(o + .96, o + 1.32, { y: .72, z: z - 1.7, lean: .95, bend: .48 })
      .shift(o + 1.36, DONE - .01, { y: .78, lean: .84 });
    off.hands(-2.7, -2.1, HANDS.reach).look(-.3, 0, HUB).look(o + .5, o + .8, OLD).look(1.42, DONE + .12, CAR, .4, .5, z);
    off.hand(0, -.16 + late, .19 + late, TAKE[0], [-.14, -.07, -.07]).hand(1, -.16 + late, .17 + late, TAKE[1], [-.05, .07, 0]);
    // laid down, his palms keep it there
    const rests = (a: number, along: number, out: number) => press(OLD, TREAD[+rear][0], .29 * Math.cos(a), .29 * Math.sin(a), 1, 0, 0, { fy: Math.cos(along), fz: Math.sin(along), out });
    off.hand(0, o + 1.33, DONE - .02, rests(.13, 1.32, 0), [0, .08, 0]).hand(1, o + 1.33, DONE - .02, rests(-2.55, -.81, .37), [0, .1, -.15]);
    const x = lane && !rear ? 1.98 : 1.8, flat = [o + 1.31, x, .1, z - .84, -.46, -HALF];
    const old = new Curve([[o + .32, axle.x - Math.sin(axle.camber) * RADIUS, high, z, 0, axle.camber], [o + .50, 1.15, high + .005, z - .07, -.03, 0], [o + .66, 1.27, high + .01, z - .48, -.18, -.06],
      [o + .88, 1.46, .43, z - .82, -.40, -.36], flat]);

    const on = this.person(place + 2, side, c, true), out = rear && !lane ? .36 : 0, hold = stance('stoop', 2.0 + out, z + 1.32, -2.36, { y: .82, lean: .56, bend: .42, idle: .3 });
    this.fetch(c, on, hold);
    on.go(o + .27, o + .78, stance('stoop', 1.68, z + .93, -2.45, { y: .74 }))
      .look(o + .1, o + .35, HUB)
      .shift(o + .80, o + 1.05, { x: 1.6, y: .68, z: z + .87, lean: .66 })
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
    off.hand(0, 2.1, 2.5, HOMEWARD).hand(1, 2.45, 2.9, HANDS.hang).look(2.2, 2.6, OLD);
    const leave = 3.3 + (lane ? .7 : 0) + j(12, .2);
    this.back(on, leave); this.back(gunner, leave + .2);
    const home = this.back(off, leave + .1, 1);
    this.corners.push({ gunner, off, on, old, fresh, gun: new Curve(gunKeys), coming: rolling(on, -CALL, -2), going: rolling(off, 3.3, home), late, axle, home });
  }

  /** Rolls a new wheel out to where he waits. */
  fetch(c: number, on: Plan, hold: Stance): Plan {
    const there = this.out(on, -2.2, hold, -1).end;
    this.brought.set(on, there);
    return on.look(-10, -9, NEW).look(-2.4, -1.9, CAR, .9, .4, AXLES[+(c > 1)].z).hand(0, there - .5, there - .1, PUT[0]).hand(1, there, there + .4, PUT[1]);
  }
  /** when each of them is there with it */
  private readonly brought = new Map<Plan, number>();

  /** Both hands on the bar of a jack. */
  pulls(on: number, at = 1.15) { return [grip(on, -.2, 0, at, 1, 0, 0), grip(on, .2, 0, at, -1, 0, 0)] as const; }
  /** What the man at the front jack does from the moment that the car stands: `t` on his plan. */
  lifts(plan: Plan, t: number): Plan {
    const s = -this.lane;
    return plan.shift(t + .02, t + .29, PUSHES).shift(t + .42, t + .7, { y: .8, lean: .4 })
      .go(t + .8, t + 1.36, stance('ready', s * Math.sin(SWIVEL) * PULL[0], 3.33 + Math.cos(SWIVEL) * PULL[0], Math.PI + s * SWIVEL, { y: .86, lean: .26 }))
      .go(t + 1.8, t + 2.9, stance('ready', s * 2.24, 4.45, Math.PI + s * 1.15, { y: .84, lean: .14 }), true)
      .look(t + 2.3, t + 2.8, -1, 0, -.1, 5);
  }
  /** The men at the jacks, the two who stand by with another jack, and the one who lets the car go. */
  private jacks(): void {
    const s = -this.lane as 1 | -1;
    const front = this.person(12, 1, 4), [l, r] = this.pulls(FRONT_HANDLE);
    this.lifts(this.out(front, -2.6, AT_NOSE, JACK).hand(0, -100, -99, l).hand(1, -100, -99, r).look(-3, -2, CAR, 0, .3, 3), 0);
    this.back(front, 3.5, JACK);
    const rear = this.person(13, 1, 4), [a, b] = this.pulls(REAR_HANDLE, 1.3);
    this.out(rear, -2.8, stance('ready', s * 1.24, -4.3, 0, { y: .87, lean: .14 }), JACK).hand(0, -100, -99, a).hand(1, -100, -99, b)
      .look(-3, -2, CAR, 0, .3, -2.4).go(-.82, .06, stance('ready', 0, -2.72 - PULL[1], 0, { y: .86, lean: .3 }), true)
      .shift(.12, .43, { y: .76, lean: .18, z: -2.8 - PULL[1], bend: .24 }).shift(.5, .8, { z: -2.72 - PULL[1] }).go(1.84, 2.4, stance('ready', 0, -4.5, 0, { y: .9, lean: .06 }), true)
      .look(2.2, 2.8, -1, 0, -.1, 5);
    this.back(rear, 3.4, JACK);
    const spare = this.person(14, 1, 4), second = this.person(15, 1, 4), release = this.person(16, 1, 4, true);
    for (const [man, base, x, z, yaw] of [[spare, SPARES[0], 2.9, 6.6, Math.PI], [second, SPARES[1], 2.7, -6.7, 0]] as const) {
      const [left, right] = this.pulls(base + 1);
      this.back(this.out(man, -2.4, stance('ready', s * x, z, yaw, { y: .9, lean: .1, bend: .1 }), JACK).hand(0, -100, -99, left).hand(1, -100, -99, right).look(-3, -2, CAR, 0, .3, Math.sign(z) * 2.4), 3.2, JACK);
    }
    this.out(release, -1.9, stance('stand', s * 3.1, 2.55, -s * 1.1)).hands(-2.4, -1.8, HANDS.ready).look(-2.5, -2, CAR, 0, .4, 1.8).look(.6, .9, -1, -s * .4, -.1, -.6 * -1).look(1.4, 1.65, CAR, 0, .4, 1.8)
      .hand(s > 0 ? 1 : 0, 1.86, 2.2, HANDS.up).hands(2.7, 3.2, HANDS.hang, HANDS.hang, [0, 0, .25]);
    this.back(release, 3.1);
  }

  /** Between and ahead of the wheels of one side: who steadies the car, and who sets the front wing. Sends them home afterwards. */
  private flank(side: 1 | -1): () => void {
    const lane = side === this.lane, group = side > 0 ? 5 : 6, j = (n: number, by: number) => (chance(this.seed, group * 31 + n) - .5) * 2 * by;
    const steady = this.person(side > 0 ? 17 : 19, side, group, true);
    this.out(steady, -1.75 + j(0, .05), stance('ready', 2.82, .22, -HALF)).hands(-2.3, -1.7, HANDS.ready).look(-2.6, -1.6, CAR, .1, .8, 0)
      .go(-1.13, -.04 + j(1, .03), swapped(stance('lunge', 1.2, -.03, -HALF - .1)), true)
      .hand(0, -.36, .1 + j(2, .02), press(CAR, .318, .80, .22, -.93, -.2, 0, { fx: 0, fy: .5, fz: .4 })).hand(1, -.36, .08 + j(3, .02), press(CAR, .125, .955, -.27, -1, 0, 0))
      .hands(1.84, 2.24, HANDS.ready).go(1.84, 2.4, stance('ready', 1.52, -.36, -HALF + .3, { y: .9 }), true).hands(2.5, 3, HANDS.hang)
      .look(2.1, 2.6, -1, 0, -.1, 4);
    const wing = this.person(side > 0 ? 18 : 20, side, group), at = stance('kneel', 1.36, 3.5, -2.45, { lean: .24, bend: .28 });
    const driver = grip(TOOL, 0, -.096, -.4665, 0, .97, .24, { close: .95 }), aside = stance('ready', 2.0, 3.7, -2.2, { y: .9, lean: .14 });
    this.out(wing, -2.85 + j(4, .1), stance('ready', 1.3, 4.3, -2.45)).go(-2.6, -1.5, at).hand(1, -100, -99, driver).hands(-3, -3 + .4, HANDS.ready, driver)
      .look(-2, -1.6, TOOL).shift(-.05, .2, { lean: .46 }).shift(.86, 1.06, { lean: .2 }).go(1.06, DONE - .02, aside, true)
      .go(1.98, 2.5, { ...aside, x: lane ? 2.6 : 2.3 }, true).look(1.3, 1.6, CAR, .5, .4, 2).hands(2.7, 3.2, HANDS.hang, driver);
    return () => { this.back(steady, 2.5 + (lane ? .7 : 0)); this.back(wing, 3.2 + (lane ? .7 : 0)); };
  }

  /** Sets every thing for a moment. Then the people can be posed, in any order. */
  set(clock: Clock): void {
    // While all of them wait, every thing stays where it was put when that began.
    const waits = clock.u <= IDLE && !clock.job && clock.nose === undefined && clock.tail === undefined, still = waits && this.waits;
    this.jobs.prepare(clock);
    this.clock = clock;
    this.waits = waits;
    if (still) return;
    const { u, length } = clock, slack = Math.max(0, length - SCRIPT);
    const centre = scripted(u, length);
    this.times.fill(centre);
    this.front = raised(centre, false); this.rear = raised(centre, true);
    this.jobs.choose(clock, centre);
    const { faults } = this, fault = faults.choose(clock);
    if (fault === 'jack') this.front = faults.nose();
    const { stood = 0, gone = 0 } = clock, since = stood + gone - YIELDS, yields = u > length && stood > YIELDS;
    if (yields) for (const { who, plan, leaves } of this.asides) if (!this.acts[who]) this.jobs.use(who, plan, Math.min(since, ASIDE) + Math.max(0, Math.min(since - ASIDE, centre - leaves)));
    // One corner has the trouble that makes a stop long, if nobody knows of another.
    const bad = fault ? -1 : Math.floor(chance(this.seed + length, 5) * 4), which = chance(this.seed + length, 6) < .45 ? 0 : 1, stuck = slack * (.55 + .4 * chance(this.seed + length, 7));
    for (let c = 0; c < 4; c++) {
      const late = c > 1 ? LATE : 0, t = this.times[c] = c === bad ? scripted(u, length, STUCK[which] + late, stuck) : fault === 'jack' && c < 2 ? scripted(u, length, STUCK[0], slack) : centre;
      this.setCorner(c, t, fault === 'gun' && c === faults.corner ? faults.script : t);
    }
    if (fault === 'gun') faults.guns();
    const middle = (this.front + this.rear) / 2, pitch = -(this.front - this.rear) / (AXLES[0].z - AXLES[1].z);
    for (const g of this.groups) { g[0] = 0; g[1] = middle; g[2] = 0; qBody(g, 3, 0, pitch, 0); }
    this.setJacks(centre, yields ? this.acts[13] : undefined);
    for (const side of [1, -1] as const) this.setFlank(side, centre);
    this.jobs.set(clock);
  }
  /** height of a hub, the wheel standing or hanging */
  private hub(rear: boolean): number { return RADIUS + excess((rear ? this.rear : this.front) - DROOP, .012); }

  /** `g`: where its gunner is on the script. */
  private setCorner(c: number, t: number, g: number): void {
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
    if (t < (this.acts[c * 3 + 2] ? 0 : -1.9)) this.roll(c, on, t, things);
    // While the car stands on he has the time to stand it up.
    if (t > 2.6) carried(things, OLD, off, Math.min(t, home), BESIDE, RADIUS, ROLL, 0, 0, 0, span(t + .34 * span(this.clock.stood ?? 0, 1, 2.2), 2.6, 3.3));
    this.rolls[c] = t < 0 && !this.acts[c * 3 + 2] ? v[0] : 0;
    going.read(t, v);
    this.rolls[c + 4] = t > 3 ? v[0] : 0;
    gun.read(g, row);
    // on the nut it goes up and down with the car, and trembles while it works
    const working = g > gun.start && row[0] < .935 ? Math.sin(this.clock.live * 190) * .0012 : 0;
    const o = GUN * THING_FLOATS;
    things[o] = row[0]; things[o + 1] = high + (y - high) * (1 - span(row[0], .95, 1.2)) + row[1] + working; things[o + 2] = axle.z + row[2];
    // the handle to the right, where his elbow is
    qBody(things, o + 3, -HALF, 0, ROLLED);
    if (g < -1.6) armed(things, GUN, gunner, g, 1 - span(g, -2.4, -1.6));
    if (g > 1.95) armed(things, GUN, gunner, g, span(g, 1.95, 2.7));
    this.sockets[c] = -40 * span(g, STUCK[0] - .15 + LATE * +rear, STUCK[0] + .06 + LATE * +rear) + 40 * span(g, 1.08 + LATE * +rear, 1.37 + LATE * +rear);
  }
  /** A new wheel is beside its man while he runs, before him to take it up. */
  private roll(c: number, on: Plan, t: number, things: Float64Array): void {
    const { plan, time } = this.acts[c * 3 + 2] ?? { plan: on, time: t }, left = time - this.brought.get(plan)!;
    carried(things, NEW, plan, time, BESIDE * (span(left, -.75, -.1) - 1), RADIUS, ROLL + (AHEAD - ROLL) * span(left, -1.1, -.4), Math.PI, 0, 0, 1);
  }
  /** how far each wheel has rolled besides its own turn on the car (rad): the new ones, then the old ones */
  readonly rolls = new Float64Array(8);

  /** `aside`: what the man at the rear jack does instead while a car stands on. */
  private setJacks(t: number, aside?: Act): void {
    const things = this.groups[4], s = -this.lane, [, , , , , , , , , , , , { plan: front }, { plan: rear }] = this.people, act = this.acts[12], { failing, first, second, jacks: script, push } = this.faults;
    // Before and after the stop a jack is where its man pulls it: `time` on his plan.
    const jack = (plan: Plan, time: number, t: number, pull: number, base: number, handle: number, arm: number, still: boolean, x: number, z: number, yaw: number, swing: number, pad: number, down: number) => {
      if (!still) {
        plan.root(time, root);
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
    const nose = (plan: Plan, time: number, t: number, base: number, handle: number, arm: number, push = span(t, .02, .28)) => jack(plan, time, t, PULL[0], base, handle, arm, t > -2.6 && t < 1.82, 0, 3.33, 0, s * SWIVEL * span(t, .8, 1.36),
      Math.min(under - .004, .185 + (LIFT + .02) * push) - .12 * span(t, DROP, DROP + .1), .84 - .24 * push + .24 * span(t, 1.9, 2.5));
    const behind = (plan: Plan, time: number, base: number, handle: number, arm: number, pad: number) => {
      plan.root(time, root);
      const x = root[0] + PULL[0] * Math.sin(root[2]), z = root[1] + PULL[0] * Math.cos(root[2]), yaw = root[2] + Math.PI;
      put(things, base, x, .09, z, yaw, 0, 0); put(things, arm, x, .09, z, yaw, 0, Math.asin((pad - .09) / .36)); put(things, handle, x, .09, z, yaw, 0, -.84);
    };
    // Whoever has something else to carry leaves his in the garage.
    SPARES.forEach((base, i) => { if (!(failing && second) || i) behind(this.people[14 + i].plan, this.acts[14 + i] ? -100 : t, base, base + 1, base + 2, .185); });
    if (failing) {
      // The first jack stands under the nose in vain until its man draws it out, the second is before its man until it stands there.
      if (!second) nose(first.plan, first.time, first.time, FRONT_BASE, FRONT_HANDLE, FRONT_ARM, push);
      else {
        if (first.time < OUT) nose(first.plan, 0, 0, FRONT_BASE, FRONT_HANDLE, FRONT_ARM, push);
        else behind(first.plan, first.time, FRONT_BASE, FRONT_HANDLE, FRONT_ARM, .185);
        if (script < 0) behind(second.plan, second.time, SPARES[0], SPARES[0] + 1, SPARES[0] + 2, .185);
        else nose(second.plan, second.time, script, SPARES[0], SPARES[0] + 1, SPARES[0] + 2);
      }
    } else if (act) behind(act.plan, act.time, FRONT_BASE, FRONT_HANDLE, FRONT_ARM, .185);
    else nose(front, t, t, FRONT_BASE, FRONT_HANDLE, FRONT_ARM);
    under = .284 + this.rear - (this.front - this.rear) / 3.6 * .6;
    const pad = Math.min(under - .004, .272 + (LIFT + .015) * span(t, .12, .42)) - .14 * span(t, DROP, DROP + .1);
    jack(aside?.plan ?? rear, aside?.time ?? t, t, PULL[1], REAR_BASE, REAR_HANDLE, REAR_ARM, t > .06 && t < 1.84, 0, -2.72, Math.PI, 0, pad, 1.0 - .26 * span(t, .12, .42) + .26 * span(t, 1.9, 2.4));
  }

  private setFlank(side: 1 | -1, t: number): void {
    const things = this.groups[side > 0 ? 5 : 6], wing = this.people[side > 0 ? 18 : 20].plan;
    // the tip in the adjuster of the flap, the handle towards his shoulder
    const on = span(t, -.05, .2) - span(t, .86, 1.06), x = .5 + .16 * (1 - on), z = 2.55 + .16 * (1 - on);
    // lower while the nose is
    const y = .335 + .16 * (1 - on) - 1.2 * on * (raised(t, false) - this.front);
    const o = TOOL * THING_FLOATS;
    things[o] = x; things[o + 1] = y; things[o + 2] = z;
    qBody(things, o + 3, Math.PI + .45, .52, 0);
    if (t < -1.6) carried(things, TOOL, wing, t, -.12, .98, .84, 0, -.2, .2, 1 - span(t, -2.6, -1.8));
    const own = side === this.lane ? this.faults.ducking : undefined;
    if (t > 1.06) carried(things, TOOL, own?.plan ?? wing, own?.time ?? t, -.12, own ? .98 - .38 * this.faults.low : .98, .84, 0, -.2, .2, span(t, 1.06, DONE - .02));
  }

  /** Who waits in the garage looks at this and that. */
  private glance(plan: Plan, time: number): More | undefined {
    const { u, length, live } = this.clock, most = 1 - span(u, -CALL, 1 - CALL) + span(u, length - SCRIPT + AWAY - 1, length - SCRIPT + AWAY);
    if (most <= 0) return undefined;
    plan.root(time, root);
    const yaw = root[2] + .75 * gaze(live, plan.seed);
    glance.look![0] = root[0] + 2.5 * Math.sin(yaw); glance.look![1] = 1.35 + .3 * gaze(live, plan.seed + .37); glance.look![2] = root[1] + 2.5 * Math.cos(yaw); glance.look![3] = most;
    return glance;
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
    const time = act?.time ?? this.times[group];
    (act?.plan ?? plan).pose(time, this.clock.live, this.groups[group], figure, at, act && !this.faults.stands(act.plan) ? undefined : this.glance(plan, time) ?? this.faults.watched(i, this.clock));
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
