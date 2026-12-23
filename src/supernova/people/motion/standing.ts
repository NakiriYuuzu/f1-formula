/**
 * Those who stand at their work: engineers at desks and on the radio, marshals at their posts. Each has a plan of half a minute or so that
 * ends as it begins, and goes through it again and again; no two are at the same place in it.
 */
import { JOINT_FLOATS, type Figure } from '../skeleton';
import { BODY, THING_FLOATS } from './body';
import { chance, hump, wander } from './math';
import { FOLDED, grip, HANDS, Plan, press, stance, type More, type Stance } from './plan';
import type { Task } from '../../effects/marshal';

/** What he stands at: the height of its top, and how far from the middle of him its edge is (m). */
export interface Desk { top: number; edge: number }
const DESK: Desk = { top: 1.12, edge: .35 };
/** To the side of him, and from the edge on (m). The fingers are bent over the keys, the palm is above them. */
const KEYS = [.13, .10], MOUSE = [.33, .09], REST = [.36, .05], ABOVE = .042;
const key = press(0, 0, 0, 0, 0, -.97, -.24, { close: .3, fy: -.24, fz: .97 }), keys = [key, { ...key, on: 1 }] as const, mouse = { ...key, on: 2, ay: -1, az: 0, fy: 0, fz: 1, close: .16 };
/** On the edge of it, whoever leans there. */
const edge = press(0, 0, 0, 0, 0, -1, 0, { close: .08, fx: .3, fz: 1, out: .2 }), edges = [edge, { ...edge, on: 1, fx: -.3 }] as const;
/** At the ear, on the cup of the headset. */
const ear = { ...HANDS.helmet, x: .115, wrist: undefined };
/** Places on the screens before him. */
const SCREENS = [[-.42, -.2, .9], [.38, -.16, .9], [0, -.22, .9], [.08, -.42, .6]] as const;

export type Work = 'desk' | 'lean' | 'radio' | 'watch';
export const PERIOD = 32;
/** A little step: he stands otherwise for a while. */
const shuffled = (s: Stance, by: number): Stance => ({ ...s, x: s.x + .05 * by, z: s.z + .03 * by, yaw: s.yaw + .12 * by });

function planOf(work: Work | Task, seed: number): Plan {
  const own = (k: number, from: number, to: number) => from + (to - from) * chance(seed, 60 + k);
  // Every other one waves with one hand, at the foot of the pole.
  if (work === 'wave') return new Plan(seed, stance('stand', 0, 0, 0, { lean: .06, feet: [[.17, .16, .15, 0], [-.17, .06, -.2, 0]], idle: 0 }), [own(6, 0, 1) > .5 ? HANDS.hang : grip(0, 0, .33, 0, 0, 1, 0), grip(0, 0, .06, 0, 0, 1, 0)]);
  if (work === 'show') return new Plan(seed, stance('stand', 0, 0, 0), [grip(0, .4, -.2, -.06, 0, 1, 0, { close: .7, fx: -.3, fz: 1 }), grip(0, -.4, -.2, -.06, 0, 1, 0, { close: .7, fx: .3, fz: 1 })]);
  const desk = work === 'desk', first = stance('stand', 0, 0, own(0, -.06, .06), desk ? { lean: .12, bend: .14 } : {}), second = shuffled(first, own(1, 0, 1) < .5 ? -1 : 1);
  const a = own(2, 5, 8), b = own(3, 16, 19), c = own(4, 25, 27);
  if (desk) {
    // He types, reaches for the mouse, presses the button on his headset to talk, and bends to the screen.
    const plan = new Plan(seed, first, keys).hand(1, a, a + .6, mouse, [0, .05, 0]).hand(1, a + 6, a + 6.6, keys[1], [0, .05, 0]).go(b - 1.6, b - .7, second).hand(1, b, b + .7, ear, [.04, 0, .06]).hand(1, b + 5, b + 5.7, keys[1], [.04, 0, .06])
      .shift(c, c + .8, { lean: .22, bend: .24 }).go(c + 3, c + 4, first);
    for (let t = .6, n = 0; t < PERIOD - 1; t += own(10 + n, 1.6, 3.4), n++) { const [x, y, z] = SCREENS[Math.floor(own(30 + n, 0, 4)) % 4]; plan.look(t, t + .35, -1, x, y, z); }
    return plan.look(PERIOD - .5, PERIOD - .1, -1, 0, -.25, 2.5);
  }
  if (work === 'lean') {
    // His weight is on his hands. Now and then one goes to his ear, and he straightens up for a while.
    const plan = new Plan(seed, { ...first, z: -.05, y: .94, lean: .2, bend: .2 }, edges).hand(1, a, a + .8, ear, [.05, 0, .1]).shift(a, a + .9, { lean: .1, bend: .1 }).hand(1, a + 5, a + 5.8, edges[1], [.05, 0, .1]).shift(a + 5, a + 5.9, { lean: .2, bend: .2 })
      .hand(0, b, b + .8, HANDS.hips).shift(b, b + .9, { lean: .08, bend: .1, roll: .03 }).hand(0, c, c + .8, edges[0]).shift(c, c + .9, { lean: .2, bend: .2, roll: 0 });
    for (let t = .8, n = 0; t < PERIOD - 1.2; t += own(10 + n, 2, 4.5), n++) plan.look(t, t + .45, -1, own(30 + n, -2, 2), own(50 + n, -.5, 0), 2.5);
    return plan.look(PERIOD - .6, PERIOD - .1, -1, 0, -.25, 2.5);
  }
  const talks = work === 'radio', arms = talks ? [HANDS.hips, ear] as const : own(5, 0, 1) < .6 ? FOLDED : [HANDS.hips, HANDS.hips] as const, plan = new Plan(seed, first, arms);
  // Arms down for a while, a step, and back.
  if (talks) plan.hand(1, a, a + .8, HANDS.hang, [.05, 0, .1]).go(b - 2, b - 1.2, second).hand(0, b, b + .8, HANDS.hang).hand(1, b + 3, b + 3.8, ear, [.05, 0, .1]).hand(0, c, c + .8, HANDS.hips).go(c + 1.5, c + 2.4, first);
  else plan.hand(0, a, a + .9, HANDS.hang, [.08, 0, .1]).hand(1, a + .1, a + .95, HANDS.hang, [.08, 0, .1]).go(b - 2, b - 1.2, second).hand(0, b, b + .9, arms === FOLDED ? HANDS.hips : HANDS.ready)
    .hand(0, c, c + .9, arms[0], [.05, 0, .1]).hand(1, c + .12, c + 1, arms[1], [.05, 0, .1]).go(c + 1.5, c + 2.4, first);
  for (let t = .8, n = 0; t < PERIOD - 1.2; t += own(10 + n, 2, 4.5), n++) plan.look(t, t + .45, -1, own(30 + n, -1, 1) * (talks ? .9 : 2.4), own(50 + n, -.45, .1), 2.5);
  return plan.look(PERIOD - .6, PERIOD - .1, -1, 0, -.25, 2.5);
}

