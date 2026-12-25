/**
 * What no body can do and no picture may show, as numbers over whole stops of the pit crew: src/supernova/people/motion.
 */
import { describe, expect, test } from 'bun:test';
import { PerspectiveCamera } from 'three';
import type { CarRenderState, PitWork } from '../src/core/types';
import { PIT_BOX_COUNT, PIT_BOX_LATERAL, PIT_BOX_SPACING, TrackFrame } from '../src/render/track/trackFrame';
import { axleGeometry } from '../src/physics/spec';
import { signedDeltaS, wrapS } from '../src/track/loop';
import { poseAt, projectToTrack } from '../src/track/project';
import { buildLayout } from '../src/supernova/circuit/catalog';
import { furnish } from '../src/supernova/circuit/furniture';
import { plainSky } from '../src/supernova/daylight';
import { JOINTS as PARTS } from '../src/supernova/mesh';
import { FILM_GRID } from '../src/data/filmGrid';
import { buildCar } from '../src/supernova/car';
import { EXCHANGE } from '../src/supernova/car/pieces';
import { held } from '../src/supernova/effects/marshal';
import { Recovery } from '../src/supernova/effects/recovery';
import { OFF, ON } from '../src/supernova/people/motion/jobs';
import { PitLane } from '../src/supernova/people/motion/pitLane';
import { POSE_FLOATS, SceneData, type RaceView } from '../src/supernova/pose';
import { GUN, HELD, HUB, NEW, OLD, PitCrew, RADIUS, SCRIPT, type Clock } from '../src/supernova/people/motion/stop';
import { THING_FLOATS } from '../src/supernova/people/motion/body';
import { handsUp } from '../src/supernova/people/motion/driver';
import { PERIOD, Standing } from '../src/supernova/people/motion/standing';
import { cheering, Stands, turnHead } from '../src/supernova/people/motion/stands';
import { before } from '../src/supernova/people/motion/watch';
import { PALETTE_FLOATS, writePalette } from '../src/supernova/people/palette';
import { grip } from '../src/supernova/people/hands';
import { HELD as BAR, PALM } from '../src/supernova/people/person';
import { grip as gripped, Plan, stance } from '../src/supernova/people/motion/plan';
import { CROWD, drive } from '../src/supernova/people/poses';
import { createFigure, JOINTS, JOINT_FLOATS, REST, type Figure, type Joint } from '../src/supernova/people/skeleton';

type V = [number, number, number];
const NAMES = ['gunFL', 'offFL', 'onFL', 'gunFR', 'offFR', 'onFR', 'gunRL', 'offRL', 'onRL', 'gunRR', 'offRR', 'onRR', 'jackF', 'jackR', 'spareF', 'spareR', 'release', 'steadyL', 'wingL', 'steadyR', 'wingR', 'garage'];
const add = (a: V, b: V, s = 1): V => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a: V, b: V) => add(a, b, -1);
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const size = (a: V) => Math.sqrt(dot(a, a));
const degrees = 180 / Math.PI;
const angle = (a: V, b: V) => Math.acos(Math.max(-1, Math.min(1, dot(a, b) / size(a) / size(b)))) * degrees;
const slope = (x: number) => Math.asin(Math.max(-1, Math.min(1, x))) * degrees;
/** `v` turned by the quaternion at `o`, or back. */
function turned(q: ArrayLike<number>, o: number, [x, y, z]: V, back = false): V {
  const s = back ? -1 : 1, a = q[o] * s, b = q[o + 1] * s, c = q[o + 2] * s, w = q[o + 3];
  const tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x);
  return [x + w * tx + b * tz - c * ty, y + w * ty + c * tx - a * tz, z + w * tz + a * ty - b * tx];
}
const of = (joint: Joint) => JOINTS.indexOf(joint) * JOINT_FLOATS;
const at = (f: Figure, joint: Joint): V => [f[of(joint)], f[of(joint) + 1], f[of(joint) + 2]];
const from = (f: Figure, joint: Joint, v: V, back = false) => turned(f, of(joint) + 4, v, back);

/** Bodies as capsules: from joint to joint, and how thick (m). */
const LIMBS: [Joint, Joint, number][] = [
  ['pelvis', 'spine', .135], ['spine', 'chest', .13], ['chest', 'neck', .135], ['upperArmL', 'foreArmL', .052], ['foreArmL', 'handL', .042], ['upperArmR', 'foreArmR', .052], ['foreArmR', 'handR', .042],
  ['handL', 'fingersTipL', .03], ['handR', 'fingersTipR', .03], ['thighL', 'shinL', .075], ['shinL', 'footL', .052], ['thighR', 'shinR', .075], ['shinR', 'footR', .052], ['footL', 'toeL', .035], ['footR', 'toeR', .035],
];
const ARMS = [3, 4, 5, 6, 7, 8];
const FINGERS = (['L', 'R'] as const).flatMap(S => (['hand', 'thumb', 'thumbTip', 'index', 'indexTip', 'fingers', 'fingersTip'] as const).map(joint => `${joint}${S}` as const));
/** out of the palm of the glove, in the rest axes of a left hand */
const PALMAR = [-.6294, -.7706, -.0993];
interface Capsule { a: V; b: V; r: number; arm: boolean; name: string }
/** How far two capsules are from each other between their middles. */
function apart(p: Capsule, q: Capsule): number {
  const d = sub(p.b, p.a), e = sub(q.b, q.a), r = sub(p.a, q.a), A = dot(d, d), E = dot(e, e), F = dot(e, r), C = dot(d, r), B = dot(d, e), bound = (x: number) => Math.max(0, Math.min(1, x));
  let s = A * E - B * B > 1e-9 ? bound((B * F - C * E) / (A * E - B * B)) : 0, t = (B * s + F) / E;
  if (t < 0 || t > 1) { t = bound(t); s = bound((B * t - C) / A); }
  return size(sub(add(p.a, d, s), add(q.a, e, t)));
}
/** The car as boxes about its middle: half the width, from and to in height and length. */
const CAR = [[.76, .1, .4, -1.1, .6], [.3, .1, .62, -.6, 1.4], [.97, .16, .3, 2.45, 3], [.15, .2, .4, 1.4, 3.05], [.12, .1, .5, -2.4, -1.5], [.45, .1, .5, -1.6, -.6], [.56, .8, .95, -2.4, -2]];
const tread = (corner: number) => corner > 1 ? [-.2025, .2025] : [-.2075, .1525];

