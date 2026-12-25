/**
 * stepCarPhysics: one fixed simulation step for one car. What the driver and his assists ask for, gearbox and engine,
 * then the car's body moves under the forces at its wheels (body.ts), and what that did to tyres, discs, fuel and
 * battery. Never leaves NaN/Infinity behind.
 */
import type { CarPhysicsState, CarSpec, ControlInput, PhysicsEnv } from '../core/types';
import { G, clamp, clamp01, damp, forwardX, forwardZ, rightX, rightZ, wrapAngle } from '../core/math';
import { PIT_SPEED } from '../core/defaults';
import { WATER, type Four } from '../supernova/contract';
import { moveCar, pressOfAir, sprayOf, SUBSTEPS, type Hold, type Motion } from './body';
import { PEAK_SLIP_RATIO, loadGrip } from './carcass';
import { refreshDerived } from './collision';
import { contactShare, filmLift, filmUnder } from './film';
import { discBite, stepHeat, tyrePressure, type Surroundings } from './heat';
import {
  applyErsEnergy,
  assistedErsMode,
  computeDrive,
  engineBrakeForce,
  harvestPower,
  nextErsMode,
  updateGearbox,
  FUEL_PER_JOULE,
} from './powertrain';
import { speedForRpm } from './spec';
import { steer } from './steering';
import { initialSuspension, press, ride, settle, startRide } from './suspension';
import { SURFACE_DRAG_DECEL, SURFACE_GRIP, dampGrip, updateTyre, wearGrip, wheelGrip } from './tyres';

const num = (v: number, fallback = 0): number => (Number.isFinite(v) ? v : fallback);

/** Grip lost with a bent suspension (share of μ at 0.99). */
const SUSPENSION_GRIP_LOSS = 0.08;
/** Broken suspension (damage 1): no drive, and the wrecked corner drags the car down (m/s²). */
const BROKEN_DRAG_DECEL = 5;

/** The suspension is broken: the car cannot be driven any more. */
export const isBroken = (car: CarPhysicsState): boolean => num(car.damage.suspension) >= 1;

interface SafeInput {
  throttle: number;
  brake: number;
}

function sanitizeInput(input: ControlInput): SafeInput {
  return {
    throttle: clamp01(num(input.throttle)),
    brake: clamp01(num(input.brake)),
  };
}

/** Pedal of the braking assist per m/s over the speed it was given, and the most it presses. */
export const ASSIST_PEDAL = { high: { gain: 1 / 4, most: 1 }, low: { gain: 1 / 8, most: 0.6 } } as const;

/** Braking assist: env.assistTargetSpeed = the speed to come down to now (race/env.ts takes it from the braking curve). */
function applyBrakingAssist(env: PhysicsEnv, u: number, inp: SafeInput): void {
  const target = env.assistTargetSpeed;
  if (env.assists.braking === 'off' || target === null || !Number.isFinite(target) || u < 5) return;
  const excess = u - Math.max(0, target);
  if (excess <= 0) return;
  const { gain, most } = ASSIST_PEDAL[env.assists.braking];
  inp.brake = Math.max(inp.brake, Math.min(most, excess * gain));
  // (no throttle against the brake: the car would come into the bend too fast)
  inp.throttle *= clamp(1 - 2 * excess, 0, 1);
}

function updateDrs(car: CarPhysicsState, input: ControlInput, env: PhysicsEnv, brake: number): void {
  const drs = car.drs;
  if (!drs.available || brake > 0.1) drs.open = false;
  else if (input.drsPressed || env.assists.drsAssist) drs.open = true;
}

function updateErsMode(car: CarPhysicsState, input: ControlInput, env: PhysicsEnv): void {
  if (env.assists.ersAssist) car.ers.mode = assistedErsMode(car.ers.mode, car.ers.charge);
  else if (input.ersCycle) car.ers.mode = nextErsMode(car.ers.mode);
}

