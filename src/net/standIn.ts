/**
 * Who drives a player's car while he sees nothing of the race: his computer stood still and makes the time up (app/clock.ts,
 * Unseen), or stands still and the host hears nothing from it (net/host.ts). His hands are as they were, the road is not: the
 * game's own driver steers and brakes for just those steps, no faster than he was going and on his side of the road, and until
 * he turns the wheel with the picture back, for WAITS steps at most: he has to see first where the car is. The wheel is his
 * over HAND_BACK steps, so that it does not turn at once; a pedal he moves, meanwhile too, at once. Pure.
 */
import type { BuiltTrack, CarEntry, ControlInput, WorldState } from '../core/types';
import { computeAIInput, kerbLineAt, lookaheadDistance } from '../ai/index';
import { SIM_DT } from '../core/defaults';
import { clamp01, lerp } from '../core/math';
import type { Hands } from '../input/core';
import { PEAK_SLIP_RATIO } from '../physics/carcass';
import { TRACTION, allowedSlip } from '../physics/slipControl';
import { sampleAt } from '../track/track';

/** A frame longer than this (s) is one the player saw nothing in. */
export const BLIND = 0.2;
/** … but not one of more than this many in a row: that is how fast this computer is, and he has to drive with it. */
const PIECES = 5;
/** Steps (1/120 s) for him to see the picture and act, and over which he then has the wheel back. */
const WAITS = 60;
const HAND_BACK = 30;
/** A change of the wheel or a pedal (of 1) that is his doing. */
const ACTS = 0.2;
/** A car slower than this (m/s) is not driven round the track: it waits for the lights or gets away from them. */
const SLOW = 5;
/** A road that bends less than this (1/m) is a straight. */
const STRAIGHT = 1 / 1000;
/** Share of the throttle he takes back or gives in a step, per share of the rear tyres' peak slip there is too much or to spare. */
const FOOT = 0.4;
/** … and what he gives at least (of 1), to get from none to some. */
const TOUCH = 0.01;

const paceShare = ({ phys }: CarEntry, track: BuiltTrack): number => Math.min(1, phys.speed / sampleAt(track, track.speedProfile, phys.s));

/** The game's driver takes the place the car has beside the line at `s` for his own: left alone he makes for the line. */
function keepBeside({ phys, ai }: CarEntry, track: BuiltTrack, s: number): void {
  ai.offset = phys.lateral - kerbLineAt(track, s, ai.kerbSkill) - ai.lineNoise;
}

/** The game's driver made ready for the car as the player drives it. Returns the share of the line's pace it has, 0 for one that is SLOW. */
export function ready(car: CarEntry, track: BuiltTrack): number {
  keepBeside(car, track, car.phys.s);
  return car.phys.speed < SLOW ? 0 : paceShare(car, track);
}

/** The most throttle his foot gives a car without traction control: he is used to one that has it, and spun its wheels off the road. */
function footOf({ phys, spec }: CarEntry): number {
  const spare = allowedSlip(TRACTION.full!, phys.slipAngleRear / spec.peakSlipAngle) - phys.slipRatio / PEAK_SLIP_RATIO;
  return clamp01(phys.throttle * (1 + FOOT * spare) + TOUCH);
}

/** The game's driver at the pedals and the wheel of a car that was `ready` with `share`; the rest as in `held`. */
export function standIn(world: WorldState, car: CarEntry, track: BuiltTrack, held: ControlInput, share: number): ControlInput {
  // (one that stands is not driven off: in its box it waits for his throttle)
  if (share === 0 || car.phys.speed === 0) return held;
  const { s, speed } = car.phys;
  // (the line crosses the road on a straight: he goes straight on, but for the last second before a bend, which he has to meet on it)
  if ([0, 0.5, 1].every((t) => Math.abs(sampleAt(track, track.curvature, s + t * speed)) < STRAIGHT)) keepBeside(car, track, s + lookaheadDistance(speed));
  const { steer, throttle, brake } = computeAIInput(world, car, track, SIM_DT);
  const most = Math.min(throttle, car.assists.traction === 'off' ? footOf(car) : 1);
  return { ...held, steer, brake, throttle: paceShare(car, track) < share ? most : Math.min(most, held.throttle) };
}

/** The player at this computer. */
export class Unseen {
  /** frames he saw nothing in, one after the other */
  private blind = 0;
  /** steps until he has his car back */
  private left = 0;
  /** what the game's driver was `ready` with (null: he has not had the car yet) */
  private share: number | null = null;
  /** his hands in the last frame, in the last one before the stop, and what they have moved since */
  private hands: Hands = { steer: 0, throttle: 0, brake: 0 };
  private before = this.hands;
  private readonly moved = new Set<keyof Hands>();

  /** A frame came `dt` s after the last one: `owed` steps to run now and in the next ones, his hands doing `hands`. */
  frame(dt: number, owed: number, hands: Hands): void {
    if (dt < BLIND / 2) this.blind = 0;
    if (dt > BLIND && ++this.blind <= PIECES) {
      this.left = owed + WAITS + HAND_BACK;
      if (this.blind === 1) {
        this.share = null;
        this.before = this.hands;
        this.moved.clear();
      }
      // (a wheel turned blindly was turned for another place)
      this.before = { ...this.before, steer: hands.steer };
    }
    for (const k of ['steer', 'throttle', 'brake'] as const) if (Math.abs(hands[k] - this.before[k]) > ACTS) this.moved.add(k);
    // (his foot on the brake or off it: the throttle is no longer the game's either)
    if (this.moved.has('brake')) this.moved.add('throttle');
    this.hands = hands;
  }

  /** The input of the next step of his car, given his own. */
  drive(world: WorldState, car: CarEntry | null | undefined, track: BuiltTrack, own: ControlInput | null): ControlInput | null {
    if (!car || !own) this.left = 0;
    if (!car || !own || this.left === 0) return own;
    this.share ??= ready(car, track);
    const { moved } = this;
    // (the steps he saw nothing in come first)
    if (moved.has('steer') && this.left <= WAITS + HAND_BACK) this.left = Math.min(this.left, HAND_BACK);
    const drives = standIn(world, car, track, own, this.share);
    const k = Math.min(1, this.left-- / HAND_BACK);
    const pedal = (p: 'throttle' | 'brake'): number => (moved.has(p) ? own[p] : lerp(own[p], drives[p], k));
    return { ...own, steer: lerp(own.steer, drives.steer, k), throttle: pedal('throttle'), brake: pedal('brake') };
  }
}