/** What still passes (m, m/s, rad/s, degrees). */
const LIMITS = {
  slide: .01, sunk: .005, miss: .01, 'hand speed': 8, 'change of speed in a frame': 6, spin: 40,
  elbow: 156, knee: 152, hip: 135, shoulder: 160, wrist: 75, 'wrist sideways': 35, 'forearm twist': 90,
  'people in people': .1, 'arms in people': .16, 'people in the car': .085, 'arms in the car': .085, 'people in wheels': .13, 'arms in wheels': .1,
  // the fist along the bar that it holds, the palm along the surface; the bones of a hand in the rubber: the glove is a centimetre around them
  askew: 45, tilt: 25, 'hand in a tyre': .015,
  'wheel in wheel': .01, 'wheel in the ground': .012, 'wheel moves by itself': .05, "change of a wheel's speed in a frame": .5,
};
interface Stop { length: number; seed: number; lane: 1 | -1; job?: { kind: NonNullable<Clock['job']>['kind']; seconds: number; corner?: number }; swap?: 'nose' | 'tail'; from?: number; to?: number }
/** A stop, second by second since the car stands: first the job, then the wheels. */
function clockOf({ length, job, swap }: Stop, t: number): Clock {
  const seconds = job?.seconds ?? 0, u = t < 0 ? (job ? Math.min(t, HELD) : t) : t < seconds ? Math.max(HELD, t - seconds) : t - seconds;
  return { u, length, live: t + 20, ...(job && t >= 0 && t < seconds && { job: { kind: job.kind, t, seconds, corner: job.corner ?? 0 } }), ...(swap && { [swap]: t }) };
}

