/**
 * What the cars throw into the air and leave on the ground, written down as it happens: the birth of every puff, spark and
 * stone, and every stretch of tyre mark. Where a particle is later follows from its birth and the race time alone
 * (render/wgsl/puffs.wgsl, bits.wgsl), so a pause, slow motion, a replay and every view of a split screen show the same.
 *
 * Births fall on a fixed grid of race time, whatever the frame rate, and every random number comes from car, tick and count.
 */
import type { Biome, BuiltTrack, RenderFrame, Rub, TrackProjection } from '../../core/types';
import { angleDiff, clamp01, smoothstep } from '../../core/math';
import { PLANK_FRICTION } from '../../physics/suspension';
import { barrierLimits, projectToTrack } from '../../track/project';
import { isWheel, PIECE, PIECES, PUNCTURE } from '../car/pieces';
import { SAFETY_CAR, type DrawCar } from '../pose';
import { Ring } from './ring';
import type { Vec3 } from './tumble';
import { blend, hash, momentOf, skidWork, wheelWork, type Axles, type Moment, type WheelWork } from './work';
import type { Fallout, Wreckage } from './wreckage';

/** Ticks per second of race time. */
export const TICKS = 60;
const DT = 1 / TICKS;
/** A gap longer than this is a jump, not a motion (s); a car that moves faster than this was put somewhere else (m/s). */
const GAP = .5, FASTEST = 140;
/** A contact harder than this throws something up (N s). */
const CONTACT = 300;
/** Rubber smokes where its surface is this hot (degrees C): that of the tread, and so much more for each kW of sliding. Estimates. A tread not known is so warm. */
const SMOKES = [115, 465] as const, FLASH = 2, WARM = 85;
/**
 * Square metres of shade that a car at FULL (m/s) throws up over each metre of road in the heaviest rain. Behind four full wets at 300 km/h 2 % of the
 * water that they move makes 2.5, 10 % makes 12. Half of it falls within half a second. The spray of a wheel is
 * water / (water + 1 mm), which is HEAVY there: in light rain it is two thirds of that, for two fifths of the water.
 */
const LOFT = 8, FULL = 75, HEAVY = .59;
const lofted = (speed: number, amount: number) => LOFT * (.2 + .8 * Math.min(1, speed / FULL)) * amount ** 2 / HEAVY;
/** The shares of it that the rear and the front tyres throw as sheets, low and gone at once. The rest is the rooster tail. */
const SHEETS = .42, THREADS = .1;
/** The air tears what a car throws up into tongues, three to twenty metres of road long: how hard it pulls at one moment, about -1..1. */
const gust = (t: number, id: number, k: number) => .45 * Math.sin(23 * t + 1.7 * id + 2.1 * k) + .35 * Math.sin(53 * t + 2.9 * id + 4.3 * k) + .3 * Math.sin(97 * t + 4.1 * id + 1.3 * k);
/** Metres into the lap and to the right of its middle, and the way the road goes there. Where there is no road: north and west of the origin. */
function alongRoad({ road }: Place, x: number, z: number): Colour {
  if (!road) return [z, -x, 0];
  const dx = x - road.x, dz = z - road.z, sin = Math.sin(road.heading), cos = Math.cos(road.heading);
  return [road.s + dx * sin + dz * cos, road.lateral - dx * cos + dz * sin, road.heading];
}
const lastTick = (time: number) => Math.floor(time * TICKS + 1e-6);
/** No puff and no bit lives longer (s). */
export const PUFF_LIFE = 4.5, BIT_LIFE = 2.5, WET_LIFE = 7;
/** Splinters stay on the road for so long (s). */
export const LITTER_LIFE = 70;

/**
 * Metal rubbed off on the road, by photographs of real cars from behind and in the sun (1/320 to 1/6400 s). Drops for each joule: some
 * 800 hang behind a car that strikes hard, for a tenth of a second. Two such strikes a lap wear the skids by the millimetre that the
 * rules allow in a race. Diameters (mm): one that outshines the asphalt in the sun gives 10 candela, 1.5 mm of burning titanium. They
 * rise by 10 m/s, one in ten by 19, at some 60 m/s, all of it the air behind the diffuser, which ends so far behind the car's middle (m).
 */
