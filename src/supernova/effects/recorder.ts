/**
 * What the cars throw into the air and leave on the ground, written down as it happens: the birth of every puff, spark and
 * stone, and every stretch of tyre mark. Where a particle is later follows from its birth and the race time alone
 * (render/wgsl/puffs.wgsl, bits.wgsl), so a pause, slow motion, a replay and every view of a split screen show the same.
 *
 * Births fall on a fixed grid of race time, whatever the frame rate, and every random number comes from car, tick and count.
 */
import type { Biome, BuiltTrack } from '../../core/types';
import { angleDiff, clamp01, smoothstep } from '../../core/math';
import { SAFETY_CAR, type DrawCar } from '../pose';
import { Ring } from './ring';
import { blend, hash, momentOf, strike, wheelWork, type Axles, type Moment, type WheelWork } from './work';

/** Ticks per second of race time. */
export const TICKS = 60;
const DT = 1 / TICKS;
/** A gap longer than this is a jump, not a motion (s); a car that moves faster than this was put somewhere else (m/s). */
const GAP = .5, FASTEST = 140;
const lastTick = (time: number) => Math.floor(time * TICKS + 1e-6);
/** No puff and no bit lives longer (s). */
export const PUFF_LIFE = 5, BIT_LIFE = 2.5, WET_LIFE = 7;

/** Floats per record. The WGSL structs Puff, Bit and Mark read the same order. */
export const PUFF_FLOATS = 24, BIT_FLOATS = 20, MARK_FLOATS = 16;
/** Looks of a puff: rows of the sprites that wgsl/billow.wgsl makes. */
export const LOOK = { billow: 0, mist: 1 } as const;
export const BIT = { spark: 0, stone: 1, clod: 2, flash: 3, drop: 4 } as const;
export const MARK = { rubber: 0, soil: 1, gravel: 2, dirt: 3, wet: 4 } as const;

type Colour = readonly [number, number, number];
const SMOKE: Colour = [.76, .8, .86], WATER: Colour = [.9, .92, .94], CARBON: Colour = [.035, .033, .032];
const GRAVEL: Colour = [.52, .41, .28];
/** Bare ground under the grass. */
export const SOIL: Record<Biome, Colour> = {
  temperate: [.2, .14, .085], autumn: [.21, .135, .075], tropical: [.25, .115, .06], coastal: [.38, .31, .21], desert: [.56, .42, .27], city: [.23, .18, .13],
};
const TURF: Colour = [.075, .12, .025];

/** What of a car lives on from tick to tick. */
interface Trace {
  last: Moment;
  hint?: number;
  heat: number[];
  /** dirt that still sticks to each tyre, 0..1 */
  dirt: number[];
  /** last point of the mark each wheel is drawing, for the lasting and for the wet ones */
  marks: (Point | undefined)[];
  tracks: (Point | undefined)[];
}
/** Where a stretch of mark begins, half its width, and which record it is growing in. */
interface Point {
  x: number; y: number; z: number; sx: number; sz: number; strength: number; kind: number; along: number;
  way?: [x: number, z: number]; born?: number; record?: number;
}

export class EffectsRecorder {
  readonly puffs: Ring;
  readonly bits: Ring;
  readonly marks: Ring;
  /** tyre tracks in standing water: they close again */
  readonly tracks: Ring;
  private readonly traces = new Map<number, Trace>();
  private readonly soil: Colour;
  private time = NaN;
  // the random numbers of one car in one tick
  private car = 0;
  private tick = 0;
  private count = 0;

  constructor(private readonly track?: BuiltTrack, private readonly axles?: Axles, marks = 16384) {
    this.puffs = new Ring(24576, PUFF_FLOATS, 3);
    this.bits = new Ring(16384, BIT_FLOATS, 3);
    this.marks = new Ring(marks, MARK_FLOATS, 15);
    this.tracks = new Ring(8192, MARK_FLOATS, 15);
    this.soil = SOIL[track?.def.biome ?? 'coastal'];
  }

