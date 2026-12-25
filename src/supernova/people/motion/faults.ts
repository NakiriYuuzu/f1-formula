/**
 * What goes wrong with a change of wheels now and then, as the radio tells it. The front jack fails: its man draws it out, and the one who stands by with another brings that in. Or a gun jams at one corner:
 * its gunner throws it down and gets the one of the corner behind him, which has done its work, and the car hits what lies there as it goes. Each is a plan of a fixed length besides the change of wheels
 * itself; what a stop has more than that is a pause at a moment at which its people hold on to what does not give way.
 */
import type { PitFault } from '../../../core/types';
import { THING_FLOATS } from './body';
import { chance, Curve, hump, qMix, span } from './math';
import { HANDS, Plan, press, stance, type More } from './plan';
import { armed, AT_NOSE, CAR, CLEAR, cradle, DONE, GUN, JACK, pistol, PUSHES, put, raised, SCRIPT, SPENT, type Act, type Clock, type PitCrew } from './stop';

/** How long each takes besides the script (s), and at which second of it a longer stop has its pause: nobody goes anywhere then. */
const TAKES = { jack: 5.7, gun: 4.25 }, WAITS = { jack: 2.14, gun: .55 };
/** The moment of the script at which the gun jams, on the nut of a new wheel: from here on its gunner has a clock of his own. */
const JAMS = 1.2;
/** Moments of the first jack: when its man leans on the bar, how long he does, and when he draws it out. A long stop has more tries like the last ones. */
const TRIES = [.02, .94, 1.86], LEANS = .6;
export const OUT = 2.85;
/** So far each try lifts the nose on its springs, before it sinks back (m): the wheels stay on the ground. */
const GIVES = [.013, .007, .007];
/** Who has set the wing goes down on his heels, and is up again, between these moments of his plan. */
const DUCKS = [1.9, 2.6, 3, 3.7];
/** How the gun lies: on its side before the front wheel, the socket in the way of the rear one, which goes wide as the car turns out. x outward, y, z of the socket, its yaw and its turn about its own axis. Its middle
 *  is that far behind the socket (m). */
const LIES = [1.42, .053, 2.42, -Math.PI / 2 + .6, -Math.PI / 2], MIDDLE = .17;
/** The rear wheel gets there so long after the car has gone (s), at 7.6 m/s. The gun slides for so long, so far out and forward (m), and turns by so much about the vertical (rad) and once over. */
const HIT = 1.09, SLIDES = 1.02, FLIES = [.66, 1.55], TURNS = 4.42;
/** Where the gun is handed over: the same five. */
const HANDED = [1.74, .80, 1.30, -Math.PI / 2, -.35];
/** On the script: from when on the man with the new wheel stands clear of the car, and when he has the hand on the gun that it has hit. */
const STANDS = 2.95, PICKS = 6.4;
/** On his plan of the time before: when he stands out of the way. */
const RESTS = 3.75;

const at = new Float64Array(5), more: More = { look: new Float64Array(4) };
/** Things of one group to those of another one on the same side. */
const copy = (from: Float64Array, a: number, to: Float64Array, b: number) => { for (let c = 0; c < THING_FLOATS; c++) to[b * THING_FLOATS + c] = from[a * THING_FLOATS + c]; };
/** From where it is to a place, `s` of the way. */
const spare = new Float64Array(THING_FLOATS);
function towards(things: Float64Array, thing: number, to: ArrayLike<number>, s: number): void {
  if (s <= 0) return;
  const o = thing * THING_FLOATS;
  put(spare, 0, to[0], to[1], to[2], to[3], to[4], 0);
  for (let c = 0; c < 3; c++) things[o + c] += (spare[c] - things[o + c]) * s;
  qMix(things, o + 3, things, o + 3, spare, 3, s);
}