function holdStep(car: CarPhysicsState, spec: CarSpec, input: ControlInput, env: PhysicsEnv, inp: SafeInput, dt: number): void {
  car.vx = 0;
  car.vz = 0;
  car.yawRate = 0;
  car.speed = 0;
  car.vLong = 0;
  car.vLat = 0;
  car.gLat = 0;
  car.gLong = 0;
  car.slipAngleFront = 0;
  car.slipAngleRear = 0;
  car.slipRatio = 0;
  car.lockup = 0;
  car.throttle = inp.throttle;
  car.brake = inp.brake;
  car.drs.open = false;
  car.ers.overtakeActive = false;
  steer(car, spec, input, 1, dt);
  car.rpm = computeDrive(car, spec, inp.throttle, 0, false, 1, spec.mass, dt).rpm;
  car.pitch = damp(num(car.pitch), 0, 6, dt);
  car.roll = damp(num(car.roll), 0, 6, dt);
  car.impact = decayImpact(car.impact, dt);
  car.internal.accelLong = 0;
  car.internal.accelLat = 0;
  const state = car.internal.suspension ??= initialSuspension(car, spec, env.wheelRoad, 0);
  for (let i = 0; i < 4; i++) state.wheels[i].water = env.wheelRoad.patches[i].water;
  stepHeat(car, spec, surroundings(env, 0), dt);
}

const surroundings = (env: PhysicsEnv, speed: number): Surroundings =>
  ({ trackTemp: env.trackTemp, airTemp: num(env.airTemp ?? NaN, env.trackTemp - 10), speed, airflow: speed * clamp(num(env.wake?.air ?? 1, 1), 0.5, 1) });

function decayImpact(impact: number, dt: number): number {
  const v = num(impact) * Math.exp(-5 * dt);
  return v < 1 ? 0 : v;
}

/** Downforce areas (m²) of the axles with the flap, the damage and the wake the car has now, at the floor's nominal height. */
function axleAreas({ damage, drs }: CarPhysicsState, spec: CarSpec, wake: PhysicsEnv['wake']): Pick<Hold, 'front' | 'rear'> {
  const whole = spec.downforceArea * (1 - 0.3 * clamp01(damage.floor));
  const kept = (share = 1): number => clamp(num(share, 1), 0.5, 1);
  return {
    front: whole * spec.aeroBalance * (1 - 0.6 * clamp01(damage.frontWing)) * kept(wake?.frontDownforce),
    rear: whole * (1 - spec.aeroBalance) * (drs.open ? spec.drsRearDownforceScale : 1) * (1 - 0.55 * clamp01(damage.rearWing)) * kept(wake?.rearDownforce),
  };
}

/** What road, rubber, water, discs and air give the car in this step, at `speed` (m/s, forward). */
function whatHolds(car: CarPhysicsState, spec: CarSpec, env: Pick<PhysicsEnv, 'wheelRoad' | 'wake'> & { rubber?: number }, speed: number, performance: number, wakeDrag: number): Hold {
  const { tire, damage, drs } = car;
  const { patches } = env.wheelRoad;
  const mu =
    spec.baseMu *
    spec.tyreGripScale *
    wearGrip(tire.wear) *
    (1 + 0.03 * clamp01(num(env.rubber ?? 0))) *
    (1 + (performance - 1) * 0.6) *
    (1 - SUSPENSION_GRIP_LOSS * clamp01(num(damage.suspension)));
  const four = (of: (i: number) => number): Four<number> => [of(0), of(1), of(2), of(3)];
  return {
    mu: four((i) => {
      const { surface, water } = patches[i];
      return mu * (surface === 'kerb' ? spec.kerbGrip : SURFACE_GRIP[surface]) * dampGrip(tire.compound, water / WATER.asphalt) * wheelGrip(tire, i);
    }),
    lift: four((i) => filmLift(filmUnder(tire.compound, tire.wear, patches[i].water, tyrePressure(spec, i, tire.carcass[i])), Math.abs(speed))),
    bite: four((i) => discBite(car.discs[i])),
    loose: four((i) => SURFACE_DRAG_DECEL[patches[i].surface]),
    dragArea: spec.dragArea * (drs.open ? spec.drsDragScale : 1) * (1 + 0.08 * clamp01(damage.frontWing) + 0.05 * clamp01(damage.floor)) * wakeDrag,
    ...axleAreas(car, spec, env.wake),
  };
}

/** Share of the car's dry grip that its tyres have here, over the four wheels. */
function gripUnder(car: CarPhysicsState, spec: CarSpec, { mu, lift }: Hold): number {
  const wheels = car.internal.suspension?.wheels;
  let sum = 0;
  for (let i = 0; i < 4; i++) sum += mu[i] * (wheels ? contactShare(wheels[i].load, lift[i]) : 1);
  return sum / (4 * spec.baseMu * spec.tyreGripScale);
}

