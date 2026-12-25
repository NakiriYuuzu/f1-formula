/**
 * What a crew does before it changes the wheels: another nose, another rear wing, work on the floor or on a corner, fuel. Whoever has no
 * part in it stands ready as stop.ts has him. Each plan ends as that expects its man; a longer job puts its pause where hands work on.
 * Weight shifts a sixth of a second before a foot lifts and settles as long after: plans that take over from another begin and end with that.
 */
import { THING_FLOATS } from './body';
import { Curve, qMix, span } from './math';
import { grip, HANDS, Plan, press, stance, STANCES, type Stance } from './plan';
import { AXLES, CAR, carried, FRONT_HANDLE, HELD, JACK, NOSE_NEW, NOSE_OLD, put, SCRIPT, SPARES, TAIL_NEW, TAIL_OLD, TOOL, WORK, type Act, type Clock, type PitCrew } from './stop';

type Swap = 'nose' | 'tail';
/** So much damage to a wing gets a new one. How long the rules of the game make a nose, a rear wing take (s), see race/pitlane.ts: less damage is touched up in a share of that. */
export const EXCHANGED = .3, NOSE = 6, TAIL = 8;
const WHOLE = { nose: NOSE, tail: TAIL };
/** What a man has in his hands when he holds the part: x, y, z on the car. */
export const PART_AT = { nose: [0, .20, 2.86], tail: [0, .80, -2.22] } as const;
/** Moments at which the old part leaves the car, and the new one is on it. */
export const OFF = { nose: 1.25, tail: 1.9 }, ON = { nose: 3.7, tail: 5.6 };

/** Once both feet are down again this passes until he stands as the change of wheels has him (s). */
const SETTLED = .3;
const v = new Float64Array(8);
type Path = { from: number; curve: Curve; held: readonly [number, number] };
interface Work {
  who: number;
  /** where he works, and which stance he takes there */
  at: Stance; hands: readonly [Point, Point?];
  /** how he moves them: along x, y, z (m), and turns in a second */
  stroke: Point; pace: number;
  /** so long before the job ends he is back (s) */
  ready: number;
  /** which way his palms press there, and his fingers point; one for both unless there are two */
  palms?: readonly (readonly [number, number, number, number, number, number])[];
}
type Point = readonly [number, number, number];

export class Jobs {
  private readonly nose = new Map<number, Plan>();
  private readonly tail = new Map<number, Plan>();
  private readonly works = new Map<string, { who: number; plan: Plan; work: Work; back: number }[]>();
  private readonly paths: Record<'nose' | 'tail', { old: Path[]; fresh: Path[] }>;
  private readonly acts: (Act | undefined)[] = [];
  private readonly pool: Act[] = [];
  private readonly at = { nose: 0, tail: 0 };

  constructor(private readonly crew: PitCrew) {
    this.paths = { nose: this.nosePaths(), tail: this.tailPaths() };
    this.pool = crew.people.map(({ plan }) => ({ plan, time: 0 }));
  }
  private again(i: number): Plan { const { seed, first } = this.crew.people[i].plan; return new Plan(seed, first); }