/** The worst of each kind for everyone, and when. */
class Worst {
  readonly all = new Map<string, Map<string, { value: number; t: number }>>();
  note(what: string, value: number, who: string, t: number) {
    const kind = this.all.get(what) ?? new Map<string, { value: number; t: number }>();
    this.all.set(what, kind);
    if (!(value <= (kind.get(who)?.value ?? -Infinity))) kind.set(who, { value, t });
  }
  /** those over a limit, the worst first */
  over(what: string, limit: number): string[] {
    return [...this.all.get(what) ?? []].filter(([, { value }]) => !(value <= limit)).sort((a, b) => b[1].value - a[1].value).map(([who, { value, t }]) => `${what} ${value.toFixed(3)}: ${who} at ${t.toFixed(2)}`);
  }
}
/** How far the joints of a body are bent. */
function bends(f: Figure, note: (what: keyof typeof LIMITS, value: number) => void) {
  for (const S of ['L', 'R'] as const) {
    const sign = S === 'L' ? 1 : -1, shoulder = at(f, `upperArm${S}`), elbow = at(f, `foreArm${S}`), knee = at(f, `shin${S}`), hip = at(f, `thigh${S}`), foot = at(f, `foot${S}`), forearm = sub(at(f, `hand${S}`), elbow), along = add([0, 0, 0], forearm, 1 / size(forearm));
    note('elbow', angle(sub(elbow, shoulder), forearm)); note('knee', angle(sub(knee, hip), sub(foot, knee)));
    note('hip', angle(from(f, 'pelvis', sub(knee, hip), true), [0, -1, 0])); note('shoulder', angle(from(f, 'chest', sub(elbow, shoulder), true), [0, -1, 0]));
    const palm = from(f, `hand${S}`, [-sign * Math.SQRT1_2, -Math.SQRT1_2, 0]), thumb = from(f, `hand${S}`, [0, 0, 1]);
    note('wrist', Math.abs(slope(dot(along, palm)))); note('wrist sideways', Math.abs(slope(dot(along, thumb))));
    note('forearm twist', angle(add(thumb, along, -dot(thumb, along)), from(f, `foreArm${S}`, [0, 0, 1])));
  }
}
function measure(stop: Stop): Worst {
  const h = 1 / 120, crew = new PitCrew(stop.seed, stop.lane, 7), n = crew.people.length, worst = new Worst(), { length } = stop, seconds = stop.job?.seconds ?? 0;
  const figures = Array.from({ length: n }, createFigure), places = Array.from({ length: n }, () => new Float64Array(2));
  const before: V[][] = figures.map(() => []), speeds: V[][] = figures.map(() => []), turns = figures.map(createFigure), stood: ([V, string] | undefined)[][] = figures.map(() => []);
  const wheels: V[] = [], pace: number[] = [];
  let step = 0;
  for (let t = stop.from ?? -15.6; t < (stop.to ?? seconds + length + 11); t += h, step++) {
    const clock = clockOf(stop, t);
    crew.set(clock);
    const bodies: Capsule[][] = [], fingers: V[][] = [], gripped = new Set<string>();
    for (let i = 0; i < n; i++) {
      const f = figures[i], { group, side, plan: own } = crew.people[i], act = crew.acts[i], plan = act?.plan ?? own, time = act?.time ?? crew.times[group], who = NAMES[i];
      crew.pose(i, f, places[i]);
      const [x, z] = places[i], place = (p: V): V => [p[0] * plan.scale + x, p[1] * plan.scale, p[2] * plan.scale + z], note = (what: string, value: number) => worst.note(what, value, who, t);
      bodies.push(LIMBS.map(([a, b, r], k) => ({ a: place(at(f, a)), b: place(at(f, b)), r: r * plan.scale, arm: ARMS.includes(k), name: a })));
      fingers.push(FINGERS.map(joint => place(at(f, joint))));
      const head = at(f, 'head'), crown = from(f, 'head', [0, .09, .02]);
      bodies[i].push({ a: place(add(head, crown)), b: place(add(head, crown, 1.2)), r: .125 * plan.scale, arm: false, name: 'head' });
      for (const [k, own] of (['L', 'R'] as const).entries()) {
        // Whoever is written for the left side is seen in a mirror.
        const S = side > 0 ? own : own === 'L' ? 'R' : 'L', sign = S === 'L' ? 1 : -1;
        const toe = place(at(f, `toe${S}`)), ankle = place(at(f, `foot${S}`)), heel = add(ankle, from(f, `foot${S}`, [0, -.085, -.05]));
        if (plan.planted(k, time)) {
          // It rolls: what stands is the heel, or the ball once the heel is up.
          const on = from(f, `foot${S}`, [0, 0, 1])[1] <= .001 ? 'ball' : 'heel', now = on === 'ball' ? toe : heel, then = stood[i][k];
          if (then?.[1] === on) note('slide', Math.hypot(now[0] - then[0][0], now[2] - then[0][2])); else stood[i][k] = [now, on];
          note('sunk', -Math.min(toe[1] - .024, heel[1]));
        } else stood[i][k] = undefined;
        const hold = plan.held(k, time), wrist = at(f, `hand${S}`);
        if (hold && hold.on >= 0) {
          const palm = place(add(wrist, from(f, `hand${S}`, hold.flat ? [sign * .049 * Math.SQRT1_2, -.097 * Math.SQRT1_2, -.010] : sub([...PALM[S]], [...REST[JOINTS.indexOf(`hand${S}`)]] as V))));
          const things = crew.groups[group], o = hold.on * THING_FLOATS, p = add([things[o], things[o + 1], things[o + 2]], turned(things, o + 3, [hold.x, hold.y, hold.z]));
          note('miss', size(sub(palm, [p[0] * side, p[1], p[2]])));
          const [ax, ay, az] = turned(things, o + 3, [hold.ax, hold.ay, hold.az]), lies = angle(from(f, `hand${S}`, hold.flat ? [sign * PALMAR[0], PALMAR[1], PALMAR[2]] : [...BAR[S].toArray()]), [ax * side, ay, az]);
          if (hold.flat) note('tilt', lies); else note('askew', Math.min(lies, 180 - lies));
          gripped.add(`${group}:${hold.on}`);
        }
      }
      bends(f, note);
      JOINTS.forEach((joint, k) => {
        const now = place(at(f, joint)), o = k * JOINT_FLOATS + 4, old = turns[i];
        if (step) {
          const v = add([0, 0, 0], sub(now, before[i][k]), 1 / h), last = speeds[i][k];
          if (joint === 'handL' || joint === 'handR') note('hand speed', size(v));
          if (last) worst.note('change of speed in a frame', size(sub(v, last)), `${who} ${joint}`, t);
          worst.note('spin', 2 * Math.acos(Math.min(1, Math.abs(f[o] * old[o] + f[o + 1] * old[o + 1] + f[o + 2] * old[o + 2] + f[o + 3] * old[o + 3]))) / h, `${who} ${joint}`, t);
          speeds[i][k] = v;
        }
        before[i][k] = now;
      });
      turns[i].set(f);
    }
    // Every wheel is on its hub, in hands, or lies still.
    for (let c = 0; c < 4; c++) for (const thing of [OLD, NEW]) {
      const things = crew.groups[c], o = thing * THING_FLOATS, now: V = [things[o], things[o + 1], things[o + 2]], w = c * 2 + (thing === NEW ? 1 : 0), then = wheels[w], v = then ? size(sub(now, then)) / h : 0;
      const hub = things.subarray(HUB * THING_FLOATS), seated = size(sub(now, [hub[0], hub[1], hub[2]])) < .004;
      if (then && !seated && !gripped.has(`${c}:${thing}`)) worst.note('wheel moves by itself', v, `${thing === NEW ? 'new' : 'old'} ${c}`, t);
      if (step > 1) worst.note('change of a wheel\'s speed in a frame', Math.abs(v - pace[w]), `${thing === NEW ? 'new' : 'old'} ${c}`, t);
      wheels[w] = now; pace[w] = v;
    }
    if (step % 4) continue;
    for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) {
      if (Math.hypot(places[i][0] - places[k][0], places[i][1] - places[k][1]) > 1.8) continue;
      for (const p of bodies[i]) for (const q of bodies[k]) if (Math.abs(p.a[0] - q.a[0]) + Math.abs(p.a[2] - q.a[2]) < 1.6) worst.note(p.arm || q.arm ? 'arms in people' : 'people in people', p.r + q.r - apart(p, q), `${NAMES[i]} ${p.name} ${NAMES[k]} ${q.name}`, t);
    }
    // The car brakes to its place with 7 m/s^2 and leaves with that.
    const drive = t < 0 ? -3.5 * t * t : clock.u > length ? 3.5 * (clock.u - length) ** 2 : 0;
    for (let i = 0; i < n; i++) for (const { a, b, r, arm, name } of bodies[i]) for (const s of [0, .5, 1]) {
      const p = add(a, sub(b, a), s), z = p[2] - drive;
      if (r > .031) for (const [x, low, high, back, front] of CAR) worst.note(arm ? 'arms in the car' : 'people in the car', Math.min(x + r - Math.abs(p[0]), high + r - p[1], p[1] + r - low, front + r - z, z + r - back), `${NAMES[i]} ${name}`, t);
      for (let c = 0; c < 4; c++) for (const thing of [OLD, NEW]) {
        const things = crew.groups[c], o = thing * THING_FLOATS, on = thing === OLD ? t < 0 : clock.u > length, [near, far] = tread(c);
        const q = turned(things, o + 3, [p[0] * (c % 2 ? -1 : 1) - things[o], p[1] - things[o + 1], (on ? z : p[2]) - things[o + 2]], true);
        worst.note(arm ? 'arms in wheels' : 'people in wheels', Math.min(RADIUS + r - Math.hypot(q[1], q[2]), far + r - q[0], q[0] - near + r), `${NAMES[i]} ${name} ${thing === NEW ? 'new' : 'old'} ${c}`, t);
      }
    }
    for (let c = 0; c < 4; c++) for (const thing of [OLD, NEW]) {
      const things = crew.groups[c], o = thing * THING_FLOATS, on = thing === OLD ? t < 0 : clock.u > length, [near, far] = tread(c);
      for (let i = 0; i < n; i++) fingers[i].forEach((p, k) => {
        const q = turned(things, o + 3, [p[0] * (c % 2 ? -1 : 1) - things[o], p[1] - things[o + 1], p[2] - (on ? drive : 0) - things[o + 2]], true), r = Math.hypot(q[1], q[2]);
        worst.note('hand in a tyre', Math.min(RADIUS - r, r - .245, far - q[0], q[0] - near), `${NAMES[i]} ${FINGERS[k]} ${thing === NEW ? 'new' : 'old'} ${c}`, t);
      });
    }
    if (clock.u < 0 || clock.u > length) continue;
    for (let c = 0; c < 4; c++) for (let a = 0; a < 6.28; a += .2) for (const x of [tread(c)[0], 0, tread(c)[1]]) {
      const things = crew.groups[c], [old, fresh] = [OLD, NEW].map(thing => thing * THING_FLOATS), rim: V = [x, RADIUS * Math.cos(a), RADIUS * Math.sin(a)];
      const p = add([things[fresh], things[fresh + 1], things[fresh + 2]], turned(things, fresh + 3, rim)), q = turned(things, old + 3, sub(p, [things[old], things[old + 1], things[old + 2]]), true);
      worst.note('wheel in wheel', Math.min(RADIUS - Math.hypot(q[1], q[2]), tread(c)[1] - q[0], q[0] - tread(c)[0]), `${c}`, t);
      worst.note('wheel in the ground', Math.max(-p[1], -(things[old + 1] + turned(things, old + 3, rim)[1])), `${c}`, t);
    }
  }
  return worst;
}
function stops(): Record<string, Stop> {
  return {
    'the shortest change of wheels': { length: SCRIPT, seed: .37, lane: 1 }, 'a slow one on the other side': { length: 3.4, seed: .81, lane: -1 },
    'a new nose': { length: 2.6, seed: .37, lane: 1, job: { kind: 'frontWing', seconds: 6 }, swap: 'nose' }, 'a new rear wing': { length: 2.6, seed: .81, lane: 1, job: { kind: 'rearWing', seconds: 8 }, swap: 'tail' },
    'work at the floor': { length: 2.6, seed: .37, lane: -1, job: { kind: 'floor', seconds: 7 } }, 'work at a wheel': { length: 2.6, seed: .37, lane: 1, job: { kind: 'suspension', seconds: 7, corner: 2 } }, fuel: { length: 2.6, seed: .37, lane: 1, job: { kind: 'fuel', seconds: 8 } },
  };
}

