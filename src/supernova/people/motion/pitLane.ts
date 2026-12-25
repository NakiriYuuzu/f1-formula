/**
 * The crews of the whole pit lane: which stop each of them is in, where that is in the world, and what it does to the car. A picture follows
 * from the race time and the cars alone; what the past adds (the wheels a car has left behind) is looked up again after a jump.
 */
import type { BuiltTrack, CarRenderState, PitFault, TireCompound } from '../../../core/types';
import { PIT_BOX_COUNT, PIT_BOX_LATERAL, PIT_BOX_SPACING, type TrackFrame } from '../../../render/track/trackFrame';
import { poseAt, projectToTrack } from '../../../track/project';
import { signedDeltaS, wrapS } from '../../../track/loop';
import { EXCHANGE, type Harm } from '../../car/pieces';
import type { Kit, Person } from '../person';
import { createFigure } from '../skeleton';
import { THING_FLOATS } from './body';
import { EXCHANGED, NOSE, OFF, ON, PART_AT } from './jobs';
import { chance, glide, qBody, qMul, qVector, span, turn } from './math';
import { AWAY, CALL, FRONT_ARM, FRONT_BASE, FRONT_HANDLE, GUN, HELD, IDLE, NEW, NOSE_NEW, NOSE_OLD, OLD, onward, PitCrew, REAR_ARM, REAR_BASE, REAR_HANDLE, SCRIPT, SPARES, SPENT, TAIL_NEW, TAIL_OLD, TOOL, type Clock } from './stop';

export interface Bay { /** the cars that stop here */ cars: readonly number[]; kit?: Kit }
/** The part of a frame the crews look at, and the same of an earlier time. */
type Cars = readonly CarRenderState[];
type Past = (time: number) => { time: number; cars: Cars } | null;

/** What the crew does to a car: how far its axles are lifted (m), and by bit the wheels that are not its own at the moment, and the pieces that are off (car/pieces.ts). */
export interface Service { front: number; rear: number; off: number; gone: number }
/** Four wheels that are not on a car, or not yet its own. Or a nose or a rear wing: the first matrix is that of the car it would be on. */
export interface WheelSet {
  /** whose wheels they are */
  carId: number;
  compound: TireCompound;
  /** how far they have run, and what is worn off them */
  used: NonNullable<CarRenderState['tyre']>;
  /** by bit: those there are, and those already on the hub of that car */
  shown: number;
  seated: number;
  /** a matrix for each, left before right, front before rear */
  readonly matrices: Float32Array;
  x: number; y: number; z: number;
  readonly part?: 'nose' | 'tail';
  /** of an old part: what had happened to it */
  harm?: Harm;
}
/** What the hands hold, by kind: `count` matrices. */
export const TOOLS = ['gun', 'socket', 'jack', 'jackArm', 'jackHandle', 'driver'] as const;
export type ToolName = (typeof TOOLS)[number];

/** The car brakes for its box with this, and leaves with it (m/s^2), see race/pitlane.ts. */
const PACE = 7;
/** How fast a car comes is known better and better. The crew follows with its own clock, at most so much slower or faster than it runs. */
const HASTE = [.5, 1.4];
/** A box whose crew waits is drawn from this near, one at work from this far (m). */
const NEAR = 95, FAR = 420;
/** A crew that has come in for the wheels steps back in so many seconds if the fill takes longer than they do (s). */
const BACK = 1.9;
/** A car that is no further than this from where it stood has only just gone (m). */
const LEAVING = 1.5;
/** The middle between the axles is so far ahead of where a car is (m). */
export const AHEAD = .18;
/** Waiting people move so slowly that at a distance most frames change nothing: they are posed again after so many seconds for each metre. */
const LAZY = .012;
/** The crew nearest to a camera moves in every frame; the others at work 30 times a second, and 20 from so far on (m). */
const CLOSE = 14, DISTANT = 60;

