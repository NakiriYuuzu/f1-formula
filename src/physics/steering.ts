/**
 * From what a driver asks to the angle of the front wheels, as the original game (6e192ec) did it.
 *
 * A player's steer is a share, -1 to 1, of the lock, and the lock gets smaller with the speed. Nothing between his hand and the
 * wheels reckons with what the car is doing: it answers a key at once, and the same key always gives the same angle. Only past
 * the peak of the front tyres, where more angle would just scrub, the wheels go no further from the way their axle moves.
 *
 * The rear tyres of that game held the car aside whatever they drove or slid. These give way: when they spin, on a wet road
 * under power, when another car has pushed the tail out. So the front tyres pull the nose in less the further the tail is
 * about to be out, and less again with the hands off, when the wheels go along with it. In a slide the road turns them faster
 * than hands do. An AI car gives its wheel angle outright instead (ControlInput.wheel).
 */
import type { CarPhysicsState, CarSpec, ControlInput } from '../core/types';
import { clamp, damp, lerp, moveToward } from '../core/math';
import { PEAK_SLIP_RATIO, slipForUse, tyreShape } from './carcass';

/** Angle of the front wheels (rad) for a full steer at rest, and the speed (m/s) at which it is half of that. */
const LOCK = 0.35;
const HALF_LOCK_SPEED = 30;
/**
 * Below 62 km/h it is as much as a bend takes at the grip the tyres have there (2.2 g on the wheelbase, m²/s²), up to all the
 * front wheels turn: the hairpin of Monaco takes a third more than the original gave.
 */
const HAIRPIN = 80;
const MOST_LOCK = 0.42;
/** The furthest the wheels are turned from the way their axle moves (rad), and the speed (m/s) from which on that counts. */
const MOST_SLIP = 0.12;
const ROLLING = 6;
/**
 * The front tyres pull the nose in with no more than this times what the rear ones hold it with at their peak: that is with the
 * tail in line, and it goes down to nothing with the tail out by twice the peak. Pulling it back they always may.
 */
const PULL = 1.6;
/** What is left of that with the hands off: a car let go in the rain would be pulled on into the bend by its front tyres. */
const LET_GO = 0.4;
/** How far ahead (s) of the tail that looks: with the tail out already it is too late, and the car swings to and fro. */
const AHEAD = 0.15;
/** How many times weaker than the front tyres the rear ones may be before the wheels, let go, go along with the tail. */
const GIVE = 1.25;
/**
 * How fast (rad/s) a player's hands turn the wheels, faster where the lock is bigger than the original's (they take as long
 * from lock to lock), and an AI driver's, who eases them there with a time constant (s) as well.
 */
const HANDS = 1.6;
const AI_HANDS = 3;
const AI_EASE = 0.02;
/** How many times faster than his hands the road turns them at most. */
const SNATCH = 4;

const originalLock = (speed: number): number => LOCK / (1 + (speed / HALF_LOCK_SPEED) ** 2);

/** Angle of the front wheels (rad) for a full steer at a speed (m/s). */
export const lockAt = (speed: number): number => Math.max(originalLock(speed), Math.min(MOST_LOCK, HAIRPIN / (speed * speed)));

/** The steer that turns the front wheels to `angle` (rad) at a speed (m/s): how a controller drives a player's car. */
export const steerFor = (speed: number, angle: number): number => clamp(angle / lockAt(speed), -1, 1);

/** Slip along the road, over its peak, of the tyre of an axle that holds better. */
function spinOf(car: CarPhysicsState, first: 0 | 2): number {
  const wheels = car.internal.suspension?.wheels.slice(first, first + 2).filter((w) => w.load > 0) ?? [];
  return wheels.length ? Math.min(...wheels.map((w) => Math.abs(w.slip))) / PEAK_SLIP_RATIO : 0;
}

/** What a tyre still gives per slip, by its slip along the road and aside, both over the peak. */
const strength = (along: number, aside: number): number => tyreShape(Math.sqrt(along * along + aside * aside));

/** Wheel angle (rad, + right) for a player's steer, and how fast (rad/s) the wheels turn there. */
function wheelFor(car: CarPhysicsState, spec: CarSpec, share: number): [angle: number, rate: number] {
  const { vLong: u, vLat: v, yawRate } = car, { peakSlipAngle: peak } = spec;
  const speed = Math.hypot(u, v), lock = lockAt(speed), angle = share * lock, hands = (HANDS * lock) / originalLock(speed);
  if (u <= ROLLING) return [angle, hands];
  const path = Math.atan2(v - yawRate * spec.cgToFront, u), tail = Math.atan2(v + yawRate * spec.cgToRear, u) / peak;
  // (the car slides on by what the road gives it aside, less what its turning takes)
  const soon = tail + (AHEAD * (car.internal.accelLat / u + yawRate)) / peak;
  const pull = PULL * lerp(LET_GO, 1, Math.abs(share));
  const most = (out: number): number => MOST_SLIP * slipForUse(pull * (1 - Math.max(0, out) / 2));
  const from = (wheels: number): number => clamp(wheels - path, -most(soon), most(-soon));
  const left = Math.min(1, (GIVE * strength(spinOf(car, 2), tail)) / strength(spinOf(car, 0), from(angle) / peak));
  return [path + from(angle + (1 - Math.abs(share)) * (1 - left) * tail * peak), hands * clamp(Math.abs(tail), 1, SNATCH)];
}

/** Turns the front wheels for one step. */
export function steer(car: CarPhysicsState, spec: CarSpec, input: Pick<ControlInput, 'steer' | 'wheel'>, h: number): void {
  const { steerAngle } = car, to = (angle: number) => clamp(angle, -spec.maxSteer, spec.maxSteer);
  if (input.wheel !== undefined && Number.isFinite(input.wheel)) {
    car.steerAngle = moveToward(steerAngle, damp(steerAngle, to(input.wheel), 1 / AI_EASE, h), AI_HANDS * h);
    return;
  }
  const [angle, rate] = wheelFor(car, spec, clamp(Number.isFinite(input.steer) ? input.steer : 0, -1, 1));
  car.steerAngle = moveToward(steerAngle, to(angle), rate * h);
}