describe('a crew does nothing that a body cannot do', () => {
  for (const [name, stop] of Object.entries(stops())) test(name, () => {
    const worst = measure(stop);
    // How near everything comes: NEAR=.9 shows what is over nine tenths of its limit.
    if (process.env.NEAR) console.log(Object.entries(LIMITS).flatMap(([what, limit]) => worst.over(what, limit * +process.env.NEAR!).slice(0, 5)).join('\n'));
    expect(Object.entries(LIMITS).flatMap(([what, limit]) => worst.over(what, limit))).toEqual([]);
  }, 120_000);
});

test('a fist of the choreography is the fist that lies on a bar of 35 mm, and the bar runs through it', () => {
  const plan = new Plan(.5, stance('stand', 0, 0, 0)).hands(-2, -1, gripped(0, .2, 0, 0, 0, .9, .4), gripped(0, -.2, 0, 0, 0, .9, .4));
  const things = Float64Array.of(0, 1.05, .3, 0, 0, 0, 1), f = createFigure(), same = createFigure();
  plan.pose(0, 0, things, f, new Float64Array(2));
  same.set(f);
  for (const S of ['L', 'R'] as const) {
    grip(same, S, 1);
    expect(angle(from(f, `hand${S}`, [...BAR[S].toArray()]), [0, .9, .4])).toBeLessThan(2);
    for (const joint of ['thumb', 'thumbTip', 'index', 'indexTip', 'fingers', 'fingersTip'] as const) for (const axis of [[1, 0, 0], [0, 0, 1]] as V[]) expect(angle(from(f, `${joint}${S}`, axis), from(same, `${joint}${S}`, axis)), joint).toBeLessThan(.1);
  }
});

