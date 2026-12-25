/**
 * The car as one rigid body on four sprung wheels, moved by the forces at its tyres, the air and gravity. Everything
 * runs at one rate and in one order: springs → what the road presses on each wheel → tyres and wheels → body.
 *
 * Body frame: u = forward speed, v = sideways (+ right), w = turn rate (+ = turning RIGHT = −yawRate).
 */
import type { Assists, CarPhysicsState, CarSpec } from '../core/types';
import { AIR_DENSITY, G, clamp, clamp01, moveToward } from '../core/math';
import type { Four, Wheel } from '../supernova/contract';
import { attitudeShare, floorGain, floorLag } from './aero';
import { CARCASS, LONG_GRIP, PEAK_SLIP_RATIO, carcassDamping, loadGrip, renewal } from './carcass';
import { contactShare } from './film';
import { ABS, CONTROL_FLOOR, REACTION, TRACTION, allowedSlip, type SlipHold } from './slipControl';
import { NOMINAL_FUEL_KG, SKIDS, WHEEL_INERTIA, lockStiffness } from './spec';
import { PLANK_FRICTION, press, ride, type Ride } from './suspension';
import type { Suspension } from './types';

/** Steps of the body in one of the simulation. */
export const SUBSTEPS = 4;
/** Rounds in which a wheel's speed and the bend of its tyre are brought together. */
const ROUNDS = 3;
/** … fewer once the tread's speed (m/s) no longer moves by more than this. */
const FOUND = 1e-4;
/** Speed (m/s) at which a force that only slows the car down has half of its strength: at rest it has none. */
const GENTLE = 0.1;

export interface Motion {
  u: number;
  v: number;
  w: number;
  /** how fast it gains speed (m/s²): the slip control counts on it */
  pull: number;
  /** the way since the step began, forward and to the right of where the car pointed then (m), and its turn to the right (rad) */
  ahead: number;
  aside: number;
  turn: number;
}

/** What drives, slows and steers the car through one step. */
export interface Demand {
  /** angle of the front wheels (rad, + right) at the start and the end of the step */
  steer: readonly [number, number];
  /** force (N) of engine and ERS at the rear treads up to `at` m/s: faster ones get the same power, up to `redline` */
  drive: number;
  at: number;
  redline: number;
  /** what the pedal asks of all four brakes, and engine and ERS of the rear wheels (N at the treads) */
  brake: number;
  drag: number;
  /** braking power (W) the ERS takes from the rear brakes */
  harvest: number;
  /** a broken corner dragging over the road (N) */
  broken: number;
  abs: boolean;
  traction: Assists['traction'];
}

/** What the road and the air give. */
export interface Hold {
  /** friction of each wheel at LOAD_REF: rubber, surface, water */
  mu: Readonly<Four<number>>;
  /** load (N) the water takes off each wheel */
  lift: Readonly<Four<number>>;
  /** share of its force each disc gives */
  bite: Readonly<Four<number>>;
  /** what each wheel's surface slows the car with (m/s²) at speed */
  loose: Readonly<Four<number>>;
  dragArea: number;
  /** downforce areas (m²) of the axles with the floor at its nominal height */
  front: number;
  rear: number;
}

/** What the step did: heat (J) at each tread and in each disc, slip of the axles for the ear and the eye. */
export interface Work {
  rubbed: Four<number>;
  braked: Four<number>;
  /** 0..1: a braked wheel stands, a driven one spins */
  locked: number;
  spinning: number;
}

/** Downforce (N) of the axles, by how the car stands and moves over the road. */
export function pressOfAir({ car, state }: Ride, spec: CarSpec, { front, rear }: Pick<Hold, 'front' | 'rear'>, u: number, v: number): [number, number] {
  const q = 0.5 * AIR_DENSITY * u * u;
  const lag = floorLag(spec, u), slide = v / Math.max(3, Math.abs(u));
  const axle = (name: 'front' | 'rear', z: number, area: number): number =>
    q * area * floorGain(spec.rideHeight + state.heave + z * car.pitch - lag * (state.heaveRate + z * state.pitchRate)) * attitudeShare(name, slide, car.roll);
  return [axle('front', spec.cgToFront, front), axle('rear', -spec.cgToRear, rear)];
}

