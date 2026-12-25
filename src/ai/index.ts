/**
 * AI drivers (owner: race/AI agent). Pure logic — must NOT import three.js.
 * createAIState builds the plain-data brain; computeAIInput drives (racing line, racecraft, speed control);
 * decidePitStop is the strategy hook the race runtime calls for AI cars.
 */
import type { AIState, BuiltTrack, CarEntry, ControlInput, DriverDef, WorldState } from '../core/types';
import { clamp, clamp01, nextRandom } from '../core/math';
import { driveAI } from './controller';
import {
  ONE_LAP_QUALI,
  ONE_LAP_RACE,
  RACE_FORM,
  STARTS_REACTION,
  fitStyle,
  kerbSkill,
  paceParams,
  raceFormRange,
  racecraftSkill,
  skillBlend,
  styleFactors,
  trailBraking,
  tyreWearFactor,
} from './pace';
import { driverStyle } from './personality';

export type { AIMode, AIPaceMode, AIMistake, AIAttackPhase, AIPitCall } from './types';
export { neutralInput, lookaheadDistance, steerTo, steerToward, pursuitAngle, carCondition, carGripScale } from './controller';
export {
  paceParams,
  wetPaceFactor,
  wetBrakeFactor,
  wetTechnique,
  wetMistakeFactor,
  trailBraking,
  kerbSkill,
  difficulty01,
  aiCarTeam,
  AI_CAR_GAP,
  limitShare,
  highSpeedMargin,
  tyreWearFactor,
  ONE_LAP_QUALI,
  ONE_LAP_RACE,
  STARTS_REACTION,
  RACE_FORM,
  DIFFICULTY_MAX,
  PACE_MODE_FACTOR,
  TRAIL_MAX,
  raceFormRange,
  styleFactors,
  fitStyle,
  racecraftSkill,
  type PaceParams,
  type StyleFactors,
} from './pace';
export { driverStyle, type DriverStyle } from './personality';
export { capability, cornerSpeed, brakingDecel, targetSpeedAt, lineCurvatureAt, kerbLineAt, kerbReachAt, rejoinSpeed, KERB_REACH, PATH_EDGE_MARGIN, PIT_LINE_UP, SPEED_CAP, type Capability } from './profile';
export { naturalMistakeChance, drawNaturalMistake, pitExitSpeed } from './controller';
export {
  decidePitStop,
  chooseDryCompound,
  weatherCompound,
  wearPerLap,
  isDry,
  planRace,
  reviewPlayer,
  updatePlans,
  tyreLapFactor,
  PIT_WEAR,
  FINISH_WEAR,
  CLIFF_WEAR,
  GRIP_SENSITIVITY,
  YIELD_TIME,
  type StrategyContext,
  type PlanInput,
  type PlanResult,
  type RacePlan,
} from './strategy';
export { aiPlan, planStopMade, planText, windowText, type PlanStop, type StopPlan } from './plans';
export { alongSpeed, isObstacle, paceOf } from './traffic';
export { limiterTarget, safetyCarCap, type LineTarget } from './neutral';

const fin = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);