const DROPS = .15, DIAMETER = [.15, 1.35] as const, DIFFUSER = 2.1;
/** The most drops of one place in a tick. */
const CROWD = 120;
/** Titanium burns at 2670 K (particles of .26 mm, Molodetsky et al. 1998). Other metal is only as hot as it was rubbed, or burns too. */
const BURNS = 2670, RUBBED = 2000;
/** How long a drop burns (s), by its diameter (mm): ln t = 1.59 ln d - 2.56 (Gordon; ms, micrometres). Large ones burst before. */
const burning = (diameter: number) => .001 * Math.exp(1.59 * Math.log(1000 * diameter) - 2.56);
/** Then a drop of 1 mm cools by radiation, T^-3 growing so fast (1/s): 18 e s T^3 / (c rho d) with e = .4, a smaller one the more. */
const COOLS = 2.7;
/** Air slows a drop of 1 mm so fast (1/s) that moves through it at 40 m/s, a smaller one the more. */
const SLOWED = 4.8;
/** Light of a shower on the road: kilocandela for each watt. */
const LIGHTS = 4e-6;
/** Metres each side of the middle where the titanium stands in the plank, and how the car's lean shares the force between them (N/rad). */
const PLATES = .12, LEANS = 1.4e5;
/** A body that turns so much into heat (W) digs as deep as a wheel does. */
const DIGS = 30_000;

/** Floats per record. The WGSL structs Puff, Bit and Mark read the same order. */
export const PUFF_FLOATS = 24, BIT_FLOATS = 24, MARK_FLOATS = 16;
/** Looks of a puff: rows of the sprites that wgsl/billow.wgsl makes. */
export const LOOK = { billow: 0, mist: 1 } as const;
export const BIT = { spark: 0, stone: 1, clod: 2, flash: 3, drop: 4, shard: 5, metal: 6, glow: 7 } as const;
export const MARK = { rubber: 0, soil: 1, gravel: 2, dirt: 3, wet: 4, scar: 5 } as const;

type Colour = readonly [number, number, number];
const SMOKE: Colour = [.76, .8, .86], WATER: Colour = [.95, .97, 1], CARBON: Colour = [.035, .033, .032], CONCRETE: Colour = [.42, .4, .38], FOAM: Colour = [.86, .87, .85], RUBBER: Colour = [.022, .021, .021];
const GRAVEL: Colour = [.52, .41, .28];
/** Bare ground under the grass. */
export const SOIL: Record<Biome, Colour> = {
  temperate: [.2, .14, .085], autumn: [.21, .135, .075], tropical: [.25, .115, .06], coastal: [.38, .31, .21], desert: [.56, .42, .27], city: [.23, .18, .13],
};
const TURF: Colour = [.075, .12, .025];

/** What of a car lives on from tick to tick. */
interface Trace {
  last: Moment;
  /** the way it moved before this frame (m/s) */
  v?: Vec3;
  /** the scar it is scratching into a barrier */
  scar?: { at: Vec3; along: number };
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
  /** splinters of carbon and foam that stay where they fall */
  readonly litter: Ring;
  marks: Ring;
  /** tyre tracks in standing water: they close again */
  readonly tracks: Ring;
  private readonly traces = new Map<number, Trace>();
  private readonly soil: Colour;
  private time = NaN;
  // the random numbers of one car in one tick
  private car = 0;
  private tick = 0;
  private count = 0;

  /** `paint`: the colour of a car's bodywork. */
  constructor(private readonly track?: BuiltTrack, private readonly axles?: Axles, marks = 16384, readonly wreck?: Wreckage, private readonly paint: (id: number) => Colour | undefined = () => undefined) {
    this.puffs = new Ring(32768, PUFF_FLOATS, 3);
    this.bits = new Ring(32768, BIT_FLOATS, 3);
    this.litter = new Ring(6144, BIT_FLOATS, 3);
    this.marks = new Ring(marks, MARK_FLOATS, 15);
    this.tracks = new Ring(8192, MARK_FLOATS, 15);
    this.soil = SOIL[track?.def.biome ?? 'coastal'];
  }

  /** Takes in the next frame. Earlier than the last one: what lies between is undone. `coarse`: only what lies about for long, for a look far back. */
  record(time: number, cars: readonly DrawCar[], wet: number, control?: RenderFrame['raceControl'], coarse = false) {
    const from = this.time, elapsed = time - from;
    if (elapsed === 0) return;
    this.time = time;
    if (elapsed < 0) this.forget((lastTick(time) + 1) * DT - 1e-3);
    if (!(elapsed > 0 && elapsed < GAP)) this.traces.clear();
    const moved: { id: number; trace: Trace; last: Moment; now: Moment; v: Vec3; turn: number; hit: number; lost: number }[] = [];
    cars.forEach((car, i) => {
      const id = 'carId' in car ? car.carId : i;
      const now = momentOf(car, coarse), trace = this.traces.get(id);
      if (!now) { this.traces.delete(id); return; }
      if (!trace) { this.traces.set(id, { last: now, heat: [0, 0, 0, 0], dirt: [0, 0, 0, 0], marks: [], tracks: [] }); return; }
      const { last } = trace;
      trace.last = now;
      if (Math.hypot(now.x - last.x, now.z - last.z) > FASTEST * elapsed) { trace.marks = []; trace.tracks = []; trace.v = trace.scar = undefined; return; }
      const hit = now.impact - last.impact, lost = now.gone & ~last.gone;
      // From far back nothing counts but what broke and what was run into.
      const v: Vec3 = [(now.x - last.x) / elapsed, (now.y - last.y) / elapsed, (now.z - last.z) / elapsed];
      if (coarse && hit <= CONTACT && !lost && !this.wreck?.near(last, now, from)) { trace.v = v; return; }
      moved.push({ id, trace, last, now, hit, lost, v, turn: angleDiff(last.yaw, now.yaw) / elapsed });
    });
    // Tick by tick, so that the records stand in order of birth.
    for (let tick = lastTick(from) + 1; tick <= lastTick(time); tick++) {
      this.wreck?.begin(tick * DT, control);
      for (const car of moved) {
        const { id, trace, last, now, v, turn } = car, m = blend(last, now, (tick * DT - from) / elapsed);
        this.car = id;
        this.tick = tick;
        this.count = 0;
        this.step(id, trace, m, car.hit, car.lost, v, turn, wet, coarse);
        // A hit and what it costs count once, however many ticks a frame has.
        car.hit = car.lost = 0;
      }
    }
    for (const { trace, v } of moved) trace.v = v;
  }