interface Box {
  bay: Bay; crew: PitCrew; people: Person[];
  x: number; y: number; z: number; yaw: number; cos: number; sin: number; /** rise along the car */ slope: number; s: number;
  carId: number;
  /** when the car that comes will stand, by the clock of the crew at race time `seen` */
  coming: number;
  /** race time at which the car served last goes, how long its tyres took, and what it wore before and wears after */
  end: number; length: number; fault?: PitFault; worn: TireCompound; next: TireCompound; used: WheelSet['used'];
  /** when it left the box: it may stand on after its service */
  left: number;
  spins: Float64Array;
  u: number;
  /** it knew that there is something to do before the wheels, and has not come in for them */
  held: boolean;
  /** what the crew does before the wheels, and the seconds of its exchanges at race time `seen` */
  job?: Clock['job']; nose?: number; tail?: number; seen: number;
  /** the car stands, or has just gone */
  standing: boolean;
  harm: Harm;
  /** when its people were due last, how far the cameras are, and who has to be posed again before he is drawn */
  tick: number; away: number; due: boolean[];
  shown: boolean;
  old: WheelSet; fresh: WheelSet;
  parts: Record<'nose' | 'tail', { old: WheelSet; fresh: WheelSet }>;
}

const q0 = new Float64Array(4), q1 = new Float64Array(4), v = new Float64Array(3), at = new Float64Array(2);
const UNUSED = { laps: 0, wear: 0 };
const wheelSet = (carId: number, part?: WheelSet['part']): WheelSet => ({ carId, compound: 'medium', used: UNUSED, shown: 0, seated: 0, matrices: new Float32Array(64), x: 0, y: 0, z: 0, part });
/** Puts somebody where `at` says. */
const place = (box: Box, person: Person) => { person.x = box.x + at[0] * box.cos + at[1] * box.sin; person.z = box.z + at[1] * box.cos - at[0] * box.sin; person.y = box.y + at[1] * box.slope; };
const working = ({ u, length }: Box) => u > -CALL && u < length - SCRIPT + AWAY;
const WHOLE: Harm = { frontWing: 0, rearWing: 0, floor: 0, suspension: 0, corner: 0 };
/** The things of an exchange, old and new. */
const PARTS = { nose: [NOSE_OLD, NOSE_NEW], tail: [TAIL_OLD, TAIL_NEW] } as const;

export class PitLane {
  /** Everybody who is drawn at the moment. */
  readonly people: Person[] = [];
  readonly sets: WheelSet[] = [];
  readonly tools = Object.fromEntries(TOOLS.map(name => [name, { count: 0, matrices: new Float32Array(0) }])) as Record<ToolName, { count: number; matrices: Float32Array }>;
  private readonly boxes: Box[] = [];
  private readonly services = new Map<number, Service>();
  private readonly hints = new Map<number, number>();
  private readonly middle = { x: 0, y: 0, z: 0 };