/** Create the AI brain for a driver at a difficulty (0..110). Deterministic for a given seed. */
export function createAIState(driver: DriverDef, difficulty: number, seed: number): AIState {
  const sk = driver.skill;
  const pace = paceParams(difficulty, fin(sk.pace, 0.88));
  const rng = { s: (Math.floor(Math.abs(fin(seed, 1))) >>> 0) ^ 0x6a09e667 };
  const racecraft = clamp01(fin(sk.racecraft, 0.88));
  const awareness = clamp01(fin(sk.awareness, 0.88));
  const consistency = clamp01(fin(sk.consistency, 0.88));
  const driverPace = fin(sk.pace, 0.88);
  // the driver's own style (personality.ts); the day's mood around it from the seeded stream (one draw each, fixed order)
  const style = driverStyle(driver);
  const sf = fitStyle(styleFactors(style), pace.latFactor);
  const r1 = nextRandom(rng);
  const r2 = nextRandom(rng);
  return {
    skill: skillBlend(driver),
    targetLateral: 0,
    difficulty: clamp(fin(difficulty, 90), 0, 110),
    latFactor: pace.latFactor,
    brakeFactor: Math.min(0.97, pace.brakeFactor * sf.brake),
    performance: pace.performance,
    racecraft,
    awareness,
    wetSkill: clamp01(fin(sk.wet, 0.88)),
    consistency,
    aggression: clamp01(style.aggression + (r1 - 0.5) * 0.16),
    craft: racecraftSkill(difficulty, racecraft, awareness),
    reaction: Math.max(0.1, 0.16 + (1 - awareness) * 0.8 + r2 * 0.12 - STARTS_REACTION * style.starts),
    trail: trailBraking(difficulty, driverPace, consistency),
    kerbSkill: kerbSkill(difficulty, driverPace, consistency),
    gripLow: sf.low,
    gripHigh: sf.high,
    lineFreedom: style.lineFreedom,
    volatility: style.volatility,
    oneLap: style.oneLap,
    tyreWear: tyreWearFactor(style.tyres),
    nerves: style.nerves,
    rng,
    offset: 0,
    offsetHold: 0,
    holdLateral: 0,
    holdLane: false,
    lineNoise: 0,
    lineNoiseTarget: 0,
    noiseTimer: 0,
    brakeNoise: 1,
    rhythm: 1,
    rhythmTarget: 1,
    rhythmTimer: 0,
    noiseCorner: -1,
    mistakeTimer: 0,
    mistakeKind: 'none',
    mistakeCorner: -1,
    mistakeActive: 0,
    mistakeCount: 0,
    integral: 0,
    mode: 'race',
    attackSide: 0,
    attackTarget: -1,
    attackTimer: 0,
    attackPhase: 'none',
    phaseTimer: 0,
    attackCooldown: 0,
    trickCooldown: 0,
    feintSide: 0,
    feintRef: 0,
    switchCorner: -1,
    trickTarget: -1,
    trickKind: 'feint',
    trickTimer: 0,
    inTrain: false,
    closing: 0,
    gapTime: 0,
    gapAt: 0,
    gapCar: -1,
    followTimer: 0,
    paceTime: 0,
    paceMode: 'standard',
    defendOffset: 0,
    defendTimer: 0,
    defendCooldown: 0,
    defendCorner: -1,
    defendSide: 0,
    feints: 0,
    feintPasses: 0,
    switchbacks: 0,
    switchbackPasses: 0,
    defendViolations: 0,
    stuckTimer: 0,
    recoverTimer: 0,
    recoverDist: 0,
    launchTimer: 0,
    strategyLap: -1,
    stintWear: 0,
    stintStartProgress: 0,
    plannedCompound: 'medium',
    weatherTimer: 0,
    pitCall: 'none',
    planStops: -1,
    planStay: -1,
    overcutLaps: 0,
    overcuts: 0,
    aheadId: -1,
    aheadStops: 0,
    aheadGap: 0,
    behindId: -1,
    behindStops: 0,
    behindGap: 0,
    fuelMark: 0,
    fuelMarkLap: -1,
    fuelPerLap: 0,
    fuelTarget: -1,
    teamFaster: 0,
    yieldFor: -1,
    yieldTimer: 0,
    holdFor: -1,
    noRaceFor: -1,
    noRaceLaps: 0,
    cleanLap: 0,
    failing: false,
    failSide: 1,
    crashTimer: 0,
  };
}

/**
 * Race-day form (races only, after paceTime is set): the driver finds up to ± RACE_FORM × raceFormRange(volatility)
 * of its corner / braking factors on the day, so the race order is not just the grid order, and a one-lap
 * specialist gives ONE_LAP_RACE × oneLap of its performance back (a race specialist finds it). Seeded from the car's
 * own stream.
 */
export function applyRaceForm(ai: AIState): void {
  const form = 1 + (nextRandom(ai.rng) * 2 - 1) * RACE_FORM * raceFormRange(ai.volatility);
  ai.latFactor = Math.min(1, ai.latFactor * form);
  ai.brakeFactor = Math.min(0.97, ai.brakeFactor * form);
  const perf = -ONE_LAP_RACE * ai.oneLap;
  ai.performance += perf;
  // ≈ 0.37 % lap time per 1 % of both factors (point-mass model, 0.26 % Monza … 0.46 % Monaco), and as much per 1 % of
  // performanceScale (0.35 % Monaco … 0.40 % Silverstone)
  if (ai.paceTime > 0) ai.paceTime *= 1 - 0.37 * (form - 1 + perf);
}

/** Qualifying: a one-lap specialist finds ONE_LAP_QUALI × oneLap of performance (a race specialist gives it away). */
export function applyQualifyingForm(ai: AIState): void {
  ai.performance += ONE_LAP_QUALI * ai.oneLap;
}

/** Compute this step's controls for an AI car (racing line following, overtaking, defending, avoidance, DRS/ERS use). */
export function computeAIInput(world: WorldState, car: CarEntry, track: BuiltTrack, dt: number): ControlInput {
  const input = driveAI(world, car, track, dt);
  // a player's car driven by this controller leaves its box on the throttle (race/pitlane.ts); nothing else reads it there
  if (car.pit.phase === 'lane' && car.race.pitStopTotal > 0 && (car.race.pitAuto || !car.race.pitManual)) input.throttle = 1;
  return input;
}