test('the ways of a crew that changes a nose or a wing are looked for before the race: a frame has no time for that', () => {
  const crew = new PitCrew(.37, 1, 7), { ways, homeward } = crew as unknown as Record<'ways' | 'homeward', unknown[]>, looked = [ways.length, homeward.length];
  for (let nose = -14; nose < 10; nose += .5) crew.set({ u: HELD, length: SCRIPT, live: 0, nose, tail: nose - 6 });
  expect([ways.length, homeward.length]).toEqual(looked);
});

test('a longer stop has pauses in it, not slower hands', () => {
  const pose = (length: number, u: number) => {
    const crew = new PitCrew(.37, 1, 7), all = [];
    crew.set({ u, length, live: 0 });
    for (let i = 0; i < crew.people.length; i++) { const f = createFigure(); crew.pose(i, f, new Float64Array(2)); all.push(...f); }
    return all;
  };
  // Everybody lets go so long before the car goes, however long it stood.
  expect(pose(3.4, 3.25)).toEqual(pose(2, 1.85));
  expect(pose(3.4, .2)).toEqual(pose(2, .2));
});

describe('a pit lane', () => {
  const track = buildLayout('spa'), frame = new TrackFrame(track), make = () => new PitLane(track, frame, [{ cars: [3, 4] }, { cars: [5, 6] }]);
  const s = wrapS(track, track.pit.box - (PIT_BOX_COUNT - 1) / 2 * PIT_BOX_SPACING), k = Math.round(s / track.spacing) % track.count;
  const box = poseAt(track, s, frame.pitLane[k] + frame.pitSign * PIT_BOX_LATERAL), eyes = [{ x: box.x, y: box.y + 2, z: box.z + 6 }], LENGTH = 2.6;
  const slope = Math.atan((poseAt(track, s + 3, 0).y - poseAt(track, s - 3, 0).y) / 6);
  const idle = { ...box, pitch: slope, groundPitch: slope, roll: 0, speed: 0, steerAngle: 0, wheelSpin: 0, throttle: 0, brake: 0, rpm: 4000, gear: 1, drsOpen: false, rainLight: false, limiter: true, slip: 0, lockup: 0, impact: 0, surface: 'asphalt' as const, boost: false, visible: true, ghost: false };
  const whole = { frontWing: 0, rearWing: 0, floor: 0, suspension: 0, corner: 0 };
  /** The two cars of a team, `t` seconds after the first stands: that has a job done, gets hard tyres and goes, the other waits in the garage. */
  function cars(t: number, kind?: PitWork['kind'], seconds = 0, damage: Partial<typeof whole> = {}): CarRenderState[] {
    const end = seconds + LENGTH, limit = track.pit.speedLimit, brakes = limit / 7;
    const drive = t < -brakes ? -limit * (-t - brakes / 2) : t < 0 ? -3.5 * t * t : t > end ? 3.5 * (t - end) ** 2 : 0, x = box.x + drive * Math.sin(box.yaw), z = box.z + drive * Math.cos(box.yaw);
    const tyres = t >= seconds, work = { corner: 0, compound: 'hard' as const, tyres: LENGTH, activeSeconds: t };
    const car: CarRenderState = { ...idle, x, z, carId: 3, compound: t < end ? 'medium' : 'hard', damage: { ...whole, ...(t < end && damage) } };
    if (t < 0) car.pitNext = { compound: 'hard', held: seconds > 0 };
    else if (t < end) {
      car.pitService = (t - seconds) / LENGTH;
      car.pitWork = tyres ? { ...work, kind: 'tyres', seconds: LENGTH, progress: (t - seconds) / LENGTH, left: end - t } : { ...work, kind: kind!, seconds, progress: t / seconds, left: seconds - t };
    }
    return [car, { ...idle, carId: 4, compound: 'soft', damage: whole, x: box.x + 300 }];
  }

  test('each corner has two wheels at every moment, the car\'s and the other', () => {
    const lane = make();
    for (let t = -1; t < LENGTH + 2; t += 1 / 60) {
      lane.update(cars(t), 100 + t, eyes);
      const { off = 0 } = lane.service(3) ?? {}, sets = lane.sets.filter(set => set.carId === 3 || set.shown);
      for (let c = 0; c < 4; c++) expect(+!(off >> c & 1) + sets.filter(set => set.x === sets[0].x && set.shown >> c & 1).length).toBe(2);
      expect(lane.service(4)).toBeUndefined();
    }
  });

  test('nothing jumps as a wheel leaves the hub or becomes the car\'s own', () => {
    const lane = make(), scene = new SceneData(new Float32Array(), track, 4), camera = new PerspectiveCamera(60, 1, .1, 1200), h = 1 / 240, axles = axleGeometry();
    let hubs: number[][] = [], old: number[][] = [], fresh: number[][] = [], seen = 0;
    for (let t = -h; t < LENGTH + .1; t += h) {
      const all = cars(t);
      lane.update(all, 100 + t, eyes);
      const drawn = all.map(car => ({ ...car, service: lane.service(car.carId) })), sets = lane.sets.filter(set => set.carId === 3);
      scene.update(drawn, { target: all[0], camera, time: 100 + t, dt: h, sky: plainSky(false, false), wet: 0, rain: 0, line: 'off', lit: 0, first: true, last: true, seek: false, rect: { x: 0, y: 0, w: 9, h: 9 }, sets, axles } as unknown as RaceView, 9, 9);
      const at = (place: number, c: number) => { const o = (1 + place * PARTS + 1 + c) * POSE_FLOATS + 12; return Array.from(scene.poses.subarray(o, o + 3)); };
      const off = drawn[0].service?.off ?? 0, place = (compound: string) => 2 + sets.findIndex(set => set.compound === compound), four = [0, 1, 2, 3];
      const now = { hubs: four.map(c => at(0, c)), old: four.map(c => at(place('medium'), c)), fresh: four.map(c => at(place('hard'), c)) };
      for (const c of four) {
        const apart = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (off >> c & 1 && !(seen >> c & 1)) expect(apart(hubs[c], now.old[c])).toBeLessThan(.01);
        if (!(off >> c & 1) && seen >> c & 1) expect(apart(fresh[c], now.hubs[c])).toBeLessThan(.01);
        if (off >> c & 1 && seen >> c & 1) for (const [a, b] of [[old, now.old], [fresh, now.fresh]]) expect(apart(a[c], b[c])).toBeLessThan(8 * h);
      }
      ({ hubs, old, fresh } = now); seen = off;
    }
    expect(seen).toBe(0);
  });

  test('a damaged nose comes off, and a new one is there before anybody asks for the car', () => {
    const lane = make(), damage = { frontWing: .6 };
    for (let t = -3; t < 6 + LENGTH; t += 1 / 30) {
      lane.update(cars(t, 'frontWing', 6, damage), 100 + t, eyes);
      const { gone = 0 } = lane.service(3) ?? {}, parts = lane.sets.filter(({ part }) => part === 'nose').map(({ harm }) => harm ? 'old' : 'new');
      expect(gone).toBe(t >= OFF.nose && t < ON.nose ? EXCHANGE.nose : 0);
      expect(parts).toEqual([...(t >= OFF.nose ? ['old'] : []), ...(t < ON.nose ? ['new'] : [])]);
    }
  });

  test('a jump in time, a pause and a second look show the same', () => {
    const at = (t: number) => cars(t, 'frontWing', 6, { frontWing: .6 }), round = (list: Iterable<number>) => Array.from(list, v => +v.toFixed(5) + 0), picture = (lane: PitLane) => ({
      people: lane.people.slice(0, 22).map(({ figure, x, z }) => round([...figure, x, z])), sets: lane.sets.map(({ matrices, shown, seated, part }) => [...round(matrices), shown, seated, part]), tools: Object.values(lane.tools).map(({ count, matrices }) => round(matrices.subarray(0, 32 * +!!count))),
    });
    const played = make();
    for (const stop of [1.6, 5.4, 7.1, 9.4, 12]) {
      for (let t = -12; t < stop; t += 1 / 30) played.update(at(t), 100 + t, eyes);
      played.update(at(stop), 100 + stop, eyes);
      const seen = picture(played), jumped = make();
      played.update(at(stop), 100 + stop, eyes);
      expect(picture(played)).toEqual(seen);
      jumped.update(at(stop), 100 + stop, eyes, time => ({ time, cars: at(time - 100) }));
      expect(picture(jumped)).toEqual(seen);
    }
  });
});

