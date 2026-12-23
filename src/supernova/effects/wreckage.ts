/**
 * What lies about after a crash: pieces of cars, foam of the brake markers, and the soft blocks a car has pushed away. A log of
 * events on the race clock: who threw what, when and how. Where a thing is at a moment follows from its last event, so a
 * flashback, a pause and every view of a split screen agree. The marshals clear it all when a caution ends, or after `STAY`.
 */
import type { BuiltTrack, RenderFrame } from '../../core/types';
import { clamp } from '../../core/math';
import { isInPitZone } from '../../track/pit';
import { barrierLimits, poseAt, projectToTrack } from '../../track/project';
import { isWheel, PIECE, type Loose } from '../car/pieces';
import type { Furniture } from '../circuit/furniture';
import { prune, undo } from './log';
import { along, tumble, type GroundAt, type Quat, type Shape, type Thrown, type Vec3, type Way } from './tumble';
import { hash, type Moment } from './work';

/** Seconds a thing lies there when there is no caution to clear it under, and before a broken marker is stood up again. */
export const STAY = 90;
/** It is carried away within so many seconds. */
const LIFTED = .5;
/** Most things lying about. */
const MOST = 160;
/** Height of a barrier, and of one with a fence on it, as circuit/world.ts builds them (m). */
const WALL = 1.15, FENCED = 3.23;
/** Half a car: ahead of its middle, and to the side (m). */
const NOSE = 2.75, FLANK = 1;
/** Pieces of a brake marker, and its size: width, height, thickness (m). */
export const FOAM_PIECES = 6, FOAM = [1.25, .95, .14] as const;

export interface Scrap {
  /** which mesh: a piece of car `owner`, or of the marker with this number on it */
  owner: number | '50' | '100' | '150';
  piece: number;
  born: number;
  /** thrown again, or cleared away */
  until: number;
  way: Way;
  /** where it comes to lie, and in which sector. Whoever asks has its whole way worked out */
  readonly end: Vec3;
  readonly sector: number;
  shape: Shape;
  seed: number;
}
interface Shove { block: number; born: number; until: number; at: Vec3; yaw: number; tilt: number }
export interface Smash { board: number; born: number; until: number }
type Control = RenderFrame['raceControl'];

/** Is there a caution in this sector? */
const caution = (control: Control, sector: number) => !!control && ((control.mode !== 'green' && control.mode !== 'formation') || !!control.sectorFlags[sector]);

/** Reports what the recorder has to throw up with it. */
export interface Fallout { (kind: 'foam' | 'carbon', at: Vec3, velocity: Vec3, amount: number): void }

export class Wreckage {
  readonly scraps: Scrap[] = [];
  readonly shoves: Shove[] = [];
  readonly smashed: Smash[] = [];
  private under: boolean[] = [false, false, false];
  private readonly boards = new Map<number, number[]>();
  private readonly blocks = new Map<number, number[]>();

  constructor(private readonly track: BuiltTrack, private readonly furniture?: Furniture, private readonly loose: (car: number, piece: number) => Loose | undefined = () => undefined) {
    const sort = (things: readonly { x: number; z: number }[] | undefined, cells: Map<number, number[]>) => things?.forEach((thing, i) => {
      for (let x = -1; x < 2; x++) for (let z = -1; z < 2; z++) {
        const key = this.cell(thing.x + x * 8, thing.z + z * 8), list = cells.get(key);
        if (!list) cells.set(key, [i]); else if (list.at(-1) !== i) list.push(i);
      }
    });
    sort(furniture?.boards, this.boards);
    sort(furniture?.blocks, this.blocks);
  }
  private cell(x: number, z: number) { return Math.floor(x / 8) * 8192 + Math.floor(z / 8); }

  forget(time: number) {
    for (const log of [this.scraps, this.shoves, this.smashed]) undo<Scrap | Shove | Smash>(log, time);
    // Whether there is a caution at that time shows in the next frame: it does not end by going back before it.
    this.under.fill(false);
  }

  /** Once per tick, before the cars. */
  begin(born: number, control: Control) {
    for (let sector = 0; sector < this.track.sectorStarts.length; sector++) {
      const now = caution(control, sector), over = this.under[sector] && !now;
      this.under[sector] = now;
      if (!over) continue;
      for (const scrap of this.scraps) if (scrap.until > born && scrap.sector === sector) scrap.until = born;
      const of = (thing: { s: number }) => this.track.sectorStarts.findLastIndex(start => thing.s >= start) === sector;
      for (const shove of this.shoves) if (of(this.furniture!.blocks[shove.block])) shove.until = Math.min(shove.until, born);
      for (const smash of this.smashed) if (of(this.furniture!.boards[smash.board])) smash.until = Math.min(smash.until, born);
    }
    // No picture goes back farther than that.
    for (const log of [this.scraps, this.shoves, this.smashed]) prune<Scrap | Shove | Smash>(log, born - 30, entry => entry.born + STAY);
  }