const things = new Float64Array(3 * THING_FLOATS), at = new Float64Array(2), sway = new Float64Array(BODY), more: More = {};
for (let i = 0; i < 3; i++) things[i * THING_FLOATS + 6] = 1;
const spot = (i: number, x: number, y: number, z: number) => { const o = i * THING_FLOATS; things[o] = x; things[o + 1] = y; things[o + 2] = z; };

/** Somebody at his work. His place is the ground on which he stood first; the figure is `scale` times the rest pose. */
export class Standing {
  private readonly plan: Plan;
  readonly scale: number;
  private readonly from: number;
  constructor(private readonly work: Work | Task, private readonly seed: number, private readonly desk = DESK) {
    this.plan = planOf(work, seed);
    this.scale = this.plan.scale;
    this.from = PERIOD * chance(seed, 59);
  }
  /** `look`: what goes by, see before(). `held`: the matrix of the pole (along its Y) or of the board that he holds. */
  pose(time: number, figure: Figure, look?: Float64Array, held?: ArrayLike<number>): void {
    const { seed, work, desk: { top, edge } } = this, live = time + this.from, t = live - PERIOD * Math.floor(live / PERIOD);
    more.look = look; more.body = undefined;
    if (work === 'desk') {
      // Bursts of typing, and a hand that wanders over the mat.
      const busy = Math.max(0, wander(live * 1.3, seed, 6)), tap = (k: number) => .007 * busy * Math.abs(Math.sin(live * 9.7 + k));
      spot(0, KEYS[0] + .02 * wander(live, seed, 7), top + ABOVE + tap(0), edge + KEYS[1]);
      spot(1, -KEYS[0] + .02 * wander(live, seed, 8), top + ABOVE + tap(1.9), edge + KEYS[1]);
      spot(2, -MOUSE[0] + .05 * wander(live * 1.7, seed, 9), top + .03, edge + MOUSE[1] + .04 * wander(live * 1.7, seed, 10));
    } else if (work === 'lean') { spot(0, REST[0], top, edge + REST[1]); spot(1, -REST[0], top, edge + REST[1]); }
    else if (held) {
      // The shortest turn that lays Y along the pole. A board stands upright.
      const [x, y, z] = work === 'wave' ? [held[4], held[5], held[6]] : [0, 1, 0], l = 1 / Math.sqrt(2 * (1 + y));
      spot(0, held[12], held[13], held[14]);
      things[3] = z * l; things[4] = 0; things[5] = -x * l; things[6] = (1 + y) * l;
      if (work === 'wave') {
        // His weight goes with it from foot to foot, and the shoulders turn after it.
        sway[0] = .05 * x; sway[1] = -.015 * x * x; sway[4] = .05 * hump(.5 + x / 2); sway[7] = -.06 * x; sway[8] = .22 * x;
        more.body = sway;
      }
    }
    this.plan.pose(t, live, things, figure, at, more);
    if (held || work === 'desk') { things[3] = things[4] = things[5] = 0; things[6] = 1; }
    // Seen from his place, not from below his hips.
    for (let o = 0; o < figure.length; o += JOINT_FLOATS) { figure[o] += at[0] / this.scale; figure[o + 2] += at[1] / this.scale; }
  }
}
