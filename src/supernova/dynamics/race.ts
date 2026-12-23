import { clamp, clamp01, G, moveToward } from '../../core/math';
import type { CarPhysicsState, CarSpec } from '../../core/types';
import type { BodyState, ChassisParams } from '../../physics/chassis';
import { PLANK_DEPTH } from '../../physics/aero';
import { PITCH_INERTIA, ROLL_INERTIA } from '../../physics/collision';
import { ANTI_ROLL, SKIDS, downforceAt, lockStiffness, speedForRpm } from '../../physics/spec';
import { contactShare, filmLift, filmUnder } from '../../physics/film';
import { discBite, tyrePressure } from '../../physics/heat';
import { LONG_GRIP, PEAK_SLIP_RATIO, loadGrip, tyreShape } from '../../physics/tyreForce';
import { SURFACE_DRAG_DECEL, SURFACE_GRIP, dampGrip, wheelGrip } from '../../physics/tyres';
import type { Suspension, WheelRoad } from '../../physics/types';
import { WATER, type Four, type Wheel } from '../contract';

/** Grid, flying start or an old snapshot: initialise at the current rolling speed and aero load. */
export function initialSuspension(car: CarPhysicsState, spec: CarSpec, road: WheelRoad, speed: number): Suspension {
  const aero = downforceAt(spec, speed);
  const weight = (spec.mass + car.fuelKg) * G;
  const wheel = (i: number): Wheel => {
    const down = aero * (i < 2 ? spec.aeroBalance : 1 - spec.aeroBalance) / 2;
    const load = weight * (i < 2 ? spec.cgToRear : spec.cgToFront) / (2 * spec.wheelbase) + down;
    return { omega: speed / spec.wheelRadius, spin: car.wheelSpin, load, height: 0,
      compression: down / spec.springRate, slip: 0, water: road.patches[i].water, spray: 0 };
  };
  return {
    heave: -aero / (4 * spec.springRate), heaveRate: 0, pitchRate: 0, rollRate: 0,
    wheels: [wheel(0), wheel(1), wheel(2), wheel(3)],
  };
}

/** How far (m) the body has risen at a wheel, against the plane of the road and its height at rest. */
export const cornerHeight = (car: Pick<CarPhysicsState, 'pitch' | 'roll'>, state: Pick<Suspension, 'heave'>, spec: Pick<CarSpec, 'cgToFront' | 'cgToRear' | 'trackWidth'>, i: number): number =>
  state.heave + (i < 2 ? spec.cgToFront : -spec.cgToRear) * car.pitch + (i % 2 === 0 ? 0.5 : -0.5) * spec.trackWidth * car.roll;

/** Only the spring and wheel degrees of freedom live here. The shared chassis owns the body velocities and pose. `h`: the step. */
export function raceContacts(car: CarPhysicsState, spec: CarSpec, road: WheelRoad, speed: number, h: number) {
  const state = car.internal.suspension ??= initialSuspension(car, spec, road, speed);
  const { tire } = car;
  const weight = state.wheels.map((_, i) => ((spec.mass + car.fuelKg) * G * (i < 2 ? spec.cgToRear : spec.cgToFront)) / (2 * spec.wheelbase));
  /** height of each hub over its place at rest (m): a tyre in the air is round, one on the ground gives under its load */
  const hub = state.wheels.map((w, i) => (w.load > 0 ? w.height + (weight[i] - w.load) / TREAD : w.compression + cornerHeight(car, state, spec, i) + weight[i] / TREAD));
  const rate = state.wheels.map((w) => w.rate ?? 0);
  /** the road under each wheel, on its way from the last step's height to this one's, and how fast (m/s) */
  const ground = state.wheels.map((w) => w.height), rise = state.wheels.map((w, i) => (road.patches[i].height - w.height) / h);
  /** load (N) of each tread at the end of the last swing; impulse (N·s) on each skid over the step */
  const tread: Four<number> = [0, 0, 0, 0], skid: [number, number] = [0, 0];
  /** what the surface, the water and its own rubber leave of each wheel's grip, and the load (N) the water carries */
  const grip = road.patches.map(({ surface, water }, i) =>
    (surface === 'kerb' ? spec.kerbGrip : SURFACE_GRIP[surface]) * dampGrip(tire.compound, water / WATER.asphalt) * wheelGrip(tire, i));
  const lift = road.patches.map(({ water }, i) =>
    filmLift(filmUnder(tire.compound, tire.wear, water, tyrePressure(spec, i, tire.carcass[i])), Math.abs(speed)));
  /** share of its brake force each disc gives */
  const bite = car.discs.map(discBite);
  /** grip of each wheel (N) per unit of friction coefficient, from this sub-step's load */
  const limits: Four<number> = [0, 0, 0, 0];
  /** heat (J) the step's friction makes at each tread and in each brake disc */
  const rubbed: Four<number> = [0, 0, 0, 0], braked: Four<number> = [0, 0, 0, 0];
  return { car, state, road, weight, hub, rate, ground, rise, tread, skid, grip, lift, bite, limits, rubbed, braked, redline: speedForRpm(spec, car.gear, spec.maxRpm) };
}

