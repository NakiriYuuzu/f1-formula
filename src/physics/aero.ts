/**
 * Downforce by how the floor stands to the road. An axle's share grows as its end of the floor comes down, falls away
 * again below STALL_HEIGHT, where the air no longer gets through, and shrinks when the car slides or rolls. The air
 * under the floor takes the time the car needs to pass over it to follow: below the stall height a falling floor still
 * pulls and a rising one does not yet, which feeds the springs. A car that runs too low at speed so starts to bounce
 * (porpoising), within the bounds of the stall. Basic operations only: host and guest of an online race get the same bits.
 */
import type { CarSpec } from '../core/types';
import { AIR_DENSITY } from '../core/math';
import { SKIDS } from './spec';

/**
 * How far (m) the skids of the plank stand under the height this file counts a floor's from. The rules hang them 10 mm under the
 * reference plane (3.5.9); 7 mm leaves a car set too low room to stall and bounce, and lets one at the standard height scrape at top
 * speed with a full tank (teams choose a ride height at which it "lightly scrapes" there): some 20 % of the time over 300 km/h at Spa.
 */
export const PLANK_DEPTH = 0.007;
/** What the plank gives where a skid meets the road (N/m): the rules let it give 2 mm under the car's weight (3.15.8). */
export const PLANK_STIFFNESS = 1.2e6;

/** Gain between a floor far off the road and one at its best height, and the height (m) over which most of it goes. */
const GROUND_GAIN = 0.35;
const GROUND_SCALE = 0.05;
/** Height (m) at which an axle has the downforce area of the spec: the medium car at about 200 km/h. */
const NOMINAL_HEIGHT = 0.03;
/** Below STALL_HEIGHT (m) the floor stalls: up to STALL_LOSS of the axle's downforce, half of it STALL_WIDTH (m) further down. */
const STALL_HEIGHT = 0.006;
const STALL_WIDTH = 0.005;
const STALL_LOSS = 0.3;
/** Loss per rad² of slide and of roll, front and rear: the sensitivities of Masouleh and Limebeer over their coefficients. */
const SLIDE = { front: 4, rear: 6 } as const;
const ROLL = { front: 6, rear: 19 } as const;

const near = (h: number): number => {
  const x = Math.max(0, h - STALL_HEIGHT) / GROUND_SCALE;
  return 1 / (1 + x * x);
};
const NOMINAL = near(NOMINAL_HEIGHT);

/** Downforce of an axle whose end of the floor is `h` (m) over the road, over its downforce at NOMINAL_HEIGHT. */
export function floorGain(h: number): number {
  const s = Math.max(0, STALL_HEIGHT - h) / STALL_WIDTH;
  return 1 + GROUND_GAIN * (near(h) - NOMINAL) - (STALL_LOSS * s * s) / (1 + s * s);
}

/** Its slope (1/m): negative above the stall height, positive below it. */
function floorSlope(h: number): number {
  const n = near(h);
  const s = Math.max(0, STALL_HEIGHT - h) / STALL_WIDTH;
  const q = 1 + s * s;
  return (-2 * GROUND_GAIN * Math.max(0, h - STALL_HEIGHT) * n * n) / (GROUND_SCALE * GROUND_SCALE) + (2 * STALL_LOSS * s) / (q * q * STALL_WIDTH);
}

/** Share of an axle's downforce left at a slide `v / u` and a roll angle (rad). */
export function attitudeShare(axle: 'front' | 'rear', slide: number, roll: number): number {
  return 1 / (1 + SLIDE[axle] * slide * slide + ROLL[axle] * roll * roll);
}

/** Time (s) the air under the floor takes to follow its height. */
export const floorLag = (spec: CarSpec, u: number): number => spec.wheelbase / Math.max(20, Math.abs(u));

/**
 * Load (N) the springs of an axle settle at under its downforce (`push` at the nominal height) and `extra` weight
 * moved onto it: the floor comes down as far as they give.
 */
function settled(spec: CarSpec, push: number, extra: number): number {
  const stiff = 2 * spec.springRate;
  let load = push;
  for (let i = 0; i < 4; i++) {
    const h = spec.rideHeight - (load + extra) / stiff;
    load -= (load - push * floorGain(h)) / (1 + (push * floorSlope(h)) / stiff);
  }
  return load;
}

/**
 * Downforce (N) on the front and rear tyres at a steady speed, straight on, with `transfer` (N) moved to the front axle:
 * less what the plank carries of it where a skid has come down to the road.
 */
export function settledDownforce(spec: CarSpec, speed: number, transfer = 0): { front: number; rear: number } {
  const push = 0.5 * AIR_DENSITY * spec.downforceArea * speed * speed;
  let front = settled(spec, push * spec.aeroBalance, transfer), rear = settled(spec, push * (1 - spec.aeroBalance), -transfer);
  const stiff = 2 * spec.springRate;
  for (const skid of SKIDS) {
    const ahead = (spec.cgToRear + skid) / spec.wheelbase, behind = 1 - ahead;
    const deep = PLANK_DEPTH - spec.rideHeight + (ahead * (front + transfer) + behind * (rear - transfer)) / stiff;
    if (deep <= 0) continue;
    const held = deep / (1 / PLANK_STIFFNESS + (ahead * ahead + behind * behind) / stiff);
    front -= held * ahead;
    rear -= held * behind;
  }
  return { front, rear };
}
