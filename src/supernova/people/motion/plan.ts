/**
 * What one person does, written down once as stances, steps and holds, and read at any moment. The feet follow by themselves: a
 * move takes the steps its length and time ask for, and the weight goes over the standing foot before the other one lifts.
 */
import { createFigure, type Figure } from '../skeleton';
import { atEase, BODY, CHEST, FOOT, KNEE_L, goals, solve, THING_FLOATS, wrists, type Goal } from './body';
import { chance, Curve, ease, excess, glide, hump, norm, span, turn, wander, within } from './math';

/** How somebody stands: the pelvis over a point of the ground, the back, and where the balls of the feet are from that point. */
export interface Stance {
  x: number; z: number; yaw: number;
  /** height of the pelvis */
  y: number;
  lean: number; roll: number; bend: number; side: number; twist: number;
  /** left, then right: to the left, forward, turned out, heel raised */
  feet: readonly [readonly [number, number, number, number], readonly [number, number, number, number]];
  /** left, right: that knee is on the ground and carries the pelvis */
  knees: readonly [number, number];
  /** how much he shifts about while he waits, 0..1 */
  idle: number;
}
type Shape = Omit<Stance, 'x' | 'z' | 'yaw'>;
const shape = (y: number, lean: number, bend: number, feet: Stance['feet'], idle = 1): Shape => ({ y, lean, bend, roll: 0, side: 0, twist: 0, feet, knees: [0, 0], idle });
/** The stances of a crew. A knee on the ground carries the pelvis at a height that follows from the length of the thigh. */
export const STANCES = {
  stand: shape(.955, .01, .02, [[.12, .05, .12, 0], [-.12, .06, -.12, 0]]),
  /** on the toes, before something happens */
  ready: shape(.86, .30, .22, [[.2, .22, .15, 0], [-.2, -.02, -.2, .12]], .6),
  /** bent over a wheel */
  stoop: shape(.80, .72, .42, [[.24, .24, .2, 0], [-.24, .1, -.2, 0]], .25),
  squat: shape(.52, .42, .35, [[.2, .24, .3, .28], [-.2, .18, -.3, .4]], .3),
  /** right knee on the ground */
  kneel: { ...shape(.492, .14, .14, [[.17, .40, .12, 0], [-.13, -.26, -.05, 1.3]], .35), knees: [0, 1] as const },
  /** weight on the front leg, pushing against something */
  lunge: shape(.80, .62, .16, [[.12, .22, .08, 0], [-.15, -.52, -.25, .5]], .2),
  sit: shape(.50, -.02, .10, [[.13, .42, .1, 0], [-.13, .42, -.1, 0]]),
};
export const stance = (kind: keyof typeof STANCES, x: number, z: number, yaw: number, more: Partial<Shape> = {}): Stance => ({ ...STANCES[kind], x, z, yaw, ...more });
/** The same with the right leg for the left. */
export const swapped = (s: Stance): Stance => ({ ...s, roll: -s.roll, side: -s.side, twist: -s.twist, knees: [s.knees[1], s.knees[0]],
  feet: [[-s.feet[1][0], s.feet[1][1], -s.feet[1][2], s.feet[1][3]], [-s.feet[0][0], s.feet[0][1], -s.feet[0][2], s.feet[0][3]]] });

const goal = (on: number, x: number, y: number, z: number, ax: number, ay: number, az: number, more: Partial<Goal> = {}): Goal =>
  ({ on, x, y, z, ax, ay, az, flat: false, close: 1, fx: 0, fy: 0, fz: 0, out: 0, ...more });