export type RaceContacts = ReturnType<typeof raceContacts>;

/** The plank under the floor where a skid meets the road (N/m, N·s/m): the rules let it give 2 mm under the car's weight (3.15.8). */
const PLANK = { stiffness: 1.2e6, damping: 8e3 } as const;
/**
 * A wheel with its tyre, hub and brake (kg): the wheels of 2022 made a set 11 kg heavier, "roughly a 10% increase in the unsprung
 * mass" (G. Anderson, The Race), so four of them come to some 110 to 120.
 */
export const UNSPRUNG = 28;
/**
 * What the tread gives under its load (N/m), in series with the springs. A real tyre is some four times as soft, but springRate and
 * ANTI_ROLL are rates at the road, tyre included: on a soft one no spring could reach them, and no damper would hold the body.
 */
const TREAD = 1_200_000;
/** Damper at each wheel (N·s/m): a car that runs too low bounces with it at 7 to 10 Hz, by less than a tenth of its load. */
const DAMPER = 8000;
/** Speed (m/s) and load (N) of a wheel, and the travel (m) of one in the air, are kept in such steps: online they go in whole numbers of them, so that a guest's prediction starts from the very state the host has. */
export const GRAIN = { rate: 2e-4, load: 1, compression: 1e-5 } as const;
const grained = (value: number, step: number): number => Math.round(value / step) * step;
/** The wheels swing at some 35 Hz: they take each sub-step in so many, with the forces of its end. */
const SWINGS = 2;

/** Spring that gives, in series with the tread, the rate `at` the road. */
const inSeries = (at: number): number => (at * TREAD) / (TREAD - at);

/**
 * The car's up and down against the plane of the road under it, which itself bends up and down (WheelRoad.bend). Each wheel is a
 * mass of its own between spring and road: the road pushes it, never pulls it, so over a drop it falls at 9.81 m/s² and is thrown
 * down by its spring as far as that lets it. Axle targets include aero and longitudinal transfer exactly once.
 */