  /** What came at `time` or later has not happened. */
  forget(time: number) {
    for (const ring of [this.puffs, this.bits, this.litter, this.marks, this.tracks]) ring.forget(time);
    this.wreck?.forget(time);
  }

  /** Room for so many marks from now on. */
  keep(marks: number) { if (marks !== this.marks.capacity) this.marks = this.marks.resized(marks); }

  private random() { return hash(this.car, this.tick, this.count++); }
  private spread() { return this.random() * 2 - 1; }
  /** So many a second, as a whole number for this tick. */
  private births(rate: number) { return Math.floor(rate * DT + this.random()); }

  private step(id: number, trace: Trace, m: Moment, hit: number, lost: number, v: Vec3, turn: number, wet: number, coarse: boolean) {
    const [vx, vy, vz] = v, speed = Math.hypot(vx, vz), born = this.tick * DT;
    const at: Place = { born, id, ground: m.ground, vx, vy, vz, speed, grade: speed > 3 && !m.off ? vy / speed : m.grade, sin: Math.sin(m.yaw), cos: Math.cos(m.yaw) };
    if (!coarse) this.drive(at, trace, m, turn, wet);
    if (id === SAFETY_CAR) return;
    // The impulse of a contact decays: a rise is a new one.
    if (hit > CONTACT) this.crash(at, m, hit, v, trace.v ?? v);
    if (lost) for (const piece of PIECES) if (lost >> piece & 1) {
      const from = this.wreck?.shed(id, piece, born, m, v, trace.v ?? v, trace.hint);
      if (from && !isWheel(piece)) this.splinters(at, from, 8 + 10 * this.random(), .5);
    }
    this.wreck?.meet(id, born, m, v, this.fallout(at), trace.hint);
  }

  /** What tyres, floor and broken parts do to the road and the air. */
  private drive(at: Place, trace: Trace, m: Moment, turn: number, wet: number) {
    const { born, id, vx, vz, speed } = at;
    const { wheels, hit } = wheelWork(m, id, vx, vz, turn, wet, this.axles, this.track, trace.hint);
    trace.hint = hit?.index;
    if (hit) at.road = { s: hit.s, lateral: hit.lateral, heading: hit.heading, x: m.x, z: m.z };
    let spray = 0;
    const flat = m.harm && m.harm.suspension >= PUNCTURE ? m.harm.corner : -1;
    wheels.forEach((w, i) => {
      if (!w.down || m.gone >> (PIECE.wheel + i) & 1) { trace.marks[i] = trace.tracks[i] = undefined; return; }
      if (i === flat) this.shred(at, w);
      trace.heat[i] += (w.power * (.3 + w.gross) - trace.heat[i]) * (1 - Math.exp(-DT / .12));
      const soft = w.kind === 'grass' || w.kind === 'gravel';
      if (soft) this.dig(at, w, wet);
      else {
        this.smoke(at, w, smoothstep(...SMOKES, (m.tread?.[i] ?? WARM) + FLASH * trace.heat[i]) * (1 - .85 * w.wet));
        if (w.kind !== 'pitlane') spray += w.spray / 4;
        this.jet(at, w, i, w.spray);
      }
      if (i < 2 && m.brake > .4 && w.wet < .5) this.brakeDust(at, w, m.brake * smoothstep(28, 80, speed) * smoothstep(350, 650, m.discs?.[i] ?? 650));
      this.mark(trace, i, w, soft, trace.heat[i], speed, born);
    });
    if (spray > .01) this.wake(at, m, spray);
    if (id === SAFETY_CAR) return;
    if (m.skid) for (const { ahead, power } of skidWork(m, speed)) if (power > 0) {
      const lean = Math.max(-1, Math.min(1, m.roll * LEANS * PLANK_FRICTION * speed / power));
      for (const side of [-1, 1]) this.scour(at, m, { x: at.sin * ahead + side * PLATES * at.cos, z: at.cos * ahead - side * PLATES * at.sin, power: power * (1 - side * lean) / 2, metal: 1 }, wet, trace.hint, ahead + DIFFUSER);
    }
    for (const rub of m.rubs ?? []) this.scour(at, m, rub, wet, trace.hint);
    // In the air it touches neither the road nor a barrier.
    if (m.y - m.ground < .15) this.drag(at, m, 1 - .6 * wet);
    this.scrape(at, trace, m, turn, m.y - m.ground < 1 ? hit : undefined);
  }