/** A fist around a bar of a thing; a is along the bar, towards the thumb. */
export const grip = (on: number, x: number, y: number, z: number, ax: number, ay: number, az: number, more?: Partial<Goal>) => goal(on, x, y, z, ax, ay, az, more);
/** The palm on a surface; a goes into it. */
export const press = (on: number, x: number, y: number, z: number, ax: number, ay: number, az: number, more?: Partial<Goal>) => goal(on, x, y, z, ax, ay, az, { flat: true, close: .04, ...more });
/** A hand held free, as the left one, from the ground of somebody upright: it moves with the chest. */
const free = (x: number, y: number, z: number, ax: number, ay: number, az: number, more?: Partial<Goal>) => goal(CHEST, x, y - 1.22, z + .018, ax, ay, az, { close: .32, ...more });
const l = Math.hypot(.3, .95);
export const HANDS = {
  hang: free(.245, .845, .045, -.3 / l, 0, .95 / l),
  /** beside the ribs, elbows bent: whoever runs */
  run: free(.21, 1.06, .16, -.35, .55, .76, { close: .7 }),
  /** before the belly, elbows bent */
  ready: free(.15, 1.08, .30, -.6, .64, .48, { close: .45 }),
  /** down and forward, about to take hold */
  reach: free(.19, .98, .42, -.7, .5, .5, { close: .2 }),
  hips: free(.20, .985, .02, .25, .55, .80, { close: .5, out: .55 }),
  up: free(.27, 1.93, .12, -.97, 0, -.243, { close: .06 }),
  /** a palm beside the head: done */
  done: free(.36, 1.62, .22, -.95, .1, -.29, { close: .06 }),
  folded: free(-.10, 1.20, .20, 0, .8, .6, { close: .4 }),
  /** at the side of the helmet */
  helmet: free(.13, 1.62, .05, -.2, .8, -.56, { close: .15, out: .8 }),
  knee: goal(KNEE_L, .01, .07, .075, 0, 0, -1, { flat: true, close: .4 }),
};
/** Arms crossed, the right one on top. */
export const FOLDED = [HANDS.folded, { ...HANDS.folded, y: HANDS.folded.y + .055, z: HANDS.folded.z + .035, wrist: undefined }] as const;
/** the same for the right hand */
const mirrored = (g: Goal): Goal => g.on >= 0 ? g : { ...g, on: g.on === CHEST ? CHEST : KNEE_L + 0 === g.on ? g.on - 1 : g.on, x: -g.x, ax: -g.ax, fx: -g.fx, wrist: undefined };

const same = (g: Goal, h: Goal) => g.on === h.on && g.x === h.x && g.y === h.y && g.z === h.z && g.ax === h.ax && g.ay === h.ay && g.az === h.az;
interface Hold { a: number; b: number; goal: Goal; via: readonly [number, number, number]; swing: number; /** the wrist as the hold begins and as it ends */ first?: Float64Array; last?: Float64Array }
interface Look { a: number; b: number; on: number; x: number; y: number; z: number }
/** `ahead`: how far forward the step went that ends here */
interface Plant { a: number; b: number; x: number; z: number; yaw: number; heel: number; land: number; off: number; ahead: number; /** time the heel takes before the foot lifts */ roll?: number }
interface Move { a: number; b: number; from: Stance; to: Stance; /** the longest step (m) */ step?: number }
/** What comes on top of a plan at a moment. look: a point in the frame of the goals, and how much it draws the eyes, 0..1. body: added to the pelvis and the back, see BODY. */
export interface More { look?: Float64Array; body?: Float64Array }
const NOWHERE = [0, 0, 0] as const;
export const nearest = (yaw: number, to: number) => yaw + 2 * Math.PI * Math.round((to - yaw) / (2 * Math.PI));
/** Longer than this he turns, goes and turns again (m). */
const FAR = 1.1;
/** The way he faces while he goes from here to there between two moments, when he starts, and when he is there. */
export function legs(a: number, b: number, from: Stance, to: Stance): readonly [way: number, start: number, end: number] {
  const way = nearest(Math.atan2(to.x - from.x, to.z - from.z), from.yaw), turning = (by: number) => Math.abs(by) > .7 ? .2 + .3 * Math.abs(by) : 0;
  return [way, a + turning(way - from.yaw), b - turning(nearest(to.yaw, way) - way)];
}
/** How far he is at some shares of that time. */
export const PACE = [[0, 0], [.2, .1067], [.35, .3], [.65, .7], [.8, .8933], [1, 1]];
const body = new Float64Array(BODY + 1), aim = new Float64Array(3), soft = new Float64Array(3);
const trial = createFigure(), spare = new Float64Array(2);
const moving: Goal[] = Array.from({ length: 4 }, () => ({ ...HANDS.hang }));