  /** Takes in the next frame. Earlier than the last one: what lies between is undone. */
  record(time: number, cars: readonly DrawCar[], wet: number) {
    const from = this.time, elapsed = time - from;
    if (elapsed === 0) return;
    this.time = time;
    if (elapsed < 0) for (const ring of [this.puffs, this.bits, this.marks, this.tracks]) ring.forget((lastTick(time) + 1) * DT - 1e-3);
    if (!(elapsed > 0 && elapsed < GAP)) this.traces.clear();
    const moved: { id: number; trace: Trace; last: Moment; now: Moment; v: [x: number, y: number, z: number]; turn: number }[] = [];
    cars.forEach((car, i) => {
      const id = 'carId' in car ? car.carId : i;
      const now = momentOf(car), trace = this.traces.get(id);
      if (!now) { this.traces.delete(id); return; }
      if (!trace) { this.traces.set(id, { last: now, heat: [0, 0, 0, 0], dirt: [0, 0, 0, 0], marks: [], tracks: [] }); return; }
      const { last } = trace;
      trace.last = now;
      if (Math.hypot(now.x - last.x, now.z - last.z) > FASTEST * elapsed) { trace.marks = []; trace.tracks = []; return; }
      moved.push({ id, trace, last, now, v: [(now.x - last.x) / elapsed, (now.y - last.y) / elapsed, (now.z - last.z) / elapsed], turn: angleDiff(last.yaw, now.yaw) / elapsed });
    });
    // Tick by tick, so that the records stand in order of birth.
    for (let tick = lastTick(from) + 1; tick <= lastTick(time); tick++) for (const { id, trace, last, now, v, turn } of moved) {
      this.car = id;
      this.tick = tick;
      this.count = 0;
      this.step(id, trace, blend(last, now, (tick * DT - from) / elapsed), now.impact - last.impact, v, turn, wet);
    }
  }

  private random() { return hash(this.car, this.tick, this.count++); }
  private spread() { return this.random() * 2 - 1; }
  /** So many a second, as a whole number for this tick. */
  private births(rate: number) { return Math.floor(rate * DT + this.random()); }

  private step(id: number, trace: Trace, m: Moment, hit: number, [vx, vy, vz]: [number, number, number], turn: number, wet: number) {
    const { wheels, ahead, index } = wheelWork(m, id, vx, vz, turn, wet, this.axles, this.track, trace.hint);
    trace.hint = index;
    const born = this.tick * DT;
    const speed = Math.hypot(vx, vz), grade = speed > 3 ? vy / speed : m.grade;
    const at: Place = { born, id, vx, vy, vz, speed, grade, sin: Math.sin(m.yaw), cos: Math.cos(m.yaw) };
    let spray = 0;
    wheels.forEach((w, i) => {
      trace.heat[i] += (w.power * (.3 + w.gross) - trace.heat[i]) * (1 - Math.exp(-DT / .12));
      const soft = w.kind === 'grass' || w.kind === 'gravel';
      if (soft) this.dig(at, w, wet);
      else {
        this.smoke(at, w, smoothstep(14, 190, trace.heat[i]) * (1 - .85 * wet));
        if (w.kind !== 'pitlane') spray += w.spray / 4;
        this.jet(at, w, i, w.spray);
      }
      if (i < 2 && m.brake > .4 && wet < .5) this.brakeDust(at, w, m.brake * smoothstep(28, 80, speed));
      this.mark(trace, i, w, soft, trace.heat[i], speed, wet, born);
    });
    if (spray > .01) this.wake(at, m, spray);
    if (id === SAFETY_CAR) return;
    const { depth, at: skid } = strike(m, wheels.some(w => w.kind === 'kerb'));
    if (depth > 0 && ahead > 30 && wheels.every(w => w.kind !== 'grass' && w.kind !== 'gravel')) this.sparks(at, m, skid, smoothstep(0, .016, depth) * (1 - .6 * wet));
    // The impulse of a contact decays: a rise is a new one.
    if (hit > 300) this.crash(at, m, hit);
  }