  /** Splinters and dust of what the car ran into. */
  private fallout(at: Place): Fallout {
    return (kind, [x, y, z], _, amount) => {
      if (kind === 'carbon') { this.splinters(at, [x, y + .1, z], 12 * amount, .4); return; }
      for (let n = Math.round(70 * amount); n > 0; n--) {
        const shade = .75 + .25 * this.random();
        this.fragment(at, x + .6 * this.spread(), y + .45 * this.spread(), z + .6 * this.spread(), .25 + .6 * this.random(), 1 + 5 * this.random(), 5 * this.spread(),
          { kind: BIT.shard, size: .014 + .05 * this.random() ** 2, drag: 1.6 + 2 * this.random(), bounce: .25 }, [FOAM[0] * shade, FOAM[1] * shade, FOAM[2] * shade]);
      }
    };
  }

  /** Flakes of carbon and paint that stay on the road. */
  private splinters(at: Place, [x, y, z]: Vec3, count: number, wide: number, aside = (speed: number) => speed * this.spread()) {
    const paint = this.paint(at.id);
    for (let n = Math.round(count); n > 0; n--) {
      const bare = !paint || this.random() < .6, shade = .6 + .6 * this.random(), [r, g, b] = bare ? CARBON : paint;
      this.fragment(at, x + wide * this.spread(), y + .2 * this.random(), z + wide * this.spread(), .15 + .65 * this.random(), .8 + 4.6 * this.random() ** 2, aside(5),
        { kind: BIT.shard, size: .014 + .06 * this.random() ** 3, drag: .5 + .8 * this.random(), bounce: .3 }, [r * shade, g * shade, b * shade]);
    }
  }

  /** A flat tyre comes apart: chunks and strips of rubber, and black dust. */
  private shred(at: Place, w: WheelWork) {
    const amount = smoothstep(4, 40, at.speed);
    for (let n = this.births(34 * amount); n > 0; n--) this.fragment(at, w.x, w.y + .1 + .4 * this.random(), w.z, .2 + .5 * this.random(), 1 + 4 * this.random(), 2.5 * this.spread(),
      { kind: BIT.shard, size: .02 + .075 * this.random() ** 2, drag: .6, bounce: .4 }, RUBBER);
    for (let n = this.births(30 * amount); n > 0; n--) this.puff(at, w.x, w.y + .1, w.z, w.y, .2 + .3 * this.random(), .3 + this.random(), this.spread(),
      { life: .7 + this.random(), size: .16, growth: .9, drag: 2.6, rise: .2, look: LOOK.billow }, [.13, .13, .135], .35 * amount);
  }