export class Plan {
  private readonly keys: number[][] = [];
  private readonly moves: Move[] = [];
  private readonly holds: [Hold[], Hold[]] = [[], []];
  private readonly looks: Look[] = [];
  private readonly plants: [Plant[], Plant[]] = [[], []];
  private last: Stance;
  private curve?: Curve;
  readonly scale: number;

  constructor(readonly seed: number, readonly first: Stance, hands: readonly [Goal, Goal] = [HANDS.hang, HANDS.hang], from = -100) {
    this.last = first;
    this.scale = .965 + .07 * chance(seed, 3);
    this.key(from, first);
    hands.forEach((g, i) => this.holds[i].push({ a: -Infinity, b: Infinity, goal: atEase(i ? mirrored(g) : g, i), via: NOWHERE, swing: g === HANDS.hang ? 1 : 0 }));
    this.looks.push({ a: -Infinity, b: Infinity, on: -1, x: 0, y: -.25, z: 2.5 });
  }
  private key(t: number, s: Stance): void {
    const at = [t, s.x, s.y * this.scale, s.z, s.yaw, s.lean, s.roll, s.bend, s.side, s.twist, ...s.knees, s.idle], last = this.keys.at(-1);
    if (last && t - last[0] < 1e-6) this.keys[this.keys.length - 1] = at; else this.keys.push(at);
  }
  /** when the last move ends */
  get end(): number { return this.moves[this.moves.length - 1]?.b ?? 0; }
  /** where the last move ended */
  get here(): Stance { return this.last; }
  /** Runs or walks a long way straight ahead: up to speed (m/s), and out of it again. Returns when he is there. */
  run(a: number, to: Stance, speed: number, push = 2.6): number {
    const from = this.last, d = Math.hypot(to.x - from.x, to.z - from.z), way = nearest(Math.atan2(to.x - from.x, to.z - from.z), from.yaw), there = { ...to, yaw: nearest(to.yaw, way) }, top = Math.min(speed, Math.sqrt(d * push)), up = top / push, time = d / top + up, fast = span(top, 2, 3.4);
    this.key(a, from);
    const stride = { ...STANCES.stand, yaw: way, y: .925 - .014 * top, lean: .02 + .045 * top, bend: .03 + .03 * top, idle: 0 };
    for (let t = up / 2; t < time - up / 4; t += up / 2) {
      const left = time - t, share = (t < up ? push * t * t / 2 : left < up ? d - push * left * left / 2 : top * (t - up / 2)) / d;
      this.key(a + t, { ...stride, x: from.x + (to.x - from.x) * share, z: from.z + (to.z - from.z) * share });
    }
    this.moves.push({ a, b: a + time, from, to: there, step: .72 + .16 * top * fast });
    this.key(a + time, this.last = there);
    return a + time;
  }
  /** From one stance to the next between two moments, on as many steps as that takes. straight: does not turn to where he goes. bow: goes round something, so far aside in the middle of the way (m). */
  go(a: number, b: number, to: Stance, straight = false, bow = 0): this {
    const from = this.last, dx = to.x - from.x, dz = to.z - from.z, d = Math.hypot(dx, dz);
    this.key(a, from);
    const [way, t0, t1] = legs(a, b, from, to);
    if (d > FAR && !straight && t1 - t0 > .3) {
      // Turn, go, turn: a turn takes its own steps.
      const end = nearest(to.yaw, way), speed = d / (t1 - t0), aside = bow * 4 / d, facing = (share: number) => way + Math.atan(aside * (1 - 2 * share));
      const upright = (s: Stance): Partial<Stance> => ({ feet: STANCES.stand.feet, y: Math.max(.88, s.y), lean: Math.min(.2, s.lean), bend: Math.min(.2, s.bend), knees: [0, 0], idle: 0 });
      if (t0 > a) this.move(a, t0, { ...from, ...upright(from), yaw: facing(0) });
      const stride = { ...STANCES.stand, yaw: way, y: .925 - .012 * speed, lean: .03 + .05 * speed, bend: .04 + .03 * speed, idle: 0 };
      for (const [when, share] of PACE.slice(1, -1)) {
        const off = aside * share * (1 - share);
        this.key(t0 + (t1 - t0) * when, { ...stride, yaw: facing(share), x: from.x + dx * share + dz * off, z: from.z + dz * share - dx * off });
      }
      this.move(t0, t1, t1 < b ? { ...to, ...upright(to), yaw: facing(1) } : { ...to, yaw: end });
      if (t1 < b) this.move(t1, b, { ...to, yaw: end });
    } else this.move(a, b, { ...to, yaw: nearest(to.yaw, from.yaw) });
    return this;
  }
  private move(a: number, b: number, to: Stance): void {
    this.moves.push({ a, b, from: this.last, to });
    this.key(b, this.last = to);
  }
  /** Changes the back, the height or the place of the hips a little: the feet stay. */
  shift(a: number, b: number, more: Partial<Stance>): this {
    const { last, scale } = this, to = { ...last, ...more }, dx = (to.x - last.x) / scale, dz = (to.z - last.z) / scale, sin = Math.sin(last.yaw), cos = Math.cos(last.yaw);
    const stay = ([side, ahead, out, heel]: Stance['feet'][0]) => [side - dx * cos + dz * sin, ahead - dx * sin - dz * cos, out, heel] as const;
    return this.go(a, b, { ...to, feet: [stay(last.feet[0]), stay(last.feet[1])] });
  }
  /** A plan for something in between: he begins as he stands here at a moment at which nothing of him moves. */
  branch(t: number): Plan {
    const plan = new Plan(this.seed, this.stood(t));
    for (const i of [0, 1] as const) plan.holds[i][0] = { ...this.holds[i].findLast(h => h.a <= t)!, a: -Infinity, b: Infinity };
    plan.looks[0] = { ...this.looks.findLast(l => l.a <= t)!, a: -Infinity, b: Infinity };
    return plan;
  }
  private stood(t: number): Stance { return this.moves.findLast(m => m.b <= t)?.to ?? this.first; }
  /** Back to how `other` stands at moment `t`: the feet and the back from `leave`, the hands from `hands` on, all there at `arrive`. */
  resume(leave: number, arrive: number, other: Plan, t: number, hands = leave, straight = false): this {
    this.go(leave, arrive, other.stood(t), straight);
    for (const i of [0, 1] as const) {
      const list = this.holds[i], next = other.holds[i].findLast(h => h.a <= t)!;
      if (same(list[list.length - 1].goal, next.goal)) continue;
      list[list.length - 1].b = hands;
      list.push({ ...next, a: arrive, b: Infinity, via: NOWHERE });
    }
    const { on, x, y, z } = other.looks.findLast(l => l.a <= t)!;
    return this.look(leave, arrive, on, x, y, z);
  }
  /** One hand leaves its goal at `leave` and has the next at `arrive`. via: swerve in the middle of the way, away from the body, up and forward (m). */
  hand(i: 0 | 1, leave: number, arrive: number, to: Goal, via: readonly [number, number, number] = NOWHERE): this {
    const list = this.holds[i];
    if (leave < list[list.length - 1].a || arrive <= leave) throw new Error(`hand ${i} is not free at ${leave}`);
    list[list.length - 1].b = leave;
    list.push({ a: arrive, b: Infinity, goal: atEase(i ? mirrored(to) : to, i), via, swing: to === HANDS.hang ? 1 : to === HANDS.run ? .6 : 0 });
    return this;
  }
  hands(leave: number, arrive: number, left: Goal, right: Goal = left, via?: readonly [number, number, number]): this { return this.hand(0, leave, arrive, left, via).hand(1, leave, arrive, right, via); }
  /** The eyes go to a point of a thing; on -1: as seen from the chest. */
  look(leave: number, arrive: number, on: number, x = 0, y = 0, z = 0): this {
    this.looks[this.looks.length - 1].b = leave;
    this.looks.push({ a: arrive, b: Infinity, on, x, y, z });
    return this;
  }