  constructor(private readonly track: BuiltTrack, frame: TrackFrame, bays: readonly Bay[]) {
    const { pitSign: side } = frame;
    bays.slice(0, PIT_BOX_COUNT).forEach((bay, b) => {
      const s = wrapS(track, track.pit.box + (b - (PIT_BOX_COUNT - 1) / 2) * PIT_BOX_SPACING), k = Math.round(s / track.spacing) % track.count;
      const lateral = (frame.pitLane[k] || track.pit.laneOffset) + side * PIT_BOX_LATERAL, { x, y, z, yaw } = poseAt(track, s, lateral);
      const door = side * (side > 0 ? frame.barrierR[k] : frame.barrierL[k]) - lateral, cos = Math.cos(yaw), sin = Math.sin(yaw);
      const slope = (poseAt(track, s + 3, lateral).y - poseAt(track, s - 3, lateral).y) / 6;
      const crew = new PitCrew(chance(b, 41), side, Math.abs(door) < 3 ? 4 : Math.abs(door));
      // Worked out only for those who are drawn.
      const due = crew.people.map(() => true), people = crew.people.map(({ plan }, i): Person => {
        const figure = createFigure();
        return { get figure() { if (due[i]) { due[i] = false; crew.pose(i, figure, at); place(box, this); } return figure; }, x, y, z, yaw, scale: plan.scale, outfit: 'crew', seed: chance(b * 32 + i, 43), kit: bay.kit };
      });
      const box: Box = { bay, crew, people, due, away: 0, x: x + AHEAD * sin, y: y + AHEAD * slope, z: z + AHEAD * cos, yaw, cos, sin, slope, s, carId: -99, end: -Infinity, left: -Infinity, length: SCRIPT, worn: 'medium', next: 'medium', used: UNUSED,
        spins: new Float64Array(4), held: false, u: -Infinity, coming: -Infinity, seen: 0, standing: false, harm: WHOLE, tick: NaN, shown: false, old: wheelSet(bay.cars[0]), fresh: wheelSet(bay.cars[0]),
        parts: { nose: { old: wheelSet(bay.cars[0], 'nose'), fresh: wheelSet(bay.cars[0], 'nose') }, tail: { old: wheelSet(bay.cars[0], 'tail'), fresh: wheelSet(bay.cars[0], 'tail') } } };
      this.boxes.push(box);
      this.middle.x += x / bays.length; this.middle.y += y / bays.length; this.middle.z += z / bays.length;
    });
    const room = { gun: 4, socket: 4, jack: 4, jackArm: 4, jackHandle: 4, driver: 2 };
    for (const name of TOOLS) this.tools[name].matrices = new Float32Array(16 * room[name] * this.boxes.length);
  }
  /** how many people there are at most */
  get capacity() { return this.boxes.reduce((n, { people }) => n + people.length, 0); }
  /** middle of the boxes, and how far they reach */
  get bounds() { return { ...this.middle, radius: PIT_BOX_COUNT * PIT_BOX_SPACING / 2 + 30 }; }
  /** The middle of each garage door, and the side of its garage (x). */
  get doors() { return this.boxes.map(({ x, y, z, yaw, cos, sin, crew: { garage, lane } }) => ({ x: x - lane * garage * cos, y, z: z + lane * garage * sin, yaw, side: lane })); }
  /** What the crew does to a car at the moment, if anything. */
  service(carId: number): Service | undefined { return this.services.get(carId); }

  /** `eyes`: where the cameras are. `past`: what was before, after a jump in time. */
  update(cars: Cars, time: number, eyes: readonly { x: number; y: number; z: number }[], past?: Past): void {
    this.people.length = this.sets.length = 0;
    this.services.clear();
    for (const name of TOOLS) this.tools[name].count = 0;
    let first = Infinity, crews = 0;
    for (const box of this.boxes) {
      if (past || time < box.end - 60) this.recall(box, time, past);
      this.follow(box, cars, time, past);
      box.away = Math.sqrt(eyes.reduce((least, eye) => Math.min(least, (eye.x - box.x) ** 2 + (eye.y - box.y) ** 2 + (eye.z - box.z) ** 2), eyes.length ? Infinity : 0));
      if (working(box)) { first = Math.min(first, box.away); crews++; }
    }
    // With more than four crews at work at once, those far away take their turns more seldom.
    const distant = DISTANT * Math.min(1, 4 / crews);
    for (const box of this.boxes) {
      const { away } = box, busy = working(box), shown = away < (busy ? FAR : NEAR);
      const { standing } = box, run = time - box.seen;
      if (!shown && !standing) { box.shown = false; continue; }
      const { crew } = box;
      crew.set({ u: Math.max(IDLE, Math.min(100, box.u)), length: box.length, live: time, fault: box.fault, stood: box.left - box.end, gone: time - box.left, job: box.job, nose: box.nose === undefined ? undefined : box.nose + run, tail: box.tail === undefined ? undefined : box.tail + run });
      const { front, rear, fitted } = crew;
      if (standing) {
        let gone = 0;
        for (const part of ['nose', 'tail'] as const) if (box[part]! >= OFF[part] && box[part]! < ON[part]) gone |= EXCHANGE[part];
        this.services.set(box.carId, { front, rear, off: box.u >= 0 && box.u < box.length ? fitted.reduce((bits, state, c) => state ? bits | 1 << c : bits, 0) : 0, gone });
      }
      if (!shown) { box.shown = false; continue; }
      this.wheels(box);
      this.exchange(box, run);
      this.handle(box);
      // Whoever waits is posed by a clock of steps that no eye can tell from his own.
      const step = busy ? away <= Math.max(first, CLOSE) ? 0 : away < distant ? 1 / 30 : 1 / 20 : LAZY * 2 ** Math.round(Math.log2(Math.max(4, away)));
      for (let i = 0; i < box.people.length; i++) {
        const person = box.people[i];
        this.people.push(person);
        if (box.shown && step && Math.floor(time / step + i * .37) === Math.floor(box.tick / step + i * .37)) continue;
        box.due[i] = true;
        crew.root(i, at);
        place(box, person);
      }
      box.tick = time;
      box.shown = true;
    }
  }