/** Move the car on by `dt` seconds. */
export function moveCar(motion: Motion, r: Ride, spec: CarSpec, d: Demand, hold: Hold, dt: number): Work {
  const h = dt / SUBSTEPS;
  const { mass } = r;
  const { wheels } = r.state;
  const { cgToFront: a, cgToRear: b, wheelRadius } = spec;
  const half = spec.trackWidth / 2;
  const inertia = spec.yawInertia * (mass / (spec.mass + NOMINAL_FUEL_KG));
  // the mass (kg) a wheel turns with, at its tread, per second
  const heavy = WHEEL_INERTIA / (wheelRadius * wheelRadius) / h;
  const slope = mass * G;
  const work: Work = { rubbed: [0, 0, 0, 0], braked: [0, 0, 0, 0], locked: 0, spinning: 0 };
  const traction = TRACTION[d.traction];
  const react = h / REACTION;
  const spun = d.redline * 0.06;
  for (let n = 1; n <= SUBSTEPS; n++) {
    const { u, v, w } = motion;
    const [noseDown, tailDown] = pressOfAir(r, spec, hold, u, v);
    press(r, noseDown, tailDown, h);
    const steer = d.steer[0] + (d.steer[1] - d.steer[0]) * (n / SUBSTEPS);
    const cos = Math.cos(steer), sin = Math.sin(steer);
    const normal = Math.max(1, r.felt[0] + r.felt[1] + r.felt[2] + r.felt[3]);
    // the differential's clutch, between the rear wheels
    const gap = (wheels[2].omega - wheels[3].omega) * wheelRadius;
    const stiff = lockStiffness(spec, gap, d.drive);
    const lock = (stiff * gap) / (1 + (2 * stiff) / heavy);
    // forces at the road forward and to the right, and their moment to the right
    let ahead = 0, aside = 0, moment = 0;
    for (let i = 0; i < 4; i++) {
      const tyre = wheels[i], load = r.felt[i], front = i < 2;
      const x = i % 2 === 0 ? half : -half, z = front ? a : -b;
      const forward = u + w * x, lateral = v + w * z;
      const along = front ? forward * cos + lateral * sin : forward, across = front ? lateral * cos - forward * sin : lateral;
      const speed = Math.abs(along);
      const tread = tyre.omega * wheelRadius;

      // torques, as forces at the tread
      let motor = 0, coupling = 0, engine = 0;
      if (!front) {
        engine = d.drag / 2;
        coupling = i === 2 ? -lock : lock;
        motor = ((d.drive / 2) * d.at) / Math.max(d.at, Math.abs(tread)) * clamp01((d.redline + spun - tread) / spun);
      }
      const asked = (d.brake / 2) * (front ? spec.brakeBias : 1 - spec.brakeBias);
      // the ERS does up to half of the rear braking, whatever the discs' temperature
      const regen = front ? 0 : Math.min(asked / 2, d.harvest / (2 * Math.max(3, speed)));
      const disc = (asked - regen) * hold.bite[i];
      const braking = disc + regen + engine;

      const grip = hold.mu[i] * loadGrip(load) * contactShare(load, hold.lift[i]);
      const gripX = Math.max(1e-3, grip * LONG_GRIP * (braking > Math.abs(motor) ? spec.brakeGrip : 1));
      const gripY = Math.max(1e-3, grip * (front ? 1 : spec.rearGrip));
      const side = across / spec.peakSlipAngle;

      // the slowest and the fastest the slip control lets the tread get, the way it goes
      const pace = Math.max(CONTROL_FLOOR, speed), way = along < 0 ? -1 : 1;
      const led = (by: SlipHold, sense: number): number => (tread + h * motion.pull + react * (along + sense * allowedSlip(by, side / pace) * PEAK_SLIP_RATIO * pace)) / (1 + react);
      const abs = d.abs && braking > 0, tc = traction !== null && motor !== 0;
      const slowest = abs ? led(front ? ABS.front : ABS.rear, -way) : 0, fastest = tc ? led(traction, Math.sign(motor)) : 0;

      // the wheel and the bend of its tyre, both at the end of the substep
      const bendX = tyre.bendX ?? 0, bendY = tyre.bendY ?? 0;
      let next = tread + h * motion.pull, renewX = 0, renewed = 0, damping = 0;
      for (let k = 0; k < ROUNDS; k++) {
        const guess = next;
        const slip = (next - along) / PEAK_SLIP_RATIO;
        renewed = renewal(speed, Math.sqrt(slip * slip + side * side));
        renewX = (CARCASS.along * PEAK_SLIP_RATIO * renewed) / gripX;
        damping = carcassDamping(renewed);
        const kept = (CARCASS.along - damping * renewX) / (1 + h * renewX);
        const hard = heavy + kept * h + damping;
        const rolls = (heavy * tread + coupling - kept * bendX + (kept * h + damping) * along) / hard;
        next = moveToward(rolls + motor / hard, 0, braking / hard);
        // (it lets go of the wheel, it never turns it)
        if (abs) next = way < 0 ? Math.min(next, Math.max(slowest, rolls)) : Math.max(next, Math.min(slowest, rolls));
        if (tc) next = motor < 0 ? Math.max(next, Math.min(fastest, rolls)) : Math.min(next, Math.max(fastest, rolls));
        if (Math.abs(next - guess) < FOUND) break;
      }
      const slipX = next - along;
      // (a car that comes without the bend of its tyres, as from the net, has them settled)
      const since = tyre.bendX === undefined ? 1 : h;
      let newX = (bendX + since * slipX) / (1 + since * renewX);
      const renewY = (CARCASS.aside * spec.peakSlipAngle * renewed) / gripY;
      let newY = (bendY - since * across) / (1 + since * renewY);
      let fx = CARCASS.along * newX + damping * (slipX - renewX * newX);
      let fy = CARCASS.aside * newY + damping * (-across - renewY * newY);
      // no more than friction holds
      const over = Math.sqrt((fx / gripX) * (fx / gripX) + (fy / gripY) * (fy / gripY));
      if (over > 1) {
        newX /= over;
        newY /= over;
        fx /= over;
        fy /= over;
      }
      tyre.bendX = newX;
      tyre.bendY = newY;
      tyre.omega = next / wheelRadius;
      tyre.spin += (h * (tread + next)) / (2 * wheelRadius);
      tyre.slip = slipX / Math.max(3, speed);
      const slid = clamp01((Math.abs(tyre.slip) - 0.12) / 0.88);
      if (slipX * along < 0) work.locked = Math.max(work.locked, slid);
      else work.spinning = Math.max(work.spinning, slid);
      work.rubbed[i] += h * (Math.abs(fx * renewX * newX) + Math.abs(fy * renewY * newY));
      // (ABS lets part of the braking go: what turned the wheel is what the disc took)
      if (disc > 0) work.braked[i] += (h * clamp(motor + coupling - fx + heavy * (tread - next), 0, braking) * (disc / braking) * Math.abs(tread + next)) / 2;

      // rolling resistance, and what the wheel ploughs through: it slows the car without turning it, as in the original game
      // (two wheels on the grass drew the nose there, by an angle of the front wheels that no key gives)
      const plough = load * spec.rollingResistance + ((mass * load) / normal) * hold.loose[i] * clamp(speed / 20, 0.15, 1);
      const pull = fx - (plough * along) / (speed + GENTLE);
      const forceU = front ? pull * cos - fy * sin : pull, forceV = front ? pull * sin + fy * cos : fy;
      ahead += forceU;
      aside += forceV;
      moment += z * forceV + x * (front ? fx * cos - fy * sin : fx);
    }

    // the air, the plank on the road, a corner that drags
    const speed = Math.sqrt(u * u + v * v);
    ahead -= 0.5 * AIR_DENSITY * hold.dragArea * u * Math.abs(u);
    const scrape = (PLANK_FRICTION * (r.plank[0] + r.plank[1]) + d.broken) / (speed + GENTLE);
    ahead -= scrape * u;
    aside -= scrape * v;
    moment -= ((PLANK_FRICTION * v) / (speed + GENTLE)) * (SKIDS[0] * r.plank[0] + SKIDS[1] * r.plank[1]);

    ride(r, spec, noseDown, tailDown, ahead, aside, h);

    // the velocities it gains, its way with them, and the same velocities along its axes once those have turned
    const turned = clamp(w + (h * moment) / inertia, -6, 6);
    const u1 = u + (h * (ahead - slope * r.road.grade)) / mass, v1 = v + (h * (aside - slope * r.road.crossGrade)) / mass;
    const c = motion.turn, cosC = 1 - (c * c) / 2, sinC = c - (c * c * c) / 6;
    const midU = (u + u1) / 2, midV = (v + v1) / 2;
    motion.ahead += h * (midU * cosC - midV * sinC);
    motion.aside += h * (midU * sinC + midV * cosC);
    const e = h * turned, cosE = 1 - (e * e) / 2, sinE = e - (e * e * e) / 6;
    motion.pull = (u1 - u) / h;
    motion.u = u1 * cosE + v1 * sinE;
    motion.v = v1 * cosE - u1 * sinE;
    motion.w = turned;
    motion.turn += e;
  }
  return work;
}

