/**
 * Car specification: builds CarSpec from team ratings + setup, plus static capability helpers
 * (steering map, power curve, lateral/braking limits) shared by the physics step and the AI.
 */
import type { CarPartGains, CarPartId, CarSetup, CarSpec, TeamDef } from '../core/types';
import { AIR_DENSITY, clamp, clamp01 } from '../core/math';
import { DEFAULT_SETUP } from '../core/defaults';
import { MEDIUM_TRIM, wingAero, type CircuitTrim } from './trim';

/** Max rate the wheel angle can change (rad/s). AI: the applied angle moves toward the target by STEER_RATE·dt per step. */
export const STEER_RATE = 1.6;
/** Speed (m/s) at which half of the steering lock's speed-dependent part is gone (with the steering assist: sooner). */
export const STEER_SPEED_REF = 24;
export const STEER_SPEED_REF_ASSIST = 20;
/** Share of the lock left at any speed: with the angle a flat-out bend takes, full lock reaches the front tyres' peak. */
export const STEER_LOCK_FLOOR = 0.11;
/** Anti-roll bars, front and rear (N per m of difference between the two wheels' travel, per N/m of corner spring). */
export const ANTI_ROLL = { front: 0.4, rear: 0.08 } as const;
/**
 * Where the plank's titanium skids meet the road first: metres ahead of the centre of mass. The plank reaches from 430 mm behind
 * the front axle to 600 mm ahead of the rear one (technical regulations 3.5.9); one skid sits behind its front, one at its tail.
 */
export const SKIDS = [1.28, -0.98] as const;/** Share of the lateral load transfer the front axle takes with those bars. */
export const FRONT_ROLL_SHARE = (0.5 + ANTI_ROLL.front) / (1 + ANTI_ROLL.front + ANTI_ROLL.rear);
/** Nominal fuel load (kg) used for capability estimates. */
export const NOMINAL_FUEL_KG = 50;
/** Racing-pace fuel use of a 640 kW power unit (kg/km); scales with ICE power. */
export const FUEL_KG_PER_KM_REF = 0.33;
/** Max front slip angle (rad) the steering can command beyond the zero-slip direction (tyre peak ≈ 0.1 rad). */
export const FRONT_SLIP_STEER_CAP = 0.12;
/** Speed (m/s) above which the front-slip steering cap applies (low-speed manoeuvres keep full lock). */
export const FRONT_SLIP_CAP_SPEED = 6;
/**
 * Limited-slip differential: force (N at the tread) it moves from the faster to the slower rear wheel, a base plus a
 * share of the drive between the open and the locked end of the setting, in full from about LOCK_SLIP m/s between them.
 */
const LOCK_BASE = 200;
const LOCK_SHARE = { open: 0.05, locked: 0.4 };
const LOCK_SLIP = 1;
const ICE_REF_POWER = 640_000;

/** The one car every team builds (DRS era, before ratings and setup). */
const BASE = {
  mass: 800,
  length: 5.6,
  width: 2.0,
  wheelbase: 3.6,
  trackWidth: 1.6,
  icePower: 640_000,
  ersPower: 120_000,
  batteryCapacity: 4_000_000,
  ersHarvestBrake: 120_000,
  ersHarvestThrottle: 40_000,
  fuelCapacity: 110,
  /** wheel speed (m/s) at maxRpm in 1st..8th */
  gearTopSpeeds: [26, 37, 47, 57, 67, 77, 88, 101],
  // rear-flap DRS: ~half of the rear wing's drag share, slight rear downforce loss
  drsDragScale: 0.865,
  drsRearDownforceScale: 0.85,
};

const finiteOr = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);

/** Axles relative to the centre of gravity. Shared by the contact patches and native wheel pivots. */
export function axleGeometry() {
  const { wheelbase, trackWidth, width } = BASE;
  const cgToRear = 0.45 * wheelbase;
  return { wheelbase, trackWidth, width, cgToRear, cgToFront: wheelbase - cgToRear };
}

/**
 * Build static car parameters from team ratings and setup. `parts` = season-mode part development
 * (meta/development.ts, each gain 0..5); no / zero gains leave the spec exactly as the ratings + setup produce it.
 * `trim` = what the circuit asks for (trim.ts circuitTrim).
 */