describe('everybody else', () => {
  /** Follows one body for a while. `feet`: they stand, or walk without sliding. */
  function follow(who: string, seconds: number, pose: (t: number, f: Figure) => void, { scale = 1, feet = true } = {}): string[] {
    const h = 1 / 120, worst = new Worst(), f = createFigure(), turns = createFigure(), stood: (V | undefined)[] = [], before: V[] = [], speeds: V[] = [];
    for (let t = 0, step = 0; t < seconds; t += h, step++) {
      pose(t, f);
      bends(f, (what, value) => worst.note(what, value, who, t));
      if (feet) for (const [k, S] of (['L', 'R'] as const).entries()) {
        const toe = at(f, `toe${S}`), flat = toe[1] < .0245 && from(f, `foot${S}`, [0, 0, 1])[1] > -.02;
        worst.note('sunk', .024 - toe[1], who, t);
        if (!flat) stood[k] = undefined; else if (stood[k]) worst.note('slide', scale * Math.hypot(toe[0] - stood[k]![0], toe[2] - stood[k]![2]), who, t); else stood[k] = toe;
      }
      JOINTS.forEach((joint, k) => {
        const now = add([0, 0, 0], at(f, joint), scale), o = k * JOINT_FLOATS + 4;
        if (step) {
          const v = add([0, 0, 0], sub(now, before[k]), 1 / h);
          if (joint === 'handL' || joint === 'handR') worst.note('hand speed', size(v), who, t);
          if (speeds[k]) worst.note('change of speed in a frame', size(sub(v, speeds[k])), `${who} ${joint}`, t);
          worst.note('spin', 2 * Math.acos(Math.min(1, Math.abs(f[o] * turns[o] + f[o + 1] * turns[o + 1] + f[o + 2] * turns[o + 2] + f[o + 3] * turns[o + 3]))) / h, `${who} ${joint}`, t);
          speeds[k] = v;
        }
        before[k] = now;
      });
      turns.set(f);
    }
    if (process.env.NEAR) console.log(Object.entries(LIMITS).flatMap(([what, limit]) => worst.over(what, limit * +process.env.NEAR!).slice(0, 5)).join('\n'));
    return Object.entries(LIMITS).flatMap(([what, limit]) => worst.over(what, limit));
  }

  test('engineers at a desk and on the radio, and marshals who wait, through the whole of what they do', () => {
    // At the counter of a garage and at the top of the pit wall.
    for (const work of ['desk', 'lean', 'radio', 'watch', 'rest'] as const) for (const [seed, top, edge] of [[.11, 1.12, .345], [.43, 1.18, .365], [.77, 1.18, .365]]) {
      const man = new Standing(work, seed, { top, edge }), eyes = new Float64Array(4), seen = new Float64Array([0, 0, 0, 1]);
      let deepest = -Infinity;
      // A car goes by every eight seconds, ten metres before him, at 80 m/s.
      const pose = (t: number, f: Figure) => {
        seen[0] = 80 * (((t + 4) % 8) - 4); seen[2] = 10; seen[3] = Math.max(0, 1 - (seen[0] / 90) ** 2) ** 2;
        before(seen, 0, 0, 0, 0, 14, eyes); man.pose(t, f, eyes);
        if (work === 'desk' || work === 'lean') for (const joint of FINGERS) { const [, y, z] = at(f, joint); deepest = Math.max(deepest, Math.min(z * man.scale - edge, top - y * man.scale)); }
      };
      expect(follow(`${work} ${seed}`, PERIOD + 1, pose, { scale: man.scale })).toEqual([]);
      expect(deepest, `hand of ${work} ${seed} in the desk`).toBeLessThan(.005);
    }
  }, 60000);
  test('a marshal waves his flag, and holds up his board', () => {
    for (const task of ['wave', 'show'] as const) for (const seed of [.13, .4, .5]) {
      const man = new Standing(task, seed);
      expect(follow(`${task} ${seed}`, 6, (t, f) => { const { pole, board } = held(task, t, seed); man.pose(t, f, undefined, (pole ?? board)!.elements); }, { scale: man.scale })).toEqual([]);
    }
  }, 60000);
  test('those in a stand get up for a car, clap, wave or cheer, and sit down again, each when he likes', () => {
    for (const seed of [.1, .3, .62, .81]) for (const sits of [true, false]) {
      const stir = (t: number) => 2 * Math.min(1, Math.max(0, (t - .5) / 2), Math.max(0, 1 - (t - 5) / 2.8));
      expect(follow(`${sits ? 'sitting' : 'standing'} ${seed}`, 8.5, (t, f) => cheering(f, { stir: stir(t), turn: .9 * Math.sin(t) }, sits, t, seed))).toEqual([]);
    }
  }, 60000);
  test('marshals run to a car that stands beside the road, push it while it is hooked up, and walk back to their posts', () => {
    const track = buildLayout('spa'), { bays, posts } = furnish(track, new TrackFrame(track), []), recovery = new Recovery(track, bays, posts), sc = { mode: 'sc' as const, sectorFlags: [1, 1, 1] };
    const bay = bays.find(({ s, side }) => posts.some(post => post.side === side && Math.abs(signedDeltaS(track, post.s, s + 150)) < 120))!, s = bay.s + 150, at0 = poseAt(track, s, bay.side * (track.halfWidth[Math.round(s / track.spacing)] + 4));
    const car = { carId: 4, ...at0, yaw: at0.yaw + .5, speed: 0, surface: 'grass', visible: true, ghost: false, damage: { frontWing: 1, rearWing: 0 } } as unknown as CarRenderState;
    for (let time = 0; time < 240; time += .25) recovery.update(time, { cars: [{ ...car, visible: time < 60 }], raceControl: sc });
    const away = new Set<number>(), there = recovery.helpers(30, away).length, long = createFigure();
    expect(there).toBeWithin(1, 3);
    expect(away.size).toBe(there);
    for (let who = 0; who < there; who++) {
      let last = recovery.helpers(1.6, away)[who], y = last.y, hands = Infinity, ended = 0, worstIn = -Infinity, clear = Infinity;
      const post = [last.x, last.z];
      const seen = follow(`marshal ${who}`, 200, (t, f) => {
        const now = recovery.helpers(t + 1.55, away)[who];
        if (now) {
          last = now; ended = t + 1.55;
          const { figure, x, z, yaw, scale } = now, sin = Math.sin(yaw), cos = Math.cos(yaw), q: V = [0, Math.sin(yaw / 2), Math.cos(yaw / 2)];
          // In the world, but for the height of the ground.
          for (let o = 0; o < figure.length; o += JOINT_FLOATS) {
            const [a, b, c, d] = figure.subarray(o + 4, o + 8);
            long.set([x / scale + figure[o] * cos + figure[o + 2] * sin, figure[o + 1], z / scale + figure[o + 2] * cos - figure[o] * sin, 0, q[2] * a + q[1] * c, q[2] * b + q[1] * d, q[2] * c - q[1] * a, q[2] * d - q[1] * b], o);
          }
          y = now.y;
          const near = Math.min(...(['handL', 'handR'] as const).map(joint => { const [hx, , hz] = at(long, joint), dx = hx * scale - car.x, dz = hz * scale - car.z; return Math.abs(dx * Math.cos(car.yaw) - dz * Math.sin(car.yaw)); }));
          hands = Math.min(hands, near);
          // Nobody walks through the car, and nobody runs on the road.
          const [px, , pz] = at(long, 'pelvis'), dx = px * scale - car.x, dz = pz * scale - car.z;
          if (t < 60) worstIn = Math.max(worstIn, Math.min(1 - Math.abs(dx * Math.cos(car.yaw) - dz * Math.sin(car.yaw)), 2.8 - Math.abs(dx * Math.sin(car.yaw) + dz * Math.cos(car.yaw))));
          const { lateral, halfWidth } = projectToTrack(track, px * scale, pz * scale);
          clear = Math.min(clear, bay.side * lateral - halfWidth);
        }
        f.set(long);
      }, { scale: last.scale });
      expect(seen).toEqual([]);
      expect(Number.isFinite(y)).toBe(true);
      expect(clear).toBeGreaterThan(.5);
      expect(worstIn).toBeLessThan(.05);
      // His hands were on its side, .74 m from its middle.
      expect(hands).toBeWithin(.6, .84);
      expect(ended).toBeWithin(70, 200);
      expect(Math.hypot(last.x - post[0], last.z - post[1])).toBeLessThan(.3);
    }
    // The same moment is the same picture, whatever was seen before.
    const pose = (time: number) => recovery.helpers(time, away).map(({ x, z, figure }) => [x, z, ...figure]);
    expect(pose(25)).toEqual((pose(90), pose(25)));
  }, 60000);
  test('a stand turns its heads with a car, rises for it out of step, and sits down again; a pause holds it still', () => {
    const track = buildLayout('spa'), s = 400, seats = Array.from({ length: 240 }, (_, i) => { const at = poseAt(track, s + (i % 40) * .5, -35 - Math.floor(i / 40) * .8), road = poseAt(track, s, 0); return { ...at, yaw: Math.atan2(road.x - at.x, road.z - at.z), seed: (i * .61803399) % 1 }; });
    const stands = new Stands(track, seats), mood = { stir: 0, turn: 0 };
    const moods = (time: number, places: readonly number[], speed = 70) => {
      stands.follow(places.map((at, carId) => ({ carId, ...poseAt(track, at, 0), speed, visible: true, ghost: false, surface: 'asphalt' }) as unknown as CarRenderState), time);
      return seats.map((_, i) => ({ ...stands.of(i, mood) }));
    };
    const standing = (all: { stir: number }[]) => all.filter(({ stir }) => stir > .5).length / seats.length;
    // As fast as the corners let them, the second one half a second behind.
    const way = [s - 700];
    for (let i = 0; i < 1900; i++) way.push(way[i] + .97 * track.speedProfile[Math.floor(wrapS(track, way[i]) / track.spacing)] / 60);
    let most = 0, before = moods(0, [s - 700]);
    const risen: number[] = [];
    expect(standing(before)).toBe(0);
    for (let i = 0; i < 1870; i++) {
      const t = i / 60, now = moods(t, [way[i + 30], way[i]]);
      now.forEach(({ stir, turn }, i) => {
        if (stir > .5 && risen[i] === undefined) risen[i] = t;
        expect(Math.abs(stir - before[i].stir) * 60).toBeLessThan(2.5);
        // No faster than a head turns.
        expect(Math.abs(turn - before[i].turn) * 60).toBeLessThan(6);
      });
      most = Math.max(most, standing(now)); before = now;
    }
    // Two close together: about half of the stand, over some seconds.
    expect(most).toBeWithin(.3, .65);
    const times = risen.filter(t => t !== undefined);
    expect(Math.max(...times) - Math.min(...times)).toBeWithin(1.5, 5);
    expect(standing(before)).toBe(0);
    expect(moods(26, [s - 20])).toEqual(moods(26, [s - 20]));
    // The heads go to the side the car comes from, and then to the other.
    const mean = (all: { turn: number }[]) => all.reduce((sum, { turn }) => sum + turn, 0) / all.length;
    expect(mean(moods(0, [s - 40])) * mean(moods(0, [s + 60]))).toBeLessThan(-.2);
  }, 60000);
  test('the head of a body that is made of bones turns like the head of a figure', () => {
    const f = createFigure(), one = new Float32Array(PALETTE_FLOATS), two = new Float32Array(PALETTE_FLOATS);
    CROWD.sit(f, 0);
    writePalette(f, one);
    turnHead(one, 0, .7);
    // The same with the joints themselves, about the line up through the neck.
    const neck = at(f, 'neck'), about = (v: V, by: number): V => [v[0] * Math.cos(by) + v[2] * Math.sin(by), v[1], v[2] * Math.cos(by) - v[0] * Math.sin(by)];
    for (const [joint, by] of [['neck', .315], ['head', .7]] as const) {
      const o = of(joint), p = add(neck, about(sub(at(f, joint), neck), by)), [x, y, z, w] = f.slice(o + 4, o + 8), s = Math.sin(by / 2), c = Math.cos(by / 2);
      f.set([...p, 0, c * x + s * z, c * y + s * w, c * z - s * x, c * w - s * y], o);
    }
    writePalette(f, two);
    for (let i = 0; i < PALETTE_FLOATS; i++) expect(one[i]).toBeCloseTo(two[i], 5);
  });
  test('a driver turns the wheel from lock to lock, and shows his hands and takes the wheel again', () => {
    const turning = (t: number, f: Figure) => drive(f, 1.95 * Math.sin(2.2 * t), .16 * Math.sin(2.2 * t), { yaw: .3 * Math.sin(2.2 * t) });
    expect(follow('driver', 3, turning, { feet: false })).toEqual([]);
    expect(follow('driver in his box', 2.4, (t, f) => drive(f, 0, 0, { up: handsUp({ pitService: t / 2.4, pitWork: { kind: 'tyres', tyres: 2.4 } as PitWork }) }), { feet: false })).toEqual([]);
    // His hands stay inside the halo.
    const f = createFigure(), halo = buildCar({ name: '', livery: FILM_GRID.teams[0].livery }, false, 'full').filter(({ name }) => name.startsWith('halo')).map(({ geometry }) => geometry.attributes.position.array);
    for (let up = 0; up <= 1; up += .1) {
      drive(f, 0, 0, { up });
      for (const joint of FINGERS) for (const points of halo) for (let i = 0; i < points.length; i += 3) if (size(sub(at(f, joint), [points[i], points[i + 1], points[i + 2]])) < .03) throw new Error(`${joint} in the halo at ${up}`);
    }
  }, 60000);
});