  private ground(hint?: number): GroundAt {
    const { track } = this;
    return (x, y, z) => {
      const hit = projectToTrack(track, x, z, hint, y);
      hint = hit.index;
      const [before, here, after] = [-1, 0, 1].map(d => {
        const left = barrierLimits(track, hit.s + d, -Infinity), right = barrierLimits(track, hit.s + d, Infinity);
        // The pit wall stands between the other two.
        return right.max > left.max ? [left.min, left.max, right.max] : [left.min, left.max];
      });
      // At its ends the pit wall begins and stops: no slope there. The outside of a bend is longer than the road.
      const even = before.length === after.length, reach = 2 * (1 - hit.lateral * track.curvature[hit.index]);
      const cos = Math.cos(hit.heading), sin = Math.sin(hit.heading);
      const slope = (poseAt(track, hit.s + 2, hit.lateral).y - poseAt(track, hit.s - 2, hit.lateral).y) / 4;
      const long = Math.hypot(1, slope);
      // The right-hand side of the road is (-cos, sin).
      return { height: hit.height, normal: [-slope * sin / long, 1 / long, -slope * cos / long], across: hit.lateral, right: [-cos, sin],
        walls: here.map((across, i) => ({ across, slope: even ? clamp((after[i] - before[i]) / reach, -1, 1) : 0 })),
        high: track.def.street || track.deck[hit.index] || isInPitZone(track, hit.s) ? FENCED : WALL };
    };
  }

  private launch(owner: Scrap['owner'], piece: number, born: number, thrown: Thrown, shape: Shape, seed: number, hint?: number, from?: Vec3) {
    if (this.scraps.length >= MOST) {
      const first = this.scraps.find(scrap => scrap.until > born);
      if (first) first.until = born;
    }
    const { track } = this, way = tumble(thrown, shape, this.ground(hint), from);
    let end: Vec3 | undefined, sector: number | undefined;
    this.scraps.push({ owner, piece, born, until: Infinity, way, shape, seed,
      get end() { return end ??= along(way, way.rest).at; },
      get sector() {
        if (sector !== undefined) return sector;
        const [x, y, z] = this.end, { s } = projectToTrack(track, x, z, hint, y);
        return sector = track.sectorStarts.findLastIndex(start => s >= start);
      } });
  }

  /** A piece of a car comes off. `before`: its velocity ahead of the hit, which the piece keeps for the most part. */
  shed(id: number, piece: number, born: number, m: Moment, velocity: Vec3, before: Vec3, hint?: number): Vec3 | undefined {
    const part = this.loose(id, piece);
    if (!part) return;
    const wheel = isWheel(piece), corner = piece - PIECE.wheel, sin = Math.sin(m.yaw), cos = Math.cos(m.yaw), seed = hash(id, piece, 5);
    const [left, up, ahead] = wheel ? [(corner % 2 ? -1 : 1) * (corner < 2 ? .85 : .8), .36, corner < 2 ? 1.95 : -1.6] : part.centre;
    const at: Vec3 = [m.x + cos * left + sin * ahead, m.y + m.grade * ahead + Math.max(up, part.half[1] + .02), m.z + cos * ahead - sin * left];
    const r = (n: number) => hash(id, piece, 11 + n), s = (n: number) => 2 * r(n) - 1;
    // Between the way it was going and the way the car goes now, thrown to its own side and up.
    const kept = .45 + .35 * r(0), out = Math.sign(left || s(1)) * (1 + 3.5 * r(1)), forward = Math.hypot(...before);
    const v = velocity.map((now, i) => (now + (before[i] - now) * kept) * (wheel ? .95 : .82)) as Vec3;
    v[0] += cos * out; v[1] += .8 + (wheel ? 2.4 : 3.4) * r(2) * Math.min(1, .3 + forward / 40); v[2] -= sin * out;
    const turn: Quat = [0, Math.sin(m.yaw / 2), 0, Math.cos(m.yaw / 2)], roll = Math.min(9, 2 + forward / 7);
    const axle = (forward * .9) / .36;
    const spin: Vec3 = wheel ? [cos * axle, s(3) * 2, -sin * axle] : [s(3) * roll, s(4) * roll, s(5) * roll];
    this.launch(id, piece, born, { at, turn, velocity: v, spin },
      wheel ? { half: part.half, round: .36, heavy: 80, bounce: .58, grip: .8 } : { half: part.half, heavy: 7, bounce: .28, grip: .42 }, seed, hint, [m.x, m.y, m.z]);
    return at;
  }