  /** What hangs down or has lost its wheel scrapes over the road. */
  private drag(at: Place, m: Moment, dry: number) {
    const { harm } = m, amount = smoothstep(5, 30, at.speed) * dry;
    if (!harm || !amount) return;
    const side = harm.corner % 2 ? -1 : 1, ends: [left: number, ahead: number, share: number][] = [];
    if (harm.frontWing > .42 && !(m.gone >> (PIECE.wing + harm.corner % 2) & 1)) ends.push([side * (.35 + .2 * this.random()), 2.55, .45]);
    if (m.gone >> (PIECE.wheel + harm.corner) & 1) ends.push([side * .72, harm.corner < 2 ? 1.05 : -1.5, 1]);
    else if (harm.suspension >= PUNCTURE) ends.push([side * .7, harm.corner < 2 ? .9 : -1.4, .16]);
    for (const [left, ahead, share] of ends) {
      const x = m.x + at.cos * left + at.sin * ahead, z = m.z + at.cos * ahead - at.sin * left, ground = m.ground + m.grade * ahead;
      for (let n = this.births(520 * share * amount); n > 0; n--) this.spark(at, x, ground + .02, z, ground, .3 + .55 * this.random(), .4 + 2.8 * this.random() ** 3, 2.6 * this.spread() * this.random());
      if (this.random() < .7 * share * amount) this.bit(at, x, ground + .02, z, ground, .8, 0, 0, .07, { kind: BIT.flash, size: 1.1, drag: 0, bounce: 0 }, [.8, .48, .2]);
    }
  }
  /** What stands or lies on the ground with a part of its body: sparks, and the dust of carbon, on the road; earth and stones beside it.
   * `under`: so far (m) the sparks fly below the car before the air behind it lifts them; absent: nothing does. */
  private scour(at: Place, m: Moment, { x: east, z: south, power, metal }: Rub, wet: number, hint?: number, under?: number) {
    const { speed } = at, x = m.x + east, z = m.z + south, hit = this.track && projectToTrack(this.track, x, z, hint, m.ground);
    const kind = hit?.surface ?? m.surface ?? 'asphalt', ground = hit?.height ?? m.ground;
    if (kind === 'grass' || kind === 'gravel') {
      this.dig(at, { x, y: ground, z, dx: at.vx / speed, dz: at.vz / speed, half: under ? PLATES : .3, kind, along: speed, across: 0, power }, wet, Math.min(2, power / DIGS));
      return;
    }
    // Water cools what rubs, and carries a part of the force. An estimate.
    const shine = power * metal * (1 - .7 * wet), air = under ? .25 : .1, close = Math.max(0, (under ?? 0) / (.7 * speed));
    for (let n = Math.min(CROWD, this.births(DROPS * shine)); n > 0; n--) {
      const size = DIAMETER[0] + DIAMETER[1] * this.random() ** 2.5, burns = Math.min(burning(size), .1 + .6 * this.random() ** 2), cools = COOLS / size, side = .04 * this.spread(), hard = .5 + .5 * Math.min(1, power / 6e4);
      const up = under ? speed * (.05 + .5 * this.random() ** 1.3) : 0, drift = speed * air * (1 + this.random());
      this.throw(this.bits, at, x + at.cos * side, ground + .01, z - at.sin * side, ground, .35 + .6 * this.random(), (.3 + 2.6 * this.random() ** 2) * hard, 3 * this.spread() * hard,
        burns + Math.min(8 / cools, .8), { kind: BIT.metal, size: size / 2000, drag: SLOWED / size, bounce: .4 }, [under ? BURNS : RUBBED + (BURNS - RUBBED) * this.random(), burns, cools],
        [at.sin * drift + at.cos * .3 * up * this.spread(), up, at.cos * drift - at.sin * .3 * up * this.spread(), close]);
    }
    if (shine > 0) this.throw(this.bits, at, x, ground, z, ground, .6, 0, 0, 4 * DT, { kind: BIT.glow, size: 1.6, drag: 0, bounce: 0 }, [LIGHTS * shine, 0, 0], [at.sin, 0, at.cos, 0]);
    const dust = Math.min(1.5, power * (1 - metal) / DIGS) * (1 - wet);
    for (let n = this.births(46 * dust); n > 0; n--) this.puff(at, x + .2 * this.spread(), ground + .05, z + .2 * this.spread(), ground, .1 + .3 * this.random(), .3 + this.random(), this.spread(),
      { life: .7 + 1.3 * this.random(), size: .16, growth: 1, drag: 2.6, rise: .15, look: LOOK.billow }, CARBON.map(v => 4 * v) as unknown as Colour, .5);
    if (this.random() < 9 * dust * DT) this.splinters(at, [x, ground, z], 2, .2);
  }
  private spark(at: Place, x: number, y: number, z: number, ground: number, follow: number, up: number, out: number) {
    this.bit(at, x, y, z, ground, follow, up, out, .16 + .75 * this.random() ** 2, { kind: BIT.spark, size: .005 + .006 * this.random(), drag: 1.5, bounce: .42 }, [1, .6 + .2 * this.random(), .28]);
  }