  private exchangeNose(): void {
    const { crew, nose } = this, s = -crew.lane, bar = (on: number) => [grip(on, -.33, .012, .03, .8, 0, .6), grip(on, .33, .012, .03, -.8, 0, .6)] as const;
    // The one who takes the old one: out to stand before the car, in for the nose, and home with it.
    const [l, r] = bar(NOSE_OLD), old = crew.people[14].plan.branch(-50).hands(-14, -13.3, HANDS.hang);
    crew.out(old, -2.6, stance('ready', s * .35, 4.75, Math.PI + s * .1, { y: .86, lean: .2 })).look(-3, -2, CAR, 0, .3, 3)
      .go(.03, .92, stance('stoop', 0, 3.52, Math.PI, { y: .74, lean: .86 }), true).hand(0, .15, 1.05, l).hand(1, .15, 1.05, r).look(.1, .5, NOSE_OLD)
      .go(1.22, 1.72, stance('stoop', 0, 4.02, Math.PI, { y: .84, lean: .34 }), true).go(1.72, 2.72, stance('ready', s * 1.75, 5.1, s * 2.2, { y: .9, lean: .08 }), true);
    const { x, z } = old.first, home = crew.retire(old, 2.86);
    old.look(2, 2.5, -1, 0, -.2, 4).go(home + .1, home + .8, stance('stoop', x, z, s * Math.PI / 2, { y: .72, lean: .9 }))
      .hands(home + .9, home + 1.4, HANDS.hang).go(home + 1, home + 2, old.first).hands(home + 2.1, home + 2.9, ...crew.pulls(SPARES[0] + 1));
    nose.set(14, old);
    // The one with the new one waits ahead of the box on the side of the lane, and comes in when the old one is out of the way.
    const [a, b] = bar(NOSE_NEW), { plan: second } = crew.people[15], fresh = new Plan(second.seed, { ...second.first, yaw: crew.lane * Math.PI / 2 });
    crew.out(fresh.hand(0, -100, -99, a).hand(1, -100, -99, b), -2.2, stance('ready', -s * 1.75, 6.0, Math.PI, { y: .9, lean: .08 })).look(-3, -2, CAR, 0, .3, 2)
      .go(1.9, 3.05, stance('ready', 0, 4.12, Math.PI, { y: .86, lean: .24 }), true).go(3.08, 3.6, stance('stoop', 0, 3.54, Math.PI, { y: .74, lean: .84 }), true)
      .hands(4.3, 4.75, HANDS.reach).go(4.4, 5.4, stance('ready', s * 1.35, 4.35, Math.PI + s * .3, { y: .9, lean: .1 }), true).go(5.5, 7.9, stance('stand', s * 2.7, 5.4, s * 1.1)).hands(5, 5.6, HANDS.hang).look(4.6, 5.2, -1, 0, -.1, 4);
    const there = crew.back(fresh, 3.2, 0, NOSE);
    fresh.go(there, there + .9, second.first).hands(there + 1, there + 1.8, ...crew.pulls(SPARES[1] + 1));
    nose.set(15, fresh);
    // The front jack waits farther off, and is under the nose when that is on.
    const jack = this.again(12), wait = crew.people[12].plan.branch(HELD);
    const [jl, jr] = [grip(FRONT_HANDLE, -.2, 0, 1.15, 1, 0, 0), grip(FRONT_HANDLE, .2, 0, 1.15, -1, 0, 0)];
    crew.out(jack, -2.2, stance('ready', -s * .3, 7.6, Math.PI, { y: .88, lean: .16 }), JACK).hand(0, -100, -99, jl).hand(1, -100, -99, jr).look(-3, -2, CAR, 0, .3, 3);
    jack.go(3.7, NOSE - .3, wait.here, true);
    nose.set(12, jack);
    // Two undo the fasteners beside the nose, step back for the exchange, and fasten the new one.
    for (const i of [18, 20]) {
      const { plan } = crew.people[i], bent = stance('stoop', 1.36, 2.98, -2.3, { y: .80, lean: .82, bend: .44 });
      nose.set(i, plan.branch(HELD).look(.02, .3, TOOL).go(.2, .72, bent).go(1.16, 1.62, stance('ready', 1.62, 3.42, -2.45, { y: .88, lean: .14 })).look(1.3, 1.7, CAR, .2, .3, 2.6)
        .go(3.2, 3.7, bent).look(3.2, 3.6, TOOL).resume(4.65, NOSE - .3, plan, HELD));
    }
    // The new front wheels wait farther out: they would stand where those two have to be.
    for (const c of [0, 1]) {
      const { plan } = crew.people[c * 3 + 2], { here } = plan.branch(HELD);
      nose.set(c * 3 + 2, crew.fetch(c, this.again(c * 3 + 2), { ...here, x: here.x + .8, z: here.z + .35 }).resume(4.6, NOSE - .3, plan, HELD));
    }
  }
  private nosePaths() {
    const [x, y, z] = PART_AT.nose, at = [x, y, z, 0, 0];
    return {
      old: [{ from: -100, curve: new Curve([[OFF.nose, ...at], [1.52, 0, .27, z + .30, 0, 0], [1.85, 0, .5, z + .56, 0, 0]]), held: [1.5, 1.95] as const }],
      fresh: [{ from: -100, curve: new Curve([[3.0, 0, .62, z + .66, 0, 0], [3.34, 0, .25, z + .28, 0, 0], [ON.nose, ...at]]), held: [2.75, 3.2] as const }],
    };
  }