/** How much water (0..1) a wheel rolling at `along` (m/s) throws up. */
export const sprayOf = (w: Wheel, along: number): number => (w.water / (w.water + 0.001)) * clamp01((Math.abs(along) - 1) / 25) * clamp01(w.load / 1800);

/** Combined slip of each wheel over its peak, as its tyre works with once it has settled: 1 = the limit, above it the tyre slides. */
export function wheelSlides(car: CarPhysicsState, spec: CarSpec, state: Suspension): Four<number> {
  const slide = (i: number): number => {
    const front = i < 2;
    const cos = front ? Math.cos(car.steerAngle) : 1, sin = front ? Math.sin(car.steerAngle) : 0;
    const forward = car.vLong - car.yawRate * (i % 2 === 0 ? 1 : -1) * spec.trackWidth / 2;
    const lateral = car.vLat - car.yawRate * (front ? spec.cgToFront : -spec.cgToRear);
    const along = forward * cos + lateral * sin, across = lateral * cos - forward * sin;
    const speed = Math.max(3, Math.abs(along));
    return Math.hypot((state.wheels[i].omega * spec.wheelRadius - along) / (PEAK_SLIP_RATIO * speed), across / (spec.peakSlipAngle * speed));
  };
  return [slide(0), slide(1), slide(2), slide(3)];
}

/** Slip ratio of a wheel of a car that only tells how far it slides as a whole (online, and in old replays). */
export const slipTold = (front: boolean, { slip, lockup, throttle }: { slip: number; lockup: number; throttle: number }): number =>
  front ? -(lockup > 0.02 ? 0.1 + 0.9 * lockup : 0) : throttle > 0.5 && slip > lockup ? slip / 3 : 0;
