/**
 * A marshal who runs from his post to a car that stands beside the road, waits there, holds and pushes it while it is hooked up, lets go as it is lifted, and
 * walks back. Everything follows from when that began and from what became of the car since: a pause, a replay and a flashback show the same.
 */
import { createFigure } from '../skeleton';
import type { Person } from '../person';
import { THING_FLOATS } from './body';
import { chance, ease } from './math';
import { HANDS, Plan, press, stance } from './plan';

/** Points of a way at even distances (m): x, y, z and the heading at each. */
export const STEP = .5, WAY_FLOATS = 4;
/** How fast he runs, and walks back (m/s). */
const RUN = 4.3, WALK = 1.45;
/** He stands so far from the middle of the car, and his hands lie on it so high and so far out (m). */
export const ASIDE = 1.75;
const HOLD = { up: .66, out: .74 };
/** Seconds he pushes before it is lifted. */
const PUSH = 1.6;

/** What became of the car (race time): when that was known, when it is hooked up, and when nobody is needed there any more. */
export interface Fate { known: number; hooked: number; over: number }

const at = new Float64Array(2), things = new Float64Array(THING_FLOATS);
const hands = (x: number) => press(0, x, 0, 0, 0, -.35, .94, { close: .15, fy: 1, fz: .35, out: .35 });

export class Runner {
  private readonly there: Plan;
  /** race time at which he is with the car */
  readonly arrives: number;
  private rest?: { key: string; plan: Plan; from: number; home: number };
  readonly person: Person;
  private readonly long: number;

  /** `way`: from his post to his place beside the car, where he faces it when he turns by `turn` to the left. `up`: so high he stands at his post (m). `first`: the heading he has there. */
  constructor(private readonly born: number, private readonly way: Float32Array, private readonly turn: number, private readonly up: number, first: number, readonly post: number, seed: number) {
    this.long = (way.length / WAY_FLOATS - 1) * STEP;
    const { long } = this, leave = .5 + 1.4 * chance(seed, 81), yaw = first - way[3], start = stance('stand', 0, 0, Math.atan2(Math.sin(yaw), Math.cos(yaw)));
    this.there = new Plan(seed, start);
    // He sees it, turns, and is off.
    this.there.look(.1, .5, -1, 0, -.2, 12).go(leave, leave + .5, stance('ready', 0, .1, 0), true).hands(leave, leave + .6, HANDS.run);
    const there = this.there.run(leave + .5, stance('stand', 0, long, 0), RUN * (.92 + .16 * chance(seed, 82)));
    this.there.hands(there - .7, there + .1, HANDS.ready).go(there, there + .8, this.beside(0)).look(there - 1, there, -1, 0, -.6, 1.6).shift(there + 1.2, there + 1.9, { lean: .5, bend: .3 }).shift(there + 3.4, there + 4.1, { lean: .08, bend: .05 })
      .hands(there + 3.6, there + 4.4, HANDS.hips).look(there + 4, there + 4.6, -1, 1.2, -.2, 3);
    this.arrives = born + there + 4.5;
    this.person = { figure: createFigure(), x: way[0], y: way[1], z: way[2], yaw: way[3], scale: this.there.scale, outfit: 'marshal', seed: seed * .618 % 1 };
  }
  /** Beside the car, facing it, so much nearer than where he waits. */
  private beside(nearer: number) { return stance('stand', nearer * Math.sin(this.turn), this.long + nearer * Math.cos(this.turn), this.turn); }

  /** What he does once he has been there, by race time from `born` on. */
  private after({ known, hooked, over }: Fate) {
    const key = `${known} ${hooked} ${over}`;
    if (this.rest?.key === key) return this.rest;
    const { born, turn } = this, held = hooked < Infinity, from = Math.max(this.arrives, known, held ? hooked - 1.3 : 0) - born, plan = this.there.branch(from);
    // The weight goes over before a foot lifts.
    let t = from + .4;
    if (held) {
      const push = Math.max(t + .9, hooked - born), end = Math.max(push + .5, hooked - born + PUSH), near = this.beside(ASIDE - HOLD.out - .74), lunge = stance('lunge', near.x, near.z, turn);
      plan.go(t, push - .05, lunge, true).hands(push - .55, push, hands(.2), hands(-.2)).look(t, push - .3, 0, 0, .3, .2).shift(push + .15, push + .6, { lean: .74, x: near.x + .06 * Math.sin(turn), z: near.z + .06 * Math.cos(turn) });
      plan.hands(end - .15, end + .55, HANDS.up, HANDS.ready).go(end + .1, end + 1.3, this.beside(-.9), true).look(end, end + .6, -1, 0, .1, 4).hands(end + 1.5, end + 2.2, HANDS.hang);
      t = end + 2.4;
    }
    t = Math.max(t, over - born) + .6;
    plan.hands(t, t + .7, HANDS.hang).look(t, t + .8, -1, 0, -.3, 6);
    const home = plan.go(t, t + 1.1, stance('stand', 0, this.long - .4, Math.PI)).run(t + 1.1, stance('stand', 0, .05, Math.PI), WALK, 1.6);
    plan.go(home, home + 1, stance('stand', 0, 0, this.there.first.yaw));
    return this.rest = { key, plan, from, home: home + 1 };
  }
  /** Whether he is away from his post at a race time. */
  away(time: number, fate: Fate): boolean {
    return time >= this.born && (fate.known === Infinity || time < this.born + this.after(fate).home);
  }
  /** Poses him. */
  pose(time: number, fate: Fate): Person {
    const t = time - this.born, { way, person, long } = this, last = way.length / WAY_FLOATS - 1, after = fate.known < Infinity ? this.after(fate) : undefined;
    const plan = after && t >= after.from ? after.plan : this.there, sin = Math.sin(this.turn), cos = Math.cos(this.turn);
    things[0] = (ASIDE - HOLD.out) * sin; things[1] = HOLD.up; things[2] = long + (ASIDE - HOLD.out) * cos;
    things[4] = Math.sin(this.turn / 2); things[6] = Math.cos(this.turn / 2);
    plan.pose(t, time, things, person.figure, at);
    // From along the way to the world.
    const u = Math.max(0, Math.min(last, at[1] / STEP)), i = Math.min(last - 1, Math.floor(u)), f = u - i, a = i * WAY_FLOATS, b = a + WAY_FLOATS, over = at[1] - u * STEP;
    const mix = (k: number) => way[a + k] + (way[b + k] - way[a + k]) * f, turned = way[b + 3] - way[a + 3], yaw = way[a + 3] + (turned - 2 * Math.PI * Math.round(turned / (2 * Math.PI))) * f, s = Math.sin(yaw), c = Math.cos(yaw);
    person.x = mix(0) + at[0] * c + over * s; person.z = mix(2) + over * c - at[0] * s; person.yaw = yaw;
    person.y = mix(1) + this.up * (1 - ease(at[1] / 1.2));
    return person;
  }
}