/**
 * Advance one car by dt (SIM_DT). Applies assists, gearbox, ERS, DRS open/close (given car.drs.available set by the
 * runtime), aero, tyre forces, wear/temperature, fuel burn; updates pose/velocity and all derived fields.
 * Must never produce NaN/Infinity for any input in range and must be stable at 0 speed.
 */
export function stepCarPhysics(car: CarPhysicsState, spec: CarSpec, input: ControlInput, env: PhysicsEnv, dt: number): void {
  if (!(dt > 0) || !Number.isFinite(dt)) return;
  const h = Math.min(dt, 0.05);
  const saved = { x: num(car.x), y: num(car.y), z: num(car.z), yaw: wrapAngle(num(car.yaw)) };
  sanitizeState(car, spec);

  const inp = sanitizeInput(input);
  if (input.limiterToggle) car.limiter = !car.limiter;
  updateErsMode(car, input, env);
  if (car.internal.held) {
    holdStep(car, spec, input, env, inp, h);
    return;
  }

  const fx = forwardX(car.yaw), fz = forwardZ(car.yaw), rx = rightX(car.yaw), rz = rightZ(car.yaw);
  const { vx, vz } = car;
  const motion: Motion = { u: vx * fx + vz * fz, v: vx * rx + vz * rz, w: -car.yawRate, pull: car.internal.accelLong, ahead: 0, aside: 0, turn: 0 };
  const { u } = motion;

  // what the driver asks for, and the assists on his pedals
  applyBrakingAssist(env, u, inp);
  if (car.limiter) inp.throttle = Math.min(inp.throttle, clamp(((env.pitSpeedLimit ?? PIT_SPEED) - u) * 0.8, 0, 1));
  const broken = isBroken(car);
  if (broken) inp.throttle = 0;
  updateDrs(car, input, env, inp.brake);
  updateGearbox(car, spec, {
    u,
    throttleRaw: clamp01(num(input.throttle)),
    brakeRaw: clamp01(num(input.brake)),
    throttle: inp.throttle,
    brake: inp.brake,
    shiftUp: input.shiftUp,
    shiftDown: input.shiftDown,
    auto: env.assists.gearbox === 'auto',
    dt: h,
  });

  const mass = spec.mass + car.fuelKg;
  const performance = clamp(num(env.performanceScale, 1), 0.5, 1.5);
  const wakeDrag = env.wake ? clamp(num(env.wake.drag, 1), 0.5, 1.2) : 1;
  const drive = computeDrive(car, spec, inp.throttle, u, input.overtakeHeld, performance, mass, h);
  const brake = inp.brake * spec.maxBrakeForce;
  const harvest = harvestPower(car, spec, { throttle: inp.throttle, brake: inp.brake, brakeForce: brake, u });

  // the wheels turn, by the grip they stand on
  const holds = whatHolds(car, spec, env, u, performance, wakeDrag);
  const steered = car.steerAngle;
  steer(car, spec, input, gripUnder(car, spec, holds), h);

  // the car moves
  const rode = startRide(car, spec, env.wheelRoad, u, h);
  const redline = speedForRpm(spec, car.gear, spec.maxRpm);
  const work = moveCar(motion, rode, spec, {
    steer: [steered, car.steerAngle],
    drive: drive.force,
    // (its force is stated at the car's speed: what a gripping tyre's slip costs is in it already)
    at: Math.max(u, speedForRpm(spec, car.gear, drive.rpm), 1) * (1 + PEAK_SLIP_RATIO),
    redline: Math.max(redline, Math.abs(u)),
    brake,
    drag: engineBrakeForce(car, spec, inp.throttle, u) + harvest.coastDrag,
    harvest: brake > 0 ? harvest.watts : 0,
    broken: broken ? mass * BROKEN_DRAG_DECEL : 0,
    abs: env.assists.abs,
    traction: env.assists.traction,
  }, holds, h);
  settle(rode, spec, h);

  car.x += motion.ahead * fx + motion.aside * rx;
  car.z += motion.ahead * fz + motion.aside * rz;
  car.yaw = wrapAngle(car.yaw - motion.turn);
  car.yawRate = -motion.w;
  const f1x = forwardX(car.yaw), f1z = forwardZ(car.yaw), r1x = rightX(car.yaw), r1z = rightZ(car.yaw);
  car.vx = motion.u * f1x + motion.v * r1x;
  car.vz = motion.u * f1z + motion.v * r1z;

  // what is read off it
  const ax = clamp((car.vx - vx) / h, -80, 80);
  const az = clamp((car.vz - vz) / h, -80, 80);
  const it = car.internal;
  it.accelLong = damp(it.accelLong, ax * f1x + az * f1z, 15, h);
  it.accelLat = damp(it.accelLat, ax * r1x + az * r1z, 15, h);
  it.spin = damp(it.spin, work.spinning, 10, h);
  it.odometer += Math.abs(motion.u) * h;
  it.icePowerW = drive.iceW;
  refreshDerived(car);
  car.gLong = it.accelLong / G;
  car.gLat = it.accelLat / G;
  car.rpm = damp(car.rpm, drive.rpm, 30, h);
  const { wheels } = rode.state;
  // (at a walking pace a slip angle says nothing)
  const rolls = clamp01((car.speed - 1.5) / 1.5), told = rolls * rolls * (3 - 2 * rolls);
  const cos = Math.cos(car.steerAngle), sin = Math.sin(car.steerAngle), nose = motion.v + motion.w * spec.cgToFront;
  car.slipAngleFront = told * Math.atan2(cos * nose - sin * motion.u, Math.max(Math.abs(cos * motion.u + sin * nose), 0.5));
  car.slipAngleRear = told * Math.atan2(motion.v - motion.w * spec.cgToRear, Math.max(Math.abs(motion.u), 0.5));
  car.slipRatio = Math.abs(motion.u) > 1 ? clamp((wheels[2].slip + wheels[3].slip) / 2, -1, 1) : 0;
  car.lockup = damp(car.lockup, work.locked, 15, h);
  car.wheelSpin = (wheels[0].spin + wheels[1].spin) / 2;
  car.impact = decayImpact(car.impact, h);
  car.throttle = inp.throttle;
  car.brake = inp.brake;
  car.ers.overtakeActive = drive.overtakeActive;

  // and what it cost
  const rolled = Math.abs(motion.u);
  for (const wheel of wheels) wheel.spray = sprayOf(wheel, motion.u);
  stepHeat(car, spec, surroundings(env, rolled), h, { rubbed: work.rubbed, braked: work.braked, wheels });
  const depth = (wheels[0].water + wheels[1].water + wheels[2].water + wheels[3].water) / 4;
  updateTyre(car.tire, work.rubbed, rolled, depth, spec.tyreWearScale, env.wearMultiplier, h);
  const fuelUse = FUEL_PER_JOULE * drive.iceW * h * Math.max(0, num(env.fuelMultiplier, 1));
  car.fuelKg = Math.max(0, car.fuelKg - fuelUse);
  applyErsEnergy(car, spec, drive.ersW, harvest.watts, h);

  if (!isStateFinite(car)) restoreSafe(car, saved);
}