export function suspensionLoads(c: RaceContacts, spec: CarSpec, mass: number, front: number, rear: number, h: number) {
  const { car, state, road, limits, hub, rate, ground, rise, tread, weight } = c;
  const half = spec.trackWidth / 2;
  const { cgToFront: a, cgToRear: b, wheelbase, springRate } = spec;
  const body = mass - 4 * UNSPRUNG;
  const bendFront = road.bend?.[0] ?? 0, bendRear = road.bend?.[1] ?? 0;
  const spring = inSeries(springRate);
  const dt = h / SWINGS;
  /** weight of an axle's wheels: no spring carries it */
  const hung = 2 * UNSPRUNG * G;
  let plank = 0;
  // (the ride height is that of the empty car: fuel presses it down)
  const clear = spec.rideHeight - PLANK_DEPTH - (car.fuelKg * G) / (4 * springRate);
  for (let n = 0; n < SWINGS; n++) {
    // the springs push the body up and the wheels down
    let push = 0, pitch = 0, roll = 0;
    for (let l = 0; l < 4; l += 2) {
      const r = l + 1, z = l === 0 ? a : -b, still = weight[l];
      // the anti-roll bar resists the difference between the two wheels: front and rear share the roll by their bars
      const twist = inSeries(springRate * (1 + 2 * (l === 0 ? ANTI_ROLL.front : ANTI_ROLL.rear)));
      const own = (spring + twist) / 2, other = (spring - twist) / 2;
      const middle = state.heave + z * car.pitch, rising = state.heaveRate + z * state.pitchRate;
      const upL = rising + half * state.rollRate, upR = rising - half * state.rollRate;
      ground[l] += rise[l] * dt;
      ground[r] += rise[r] * dt;
      // travel of each spring at the end of the swing, should its wheel stand still
      const inL = hub[l] - middle - half * car.roll - dt * upL, inR = hub[r] - middle + half * car.roll - dt * upR;
      const air = UNSPRUNG / dt + own * dt + DAMPER, fall = (l === 0 ? bendFront : bendRear) * UNSPRUNG;
      const pullL = (UNSPRUNG * rate[l]) / dt - own * inL - other * inR + DAMPER * upL - fall;
      const pullR = (UNSPRUNG * rate[r]) / dt - own * inR - other * inL + DAMPER * upR - fall;
      const pressL = TREAD * (ground[l] - hub[l]), pressR = TREAD * (ground[r] - hub[r]);
      let downL = true, downR = true, vL = 0, vR = 0, loadL = 0, loadR = 0;
      for (;;) {
        const ll = air + (downL ? TREAD * dt : 0), rr = air + (downR ? TREAD * dt : 0), lr = other * dt;
        const toL = pullL + (downL ? pressL : -still), toR = pullR + (downR ? pressR : -still);
        const det = ll * rr - lr * lr;
        vL = (toL * rr - lr * toR) / det;
        vR = (toR * ll - lr * toL) / det;
        loadL = downL ? still + pressL - TREAD * dt * vL : 0;
        loadR = downR ? still + pressR - TREAD * dt * vR : 0;
        if (loadL >= 0 && loadR >= 0) break;
        downL &&= loadL >= 0;
        downR &&= loadR >= 0;
      }
      hub[l] += dt * vL;
      hub[r] += dt * vR;
      rate[l] = vL;
      rate[r] = vR;
      tread[l] = loadL;
      tread[r] = loadR;
      const outL = inL + dt * vL, outR = inR + dt * vR;
      const forceL = still - hung / 2 + own * outL + other * outR + DAMPER * (vL - upL);
      const forceR = still - hung / 2 + own * outR + other * outL + DAMPER * (vR - upR);
      push += forceL + forceR;
      pitch += z * (forceL + forceR);
      roll += half * (forceL - forceR);
    }
    // a floor pressed down to the road slides on its skids, which take that load off the tyres
    for (let i = 0; i < 2; i++) {
      const z = SKIDS[i], deep = (road.skids?.[i] ?? 0) - (clear + state.heave + z * car.pitch);
      if (deep <= 0) continue;
      const force = Math.max(0, PLANK.stiffness * deep - PLANK.damping * (state.heaveRate + z * state.pitchRate));
      push += force;
      pitch += z * force;
      plank += force / SWINGS;
      c.skid[i] += force * dt;
    }
    state.heaveRate += dt * ((push - front - rear + 2 * hung) / body - (b * bendFront + a * bendRear) / wheelbase);
    state.pitchRate += dt * ((pitch - a * (front - hung) + b * (rear - hung)) / (PITCH_INERTIA * mass) - (bendFront - bendRear) / wheelbase);
    state.rollRate += (dt * (roll - mass * (car.internal.accelLat + G * road.crossGrade) * spec.cgHeight)) / (ROLL_INERTIA * mass);
    state.heave += dt * state.heaveRate;
    car.pitch += dt * state.pitchRate;
    car.roll += dt * state.rollRate;
  }
  let normal = 0, drag = 0;
  for (let i = 0; i < 4; i++) {
    const w = state.wheels[i], patch = road.patches[i];
    w.load = grained(tread[i], GRAIN.load);
    w.rate = grained(rate[i], GRAIN.rate);
    w.height = ground[i];
    w.water = patch.water;
    const corner = cornerHeight(car, state, spec, i);
    w.compression = w.load > 0 ? ground[i] - corner : grained(hub[i] - weight[i] / TREAD - corner, GRAIN.compression);
    normal += w.load;
    drag += w.load * SURFACE_DRAG_DECEL[patch.surface];
    limits[i] = loadGrip(w.load) * c.grip[i] * contactShare(w.load, c.lift[i]);
  }
  return { normal, plank, drag: drag / Math.max(1, normal) };
}

/** How much water (0..1) a wheel rolling at `along` (m/s) throws up. */
export const sprayOf = (w: Wheel, along: number): number => w.water / (w.water + 0.001) * clamp01((Math.abs(along) - 1) / 25) * clamp01(w.load / 1800);

/** Combined slip of each wheel over its peak, as axleForces measures it: 1 = the limit, above it the tyre slides. */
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

/** Combined slip (1 = the peak) the electronics hold a wheel at: ABS per axle (the rear keeps some of its cornering grip), TC per setting. */
const ABS_HOLD = { front: 0.88, rear: 0.65 };
const TC_HOLD = { medium: 0.95, full: 0.85 };
/** Share of the peak slip always left to them, however much of it the corner takes: hardly any at the rear, which would step out. */
const HOLD_FLOOR = { front: 0.25, rear: 0.05 };