  private exchangeTail(): void {
    const { crew, tail } = this, s = -crew.lane, side = (on: number) => [press(on, .585, .05, 0, -1, 0, 0, { fx: 0, fy: .25, fz: 1 }), press(on, -.585, .05, 0, 1, 0, 0, { fx: 0, fy: .25, fz: 1 })] as const;
    // The man at the rear jack leaves it standing, takes the wing off and lays it aside.
    const { plan: rear } = crew.people[13], [l, r] = side(TAIL_OLD), old = rear.branch(HELD).hands(.1, .5, HANDS.reach).go(.22, 1.42, stance('ready', 0, -2.98, 0, { y: .88, lean: .3 }), true).look(.1, .5, TAIL_OLD);
    old.hand(0, 1.05, 1.7, l).hand(1, 1.05, 1.7, r).go(2.05, 2.75, stance('ready', 0, -3.6, 0, { y: .9, lean: .1 }), true).go(2.75, 3.7, stance('ready', -s * 1.15, -4.7, -s * .4, { y: .9, lean: .06 }), true)
      .shift(3.7, 4.15, { y: .80, lean: .52 }).hands(4.2, 4.65, HANDS.ready).resume(4.22, 6.75, rear, HELD, 6.2);
    tail.set(13, old);
    const [a, b] = side(TAIL_NEW), { plan: fetcher } = crew.people[21], fresh = new Plan(fetcher.seed, fetcher.first);
    // Round behind the two who undo it.
    const aside = stance('ready', s * 1.9, -5, -s * .9, { y: .9, lean: .08 }), far = Math.hypot(fresh.here.x - aside.x, fresh.here.z - aside.z) / 2.5 + 1;
    fresh.hand(0, -100, -99, a).hand(1, -100, -99, b).go(2.85 - far, 2.85, aside).go(2.95, 4.55, stance('ready', 0, -3.75, 0, { y: .9, lean: .08 }), true).look(3, 4, CAR, 0, .8, -2.2).go(4.75, 5.4, stance('ready', 0, -2.98, 0, { y: .88, lean: .3 }), true)
      .hands(6.2, 6.6, HANDS.ready).go(6.4, 8.1, stance('ready', -s * 1.8, -5, 0, { y: .9, lean: .1 }), true).hands(7.4, 8, HANDS.hang);
    crew.back(fresh, 3.4, 0, TAIL);
    tail.set(21, fresh);
    // The two who wait behind the rear wheels undo and fasten it.
    for (const i of [7, 10]) {
      const { plan } = crew.people[i], near = stance('stoop', 1.24, -2.78, -.95, { y: .84, lean: .56, bend: .36 }), foot = press(WORK, 0, 0, 0, -1, 0, 0, { close: .5, fx: 0, fy: -.2, fz: 1 });
      tail.set(i, plan.branch(HELD).go(.2, .75, near).look(.1, .5, WORK).hand(0, .35, .85, foot).hand(0, 1.55, 1.95, HANDS.ready).go(1.6, 2.1, stance('stoop', 1.55, -2.95, -.5, { y: .86, lean: .4 }))
        .go(4.85, 5.4, near).hand(0, 5.1, 5.6, foot).resume(6.75, 7.4, plan, HELD));
    }
  }
  private tailPaths() {
    const s = -this.crew.lane, [x, y, z] = PART_AT.tail, at = [x, y, z, 0, 0], lx = -s * (1.15 + .62 * Math.sin(.4)), lz = -4.7 + .62 * Math.cos(.4);
    return {
      old: [{ from: -100, curve: new Curve([[OFF.tail, ...at], [2.35, 0, y + .16, z - .16, 0, 0], [2.8, 0, y + .2, z - .62, 0, 0]]), held: [2.4, 2.85] as const },
        { from: 3.7, curve: new Curve([[3.75, lx, y + .2, lz, -s * .4, 0], [4.18, lx, .42, lz, -s * .4, 0]]), held: [100, 101] as const }],
      fresh: [{ from: -100, curve: new Curve([[4.78, 0, y + .22, z - .76, 0, 0], [5.38, 0, y + .14, z - .08, 0, 0], [ON.tail, ...at]]), held: [4.6, 4.85] as const }],
    };
  }