export class Faults {
  /** The fault that is played at the moment. */
  private fault?: PitFault;
  /** Where it is on its plans, and on the script of those who have waited for it. */
  private time = 0;
  script = 0;
  /** The corner whose gun jams: the front one on the side of the lane, whose rear wheel comes by where it lies. */
  readonly corner: number;
  /** While the first front jack fails: who has it, who has the second one, where that is on the script, and how hard the first is pushed. */
  failing = false;
  first!: Act; second?: Act;
  jacks = 0; push?: number;
  /** While the nose stays down: who has set the wing on the side of the lane, and how far down he is (0 to 1). */
  ducking?: Act; low = 0;
  private readonly plans = new Map<number, Plan>();
  private ducks!: Plan;
  private clears!: Plan;
  private jammed!: Curve;
  private lent!: Curve;

  constructor(private readonly crew: PitCrew) { this.corner = crew.lane > 0 ? 0 : 1; }
  /** The corner whose first gun lies about, or is brought home by somebody else: -1 none. */
  get spent(): number { return this.fault === 'gun' && this.time >= 0 ? this.corner : -1; }

  /** Writes the plans, like Jobs.exchanges(). */
  write(): void {
    const { crew } = this;
    crew.other = { job: 'jack', out: [12, 14], home: [12, 14] }; this.writeJack(); this.settle('jack', [12, 14]);
    const c = this.corner * 3;
    crew.other = { job: 'gun', out: [], home: [c + 2, c + 6] }; this.writeGun(); this.settle('gun', [c, c + 2, c + 6]);
  }
  private settle(fault: PitFault, who: number[]): void {
    for (const i of who) this.plans.get(i)!.settle(t => {
      this.crew.set({ u: t + (fault === 'jack' ? 0 : i % 3 === 2 ? TAKES.gun : JAMS), length: SCRIPT + TAKES[fault], live: 0, fault });
      return this.crew.groups[this.crew.people[i].group];
    });
  }

  private writeJack(): void {
    const { crew } = this, s = -crew.lane, { plan: own } = crew.people[12], spare = crew.people[14].plan, first = own.branch(0), second = spare.branch(0), aside = second.here;
    TRIES.forEach((t, i) => first.shift(t, t + .27, i ? { ...PUSHES, y: .74, lean: .52 } : PUSHES).shift(t + LEANS, t + LEANS + .3, { y: AT_NOSE.y, lean: AT_NOSE.lean, z: AT_NOSE.z, bend: AT_NOSE.bend }));
    // Back with it and aside, where he goes after every stop, and once the other one has the nose up round to where that has stood.
    first.look(.5, .9, CAR, 0, .2, 3).go(OUT, 3.45, { ...AT_NOSE, z: AT_NOSE.z + .9 }, true).go(3.45, 4.85, stance('ready', s * 2.24, 4.45, Math.PI + s * 1.15, { y: .84, lean: .14 }), true)
      .go(5.95, 7.4, { ...aside, yaw: Math.PI + s * .25 }, true).look(6, 6.6, CAR, 0, .3, 2.4);
    crew.back(first, 3.2, JACK, TAKES.jack, own.first);
    this.plans.set(12, first);
    // He steps up behind the first one as soon as that gives up, and follows it in.
    second.go(2.32, 4.08, { ...AT_NOSE, z: AT_NOSE.z + 2.6 }, true).go(4.08, 5.64, AT_NOSE, true);
    crew.back(crew.lifts(second, TAKES.jack), 3.5, JACK, TAKES.jack, spare.first);
    this.plans.set(14, second);
    // Who has set the wing on the side of the lane goes a little further off and looks under the nose, low enough to be looked over.
    const { plan: wing } = crew.people[crew.lane > 0 ? 18 : 20], ducks = wing.branch(DONE), stands = { ...ducks.here, x: 2.6 };
    this.ducks = ducks.go(DUCKS[0], DUCKS[1], stance('squat', 2.7, 3.75, -1.6), true).go(DUCKS[2], DUCKS[3], stands, true);
  }