  /** Is there anything a car could run into on its way between two places a few metres apart? */
  near(a: Moment, b: Moment, time: number) {
    for (const { x, z } of [a, b]) { const key = this.cell(x, z); if (this.boards.has(key) || this.blocks.has(key)) return true; }
    // What still flies may come from far.
    return this.scraps.some(scrap => {
      if (scrap.until <= time) return false;
      const age = time - scrap.born, lies = scrap.way.lies(age), [x, , z] = lies ? scrap.end : along(scrap.way, age).at;
      return Math.abs(x - b.x) + Math.abs(z - b.z) < (lies ? 30 : 250);
    });
  }

  /** What the car runs into at this tick: things on the road, markers and soft blocks. */
  meet(id: number, born: number, m: Moment, velocity: Vec3, fallout: Fallout, hint?: number) {
    const speed = Math.hypot(velocity[0], velocity[2]), sin = Math.sin(m.yaw), cos = Math.cos(m.yaw);
    if (speed < 1.5) return;
    const local = (x: number, z: number) => [(x - m.x) * cos - (z - m.z) * sin, (x - m.x) * sin + (z - m.z) * cos];
    for (let i = this.scraps.length - 1; i >= 0; i--) {
      const scrap = this.scraps[i], age = born - scrap.born;
      if (scrap.until <= born || age > STAY || age < (scrap.owner === id ? 1.2 : .35) || speed < 5) continue;
      if (scrap.way.lies(age) && Math.abs(scrap.end[0] - m.x) + Math.abs(scrap.end[2] - m.z) > 6) continue;
      const { at, turn } = along(scrap.way, age), [left, ahead] = local(at[0], at[2]), size = Math.min(.5, Math.max(...scrap.shape.half));
      if (Math.abs(left) > FLANK + size * .5 || Math.abs(ahead) > NOSE || at[1] > m.y + .8) continue;
      scrap.until = born;
      const r = (n: number) => hash(id, Math.round(born * 60), scrap.piece * 7 + n), heavy = scrap.shape.round ? .5 : 1;
      const side = Math.sign(left) * (1 + 4 * r(1)) + 2 * (r(2) - .5), carry = heavy * (.35 + .45 * r(3));
      const v: Vec3 = [velocity[0] * carry + cos * side, (1 + 3.4 * r(4)) * heavy, velocity[2] * carry - sin * side];
      const spin = () => (r(5) - .5) * 16;
      this.launch(scrap.owner, scrap.piece, born, { at: [at[0], at[1] + .03, at[2]], turn, velocity: v, spin: [spin(), (r(6) - .5) * 14, (r(7) - .5) * 16] }, scrap.shape, scrap.seed, hint);
      fallout(typeof scrap.owner === 'string' ? 'foam' : 'carbon', at, v, .4);
    }
    const key = this.cell(m.x, m.z), { furniture } = this;
    for (const i of this.boards.get(key) ?? []) {
      const board = furniture!.boards[i], [left, ahead] = local(board.x, board.z);
      if (Math.abs(left) > FLANK + .5 || Math.abs(ahead) > NOSE + .15 || Math.abs(board.y - m.y) > 3 || this.boardGone(i, born)) continue;
      this.smashed.push({ board: i, born, until: Infinity });
      this.shatter(id, i, born, velocity, hint);
      fallout('foam', [board.x, board.y + .75, board.z], velocity, 1);
    }
    for (const i of this.blocks.get(key) ?? []) this.push(id, i, born, m, local, speed);
  }

  private shatter(id: number, i: number, born: number, velocity: Vec3, hint?: number) {
    const { x, y, z, yaw, metres } = this.furniture!.boards[i], [width, height, thick] = FOAM, turn: Quat = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    for (let piece = 1; piece <= FOAM_PIECES; piece++) {
      const r = (n: number) => hash(id * 64 + i, piece, 40 + n), s = (n: number) => 2 * r(n) - 1;
      const across = ((piece - 1) % 3 - 1) * width / 3, up = .3 + height * (piece > 3 ? .75 : .25), carry = .25 + .6 * r(0);
      this.launch(String(metres) as Scrap['owner'], piece, born, {
        at: [x + Math.cos(yaw) * across, y + up, z - Math.sin(yaw) * across], turn,
        velocity: [velocity[0] * carry + 3 * s(1), 1.5 + 4.5 * r(2) + velocity[1], velocity[2] * carry + 3 * s(3)], spin: [9 * s(4), 7 * s(5), 9 * s(6)],
      }, { half: [width / 6, height / 4, thick / 2], heavy: 2.2, bounce: .3, grip: .7 }, r(7), hint);
    }
  }