  /** Who works by hand at something, for each kind of job. */
  private worksOf(kind: string, corner: number): Work[] {
    const { lane } = this.crew, axle = AXLES[+(corner > 1)], garage = lane > 0 ? 19 : 17;
    switch (kind) {
      case 'frontWing': return [18, 20].map((who, i) => ({ who, at: stance('kneel', 1.27, 3.12, -2.5, { lean: .4, bend: .3 }), hands: [[.72, .26, 2.62]], palms: [[0, -1, 0, -.6, 0, -.8]], stroke: [.06, .01, .03], pace: 1.1 + .2 * i, ready: .4 }));
      case 'rearWing': return [7, 10].map((who, i) => ({ who, at: stance('stoop', 1.12, -2.72, -.95, { y: .84, lean: .5, bend: .34 }), hands: [[.58, .70, -2.12], [.54, .52, -2.2]], palms: [[-1, 0, 0, 0, -.2, 1], [0, -1, 0, -.7, 0, .7]], stroke: [.0, .05, .03], pace: 1 + .2 * i, ready: .6 }));
      case 'floor': return [17, 19].map((who, i) => ({ who, at: stance('kneel', 1.56, -.02, -1.5, { lean: .2, bend: .3 }), hands: [[.86, .15, .18], [.86, .15, -.22]], palms: [[-1, -.2, 0, -.2, -1, 0]], stroke: [.01, .01, .11], pace: .8 + .15 * i, ready: 1.6 }));
      case 'suspension': return [{ who: corner * 3 + 1, at: stance('stoop', 1.3, axle.z - 1.12, -.7, { y: .74, lean: .72, bend: .4 }), hands: [[.60, .42, axle.z - .46], [.50, .27, axle.z - .50]], palms: [[0, -1, 0, -.6, 0, .8]], stroke: [.02, .035, .02], pace: 1.4, ready: .6 }];
      case 'fuel': return [{ who: garage, at: stance('lunge', 1.24, -.55, -Math.PI / 2 - .1, { lean: .44, y: .86 }), hands: [[.52, .60, -.50], [.52, .60, -.72]], stroke: [.002, .002, 0], pace: .3, ready: 1.6 }];
    }
    return [];
  }
  private nameOf(kind: string, corner: number): string { return kind === 'suspension' ? kind + corner : kind; }
  private plansOf(kind: string, corner: number) {
    const key = this.nameOf(kind, corner), known = this.works.get(key);
    if (known) return known;
    const made = this.worksOf(kind, corner).map(work => {
      const { plan } = this.crew.people[work.who], act = plan.branch(HELD), { here } = act, way = Math.hypot(work.at.x - here.x, work.at.z - here.z);
      let there = .2 + Math.max(.55, way / 1.5);
      const kneels = !!work.at.knees[1], bent = { ...STANCES.stoop, x: work.at.x + .1, z: work.at.z, yaw: work.at.yaw };
      if (kneels) act.look(.05, .5, WORK).go(.2, there, bent, true).go(there, there += .8, work.at); else act.look(.05, .5, WORK).go(.2, there, work.at, true);
      const { palms = [[-.8, -.6, 0, -.6, .8, 0]] } = work;
      work.hands.forEach((h, i) => {
        if (!h) return;
        const [ax, ay, az, fx, fy, fz] = palms[i] ?? palms[0];
        act.hand(i as 0 | 1, there - .35, there + .15, press(WORK, h[0] - work.hands[0][0], h[1] - work.hands[0][1], h[2] - work.hands[0][2], ax, ay, az, { close: .3, fx, fy, fz }));
      });
      const back = there + .5;
      // who goes far lets go first, and is up from his knee before he goes
      const first = kneels || way > 1.2 ? .45 : 0, up = back + (kneels ? .8 : first && .25);
      if (first) work.hands.forEach((h, i) => { if (h) act.hand(i as 0 | 1, back, back + first, HANDS.ready); });
      if (kneels) act.go(back, up, bent);
      act.resume(up, up + Math.max(.6, way / 1.5), plan, HELD, back + first, true);
      return { who: work.who, plan: act, work, back };
    });
    this.works.set(key, made);
    return made;
  }