  private writeGun(): void {
    const { crew, corner } = this, own = crew.people[corner * 3].plan, { here } = own.branch(JAMS);
    const jam = new Plan(own.seed, here, [cradle(SPENT), pistol(SPENT)]).look(-90, -80, SPENT);
    // He pulls at it, once more with all his weight, and throws it down beside him.
    jam.shift(.06, .42, { x: here.x + .05, y: here.y - .01, lean: here.lean - .14 }).shift(.6, .95, { x: here.x + .1, y: here.y - .02, lean: here.lean - .36, bend: .24 })
      .shift(1.0, 1.42, { y: here.y, lean: here.lean - .2, bend: .24, twist: .35 }).hand(0, 1.02, 1.5, HANDS.ready).hand(1, 1.42, 1.95, HANDS.reach)
      .shift(1.5, 2.1, { x: here.x + .04, y: here.y - .03, lean: .36, bend: .2, twist: -.4 }).look(1.7, 2.1, GUN)
      .hand(1, 2.4, 2.9, pistol(GUN)).hand(0, 3.15, 3.6, cradle(GUN)).shift(2.95, 3.65, { ...here, lean: here.lean - .1 }).shift(3.7, 4.1, here);
    this.plans.set(corner * 3, jam);
    this.jammed = new Curve([[.86, .93, .401, 1.8, 0, 0], [1.05, 1.3, .43, 1.82, .05, 0], [1.22, 1.39, .42, 1.95, .15, -.05], [1.42, 1.44, .3, 2.16, .35, -.3], [1.52, 1.45, .235, 2.25, .44, -.6], [1.62, 1.45, .125, 2.33, .52, -.85],
      [1.68, 1.445, .06, 2.37, .56, -.98], [1.76, 1.435, .07, 2.4, .58, -1], [1.84, 1.43, LIES[1], 2.415, .6, -1.02], [2, LIES[0], LIES[1], LIES[2], .6, LIES[4] + .55]]);
    // The one behind him has done his work: up from his knee, there at a jog, and he holds it out to him.
    const lender = crew.people[corner * 3 + 6].plan, lend = lender.branch(DONE);
    lend.hand(0, .6, 1.02, cradle(GUN), [0, .12, .04]).look(.55, .8, CAR, .8, .3, 1.6).go(.62, 1.28, stance('ready', 2.52, -1.62, -.5, { y: .9, lean: .14 }), true)
      .go(1.28, 2.62, stance('ready', 2.46, .70, -.7, { y: .84, lean: .44, bend: .3 })).hand(1, 2.2, 2.65, HANDS.ready).look(2.1, 2.5, GUN)
      .hand(0, 2.95, 3.4, HANDS.ready).go(3.15, 4.2, stance('ready', CLEAR, -.4, -Math.PI / 2 + .25, { y: .9, lean: .14 }), true).look(3.3, 3.8, CAR, .8, .3, 1.8).hands(4.4, 5, HANDS.hang);
    crew.back(lend, 4.3, 0, TAKES.gun - JAMS, lender.first);
    this.plans.set(corner * 3 + 6, lend);
    this.lent = new Curve([[2.95, ...HANDED], [3.35, 1.52, .62, 1.62, -Math.PI / 2, -.5], [3.62, 1.36, .43, 1.8, -Math.PI / 2, -.55], [3.88, .93, .401, 1.8, -Math.PI / 2, -.55]]);
    // Whoever is nearest to what the car has hit takes it home, once it lies still.
    const on = crew.people[corner * 3 + 2].plan;
    // Until then he is in nobody's way or sight, and out of the way of the car by the time that goes.
    this.clears = on.branch(DONE).go(1.9, 2.5, stance('ready', 2.56, 3.1, -2.4, { y: .9, lean: .12 }), true).go(2.5, RESTS - .17, stance('ready', 2.58, 4.5, -2.5, { y: .9, lean: .12 }), true)
      .go(RESTS + .18, RESTS + 1.25, { ...on.branch(STANDS).here, x: CLEAR + .04, z: 2.74 }, true).hands(RESTS + 1.1, RESTS + 1.65, HANDS.hang).look(RESTS + 1, RESTS + 1.5, -1, 0, -.1, 4);
    // Behind it and round the one with the wing on the side of the box: on the other side others drive past.
    const last = this.clears.branch(RESTS + 1.7);
    last.look(3, 3.3, SPENT).go(4.2, 4.9, stance('ready', 1.8, 3.15, -2.2, { y: .9, lean: .12 }), true).go(4.9, 5.6, stance('ready', 1.74, 4.2, -2.4, { y: .9, lean: .12 }), true).go(5.6, PICKS - .2, stance('squat', 2.43, 4.44, -2.75), true).hand(1, PICKS - .5, PICKS, press(SPENT, -.05, 0, -.2, 1, 0, 0, { close: .5, fx: 0, fy: -.2, fz: 1 }))
      .go(PICKS + .1, PICKS + .9, stance('ready', 2.45, 4.49, -2.75, { y: .9, lean: .1 }), true).hand(0, PICKS + .6, PICKS + 1.1, cradle(SPENT)).hand(1, PICKS + 1.15, PICKS + 1.6, pistol(SPENT)).look(PICKS + .6, PICKS + 1.2, -1, 0, -.1, 3);
    // He is the last, and has the farthest to go.
    crew.back(last, PICKS + 1.3, 0, 0, on.first, 3.15);
    this.plans.set(corner * 3 + 2, last);
  }