  /** The car digs into the row: every block it stands in moves out of the way, as far as the barrier lets it. */
  private push(id: number, i: number, born: number, m: Moment, local: (x: number, z: number) => number[], speed: number) {
    const block = this.furniture!.blocks[i], now = this.blockAt(i, born), [left, ahead] = local(now.at[0], now.at[2]);
    const reach = .62, deep = Math.min(FLANK + reach - Math.abs(left), NOSE + reach - Math.abs(ahead));
    if (deep < .06 || Math.abs(block.y - m.y) > 3) return;
    const sin = Math.sin(m.yaw), cos = Math.cos(m.yaw), r = (n: number) => hash(id * 1024 + i, Math.round(born * 60), n) - .5;
    const aside = FLANK + reach - Math.abs(left) < NOSE + reach - Math.abs(ahead);
    const du = aside ? Math.sign(left) * deep : 0, dv = aside ? 0 : Math.sign(ahead) * deep;
    let x = now.at[0] + cos * du + sin * dv, z = now.at[2] - sin * du + cos * dv;
    // The barrier is behind it: what is left of the push goes along the row, and up.
    const heading = poseAt(this.track, block.s, 0).yaw, right: [number, number] = [-Math.cos(heading) * block.side, Math.sin(heading) * block.side];
    const outwards = (x - block.x) * right[0] + (z - block.z) * right[1], stopped = Math.max(0, outwards - .22);
    const alongRow = Math.sign((x - block.x) * Math.sin(heading) + (z - block.z) * Math.cos(heading) || r(1)) * stopped * .8;
    x += -right[0] * stopped + Math.sin(heading) * alongRow;
    z += -right[1] * stopped + Math.cos(heading) * alongRow;
    // The barrier may turn before the row does.
    const hit = projectToTrack(this.track, x, z, undefined, block.y), limits = barrierLimits(this.track, hit.s, hit.lateral), side = Math.sign(hit.lateral);
    const beyond = Math.max(0, Math.abs(hit.lateral) - (side > 0 ? limits.max : -limits.min) + .29);
    x += Math.cos(hit.heading) * side * beyond;
    z -= Math.sin(hit.heading) * side * beyond;
    const hard = Math.min(1, speed / 25);
    if (now.shove && now.shove.born > born - .05) { now.shove.at = [x, now.at[1], z]; return; }
    this.shoves.push({ block: i, born, until: Infinity, at: [x, block.y + clamp(stopped * .35, 0, .4) * hard, z],
      yaw: now.yaw + r(2) * 1.1 * hard + .5 * Math.sign(alongRow) * Math.min(.6, stopped), tilt: clamp(now.tilt + r(3) * .5 * hard + stopped * .5, -.5, .5) });
  }

  /** Is this marker broken at `time`? */
  boardGone(i: number, time: number) { return this.smashed.some(({ board, born, until }) => board === i && born <= time && time < Math.min(until, born + STAY)); }

  /** Where a soft block is: at home, or on its way to where it was pushed last. */
  blockAt(i: number, time: number): { at: Vec3; yaw: number; tilt: number; shove?: Shove } {
    const { x, y, z, yaw } = this.furniture!.blocks[i], home = { at: [x, y, z] as Vec3, yaw, tilt: 0 };
    let now: { at: Vec3; yaw: number; tilt: number; shove?: Shove } = home;
    for (const shove of this.shoves) {
      if (shove.block !== i || shove.born > time || time >= Math.min(shove.until, shove.born + STAY)) continue;
      const t = 1 - Math.exp(-(time - shove.born) / .07) * (1 + (time - shove.born) / .07);
      now = { at: now.at.map((v, k) => v + (shove.at[k] - v) * t) as Vec3, yaw: now.yaw + (shove.yaw - now.yaw) * t, tilt: now.tilt + (shove.tilt - now.tilt) * t, shove };
    }
    return now;
  }

  /** What lies or flies at `time`, with its size: it shrinks away when it is cleared. */
  *lying(time: number): Generator<{ scrap: Scrap; at: Vec3; turn: Quat; size: number }> {
    for (const scrap of this.scraps) {
      const age = time - scrap.born, end = Math.min(scrap.until, scrap.born + STAY);
      if (age < 0 || time > end + LIFTED) continue;
      // Thrown again: the next one goes on from here.
      const again = time >= end && this.scraps.some(next => next.born === scrap.until && next.seed === scrap.seed);
      if (again) continue;
      yield { scrap, ...along(scrap.way, age), size: 1 - clamp((time - end) / LIFTED, 0, 1) };
    }
  }
}