  /** After a jump in time: which car has left the box lately, and on which tyres it had come. */
  private recall(box: Box, time: number, past?: Past): void {
    box.carId = -99; box.end = box.coming = box.left = -Infinity; box.shown = false;
    // One that stood on after its service may have come long ago.
    let left: number | undefined;
    for (let t = time - .25, since = time - AWAY, step = .5; past && t > since && box.carId < 0; t -= step) {
      const then = past(t), car = then?.cars.find(c => box.bay.cars.includes(c.carId) && (c.pitService !== undefined || this.stayed(box, c, then.time) !== undefined));
      if (!then || !car) continue;
      if (car.pitService !== undefined) this.serve(box, car, then.time);
      else { left ??= this.stayed(box, car, then.time); since = then.time - AWAY; step = 1.5; }
    }
    if (left !== undefined) box.left = Math.max(box.end, left);
  }
  /** Until when a car has stood in its box, if it stands there or has only just gone: it leaves with a steady push. */
  private stayed(box: Box, car: CarRenderState, time: number): number | undefined {
    const way = Math.hypot(car.x - box.x + AHEAD * box.sin, car.z - box.z + AHEAD * box.cos);
    return car.speed < .05 ? way < .2 ? time : undefined : way < LEAVING ? time - 2 * way / car.speed : undefined;
  }
  private serve(box: Box, car: CarRenderState, time: number, past?: Past): void {
    const { pitService = 0, pitWork: work } = car;
    // In the very last instant of a stop there is no work any more: what is known of it stays.
    if (work || box.carId !== car.carId) { box.length = Math.max(SCRIPT, work?.tyres ?? 2.7); box.fault = work?.trouble; box.next = work?.compound ?? car.compound; }
    box.carId = car.carId;
    box.left = box.end = time + (1 - pitService) * box.length;
    const wait = Math.max(0, -pitService) * box.length, t = work ? work.seconds * work.progress : 0;
    // Nobody knows beforehand whether the fill takes longer than the wheels will: only a penalty or a repair before it says so.
    if (work && wait > 0) {
      if (work.kind !== 'fuel' || work.activeSeconds > t + .01) box.held = true;
      else if (past) box.held = past(time - t - .1)?.cars.find(c => c.carId === car.carId)?.pitWork?.kind === 'penalty';
    }
    const back = box.held ? 0 : BACK;
    box.u = wait > 0 ? Math.max(HELD, -wait) * (box.held ? 1 : glide(t / BACK)) : pitService * box.length;
    box.job = work && wait > 0 && t >= back ? { kind: work.kind, t: t - back, seconds: Math.min(work.seconds, t + wait) - back, corner: work.corner } : undefined;
    box.harm = { ...WHOLE, ...car.damage };
    this.plan(box, work && work.kind !== 'penalty' ? work.activeSeconds : 0, time);
    box.worn = car.compound;
    box.used = car.tyre ?? UNUSED;
    for (let w = 0; w < 4; w++) box.spins[w] = car.wheels?.[w].spin ?? car.wheelSpin;
  }
  /** Which exchanges a car needs, the first of them `second` seconds old. */
  private plan(box: Box, second: number, time: number): void {
    const { frontWing, rearWing } = box.harm;
    box.nose = frontWing >= EXCHANGED ? second : undefined;
    box.tail = rearWing >= EXCHANGED ? second - NOSE * Math.min(1, frontWing / EXCHANGED) : undefined;
    box.seen = time;
  }
  /** The clock of a box: seconds since its car stands with all else done. */
  private follow(box: Box, cars: Cars, time: number, past?: Past): void {
    let coming = -Infinity, next: CarRenderState | undefined;
    for (const car of cars) {
      if (!car.visible || car.ghost || !box.bay.cars.includes(car.carId)) continue;
      if (car.pitService !== undefined) {
        this.serve(box, car, time, past);
        box.standing = true; box.coming = -Infinity;
        return;
      }
      if (car.carId === box.carId) box.left = Math.max(box.end, this.stayed(box, car, time) ?? box.left);
      if (!car.pitNext) continue;
      const u = this.expected(box, car);
      if (u > coming) { coming = u; next = car; }
    }
    const since = time - box.end, gone = time - box.left;
    box.standing = box.carId >= 0 && since < .7;
    box.job = undefined;
    // The second car of a team may wait behind the first: the crew turns to it once the first is out of the way.
    if (next && (coming > -CALL || gone > AWAY) && gone > 3) {
      const run = time - box.seen, ahead = box.coming + run;
      if (box.coming > -CALL && run >= 0 && run < .5) coming = Math.max(box.coming + run * HASTE[0], Math.min(box.coming + run * HASTE[1], ahead + (coming - ahead) * Math.min(1, run * 3)));
      box.coming = coming;
      box.held = next.pitNext!.held;
      box.u = box.held ? Math.min(coming, HELD) : coming; box.length = SCRIPT; box.next = next.pitNext!.compound;
      box.harm = { ...WHOLE, ...next.damage };
      this.plan(box, coming, time);
      box.fault = undefined; box.left = box.end;
      if (coming > -CALL) box.carId = -99;
      return;
    }
    box.coming = -Infinity;
    const on = onward(since, box.left - box.end);
    if (on < AWAY - SCRIPT) box.u = box.length + on;
    else { box.u = -Infinity; box.nose = box.tail = undefined; }
  }
  /** When a car that comes will stand (negative, s), from the way it still has. */
  private expected(box: Box, car: CarRenderState): number {
    const { track } = this, limit = track.pit.speedLimit, zone = limit * limit / (2 * PACE), { s, index } = projectToTrack(track, car.x, car.z, this.hints.get(car.carId), car.y);
    this.hints.set(car.carId, index);
    const straight = AHEAD - (car.x - box.x) * box.sin - (car.z - box.z) * box.cos - AHEAD * 2, along = signedDeltaS(track, s, box.s);
    const d = Math.max(0, straight + (along - straight) * span(along, 15, 40));
    if (d < zone) return -Math.sqrt(2 * d / PACE);
    return -limit / PACE - (d - zone) / Math.max(limit, (limit + car.speed) / 2);
  }