  /** Which fault is played at a moment, and who does what else for it. */
  choose({ u, length, fault, nose }: Clock): PitFault | undefined {
    const { crew } = this, from = fault === 'gun' ? JAMS : 0;
    this.failing = false; this.ducking = undefined;
    if (!fault || length < SCRIPT + TAKES[fault] || u <= -50) return this.fault = undefined;
    const pause = length - SCRIPT - TAKES[fault], wait = WAITS[fault], t = u - from;
    this.fault = fault;
    const lap = fault === 'jack' ? TRIES[2] - TRIES[1] : Infinity, again = t - wait - pause % lap;
    const time = this.time = t <= wait ? t : again < 0 ? wait : t < wait + pause ? wait - lap + again % lap : t - pause, script = this.script = time < 0 ? u : time < TAKES[fault] ? from : from + time - TAKES[fault];
    const { jobs, people } = crew, { plans, corner } = this;
    if (fault === 'gun') {
      if (time >= 0 && time < TAKES.gun) jobs.use(corner * 3, plans.get(corner * 3)!, time);
      else jobs.use(corner * 3, people[corner * 3].plan, script);
      if (time > .5) jobs.use(corner * 3 + 6, plans.get(corner * 3 + 6)!, time);
      if (script > STANDS) jobs.use(corner * 3 + 2, plans.get(corner * 3 + 2)!, script);
      else if (u > DONE) jobs.use(corner * 3 + 2, this.clears, Math.min(u, RESTS) + Math.max(0, script - JAMS));
    } else if (time >= 0) {
      this.failing = true;
      this.jacks = time - TAKES.jack;
      this.push = 0;
      for (const from of TRIES) this.push += span(time, from, from + .27) - span(time, from + LEANS, from + LEANS + .3);
      if (nose === undefined) {
        jobs.use(12, plans.get(12)!, time); jobs.use(14, plans.get(14)!, time);
        const wing = crew.lane > 0 ? 18 : 20, at = Math.min(u, 2.8) + Math.max(0, Math.min(1.2, time - 6));
        if (u > DONE && this.jacks < 2.69) { jobs.use(wing, this.ducks, at); this.ducking = crew.acts[wing]; this.low = span(at, DUCKS[0], DUCKS[1]) - span(at, DUCKS[2], DUCKS[3]); }
      } else {
        // The one who stands by takes the old nose home if there is a new one: then the first jack does it after all.
        jobs.use(12, people[12].plan, Math.max(0, this.jacks));
        this.push = this.jacks < 0 ? .4 * this.push : undefined;
      }
      this.first = crew.acts[12]!; this.second = nose === undefined ? crew.acts[14] : undefined;
    }
    return fault;
  }
  /** The height of the front axle: it gives a little at each try, and comes up with the second jack. */
  nose(): number {
    const { time } = this;
    if (time > TAKES.jack) return raised(time - TAKES.jack, false);
    let up = 0;
    for (let i = 0; i < TRIES.length; i++) up += GIVES[i] * span(time, TRIES[i] + .04, TRIES[i] + .28) * (1 - span(time, TRIES[i] + .3, TRIES[i] + .85));
    return up;
  }