  private use(who: number, plan: Plan, time: number): void { const act = this.pool[who]; act.plan = plan; act.time = time; this.acts[who] = act; }
  /** Writes the exchanges. That takes several milliseconds, for which a frame of the race has no time. */
  exchanges(): void {
    const { crew } = this;
    crew.other = { job: 'nose', out: [2, 5, 12, 14, 15], home: [14, 15] }; this.exchangeNose(); this.settle('nose');
    crew.other = { job: 'tail', out: [21], home: [21] }; this.exchangeTail(); this.settle('tail');
  }
  /** Writes what any other job needs the first time that it is asked for. */
  prepare({ job }: Clock): void {
    const { crew } = this;
    if (job && !this.works.has(this.nameOf(job.kind, job.corner))) for (const { who, plan, work } of this.plansOf(job.kind, job.corner)) plan.settle(t => {
      crew.set({ u: HELD, length: SCRIPT, live: 0, job: { ...job, t, seconds: plan.end + work.ready } });
      return crew.groups[crew.people[who].group];
    });
  }
  private settle(swap: Swap): void {
    for (const [who, plan] of this[swap]) plan.settle(t => {
      this.crew.set({ u: Math.max(HELD, t - WHOLE[swap]), length: SCRIPT, live: 0, [swap]: t });
      return this.crew.groups[this.crew.people[who].group];
    });
  }
  /** Where an exchange is in its plans, `script` seconds into the change of wheels: who goes home does so without waiting for that, and out of the way of the others. */
  private when(swap: Swap, second: number, script: number): number {
    const whole = WHOLE[swap];
    return second < whole ? second : Math.max(Math.min(second, whole + 3.1), script > 0 ? whole + script : 0);
  }
  /** Who does what else at a moment. */
  choose({ job, nose, tail }: Clock, script: number): void {
    const { crew, acts, at } = this;
    acts.fill(undefined);
    crew.acts = acts;
    for (const swap of ['nose', 'tail'] as const) {
      const second = swap === 'nose' ? nose : tail;
      if (second === undefined) continue;
      const time = at[swap] = this.when(swap, second, script);
      for (const [who, plan] of this[swap]) {
        // Some only leave their posts for it.
        const own = plan.first !== crew.people[who].plan.first;
        if (who === 14 || who === 15 || who === 21 || ((!own || time > 0) && time < plan.end + SETTLED)) this.use(who, plan, time);
      }
    }
    if (!job || (job.kind === 'frontWing' && nose !== undefined) || (job.kind === 'rearWing' && tail !== undefined)) return;
    for (const { who, plan, back, work } of this.plansOf(job.kind, job.corner)) {
      // He goes there and back as fast as he does, and has the rest of the time for the work. Too little: he stays.
      const end = plan.end, rest = job.seconds - work.ready - end;
      if (rest < 0) continue;
      const time = job.t < back ? job.t : job.t < back + rest ? back : job.t - rest;
      if (time < end + SETTLED) this.use(who, plan, time);
    }
  }

