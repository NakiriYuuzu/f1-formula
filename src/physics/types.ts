/**
 * Physics-owned types (owner: physics agent). Fields listed here are relied on by other modules —
 * they may be ADDED to but never removed/renamed. Plain data only (CarSpec and PhysicsInternal live in WorldState).
 */
import type { SurfaceKind } from '../core/types';
import type { Four, Wheel } from '../supernova/contract';
import type { Wreck } from './wreck';

export interface WheelRoad {
  grade: number;
  crossGrade: number;
  /** `height` (m) over the plane of the road under the car */
  patches: Four<{ surface: SurfaceKind; height: number; water: number }>;
  /** how fast the road under the front and the rear axle bends the car's way up (m/s²; negative over a crest); absent: level */
  bend?: readonly [number, number];
  /** height (m) of the road over that plane under the front and the rear skids of the plank; absent: 0 */
  skids?: readonly [number, number];
}

export interface Suspension {
  heave: number;
  heaveRate: number;
  pitchRate: number;
  rollRate: number;
  wheels: Four<Wheel>;
  /** force (N) of the road on the plank's front and rear skids, over the last step; absent: none */
  skid?: [number, number];
}

/** Static per-car parameters, produced by createCarSpec(). */
export interface CarSpec {
  /** dry mass incl. driver (kg), excludes fuel */
  mass: number;
  /** overall dimensions (m) — used by renderer, collisions, AI spacing */
  length: number;
  width: number;
  wheelbase: number;
  /** distance from CG to front / rear axle (m) */
  cgToFront: number;
  cgToRear: number;
  trackWidth: number;
  wheelRadius: number;
  /** forward gear ratios, index 0 = 1st gear (length = gear count, 8) */
  gearRatios: number[];
  finalDrive: number;
  idleRpm: number;
  maxRpm: number;
  /** rpm where the shift lights start / auto gearbox upshifts */
  shiftRpm: number;
  /** combustion engine peak power (W) */
  icePower: number;
  /** ERS-K max deployment (W) */
  ersPower: number;
  /** battery energy (J) */
  batteryCapacity: number;
  /** drag area Cd*A (m²) */
  dragArea: number;
  /** downforce area Cl*A (m²) at the floor's nominal height (aero.ts) */
  downforceArea: number;
  /** fraction of downforce on the front axle */
  aeroBalance: number;
  fuelCapacity: number;
  /** max steering angle at the wheels (rad) */
  maxSteer: number;

  // ── physics-owned extensions (read-only for other modules) ──
  /** CG height (m), used for longitudinal load transfer */
  cgHeight: number;
  /** yaw moment of inertia (kg·m²) at mass + 50 kg fuel */
  yawInertia: number;
  /** dry peak friction coefficient of a tyre at LOAD_REF (tyreForce.ts), fresh soft at optimal temperature (team chassis rating applied) */
  baseMu: number;
  /** cornering grip of the wider rear tyres over the front ones */
  rearGrip: number;
  /** slip angle (rad) of the tyres' peak cornering force */
  peakSlipAngle: number;
  /** height (m) of the floor over the road at rest */
  rideHeight: number;
  /** rate (N/m) of the spring at each wheel */
  springRate: number;
  /** 0..1 on-throttle differential lock (setup diffOnThrottle mapped) */
  diffLock: number;
  /** fraction of brake force on the front axle (0.5..0.7) */
  brakeBias: number;
  /** total brake force at full pedal (N) */
  maxBrakeForce: number;
  /**
   * Braking limit of the tyres as a multiple of their grip (brakes part: 1 + 0.006 per gain; 1 = undeveloped): ABS
   * caps, the lock-up threshold and the friction circle measure braking against fmax × brakeGrip.
   */
  brakeGrip: number;
  /** rolling resistance coefficient (× total normal load) */
  rollingResistance: number;
  /** engine/gearbox → wheel efficiency */
  drivetrainEfficiency: number;
  /** grip multiplier on kerbs (setup dependent, ≈ 0.92) */
  kerbGrip: number;
  /** tyre pressure (psi) of the front and rear pair, set at the temperature of the blankets */
  tyrePressure: readonly [number, number];
  /** multiplier on tyre heating, wear and grip from setup (tyre pressure) */
  tyreHeatScale: number;
  tyreWearScale: number;
  tyreGripScale: number;
  /** DRS open: drag and rear downforce multipliers */
  drsDragScale: number;
  drsRearDownforceScale: number;
  /** ERS harvest limits (W): under braking / coasting, and "free" on-throttle harvest */
  ersHarvestBrake: number;
  ersHarvestThrottle: number;
  /** clutch-slip launch rpm (1st gear from standstill) */
  launchRpm: number;
  /** gear ratio used in reverse */
  reverseRatio: number;
  /** impact-damage multiplier from the team's reliability rating (sturdier parts take less damage) */
  damageScale: number;
  /** share of the field's normal downforce loss in dirty air (1 = normal), read by race/wake.ts */
  dirtyAir: number;
}

/** Physics-private per-car integration state (plain data). Other modules: read-only, except via the exported helpers. */
export interface PhysicsInternal {
  /** Body motion relative to the local road plane, and wheel state for deterministic rewind. */
  suspension?: Suspension;
  /** the car is off its wheels (wreck.ts; kept while it lies where it stopped), null = it drives */
  wreck: Wreck | null;
  /** runtime hold (grid before lights out / pit stop): car is pinned in place, engine may rev */
  held: boolean;
  /** remaining gear-change time (s); drive torque is cut while > 0 */
  shiftTimer: number;
  /** auto gearbox: minimum time (s) before the next automatic shift */
  shiftCooldown: number;
  /** time (s) the brake has been held at standstill (reverse engagement) */
  brakeHoldTime: number;
  /** reverse: throttle has been used in R since engaging it */
  revDriven: boolean;
  /** reverse: throttle released at standstill after reversing — next throttle press selects 1st */
  revArmed: boolean;
  /** filtered body accelerations (m/s²) used for load transfer and g readouts */
  accelLong: number;
  accelLat: number;
  /** 0..1 smoothed rear wheel-spin intensity */
  spin: number;
  /** distance driven (m) */
  odometer: number;
  /** last-step ERS deployment / harvest power (W) — telemetry */
  ersDeployW: number;
  ersHarvestW: number;
  /** last-step ICE power used (W) — telemetry / fuel */
  icePowerW: number;
}