  /** `up`, `out`: velocity upwards and to the left on top of `follow` times the car's. */
  private puff(at: Place, x: number, y: number, z: number, ground: number, follow: number, up: number, out: number, shape: Shape, colour: Colour, mass: number) {
    this.puffs.push([
      x, y, z, at.born + this.random() * DT,
      at.vx * follow + at.cos * out, at.vy * follow + up, at.vz * follow - at.sin * out, shape.life,
      ...colour, mass,
      shape.size, shape.growth, shape.drag, shape.rise,
      ground, at.grade, shape.left ?? 0, shape.height ?? 0,
      shape.swirl ?? 0, shape.look, at.id, this.random(),
    ]);
  }

  /** Rubber burnt off a sliding tread. It leaves the back of the contact patch and is dragged along. */
  private smoke(at: Place, w: WheelWork, amount: number) {
    for (let n = this.births(105 * amount); n > 0; n--) {
      const back = .1 + .3 * this.random();
      this.puff(at, w.x - w.dx * back + at.cos * w.half * this.spread(), w.y + .06 + .14 * this.random(), w.z - w.dz * back - at.sin * w.half * this.spread(), w.y,
        .1 + .3 * this.random(), .4 + 1.3 * this.random(), 1.1 * this.spread(),
        { life: 1.1 + 2.3 * this.random() ** 2, size: .16, growth: 1.05 + .5 * this.random(), drag: 2.6, rise: .55 + .5 * this.random(), look: LOOK.billow },
        SMOKE, .5 + .6 * amount);
    }
  }

  /** Water carried up by a tread and flung off behind it. */
  private jet(at: Place, w: WheelWork, i: number, amount: number) {
    const rear = i > 1, side = i % 2 ? -1 : 1, fast = Math.min(1, at.speed / 60);
    for (let n = this.births((rear ? 84 : 44) * amount); n > 0; n--) {
      const back = .2 + .35 * this.random(), high = this.random();
      this.puff(at, w.x - w.dx * back + at.cos * w.half * this.spread(), w.y + .05 + .3 * high, w.z - w.dz * back - at.sin * w.half * this.spread(), w.y,
        .1 + .25 * high, (1.6 + (rear ? 6.5 : 3) * high) * fast, side * (.4 + 1.7 * this.random()) + .5 * this.spread(),
        { life: .35 + .65 * this.random(), size: .13, growth: rear ? 1.25 : .9, drag: 3.6, rise: -1.2, look: LOOK.mist },
        WATER, .3 * amount);
    }
    for (let n = this.births((rear ? 90 : 46) * amount); n > 0; n--) {
      const high = this.random();
      this.bit(at, w.x - w.dx * .3 + at.cos * w.half * this.spread(), w.y + .04 + .4 * high, w.z - w.dz * .3 - at.sin * w.half * this.spread(), w.y,
        .1 + .3 * this.random(), (1 + 6 * high) * fast, side * 2.2 * this.random() + .6 * this.spread(), .25 + .45 * this.random(),
        { kind: BIT.drop, size: .004 + .005 * this.random() ** 2, drag: 2.4, bounce: .05 }, WATER);
    }
  }

  /** The mist that the air behind the car rolls up and leaves hanging. */
  private wake(at: Place, m: Moment, amount: number) {
    const tail = -1.9, x = m.x + at.sin * tail, z = m.z + at.cos * tail, ground = m.y + m.grade * tail;
    for (let n = this.births(120 * amount); n > 0; n--) {
      const left = .85 * (this.spread() + this.spread()), height = .25 + 1.1 * this.random();
      this.puff(at, x, ground, z, ground, .16 + .3 * this.random(), 0, 0,
        { life: .8 + 3.6 * this.random() ** 2.2, size: .5, growth: 1.3 + .5 * this.random(), drag: 1.15, rise: -.12, look: LOOK.mist,
          left, height, swirl: 2.6 + 1.6 * this.random() },
        WATER, 2.1 * amount);
    }
  }

  private brakeDust(at: Place, w: WheelWork, amount: number) {
    for (let n = this.births(16 * amount); n > 0; n--) {
      this.puff(at, w.x + at.cos * w.half * this.spread(), w.y + .3 + .2 * this.random(), w.z - at.sin * w.half * this.spread(), w.y,
        .35 + .2 * this.random(), .3 * this.spread(), .8 * this.spread(),
        { life: .5 + .5 * this.random(), size: .12, growth: .7, drag: 3, rise: .1, look: LOOK.billow }, CARBON, .05);
    }
  }