  /** Along a barrier: sparks, dust and a scar on it, as long as the car touches it. */
  private scrape(at: Place, trace: Trace, m: Moment, turn: number, spot?: TrackProjection) {
    const { track } = this, hit = at.speed > 3 ? spot : undefined;
    const outside = hit && hit.lateral >= 0 ? 1 : -1, limits = hit && barrierLimits(track!, hit.s, hit.lateral);
    const wall = limits ? outside > 0 ? limits.max : -limits.min : Infinity;
    const rel = hit ? angleDiff(hit.heading, m.yaw) : 0, across = Math.abs(Math.sin(rel)) * 2.75 + Math.abs(Math.cos(rel));
    if (!hit || wall - Math.abs(hit.lateral) - across > .14 || Math.abs(turn) > 3) { trace.scar = undefined; return; }
    // The corner of the car nearest to the barrier: ahead of the middle when it points at it.
    const right: Vec3 = [-Math.cos(hit.heading), 0, Math.sin(hit.heading)], way: Vec3 = [Math.sin(hit.heading), 0, Math.cos(hit.heading)];
    const towards = -Math.sin(rel) * outside, along = Math.abs(towards) < .03 ? this.spread() * 1.6 : Math.sign(towards) * 2.6 * Math.cos(rel);
    // The pit wall is a beam about its line.
    const face = Math.abs(wall - Math.abs(track!.pit.wallOffset)) < .01 && outside === track!.pit.side ? .24 : .015;
    const reach = outside * (wall - face), x = m.x + right[0] * (reach - hit.lateral) + way[0] * along, z = m.z + right[2] * (reach - hit.lateral) + way[2] * along;
    const strength = smoothstep(3, 25, at.speed), y = hit.height + .3 + .2 * this.random();
    // Off the barrier, seen from the car: positive is to its left.
    const off = -outside * (right[0] * at.cos - right[2] * at.sin);
    for (let n = this.births(420 * strength); n > 0; n--) this.spark(at, x, y + .25 * this.spread(), z, hit.height, .35 + .55 * this.random(), .2 + 3 * this.random() ** 2, off * (.4 + 3 * this.random()));
    for (let n = this.births(46 * strength); n > 0; n--) this.puff(at, x, y, z, hit.height, .25 + .3 * this.random(), .3 + this.random(), off * (.3 + this.random()),
      { life: .8 + 1.4 * this.random(), size: .2, growth: 1.1, drag: 2.4, rise: .1, look: LOOK.billow }, CONCRETE, .4 * strength);
    const { scar } = trace, here: Vec3 = [x, hit.height + .42 + .1 * Math.sin(m.x + m.z), z];
    if (Math.abs(towards) >= .03 || !scar) trace.scar = { at: here, along: scar?.along ?? 0 };
    if (!scar) return;
    // Where the whole side rubs, the contact jumps up and down the car: the scar goes on from its last end.
    const run = (here[0] - scar.at[0]) * way[0] + (here[2] - scar.at[2]) * way[2];
    if (Math.abs(run) < .3) { trace.scar = scar; return; }
    const long = Math.min(6, Math.abs(run)), high = .26;
    this.marks.push([...scar.at, strength, ...here, strength, -right[0] * outside * high, -right[2] * outside * high, -right[0] * outside * high, -right[2] * outside * high, scar.along % 512, long, MARK.scar, at.born]);
    trace.scar = { at: here, along: scar.along + long };
  }