  /** The things of these jobs, and the tools that go another way than for the wheels. */
  set({ job, live, nose, tail }: Clock): void {
    const { crew, at } = this, things = crew.groups[4];
    if (nose !== undefined) {
      this.along(things, NOSE_OLD, 'nose', this.nose.get(14)!); this.along(things, NOSE_NEW, 'nose', this.nose.get(15)!);
      for (const i of [18, 20]) if (this.acts[i]) this.driver(crew.groups[crew.people[i].group], this.acts[i]!.plan, at.nose);
    }
    if (tail !== undefined) { this.along(things, TAIL_OLD, 'tail', this.tail.get(13)!); this.along(things, TAIL_NEW, 'tail', this.tail.get(21)!); }
    if (tail !== undefined && at.tail > 0 && at.tail < TAIL) for (const g of [2, 3]) {
      const w = at.tail * 9;
      put(crew.groups[g], WORK, .5 + .004 * Math.sin(w), .56 + .012 * Math.cos(w), -2.16, 0, 0, 0);
    } else if (job && !(job.kind === 'frontWing' && nose !== undefined)) for (const { who, plan, back, work: { hands: [[x, y, z]], stroke, pace, ready } } of this.plansOf(job.kind, job.corner)) {
      // still as the hands come and go
      const w = live * pace * 2 * Math.PI, a = span(job.t, back, back + .4) * (1 - span(job.t, job.seconds - ready - plan.end + back - .4, job.seconds - ready - plan.end + back));
      put(crew.groups[crew.people[who].group], WORK, x + a * stroke[0] * Math.sin(w), y + a * stroke[1] * Math.cos(w), z + a * stroke[2] * Math.sin(w * .5), 0, 0, 0);
    }
  }
  /** On a path of its own, or before the man who has it: so high and so far ahead of him, turned as it was on the car. */
  private along(things: Float64Array, thing: number, swap: Swap, plan: Plan): void {
    const t = this.at[swap], nose = swap === 'nose', old = thing === (nose ? NOSE_OLD : TAIL_OLD), { curve, held: [take, taken] } = this.paths[swap][old ? 'old' : 'fresh'].findLast(p => t >= p.from)!;
    curve.read(t, v);
    put(things, thing, v[0], v[1], v[2], v[3], 0, 0);
    const s = old ? span(t, take, taken) : 1 - span(t, take, taken);
    // Laid on the floor of the garage at the end of its way.
    const down = nose && old ? span(t, plan.end - 1.7, plan.end - 1) : 0;
    carried(things, thing, plan, t, 0, nose ? .86 - .66 * down : 1, nose ? .52 + .12 * down : .62, nose ? Math.PI : 0, 0, 0, s);
  }
  /** The driver goes to one fastener and the next, twice. */
  private driver(things: Float64Array, plan: Plan, t: number): void {
    const back = span(t, 1.12, 1.45) * (1 - span(t, 3.3, 3.7)), on = span(t, .3, .76) - span(t, 4.6, 5.3), low = span(t, .86, 1) - span(t, 2, 2.1) + span(t, 4.06, 4.24), o = TOOL * THING_FLOATS;
    if (on > 0) {
      const press = .012 * (span(t, .74, .8) - span(t, .84, .88) + span(t, .98, 1.03) - span(t, 1.1, 1.14) + span(t, 3.72, 3.8) - span(t, 4, 4.07) + span(t, 4.24, 4.31) - span(t, 4.52, 4.6));
      const x = things[o], y = things[o + 1], z = things[o + 2];
      put(things, WORK, .175 - press, .47 - .17 * low, 2.2, -2.36, 0, .5 - .2 * low);
      const w = WORK * THING_FLOATS;
      for (let c = 0; c < 3; c++) things[o + c] = [x, y, z][c] + (things[w + c] - [x, y, z][c]) * on;
      qMix(things, o + 3, things, o + 3, things, w + 3, on);
    }
    if (back > 0) carried(things, TOOL, plan, t, -.12, .98, .84, 0, -.2, .2, back);
  }
}