  /** Dust, earth, turf and stones from a tyre off the road. */
  private dig(at: Place, w: WheelWork, wet: number) {
    const gravel = w.kind === 'gravel', dry = 1 - wet;
    const push = Math.min(1, Math.hypot(w.along, w.across) / 9), amount = smoothstep(3, 32, at.speed) * (.45 + .55 * push) * +(w.power > 0 || at.speed > 3);
    const dust = gravel ? GRAVEL : this.soil;
    const side = () => at.cos * w.half * this.spread();
    for (let n = this.births((gravel ? 95 : 52) * amount * dry); n > 0; n--) {
      const shade = .85 + .3 * this.random();
      this.puff(at, w.x - w.dx * .3 + side(), w.y + .1, w.z - w.dz * .3, w.y, .12 + .35 * this.random(), .8 + 2.6 * this.random(), 1.5 * this.spread(),
        { life: 1.3 + 3 * this.random() ** 2, size: .28, growth: 1.35 + .7 * this.random(), drag: 2.1, rise: -.1, look: LOOK.billow },
        [dust[0] * shade, dust[1] * shade, dust[2] * shade], (gravel ? 1.15 : .6) * amount);
    }
    for (let n = this.births((gravel ? 230 : 95) * amount * (.35 + .65 * push)); n > 0; n--) {
      const turf = !gravel && this.random() < .55, base = turf ? TURF : dust, shade = (.6 + .7 * this.random()) * (gravel ? 1 : .8) * (1 - .4 * wet);
      const lift = this.random();
      this.bit(at, w.x - w.dx * .2 + side(), w.y + .05, w.z - w.dz * .2, w.y, .08 + .5 * this.random(), 1.2 + 5.5 * lift * lift, 2.4 * this.spread(), .9 + 1.1 * this.random(),
        { kind: gravel ? BIT.stone : BIT.clod, size: gravel ? .01 + .028 * this.random() ** 2 : .016 + .045 * this.random() ** 2, drag: gravel ? .25 : .8, bounce: gravel ? .3 : .08 },
        [base[0] * shade, base[1] * shade, base[2] * shade]);
    }
  }

  private bit(at: Place, x: number, y: number, z: number, ground: number, follow: number, up: number, out: number, life: number,
    { kind, size, drag, bounce }: { kind: number; size: number; drag: number; bounce: number }, colour: Colour) {
    this.bits.push([
      x, y, z, at.born + this.random() * DT,
      at.vx * follow + at.cos * out, at.vy * follow + up, at.vz * follow - at.sin * out, life,
      ...colour, size,
      ground, at.grade, drag, bounce,
      kind, this.random(), 0, 0,
    ]);
  }

  /** Titanium skids on the road: a shower that streams back under the car, low and white-hot. */
  private sparks(at: Place, m: Moment, skid: number, strength: number) {
    const x = m.x + at.sin * skid, z = m.z + at.cos * skid, ground = m.y + m.grade * skid;
    for (let n = this.births(1500 * strength); n > 0; n--) {
      const left = .16 * this.spread(), lift = this.random();
      this.bit(at, x + at.cos * left, ground + .02, z - at.sin * left, ground, .25 + .6 * this.random(), .4 + 4.4 * lift * lift * lift, 4.6 * this.spread() * this.random(),
        .16 + .75 * this.random() ** 2, { kind: BIT.spark, size: .006 + .006 * this.random(), drag: 1.5, bounce: .42 }, [1, .62 + .2 * this.random(), .3]);
    }
    if (this.random() < strength) this.bit(at, x, ground + .02, z, ground, .8, 0, 0, .07, { kind: BIT.flash, size: 1.5, drag: 0, bounce: 0 }, [1, .6, .25]);
  }
  private crash(at: Place, m: Moment, impulse: number) {
    const x = m.x + at.sin * 1.4, z = m.z + at.cos * 1.4;
    for (let n = Math.min(90, Math.round(impulse / 60)); n > 0; n--) {
      this.bit(at, x + .8 * this.spread(), m.y + .15 + .4 * this.random(), z + .8 * this.spread(), m.y, .15 + .5 * this.random(), 1 + 4 * this.random(), 3.5 * this.spread(),
        .25 + .8 * this.random() ** 2, { kind: BIT.spark, size: .006 + .006 * this.random(), drag: 1.2, bounce: .4 }, [1, .55 + .2 * this.random(), .25]);
    }
  }