  /** `up`, `out`: velocity upwards and to the left on top of `follow` times the car's. Without a `colour` it is spray, which has none and keeps its place on the road there. */
  private puff(at: Place, x: number, y: number, z: number, ground: number, follow: number, up: number, out: number, shape: Shape, colour: Colour | undefined, mass: number) {
    // The car drives on within the tick, and its puffs are born along that way: no gaps between the ticks.
    const late = shape.late ?? this.random() * DT, px = x + at.vx * late, pz = z + at.vz * late;
    this.puffs.push([
      px, y + at.vy * late, pz, at.born + late,
      at.vx * follow + at.cos * out, at.vy * follow + up, at.vz * follow - at.sin * out, shape.life,
      ...colour ?? alongRoad(at, px, pz), mass,
      shape.size, shape.growth, shape.drag, shape.rise,
      ground + at.vy * late, at.grade, shape.stretch ?? 1, follow,
      0, shape.look, at.id, this.random(),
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

  /** Water carried up by a tread: a sheet of fine drops that leaves it backwards and upwards, and lumps that the wind breaks up at once. */
  private jet(at: Place, w: WheelWork, i: number, amount: number) {
    const rear = i > 1, side = i % 2 ? -1 : 1, { speed } = at, share = rear ? SHEETS / 2 : THREADS / 2;
    const rate = (rear ? 55 + .7 * speed : .6 * speed) * Math.min(1, 1.5 * amount), mass = share * lofted(speed, amount) * speed / Math.max(1, rate);
    for (let n = this.births(rate); n > 0; n--) {
      const back = .15 + .3 * this.random(), high = this.random(), late = this.random() * DT, pull = 1 + .5 * gust(at.born + late, at.id, i);
      // The front ones trail along the car up to the height of the helmet. The rear ones are thrown up between the wheels and the wing, and low ones far out to the side.
      this.puff(at, w.x - w.dx * back + at.cos * w.half * this.spread(), w.y + .05 + .25 * high, w.z - w.dz * back - at.sin * w.half * this.spread(), w.y,
        rear ? .5 - .2 * high : .5 + .3 * high, speed * (.015 + (rear ? .16 * high : .1 * high * high) * pull), side * (rear ? .11 * speed * (1 - .8 * high) * this.random() ** 1.5 : .8 + 1.4 * this.random()) + (rear ? 1.2 : .5) * this.spread(),
        { life: rear ? .25 + .75 * this.random() : .25 + .4 * this.random(), size: .1 + .05 * this.random(), growth: rear ? .6 : 1.1, drag: 3, rise: -.8, look: LOOK.mist, stretch: 4.5, late },
        undefined, mass);
    }
    const near = smoothstep(70, 15, speed);
    for (let n = this.births((rear ? 90 : 46) * amount); n > 0; n--) {
      const high = this.random();
      this.bit(at, w.x - w.dx * .3 + at.cos * w.half * this.spread(), w.y + .04 + .4 * high, w.z - w.dz * .3 - at.sin * w.half * this.spread(), w.y,
        .1 + .3 * this.random(), (1 + 6 * high) * Math.min(1, speed / 60), side * 2.2 * this.random() + .6 * this.spread(), .08 + .06 * this.random() + near * .4 * this.random(),
        { kind: BIT.drop, size: .002 + .003 * this.random() ** 2, drag: 2.4, bounce: .05 }, WATER);
    }
  }

  /** The rooster tail: what the air behind the diffuser and under the wing lifts, carries along for a while and leaves hanging. */
  private wake(at: Place, m: Moment, amount: number) {
    const { speed } = at, rate = (1.2 + .015 * speed) * speed * Math.min(1, 1.5 * amount), mass = (1 - SHEETS - THREADS) * lofted(speed, amount) * speed / Math.max(1, rate);
    for (let n = this.births(rate); n > 0; n--) {
      const tail = -1.9 - .5 * this.random(), high = this.random(), left = (this.random() < .5 ? -1 : 1) * (.72 - .3 * high) + .35 * this.spread(), old = this.random(), late = this.random() * DT;
      // What leaves together climbs together: the top is an edge of tongues, twenty degrees steep. The higher drops fall back from the car the faster, so the tongues lean.
      const t = at.born + late, pull = gust(t, at.id, 7), ground = m.y + m.grade * tail;
      this.puff(at, m.x + at.sin * tail + at.cos * left, ground + .12 + .6 * high * this.random(), m.z + at.cos * tail - at.sin * left, ground,
        .55 - .28 * high + .1 * this.random(), speed * (.02 + (.2 + .1 * pull) * high), left * (.6 + 2.6 * high) + 1.3 * gust(t, at.id, 3) + .6 * this.spread(),
        { life: 1.1 + 3.4 * old ** 1.7, size: .2 + .1 * this.random(), growth: 1.05 + .5 * this.random(), drag: 2.4 + .8 * this.random(), rise: -.12 - .25 * this.random(),
          look: LOOK.mist, stretch: 3.2, late },
        undefined, mass * (1 + .5 * pull) * (.6 + .8 * old));
    }
  }

  private brakeDust(at: Place, w: WheelWork, amount: number) {
    for (let n = this.births(16 * amount); n > 0; n--) {
      this.puff(at, w.x + at.cos * w.half * this.spread(), w.y + .3 + .2 * this.random(), w.z - at.sin * w.half * this.spread(), w.y,
        .35 + .2 * this.random(), .3 * this.spread(), .8 * this.spread(),
        { life: .5 + .5 * this.random(), size: .12, growth: .7, drag: 3, rise: .1, look: LOOK.billow }, CARBON, .05);
    }
  }

  /** Dust, earth, turf and stones from a tyre off the road, or `share` times as much from something else. */
  private dig(at: Place, w: Pick<WheelWork, 'x' | 'y' | 'z' | 'dx' | 'dz' | 'half' | 'kind' | 'along' | 'across' | 'power'>, wet: number, share = 1) {
    const gravel = w.kind === 'gravel', dry = 1 - wet;
    const push = Math.min(1, Math.hypot(w.along, w.across) / 9), amount = share * smoothstep(3, 32, at.speed) * (.45 + .55 * push) * +(w.power > 0 || at.speed > 3);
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

  private bit(at: Place, x: number, y: number, z: number, ground: number, follow: number, up: number, out: number, life: number, look: Bit, colour: Colour) {
    this.throw(this.bits, at, x, y, z, ground, follow, up, out, life, look, colour);
  }
  /** As a bit, but it stays where it falls. */
  private fragment(at: Place, x: number, y: number, z: number, follow: number, up: number, out: number, look: Bit, colour: Colour) {
    this.throw(this.litter, at, x, y, z, at.ground, follow, up, out, LITTER_LIFE * (.7 + .3 * this.random()), look, colour);
  }
  private throw(ring: Ring, at: Place, x: number, y: number, z: number, ground: number, follow: number, up: number, out: number, life: number, { kind, size, drag, bounce }: Bit, colour: Colour, [ax, ay, az, close] = STILL) {
    ring.push([
      x, y, z, at.born + this.random() * DT,
      // (upwards over the slope, which the ground of its flight has already)
      at.vx * follow + at.cos * out, (at.vy - at.grade * at.speed) * follow + up, at.vz * follow - at.sin * out, life,
      ...colour, size,
      ground, at.grade, drag, bounce,
      kind, this.random(), close, 0,
      ax, ay, az, 0,
    ]);
  }

  /** A hit: the change of the car's motion tells from where. */
  private crash(at: Place, m: Moment, impulse: number, now: Vec3, before: Vec3) {
    const dx = now[0] - before[0], dz = now[2] - before[2], hard = Math.min(1, impulse / 9000);
    const left = dx * at.cos - dz * at.sin, ahead = dx * at.sin + dz * at.cos, size = Math.hypot(left, ahead);
    // It was pushed away from there: the point of the car's outline on the other side.
    const u = size > .3 ? -left / size : 0, v = size > .3 ? -ahead / size : 1, scale = 1 / Math.max(Math.abs(u) / .95, Math.abs(v) / 2.6);
    const away = size > .3 ? [dx / size, dz / size] : [0, 0];
    const x = m.x + at.cos * u * scale + at.sin * v * scale + .15 * away[0], z = m.z + at.cos * v * scale - at.sin * u * scale + .15 * away[1];
    // What flies off still has some of the speed from before the hit, but none into what was hit.
    const vx = (now[0] + before[0]) / 2, vz = (now[2] + before[2]) / 2, into = Math.min(0, vx * away[0] + vz * away[1]) - 1.5;
    const fling = { ...at, vx: vx - into * away[0], vy: now[1], vz: vz - into * away[1] };
    const push = away[0] * at.cos - away[1] * at.sin, aside = (speed: number) => Math.abs(push) > .3 ? Math.sign(push) * speed * this.random() : speed * this.spread();
    for (let n = Math.min(150, Math.round(impulse / 60)); n > 0; n--) this.spark(fling, x + .4 * this.spread(), m.y + .1 + .5 * this.random(), z + .4 * this.spread(), m.ground,
      .15 + .7 * this.random(), 1 + 5 * this.random() ** 2, aside(4.5));
    if (impulse > 900) this.splinters(fling, [x, m.y + .2, z], 5 + 70 * hard, .25, aside);
    // Carbon dust, and the dust of what was hit.
    for (let n = Math.round(4 + 26 * hard); n > 0; n--) {
      const black = this.random() < .45, shade = .8 + .4 * this.random(), base = black ? CARBON : CONCRETE;
      this.puff(at, x + .5 * this.spread(), m.y + .15 + .6 * this.random(), z + .5 * this.spread(), m.ground, .1 + .35 * this.random(), .4 + 2.4 * this.random(), 2.4 * this.spread(),
        { life: 1 + 2.6 * this.random() ** 2, size: .22 + .25 * this.random(), growth: 1.5, drag: 2.6, rise: .25, look: LOOK.billow },
        [base[0] * shade, base[1] * shade, base[2] * shade], (black ? .5 : .75) * hard);
    }
  }

  /** Continues, starts or ends what a wheel writes on the ground. */
  private mark(trace: Trace, i: number, w: WheelWork, soft: boolean, heat: number, speed: number, born: number) {
    if (soft) trace.dirt[i] = Math.min(1, trace.dirt[i] + speed * DT / 4);
    else trace.dirt[i] *= Math.exp(-speed * DT / 16);
    const grounded = w.power > 0 || speed > .5;
    // Any tyre at its limit leaves a little: that is how a braking zone turns black.
    const rubber = clamp01((heat - 5) / 75) * (1 - .75 * w.wet);
    let kind: number = MARK.rubber, strength = rubber;
    if (w.kind === 'grass') { kind = MARK.soil; strength = .5 + .5 * w.gross; }
    else if (w.kind === 'gravel') { kind = MARK.gravel; strength = .7 + .3 * w.gross; }
    else if (trace.dirt[i] * .8 > rubber) { kind = MARK.dirt; strength = trace.dirt[i] * .8; }
    trace.marks[i] = this.draw(this.marks, trace.marks[i], w, kind, grounded ? strength : 0, 4, born);
    trace.tracks[i] = this.draw(this.tracks, trace.tracks[i], w, MARK.wet, soft || !grounded ? 0 : Math.min(1, w.wet * 1.6) * smoothstep(2, 9, speed), 5, born);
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

/** The air a bit flies in: how fast (m/s) it blows east, up behind the car and south, and for how long (s) the floor is over the bit. */
const STILL = [0, 0, 0, 0];
/** The car at one tick: how it moves over the ground, and the way it points. */
interface Bit { kind: number; size: number; drag: number; bounce: number }
interface Place { born: number; id: number; ground: number; vx: number; vy: number; vz: number; speed: number; grade: number; sin: number; cos: number; road?: { s: number; lateral: number; heading: number; x: number; z: number } }
interface Shape {
  /** seconds, metres, metres after a second, 1/s, m/s */
  life: number; size: number; growth: number; drag: number; rise: number;
  look: number;
  /** how many times longer it is born along the stream behind the car than across it */
  stretch?: number;
  /** when it is born within its tick (s) */
  late?: number;
}