  /** The matrix of a thing of the crew in the world. */
  private write(box: Box, group: number, thing: number, side: number, out: Float32Array, o: number, spin = 0, axis = 0): void {
    const things = box.crew.groups[group], i = thing * THING_FLOATS, x = side * things[i], y = things[i + 1], z = things[i + 2];
    q0[0] = things[i + 3]; q0[1] = side * things[i + 4]; q0[2] = side * things[i + 5]; q0[3] = things[i + 6];
    if (spin) { qVector(q1, 0, axis ? 0 : spin, 0, axis ? spin : 0); qMul(q0, 0, q0, 0, q1, 0); }
    qBody(q1, 0, box.yaw, -Math.atan(box.slope), 0); qMul(q0, 0, q1, 0, q0, 0);
    for (let c = 0; c < 3; c++) {
      turn(v, 0, q0, 0, +(c === 0), +(c === 1), +(c === 2));
      out[o + 4 * c] = v[0]; out[o + 4 * c + 1] = v[1]; out[o + 4 * c + 2] = v[2]; out[o + 4 * c + 3] = 0;
    }
    turn(v, 0, q1, 0, x, y, z);
    out[o + 12] = box.x + v[0]; out[o + 13] = box.y + v[1]; out[o + 14] = box.z + v[2]; out[o + 15] = 1;
  }
  private wheels(box: Box): void {
    const { crew, old, fresh, u, length } = box, left = u >= length, came = box.carId >= 0;
    old.shown = fresh.shown = fresh.seated = 0;
    for (let c = 0; c < 4; c++) {
      const side = c % 2 ? -1 : 1, state = crew.fitted[c];
      if (came && state > 0) { old.shown |= 1 << c; this.write(box, c, OLD, side, old.matrices, 16 * c, box.spins[c] + crew.rolls[c + 4]); }
      if (left) continue;
      fresh.shown |= 1 << c;
      if (state === 2) fresh.seated |= 1 << c;
      this.write(box, c, NEW, side, fresh.matrices, 16 * c, box.spins[c] + crew.rolls[c]);
    }
    for (const set of [old, fresh]) if (set.shown) {
      set.carId = came ? box.carId : box.bay.cars[0]; set.compound = set === old ? box.worn : box.next; set.used = set === old ? box.used : UNUSED;
      set.x = box.x; set.y = box.y; set.z = box.z;
      this.sets.push(set);
    }
  }
  /** The nose and the wing that are not on the car. */
  private exchange(box: Box, run: number): void {
    for (const part of ['nose', 'tail'] as const) {
      const from = box[part], second = (from ?? 0) + run, [x, y, z] = PART_AT[part];
      if (from === undefined || box.u === -Infinity) continue;
      for (const [i, set] of [box.parts[part].old, box.parts[part].fresh].entries()) {
        if (i ? second >= ON[part] : second < OFF[part]) continue;
        const m = set.matrices;
        this.write(box, 4, PARTS[part][i], 1, m, 0);
        for (let c = 0; c < 3; c++) m[12 + c] -= m[c] * x + m[4 + c] * y + m[8 + c] * (z + AHEAD);
        set.carId = box.carId >= 0 ? box.carId : box.bay.cars[0]; set.harm = i ? undefined : box.harm;
        set.x = box.x; set.y = box.y; set.z = box.z;
        this.sets.push(set);
      }
    }
  }
  private handle(box: Box): void {
    const put = (name: ToolName, group: number, thing: number, side = 1, spin = 0) => {
      const tool = this.tools[name];
      this.write(box, group, thing, side, tool.matrices, 16 * tool.count++, spin, 2);
    };
    for (let c = 0; c < 4; c++) { const side = c % 2 ? -1 : 1, gun = c === box.crew.faults.spent ? SPENT : GUN; put('gun', c, gun, side); put('socket', c, gun, side, box.crew.sockets[c]); }
    put('jack', 4, FRONT_BASE); put('jack', 4, REAR_BASE); put('jackArm', 4, FRONT_ARM); put('jackArm', 4, REAR_ARM); put('jackHandle', 4, FRONT_HANDLE); put('jackHandle', 4, REAR_HANDLE);
    for (const base of SPARES) { put('jack', 4, base); put('jackHandle', 4, base + 1); put('jackArm', 4, base + 2); }
    put('driver', 5, TOOL); put('driver', 6, TOOL, -1);
  }
}