  /** Continues, starts or ends what a wheel writes on the ground. */
  private mark(trace: Trace, i: number, w: WheelWork, soft: boolean, heat: number, speed: number, wet: number, born: number) {
    if (soft) trace.dirt[i] = Math.min(1, trace.dirt[i] + speed * DT / 4);
    else trace.dirt[i] *= Math.exp(-speed * DT / 16);
    const grounded = w.power > 0 || speed > .5;
    // Any tyre at its limit leaves a little: that is how a braking zone turns black.
    const rubber = clamp01((heat - 5) / 75) * (1 - .75 * wet);
    let kind: number = MARK.rubber, strength = rubber;
    if (w.kind === 'grass') { kind = MARK.soil; strength = .5 + .5 * w.gross; }
    else if (w.kind === 'gravel') { kind = MARK.gravel; strength = .7 + .3 * w.gross; }
    else if (trace.dirt[i] * .8 > rubber) { kind = MARK.dirt; strength = trace.dirt[i] * .8; }
    trace.marks[i] = this.draw(this.marks, trace.marks[i], w, kind, grounded ? strength : 0, 4, born);
    trace.tracks[i] = this.draw(this.tracks, trace.tracks[i], w, MARK.wet, soft || !grounded ? 0 : Math.min(1, wet * 1.6) * smoothstep(2, 9, speed), 5, born);
  }
  private draw(ring: Ring, last: Point | undefined, w: WheelWork, kind: number, strength: number, step: number, born: number): Point | undefined {
    const ends = strength < .04;
    if (ends && !last) return;
    if (last && last.kind !== kind) last = undefined;
    const dx = last ? w.x - last.x : w.dx, dz = last ? w.z - last.z : w.dz, length = Math.hypot(dx, dz);
    if (last && length < .05) return last;
    // Across the way it moved, as wide as the patch is seen from there: a tyre that slides sideways draws its length.
    const nx = dz / length, nz = -dx / length;
    const turned = Math.abs(nx * w.dx + nz * w.dz), half = w.half * Math.sqrt(1 - turned * turned) + .11 * turned;
    const point: Point = { x: w.x, y: w.y, z: w.z, sx: nx * half, sz: nz * half, strength: ends ? 0 : strength, kind, along: (last?.along ?? 0) + (last ? length : 0) };
    if (last) {
      // The first stretch takes its width from where it goes.
      if (last.along === 0) { last.sx = point.sx; last.sz = point.sz; }
      last.born ??= born;
      const record = [last.x, last.y, last.z, last.strength, point.x, point.y, point.z, point.strength, last.sx, last.sz, point.sx, point.sz,
        last.along % 512, length, kind, last.born];
      // It grows with the wheel as long as that goes straight on and presses as hard.
      if (last.record === undefined) last.record = ring.push(record); else ring.replace(last.record, record);
      if (length >= .3) last.way ??= [dx / length, dz / length];
      const { way } = last;
      if (!ends && length < step && Math.abs(strength - last.strength) < .15 && (!way || Math.abs(dx * way[1] - dz * way[0]) < .04)) return last;
    }
    return ends ? undefined : point;
  }
}

/** The car at one tick: how it moves over the ground, and the way it points. */
interface Place { born: number; id: number; vx: number; vy: number; vz: number; speed: number; grade: number; sin: number; cos: number }
interface Shape {
  /** seconds, metres, metres after a second, 1/s, m/s */
  life: number; size: number; growth: number; drag: number; rise: number;
  look: number;
  /** place in the wake: metres left of its middle and above the road, and how fast the vortices turn it (rad/s) */
  left?: number; height?: number; swirl?: number;
}