/** How fast (1/s) the push sideways on a car that somebody else drives follows the turn it is told. */
const PATH_RATE = 10;

/**
 * The up and down alone of a car that somebody else drives (online: every other one), from its place, speed and motion: how its
 * body, wheels and plank meet the road here. `accel` (m/s²) along its way, `turn` (rad/s) of its course to the left.
 */
export function rideAlong(car: CarPhysicsState, spec: CarSpec, { wheelRoad, wake }: Pick<PhysicsEnv, 'wheelRoad' | 'wake'>, accel: number, turn: number, dt: number): void {
  const { speed, internal } = car;
  const rode = startRide(car, spec, wheelRoad, speed, dt);
  const { mass } = rode;
  const holds = whatHolds(car, spec, { wheelRoad, wake }, speed, 1, 1);
  // Its tyres push it sideways, so by no more than the load on them lets them: a car on two wheels comes down again. (The host
  // tells the turn of the car itself, which twitches on the bumps of the road: its path does not.)
  const most = rode.state.wheels.reduce((sum, { load }, i) => sum + holds.mu[i] * loadGrip(load) * contactShare(load, holds.lift[i]), 0) / mass;
  internal.accelLat = clamp(damp(internal.accelLat, -speed * turn, PATH_RATE, dt), -most, most);
  const h = dt / SUBSTEPS;
  for (let n = 0; n < SUBSTEPS; n++) {
    const [front, rear] = pressOfAir(rode, spec, holds, speed, 0);
    press(rode, front, rear, h);
    // (the forces at the road hold it on a slope, too)
    ride(rode, spec, front, rear, mass * (accel + G * wheelRoad.grade), mass * (internal.accelLat + G * wheelRoad.crossGrade), h);
  }
  settle(rode, spec, dt);
  for (const wheel of rode.state.wheels) {
    wheel.omega = speed / spec.wheelRadius;
    wheel.spin += wheel.omega * dt;
    wheel.spray = sprayOf(wheel, speed);
  }
}

