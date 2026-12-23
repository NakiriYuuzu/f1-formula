/**
 * Vehicle physics (owner: physics agent). Pure logic — must NOT import three.js or the track module.
 * Exported signatures are a CONTRACT: keep them (you may add exports / optional params).
 *
 * Race-start protocol (runtime):
 *   1. Grid cars: createCarPhysics(pose, compound, fuel, spec, 'grid') → gear 0 (N), internal.held = true.
 *      While held, stepCarPhysics keeps the car pinned (zero velocity, pose untouched) but rpm follows the throttle.
 *   2. Lights out: setCarHeld(car, false). The car stays in N (and at rest) until the first step with
 *      throttle > 0.05 (or a shift-up), which engages 1st and launches with clutch slip.
 *   setCarHeld(car, true) may also be used to pin a car during a pit stop (gear is kept).
 */
import type { CarPhysicsState, CarSpec, TireCompound, TireState } from '../core/types';
import { clamp, wrapAngle } from '../core/math';
import { DISCS_GRID, DISCS_WARM } from './heat';
import { COMPOUND_PARAMS } from './tyres';

export {
  createCarSpec,
  fuelPerKm,
  speedForRpm,
  rpmForSpeed,
  totalRatio,
  powerCurve,
  steerInputForAngle,
  steerAngleForInput,
  steerSpeedScale,
  downforceAt,
  STEER_RATE,
  STEER_SPEED_REF,
  STEER_SPEED_REF_ASSIST,
  NOMINAL_FUEL_KG,
  FUEL_KG_PER_KM_REF,
} from './spec';
export { maxLateralAccel, maxBrakeDecel, maxCornerSpeed, MAX_CORNER_SPEED } from './limits';
export { circuitTrim } from './trim';
export { tyreGrip, wetGrip, dampGrip, temperatureGrip, wearGrip, rubberGrip, COMPOUND_PARAMS, SURFACE_GRIP, SURFACE_DRAG_DECEL } from './tyres';
export { MID_STOP, brakeBite, seenWork, stepHeat, tyrePressure } from './heat';
export { filmUnder } from './film';
export { stepCarPhysics, isBroken, rideAlong } from './step';
export { SUBSTEPS } from './body';
export { PLANK_FRICTION } from './suspension';
export { collideWithBarrier, collideCars, liftWheel, applyImpactDamage, contactCorner, isFrontalContact } from './collision';
export { REVERSE_HOLD_TIME, REVERSE_MAX_SPEED, SHIFT_TIME, assistedErsMode, nextErsMode } from './powertrain';

/** 'running' = 1st gear, free to move; 'grid' = neutral and held until setCarHeld(car, false). */
export type CarStartMode = 'running' | 'grid';

/** Fresh physics state at a pose, stationary, in 1st gear (or neutral + held before a race start: startMode 'grid'). */
export function createCarPhysics(
  pose: { x: number; y: number; z: number; yaw: number },
  compound: TireCompound,
  fuelKg: number,
  spec: CarSpec,
  startMode: CarStartMode = 'running',
): CarPhysicsState {
  const fin = (v: number): number => (Number.isFinite(v) ? v : 0);
  const grid = startMode === 'grid';
  return {
    x: fin(pose.x),
    y: fin(pose.y),
    z: fin(pose.z),
    yaw: wrapAngle(fin(pose.yaw)),
    pitch: 0,
    roll: 0,
    vx: 0,
    vz: 0,
    yawRate: 0,
    speed: 0,
    vLong: 0,
    vLat: 0,
    steerAngle: 0,
    throttle: 0,
    brake: 0,
    gear: grid ? 0 : 1,
    rpm: spec.idleRpm,
    wheelSpin: 0,
    slipAngleFront: 0,
    slipAngleRear: 0,
    slipRatio: 0,
    lockup: 0,
    gLat: 0,
    gLong: 0,
    tire: newTyres(compound),
    discs: grid ? [DISCS_GRID, DISCS_GRID, DISCS_GRID, DISCS_GRID] : [DISCS_WARM, DISCS_WARM, DISCS_WARM, DISCS_WARM],
    fuelKg: clamp(fin(fuelKg), 0, Math.max(0, spec.fuelCapacity)),
    ers: { charge: 1, mode: 'medium', deployedLap: 0, harvestedLap: 0, overtakeAvailable: false, overtakeActive: false },
    drs: { eligible: false, available: false, open: false },
    damage: { frontWing: 0, rearWing: 0, floor: 0, suspension: 0 },
    damageCorner: 0,
    limiter: false,
    impact: 0,
    surface: 'asphalt',
    trackIndex: 0,
    s: 0,
    lateral: 0,
    internal: {
      wreck: null,
      held: grid,
      shiftTimer: 0,
      shiftCooldown: 0,
      brakeHoldTime: 0,
      revDriven: false,
      revArmed: false,
      accelLong: 0,
      accelLat: 0,
      spin: 0,
      odometer: 0,
      ersDeployW: 0,
      ersHarvestW: 0,
      icePowerW: 0,
    },
  };
}

/** Pin (held = true) or release a car. Holding zeroes its velocity; releasing keeps the current gear (N on the grid). */
export function setCarHeld(car: CarPhysicsState, held: boolean): void {
  car.internal.held = held;
  // (one off its wheels comes to rest by itself: wreck.ts)
  if (held && !car.internal.wreck) {
    if (car.internal.suspension) delete car.internal.suspension;
    car.vx = 0;
    car.vz = 0;
    car.yawRate = 0;
    car.speed = 0;
    car.vLong = 0;
    car.vLat = 0;
    car.drs.open = false;
  }
}

/** True while the runtime holds the car (grid / pit stop). */
export function isCarHeld(car: CarPhysicsState): boolean {
  return car.internal.held;
}

/** A new set out of its blankets. */
function newTyres(compound: TireCompound): TireState {
  const t = COMPOUND_PARAMS[compound].blanketTemp;
  return { compound, wear: 0, tread: [t, t, t, t], carcass: [t, t, t, t], graining: [0, 0], blistering: [0, 0], laps: 0 };
}

/** Bring a set to one temperature all through (a flying start comes with warm tyres). */
export function warmTyres(tire: TireState, temp: number): void {
  tire.tread.fill(temp);
  tire.carcass.fill(temp);
}

/** Fit a new set of tyres (wear 0, warm-ish blanket temp) and optionally repair the wings and floor (a pit stop only
 * straightens a bent suspension partly: race/pitlane.ts). */
export function fitTyres(car: CarPhysicsState, compound: TireCompound, repair: boolean): void {
  car.tire = newTyres(compound);
  if (repair) {
    car.damage.frontWing = 0;
    car.damage.rearWing = 0;
    car.damage.floor = 0;
  }
}