export function createCarSpec(team: Pick<TeamDef, 'rating' | 'dirtyAir' | 'drag'>, setup: CarSetup, parts: CarPartGains = {}, trim: CircuitTrim = MEDIUM_TRIM): CarSpec {
  const rate = (r: number): number => clamp(finiteOr(r, 0.9), 0.5, 1.05);
  const aero = rate(team.rating.aero);
  const power = rate(team.rating.power);
  const chassis = rate(team.rating.chassis);
  // ±~10 % impact damage around the field average (the reliability part scales it further below)
  const reliability = clamp(finiteOr(team.rating.reliability, 0.93), 0.5, 1.05);
  const g = (part: CarPartId): number => clamp(finiteOr(parts?.[part] ?? 0, 0), 0, 5);

  const s = (key: keyof CarSetup, lo: number, hi: number): number => clamp(finiteOr(setup[key], DEFAULT_SETUP[key]), lo, hi);
  const fw = s('frontWing', 0, 50);
  const rw = s('rearWing', 0, 50);
  const diff = s('diffOnThrottle', 10, 100);
  const bias = s('brakeBias', 50, 70);
  const susp = s('suspension', 1, 11);
  const ride = s('rideHeight', 1, 11);
  const press = s('tyrePressure', 1, 11);
  const dSusp = susp - DEFAULT_SETUP.suspension;
  const dRide = ride - DEFAULT_SETUP.rideHeight;
  const dPress = press - DEFAULT_SETUP.tyrePressure;

  // Aero: the circuit's wings (trim.ts); each slider moves its axle's downforce ±10 % around them, at about the same
  // drag per downforce as from one circuit's level to the next, three quarters of it on the rear wing.
  // Part development: front wing adds front-axle load (balance moves forward), rear wing trades a little rear load
  // for less drag, the floor scales both axles.
  const neutralBalance = 0.44;
  const frontDf = neutralBalance * (1 + 0.004 * (fw - 25)) * (1 + 0.016 * g('frontWing'));
  const rearDf = (1 - neutralBalance) * (1 + 0.004 * (rw - 25)) * (1 + 0.005 * g('rearWing'));
  const wingDf = frontDf + rearDf;
  const aeroEff = 1 - 0.6 * (1 - aero);
  const base = wingAero(trim.wing);
  const downforceArea = base.downforceArea * wingDf * aeroEff * (1 + 0.01 * g('floor'));
  const dragArea =
    (base.dragArea + 0.0017 * (fw - 25) + 0.0051 * (rw - 25)) * (1 - 0.004 * dRide) * (1 + 0.3 * (1 - aero)) * (1 - 0.008 * g('rearWing'));

  const { wheelbase, cgToRear, cgToFront } = axleGeometry();
  const mass = BASE.mass - 2 * g('weight');
  const nominalMass = mass + NOMINAL_FUEL_KG;

  const powerScale = 1 - 0.5 * (1 - power);
  const wheelRadius = 0.36;
  const maxRpm = 12_500;
  const finalDrive = 3.0;
  const engineOmegaMax = (maxRpm * 2 * Math.PI) / 60;
  const gearRatios = BASE.gearTopSpeeds.map((v) => (engineOmegaMax * wheelRadius) / (finalDrive * v));

  return {
    mass,
    length: BASE.length,
    width: BASE.width,
    wheelbase,
    cgToFront,
    cgToRear,
    trackWidth: BASE.trackWidth,
    wheelRadius,
    gearRatios,
    finalDrive,
    idleRpm: 4000,
    maxRpm,
    shiftRpm: 11_800,
    icePower: BASE.icePower * powerScale * (1 + 0.012 * g('powerUnit')),
    ersPower: BASE.ersPower * (0.97 + 0.03 * power) * (1 + 0.03 * g('ers')),
    batteryCapacity: BASE.batteryCapacity,
    dragArea: dragArea * clamp(finiteOr(team.drag ?? 1, 1), 0.8, 1.2),
    downforceArea,
    aeroBalance: clamp(frontDf / wingDf, 0.3, 0.6),
    fuelCapacity: BASE.fuelCapacity,
    maxSteer: 0.42,
    cgHeight: 0.3,
    yawInertia: nominalMass * cgToFront * cgToRear * 0.385, // 1050 kg·m²: the engine and tanks sit at the middle
    baseMu: 2.0 * trim.grip * (1 - 0.15 * (1 - chassis)) * (1 + 0.004 * g('suspension')),
    rearGrip: 1.1,
    diffLock: clamp01((diff - 10) / 90),
    brakeBias: bias / 100,
    maxBrakeForce: 42_000 * (1 + 0.006 * g('brakes')),
    brakeGrip: 1 + 0.006 * g('brakes'),
    rollingResistance: 0.011 * (1 - 0.03 * dPress),
    drivetrainEfficiency: 0.94 + 0.004 * g('gearbox'),
    peakSlipAngle: 0.1 / (1 + 0.02 * dSusp),
    rideHeight: 0.027 + 0.003 * ride,
    springRate: 200_000 * (1 + 0.04 * dSusp),
    kerbGrip: clamp(clamp(0.92 - 0.012 * dSusp + 0.006 * dRide, 0.8, 0.98) + 0.01 * g('suspension'), 0.8, 0.98),
    tyrePressure: [23 + 0.4 * dPress, 21 + 0.4 * dPress],
    tyreHeatScale: 1 + 0.03 * dPress,
    tyreWearScale: (1 + 0.03 * dPress) * (1 - 0.02 * g('suspension')),
    tyreGripScale: 1 - 0.006 * dPress,
    drsDragScale: BASE.drsDragScale,
    drsRearDownforceScale: BASE.drsRearDownforceScale,
    ersHarvestBrake: BASE.ersHarvestBrake * (1 + 0.03 * g('ers')) * (1 + 0.02 * g('brakes')),
    ersHarvestThrottle: BASE.ersHarvestThrottle * (1 + 0.03 * g('ers')),
    launchRpm: 8500,
    reverseRatio: gearRatios[0] ?? 6,
    damageScale: clamp(clamp(1 + (0.93 - reliability) * 3, 0.75, 1.3) * (1 - 0.04 * g('reliability')), 0.6, 1.3),
    dirtyAir: clamp(finiteOr(team.dirtyAir ?? 1, 1), 0, 2),
  };
}