/** Replace non-finite scalar state with safe values before integrating. */
function sanitizeState(car: CarPhysicsState, spec: CarSpec): void {
  car.yaw = wrapAngle(num(car.yaw));
  car.vx = num(car.vx);
  car.vz = num(car.vz);
  car.yawRate = clamp(num(car.yawRate), -6, 6);
  car.steerAngle = clamp(num(car.steerAngle), -spec.maxSteer, spec.maxSteer);
  car.rpm = clamp(num(car.rpm, spec.idleRpm), 0, spec.maxRpm * 1.05);
  car.fuelKg = clamp(num(car.fuelKg), 0, Math.max(spec.fuelCapacity, 0));
  car.wheelSpin = num(car.wheelSpin);
  car.lockup = clamp01(num(car.lockup));
  car.pitch = num(car.pitch);
  car.roll = num(car.roll);
  car.ers.charge = clamp01(num(car.ers.charge));
  const g = Math.round(num(car.gear));
  car.gear = clamp(g, -1, spec.gearRatios.length);
  const it = car.internal;
  it.accelLong = clamp(num(it.accelLong), -80, 80);
  it.accelLat = clamp(num(it.accelLat), -80, 80);
  it.spin = clamp01(num(it.spin));
  it.shiftTimer = clamp(num(it.shiftTimer), 0, 1);
  it.shiftCooldown = clamp(num(it.shiftCooldown), 0, 1);
  it.brakeHoldTime = clamp(num(it.brakeHoldTime), 0, 10);
  it.odometer = num(it.odometer);
}

function isStateFinite(car: CarPhysicsState): boolean {
  const vals = [
    car.x, car.z, car.yaw, car.vx, car.vz, car.yawRate, car.speed, car.vLong, car.vLat, car.steerAngle, car.rpm,
    car.wheelSpin, car.gLat, car.gLong, car.pitch, car.roll, car.slipAngleFront, car.slipAngleRear, car.slipRatio,
    car.lockup, car.fuelKg, car.tire.wear, car.ers.charge, car.ers.deployedLap, car.ers.harvestedLap,
    car.internal.accelLong, car.internal.accelLat, ...car.tire.tread, ...car.tire.carcass, ...car.tire.graining, ...car.tire.blistering, ...car.discs,
  ];
  for (const v of vals) if (!Number.isFinite(v)) return false;
  return true;
}

/** Last-resort recovery: back to the pre-step pose at rest with neutral telemetry. */
function restoreSafe(car: CarPhysicsState, saved: { x: number; y: number; z: number; yaw: number }): void {
  car.x = saved.x;
  car.y = saved.y;
  car.z = saved.z;
  car.yaw = saved.yaw;
  car.vx = 0;
  car.vz = 0;
  car.yawRate = 0;
  car.speed = 0;
  car.vLong = 0;
  car.vLat = 0;
  car.gLat = 0;
  car.gLong = 0;
  car.pitch = 0;
  car.roll = 0;
  car.slipAngleFront = 0;
  car.slipAngleRear = 0;
  car.slipRatio = 0;
  car.lockup = 0;
  car.steerAngle = num(car.steerAngle);
  car.rpm = num(car.rpm, 4000);
  car.wheelSpin = num(car.wheelSpin);
  car.fuelKg = Math.max(0, num(car.fuelKg));
  for (const temps of [car.tire.tread, car.tire.carcass, car.discs]) temps.forEach((t, i) => { temps[i] = num(t, 60); });
  for (const share of [car.tire.graining, car.tire.blistering]) share.forEach((x, i) => { share[i] = clamp01(num(x)); });
  car.tire.wear = clamp01(num(car.tire.wear));
  car.ers.charge = clamp01(num(car.ers.charge));
  car.ers.deployedLap = num(car.ers.deployedLap);
  car.ers.harvestedLap = num(car.ers.harvestedLap);
  const it = car.internal;
  if (it.suspension) delete it.suspension;
  it.accelLong = 0;
  it.accelLat = 0;
}