  /** The two guns, once those of their own corners are where they would be. */
  guns(): void {
    const { crew, corner, time, script } = this, things = crew.groups[corner], after = crew.groups[corner + 2], { live, u, length, gone = u - length } = crew.now, lend = this.plans.get(corner * 3 + 6)!;
    if (time < 0) return;
    // The gun that has jammed: it gives a little as he pulls at it.
    const heave = span(time, .05, .3) * (1 - span(time, .8, .92)), w = live * 15, slid = Math.max(0, Math.min(1, (gone - HIT) / SLIDES)), way = 1 - (1 - slid) ** 2;
    this.jammed.read(time, at);
    at[0] += heave * .007 * (1 + Math.sin(w)); at[3] += -Math.PI / 2 + heave * .045 * Math.sin(w + 1); at[4] += -.55 + heave * .08 * Math.sin(w);
    if (slid > 0) {
      const yaw = at[3];
      at[3] += TURNS * way; at[4] -= 2 * Math.PI * span(slid, 0, .55);
      at[0] += FLIES[0] * (1 - (1 - slid) ** 3) + MIDDLE * (Math.sin(at[3]) - Math.sin(yaw)); at[2] += FLIES[1] * way + MIDDLE * (Math.cos(at[3]) - Math.cos(yaw));
      at[1] += .34 * hump(slid / .55) + .04 * hump((slid - .55) / .3);
    }
    put(things, SPENT, at[0], at[1], at[2], at[3], at[4], 0);
    if (script > PICKS) armed(things, SPENT, this.plans.get(corner * 3 + 2)!, script, span(script, PICKS, PICKS + 1));
    copy(things, SPENT, after, SPENT);
    // The other one goes from hand to hand, and home with who has it.
    if (time < TAKES.gun) {
      armed(after, GUN, lend, time, span(time, .7, 1.4));
      towards(after, GUN, HANDED, span(time, 2.15, 2.72));
      if (time > 2.95) { this.lent.read(time, at); towards(after, GUN, at, 1); }
      copy(after, GUN, things, GUN);
    } else copy(things, GUN, after, GUN);
    crew.sockets[corner + 2] += crew.sockets[corner] - STALLED;
    crew.sockets[corner] = STALLED;
  }

  /** Those who only make room have eyes for the trouble too. */
  stands(plan: Plan): boolean { return plan === this.ducks || plan === this.clears; }
  /** Whoever has nothing to do looks where the trouble is. And while a car stands on, who lets it go looks out for those that come down the lane. */
  watched(i: number, { u, length, stood = 0, gone = u - length }: Clock): More | undefined {
    const { crew, fault, time } = this, { side, plan: { seed } } = crew.people[i], look = more.look!;
    if (i === 16 && stood > 0) {
      const s = -crew.lane;
      look[0] = -s * 3; look[1] = 1.2; look[2] = -9; look[3] = .9 * span(stood, .3, 1.1) * (1 - span(gone, .2, .8));
      return more;
    }
    if (!fault) return undefined;
    // Those behind have wheels to change first.
    const late = (i > 5 && i < 12 ? 1.75 : fault === 'gun' ? 1.7 : .8) + .5 * chance(seed, 51);
    look[0] = fault === 'jack' ? 0 : side * crew.lane * 1.1; look[1] = .45; look[2] = fault === 'jack' ? 3.5 : 1.7;
    look[3] = span(u, late, late + .6) * (1 - span(time, TAKES[fault] - .5, TAKES[fault] + .1));
    return look[3] > 0 ? more : undefined;
  }
}
/** How far the socket of a gun has turned as it jams (rad), see PitCrew.setCorner. */
const STALLED = -40 + 40 * span(JAMS, 1.08, 1.37);