/** Expected fuel use (kg) per km at racing pace — used to fuel cars for a race distance. */
export function fuelPerKm(spec: CarSpec): number {
  const p = Number.isFinite(spec.icePower) && spec.icePower > 0 ? spec.icePower : ICE_REF_POWER;
  // smaller engines run a larger share of the lap at full load: sub-linear scaling (fit to simulated laps)
  return FUEL_KG_PER_KM_REF * Math.pow(p / ICE_REF_POWER, 0.84);
}

/** Overall engine→wheel ratio for a gear (-1 = reverse). 0 for neutral / invalid. */
export function totalRatio(spec: CarSpec, gear: number): number {
  if (gear === -1) return spec.reverseRatio * spec.finalDrive;
  if (gear < 1) return 0;
  const idx = Math.min(Math.round(gear), spec.gearRatios.length) - 1;
  const r = spec.gearRatios[idx];
  return r !== undefined && r > 0 ? r * spec.finalDrive : 0;
}

/** Speed (m/s, ≥ 0) for display/AI at an rpm in a gear (reverse returns the backwards speed magnitude, neutral 0). */
export function speedForRpm(spec: CarSpec, gear: number, rpm: number): number {
  const ratio = totalRatio(spec, gear);
  if (ratio <= 0 || !Number.isFinite(rpm)) return 0;
  return (Math.max(0, rpm) * 2 * Math.PI * spec.wheelRadius) / (60 * ratio);
}

/** Engine rpm the wheels impose at forward speed `u` in a gear (no clutch slip). */
export function rpmForSpeed(spec: CarSpec, gear: number, u: number): number {
  const ratio = totalRatio(spec, gear);
  if (ratio <= 0 || spec.wheelRadius <= 0) return 0;
  return ((Math.abs(u) / spec.wheelRadius) * ratio * 60) / (2 * Math.PI);
}

/** Normalised ICE power curve (0..1) at an rpm: rises from idle, flat peak ≈ 85–96 % of maxRpm. */
export function powerCurve(spec: CarSpec, rpm: number): number {
  const n = clamp(rpm / spec.maxRpm, 0, 1.05);
  if (n <= 0.88) {
    const t = clamp((n - 0.3) / 0.58, 0, 1);
    return 0.35 + 0.65 * Math.sin((Math.PI / 2) * t);
  }
  const over = n - 0.88;
  return clamp(1 - 0.5 * over * over, 0, 1);
}

/** Lock reduction with speed: full lock at rest, down to STEER_LOCK_FLOOR of it (assist: sooner). */
export function steerSpeedScale(speed: number, steeringAssist = false): number {
  const ref = steeringAssist ? STEER_SPEED_REF_ASSIST : STEER_SPEED_REF;
  const v = Math.abs(finiteOr(speed, 0)) / ref;
  return STEER_LOCK_FLOOR + (1 - STEER_LOCK_FLOOR) / (1 + v * v);
}

/** Wheel angle (rad, + right) commanded by a steer input at a speed (before the rate limit). */
export function steerAngleForInput(spec: CarSpec, speed: number, steer: number, steeringAssist = false): number {
  return clamp(finiteOr(steer, 0), -1, 1) * spec.maxSteer * steerSpeedScale(speed, steeringAssist);
}

/** Inverse of steerAngleForInput: steer input (clamped to [-1, 1]) that commands wheel angle `angle` at `speed`. */
export function steerInputForAngle(spec: CarSpec, speed: number, angle: number, steeringAssist = false): number {
  const maxAngle = spec.maxSteer * steerSpeedScale(speed, steeringAssist);
  if (!(maxAngle > 1e-6) || !Number.isFinite(angle)) return 0;
  return clamp(angle / maxAngle, -1, 1);
}

/** Locking force of the differential per m/s of tread speed between the rear wheels (N·s/m), at that difference `gap` and drive (N). */
export function lockStiffness(spec: CarSpec, gap: number, drive: number): number {
  const force = LOCK_BASE + (LOCK_SHARE.open + (LOCK_SHARE.locked - LOCK_SHARE.open) * spec.diffLock) * Math.abs(drive);
  return force / Math.sqrt(LOCK_SLIP * LOCK_SLIP + gap * gap);
}

/** Aero downforce (N) at forward speed `speed` for this spec (no DRS, no damage), the floor at its nominal height (aero.ts). */
export function downforceAt(spec: CarSpec, speed: number): number {
  const v = finiteOr(speed, 0);
  return 0.5 * AIR_DENSITY * spec.downforceArea * v * v;
}