/**
 * Solve tread inertia against tyre stiffness implicitly, with no braking torque past zero wheel speed. `drag` = braking
 * by the engine, `brake` = what the pedal asks of the axle's discs (N at the tread).
 */
export function axleForces(c: RaceContacts, spec: CarSpec, p: ChassisParams, body: BodyState, first: 0 | 2, drive: number, brake: number, drag: number, h: number) {
  const front = first === 0;
  const half = spec.trackWidth / 2;
  const cos = front ? Math.cos(p.steer) : 1, sin = front ? Math.sin(p.steer) : 0;
  const arm = front ? spec.cgToFront : -spec.cgToRear;
  const lateral = body.v + body.w * arm;
  const step = h * spec.wheelRadius ** 2 / 1.65; // effective wheel inertia, kg m²
  // a tyre never pushes back more of the axle's sideways motion than there is (low speed, long steps)
  const stop = 0.45 / ((1 / p.mass + arm * arm / p.iz) * h);
  const floor = front ? HOLD_FLOOR.front : HOLD_FLOOR.rear;
  const hold = brake + drag > 0 && p.abs ? (front ? ABS_HOLD.front : ABS_HOLD.rear) : drive !== 0 && p.tc !== 'off' ? TC_HOLD[p.tc] : 0;
  const [left, right] = [c.state.wheels[first], c.state.wheels[first + 1]];
  let lock = 0;
  if (!front) {
    const gap = (left.omega - right.omega) * spec.wheelRadius;
    const stiff = lockStiffness(spec, gap, drive);
    lock = stiff * gap / (1 + 2 * step * stiff);
  }
  let fx = 0, fy = 0, yaw = 0, spinning = 0, locked = 0;
  for (let i = first; i < first + 2; i++) {
    const w = c.state.wheels[i];
    const x = i === first ? half : -half;
    const forward = body.u + body.w * x;
    const along = forward * cos + lateral * sin, across = lateral * cos - forward * sin;
    const speed = Math.max(3, Math.abs(along));
    const grip = c.limits[i] * p.mu;
    const motor = drive / 2 + (i === first ? -lock : lock);
    // the ERS does up to half of the rear braking, whatever the discs' temperature
    const regen = front ? 0 : Math.min(brake / 4, p.harvest / (2 * speed));
    const disc = (brake / 2 - regen) * c.bite[i];
    const braking = disc + regen + drag / 2;
    const gripX = grip * LONG_GRIP * (braking > Math.abs(motor) ? spec.brakeGrip : 1);
    // slips over their peaks: κ/κₚ from the tread, tan α/αₚ from the path
    const peak = PEAK_SLIP_RATIO * speed;
    const side = across / (spec.peakSlipAngle * speed);
    const tread = w.omega * spec.wheelRadius;
    let next = tread, ratio = 0, shape = 0;
    for (let k = 0; k < 3; k++) {
      ratio = (next - along) / peak;
      const stiff = gripX * tyreShape(Math.sqrt(ratio * ratio + side * side)) / peak;
      next = moveToward((tread + step * (motor + stiff * along)) / (1 + step * stiff), 0, step * braking / (1 + step * stiff));
    }
    if (hold > 0) {
      const room = peak * Math.sqrt(Math.max(floor * floor, hold * hold - side * side));
      next = clamp(next, along - room, along + room);
    }
    if (motor !== 0) {
      const cap = Math.max(Math.abs(along), c.redline);
      next = clamp(next, -cap, cap);
    }
    ratio = (next - along) / peak;
    shape = tyreShape(Math.sqrt(ratio * ratio + side * side));
    const force = gripX * shape * ratio;
    const push = clamp(grip * (front ? 1 : spec.rearGrip) * shape * side, -Math.abs(across) * stop, Math.abs(across) * stop);
    w.omega = next / spec.wheelRadius;
    w.spin += h * (tread + next) / (2 * spec.wheelRadius);
    w.slip = (next - along) / speed;
    w.spray = sprayOf(w, along);
    const skid = clamp01((Math.abs(w.slip) - 0.12) / 0.88);
    if (force * along < 0) locked = Math.max(locked, skid);
    else spinning = Math.max(spinning, skid);
    fx += force;
    fy -= push;
    yaw += x * (force * cos + push * sin);
    c.rubbed[i] += h * (Math.abs(force * (next - along)) + Math.abs(push * across));
    // (ABS lets part of the braking go: what turned the wheel is what the disc took)
    if (disc > 0) c.braked[i] += h * clamp(motor - force + (tread - next) / step, 0, braking) * (disc / braking) * Math.abs(tread + next) / 2;
  }
  return { fx, fy, yaw, spin: spinning, lock: locked };
}