  /** The steps: the last two are the feet of the stance, those before fall where the body is in the middle of their stand. */
  private walk(curve: Curve): void {
    const spot = (s: Stance, i: number) => {
      const [side, ahead, out, heel] = s.feet[i], sin = Math.sin(s.yaw), cos = Math.cos(s.yaw);
      return { x: s.x + (side * cos + ahead * sin) * this.scale, z: s.z + (ahead * cos - side * sin) * this.scale, yaw: s.yaw + out, heel };
    };
    for (const i of [0, 1]) this.plants[i].push({ a: -Infinity, b: Infinity, ...spot(this.first, i), land: 0, off: 0, ahead: 0 });
    for (const { a, b, from, to, step } of this.moves) {
      const now = this.plants.map(list => list[list.length - 1]), end = [spot(to, 0), spot(to, 1)];
      const dx = to.x - (now[0].x + now[1].x) / 2, dz = to.z - (now[0].z + now[1].z) / 2, d = Math.hypot(dx, dz), time = b - a;
      // steps to the side are shorter
      const across = Math.abs(dx * Math.cos(from.yaw) - dz * Math.sin(from.yaw)) / Math.max(d, .01);
      const moved = end.map((e, i) => Math.hypot(e.x - now[i].x, e.z - now[i].z) > .025 || Math.abs(e.yaw - now[i].yaw) > .12 || Math.abs(e.heel - now[i].heel) > .3);
      if (!moved[0] && !moved[1]) continue;
      // the foot on the side he goes to steps first
      const turned = to.yaw - from.yaw, lead = (now[0].x - now[1].x) * dx + (now[0].z - now[1].z) * dz + (turned > 0 ? .02 : -.02) >= 0 ? 0 : 1;
      // but not the one that has only just come down
      const fresh = now[0].a > now[1].a ? 0 : 1, first = a - now[fresh].a < .25 ? 1 - fresh : lead;
      let feet: number[];
      if (d < .8 && Math.abs(turned) < 1.1) feet = moved[0] && moved[1] ? [first, 1 - first] : [moved[0] ? 0 : 1];
      else {
        const count = Math.max(2, Math.min(Math.max(Math.round(d / (step ?? Math.min(.9, .4 + .2 * d / time) * (1 - .35 * across))) + 1, Math.round(Math.abs(turned) / .7)), Math.floor(time / .2)));
        feet = Array.from({ length: count }, (_, j) => j % 2 ? 1 - first : first);
      }
      const n = feet.length, beat = time / n, swing = beat * (step && step > .9 ? 1.34 : n > 3 && beat < .42 ? 1.12 : .86);
      const lands = feet.map((_, j) => a + beat * (j + 1) - beat * .04), lifts = lands.map((at, j) => Math.max(a, at - swing, j < 2 ? Math.min(now[feet[j]].a + .14, at - .16) : a));
      feet.forEach((i, j) => {
        const list = this.plants[i], before = list[list.length - 1], final = j >= n - 2;
        let at = end[i];
        if (!final) {
          curve.read((lands[j] + lifts[j + 2]) / 2, body);
          const side = (i ? -.085 : .085) * this.scale, ahead = .075, sin = Math.sin(body[3]), cos = Math.cos(body[3]);
          at = { x: body[0] + side * cos + ahead * sin, z: body[2] + ahead * cos - side * sin, yaw: body[3] + (i ? -.08 : .08), heel: 0 };
        }
        before.b = lifts[j];
        if (before.heel > .8) before.roll = lifts[j] - a;
        const forward = (at.x - before.x) * Math.sin(at.yaw) + (at.z - before.z) * Math.cos(at.yaw);
        // from a knee he rises first, and that heel comes down with it
        before.off = before.heel > .8 ? .5 : Math.max(before.heel, Math.min(.75, .18 + .5 * excess(forward - .1, .1)));
        list.push({ a: lands[j], b: Infinity, ...at, land: at.heel > .5 ? at.heel * .75 : at.heel + (forward > .35 ? -.28 : .16), off: 0, ahead: Math.max(0, forward) });
      });
    }
  }
  private foot(i: number, t: number): number {
    const list = this.plants[i], o = i * FOOT, out = goals.feet;
    let n = list.length - 1;
    while (n > 0 && t < list[n].a) n--;
    const p = list[n];
    if (t <= p.b || n === list.length - 1) {
      const roll = Math.min(.24, (p.b - p.a) * .45);
      out[o] = p.x; out[o + 1] = 0; out[o + 2] = p.z; out[o + 3] = p.yaw;
      out[o + 4] = p.heel + (n ? (p.land - p.heel) * (1 - span(t, p.a, p.a + Math.min(.12, roll))) : 0) + (p.b < Infinity ? (p.off - p.heel) * span(t, p.b - (p.roll ?? roll), p.b) : 0);
      const lift = Math.min(.16, (p.b - p.a) * .4);
      return Math.min(n ? .35 + .65 * span(t, p.a, p.a + .14) : 1, p.b < Infinity ? 1 - span(t, p.b - lift, p.b) : 1);
    }
    const q = list[n + 1], s = (t - p.b) / (q.a - p.b), e = glide(s), long = norm(q.x - p.x, 0, q.z - p.z);
    out[o] = p.x + (q.x - p.x) * e; out[o + 2] = p.z + (q.z - p.z) * e;
    // Whoever runs brings the heel up behind him.
    const far = excess(long - 2.35, .1);
    out[o + 1] = hump(s) * (.035 + .09 * Math.min(1, long) + .3 * far);
    out[o + 3] = p.yaw + (q.yaw - p.yaw) * e; out[o + 4] = p.off + (q.land - p.off) * e + hump(s) * (Math.min(.6, .1 + .45 * q.ahead) + far);
    return s < .5 ? 0 : .35 * ease(s * 2 - 1);
  }
  /** The ground under the pelvis and where he faces: x, z, yaw. */
  root(t: number, out: Float64Array): void {
    (this.curve ?? this.build()).read(t, body);
    out[0] = body[0]; out[1] = body[2]; out[2] = body[3];
  }
  private build(): Curve {
    const curve = this.curve = new Curve(this.keys);
    this.walk(curve);
    return curve;
  }

  /**
   * The figure at moment `t` of the plan. `live` runs on while the plan waits: breath and small shifts follow it. Returns in `at` the x
   * and z of the figure's origin.
   */
  pose(t: number, live: number, things: Float64Array, figure: Figure, at: Float64Array, more?: More): void {
    const curve = this.curve ?? this.build(), { seed } = this, { feet, look, hands } = goals;
    curve.read(t, body);
    const idle = body[BODY], breath = Math.sin(live * (1.5 + .5 * chance(seed, 11)) + 6.28 * chance(seed, 12));
    const wl = this.foot(0, t), wr = this.foot(1, t);
    const cos = Math.cos(body[3]), sin = Math.sin(body[3]), apart = within((feet[0] - feet[FOOT]) * cos - (feet[2] - feet[FOOT + 2]) * sin, .3);
    // Whoever waits has his weight on one leg, and on the other after a while; the hip above the free one hangs.
    const rests = idle * wander(live * .45, seed, 1), over = .5 * (wl - wr) / (wl + wr + .15) * .62 * apart + .04 * rests, sway = idle * .012 * wander(live * .6, seed, 2);
    const to = goals.body;
    for (let c = 0; c < BODY; c++) to[c] = body[c] + (more?.body ? more.body[c] : 0);
    to[0] += over * cos + sway * sin; to[2] += sway * cos - over * sin;
    to[1] -= .06 * Math.abs(over) + idle * .004;
    to[5] -= over * .35 + .05 * rests;
    to[6] += (.010 + .006 * idle) * breath + idle * .03 * wander(live * .5, seed, 3);
    to[7] += over * .3 + .05 * rests; to[8] += idle * .06 * wander(live * .4, seed, 4);
    for (const i of [0, 1] as const) {
      const list = this.holds[i], hand = hands[i];
      let n = list.length - 1;
      while (n > 0 && t < list[n].a) n--;
      const h = list[n], next = t > h.b ? list[n + 1] : h;
      hand.from = this.swung(h, i, 0); hand.to = next === h ? hand.from : this.swung(next, i, 1);
      hand.s = next === h ? 0 : ease((t - h.b) / (next.a - h.b));
      hand.left = h.last; hand.taken = next.first;
      const out = i ? -next.via[0] : next.via[0];
      hand.vx = out * cos + next.via[2] * sin; hand.vy = next.via[1]; hand.vz = next.via[2] * cos - out * sin;
    }
    let n = this.looks.length - 1;
    while (n > 0 && t < this.looks[n].a) n--;
    this.eye(this.looks[n], things, look);
    goals.rest = idle;
    if (t > this.looks[n].b) {
      const next = this.looks[n + 1], s = span(t, this.looks[n].b, next.a);
      this.eye(next, things, soft);
      for (let c = 0; c < 3; c++) look[c] += (soft[c] - look[c]) * s;
    }
    if (more?.look) for (let c = 0; c < 3; c++) look[c] += (more.look[c] - look[c]) * more.look[3];
    solve(figure, this.scale, things, at);
  }
  /** Looks once how the wrists are where a hold on a thing begins and ends: between two holds they turn evenly. `things`: those of a moment. */
  settle(things: (t: number) => Float64Array): void {
    const read = (i: number, t: number) => { this.pose(t, 0, things(t), trial, spare); return wrists[i].slice(); };
    this.holds.forEach((list, i) => { for (const h of list) if (!h.goal.wrist) {
      if (h.a > -Infinity) h.first = read(i, h.a);
      if (h.b < Infinity) h.last = read(i, h.b);
    } });
  }
  /** An arm that hangs swings against the leg of its side. */
  private swung(h: Hold, i: number, slot: number): Goal {
    if (!h.swing) return h.goal;
    const g = moving[i * 2 + slot], o = (1 - i) * FOOT, { feet, body: at } = goals;
    const s = within((feet[o] - at[0]) * Math.sin(at[3]) + (feet[o + 2] - at[2]) * Math.cos(at[3]) - .1, .4) * h.swing;
    Object.assign(g, h.goal);
    g.z += .6 * s; g.y += .45 * excess(s, .1);
    return g;
  }
  private eye(l: Look, things: Float64Array, out: Float64Array): void {
    if (l.on < 0) {
      // before the chest, which is about at the height and turn of the pelvis key
      const yaw = goals.body[3], cos = Math.cos(yaw), sin = Math.sin(yaw);
      out[0] = goals.body[0] + l.x * cos + l.z * sin; out[1] = 1.5 + l.y; out[2] = goals.body[2] + l.z * cos - l.x * sin;
    } else {
      const o = l.on * THING_FLOATS;
      turn(aim, 0, things, o + 3, l.x, l.y, l.z);
      for (let c = 0; c < 3; c++) out[c] = aim[c] + things[o + c];
    }
  }
  /** Everything the checks ask about the feet: the plant that holds at a moment, if one does. */
  planted(i: 0 | 1, t: number): boolean { if (!this.curve) this.build(); return this.plants[i].some(p => t >= p.a && t <= p.b); }
  /** the goal a hand holds at a moment, undefined while it is on its way */
  held(i: 0 | 1, t: number): Goal | undefined { return this.holds[i].find(h => t >= h.a && t <= h.b)?.goal; }
}
