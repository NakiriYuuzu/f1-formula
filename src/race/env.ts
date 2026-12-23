/**
 * PhysicsEnv per car and step: surface, weather, assists, rule multipliers (wear / fuel / damage),
 * AI performanceScale, the aero wake of the cars ahead (wake.ts), the human braking-assist target speed (look-ahead
 * braking curve on this car's own capability in that wake) and fuel saving when the tank cannot reach the flag.
 */
import type { BuiltTrack, CarEntry, PhysicsEnv, WeatherState, WorldState } from '../core/types';
import { capability, carCondition, carGripScale, targetSpeedAt } from '../ai/index';
import { ASSIST_PEDAL, fuelPerKm, rideAlong } from '../physics/index';
import { tyreHalf } from '../physics/hull';
import { SKIDS } from '../physics/spec';
import type { WheelRoad } from '../physics/types';
import { SIM_DT } from '../core/defaults';
import { TAU, clamp01, forwardX, forwardZ, rightX, rightZ } from '../core/math';
import { sampleAt } from '../track/loop';
import { kerbUnder, roadUnder } from '../track/road';
import { bumpAt } from '../track/roughness';
import { WATER } from '../supernova/contract';
import { damageMultiplier } from './contact';
import { fin, isHuman } from './events';
import { aeroWake } from './wake';
import { wetnessAt } from './weather';

/** Fractions of the car's limits the braking assist plans with: what is left is for a driver who misses the line. */
const ASSIST_LAT = 0.82;
const ASSIST_BRAKE = 0.82;
/** Share of the assist's own reach on the pedal that its plan counts on. */
const ASSIST_REACH = 0.9;

/** Fuel burn multiplier (≤ 1) that lets the remaining fuel reach the end of the race (an endurance race refuels instead). */
function fuelSaving(world: WorldState, track: BuiltTrack, car: CarEntry): number {
  if (world.session.kind !== 'race' || world.session.endurance) return 1;
  const remainingKm = Math.max(0, world.session.totalLaps * track.length - car.timing.progress) / 1000;
  const needed = remainingKm * fuelPerKm(car.spec);
  if (!(needed > 0)) return 1;
  const fuel = Math.max(0, fin(car.phys.fuelKg));
  return needed > fuel ? Math.max(0.6, fuel / needed) : 1;
}

/**
 * Teeth of the serrated kerbs: a share of the kerb's height, up and down along the track. The road is read once a step
 * and a car at speed covers several real teeth in one, so the wheels feel the shortest of these waves (m) that a step
 * still resolves, faded over to the next one with speed. A function of the place on the track alone (no clock, no
 * random numbers): replays and online guests get the same shaking.
 */
const TEETH = [0.6, 1.2, 2.4] as const;
const TOOTH = 0.05;

/** Height of a kerb's teeth at distance `s` over its own (−TOOTH..TOOTH), for a car covering `step` m per step. */
export function kerbTeeth(s: number, step: number): number {
  let wave = 0;
  let left = TOOTH;
  for (const length of TEETH) {
    const share = clamp01(length / (2 * step) - 1);
    wave += left * share * Math.sin((TAU * s) / length);
    left *= 1 - share;
  }
  return wave;
}

/** The plane of the road under the wheels, what of it stands above that plane, and how the road bends. */
function wheelRoad(track: BuiltTrack, car: CarEntry, weather: WeatherState): WheelRoad {
  const p = car.phys;
  const step = Math.max(1e-3, p.speed * SIM_DT);
  const { hits, grade, crossGrade } = roadUnder(track, car.spec, p.x, p.z, p.yaw, p.trackIndex, p.y);
  // (the plane runs through the axles: over a crest the road stands above it between them, in a dip below)
  const { cgToFront: a, cgToRear: b } = car.spec;
  const bends = [sampleAt(track, track.bend, hits[0].s), sampleAt(track, track.bend, hits[2].s)] as const, turned = (bends[0] + bends[1]) / 4;
  const along = p.vx * forwardX(hits[0].heading) + p.vz * forwardZ(hits[0].heading);
  const patch = (i: number) => {
    const { surface, s, lateral } = hits[i];
    const { rise } = kerbUnder(track, hits[i], p.yaw, tyreHalf(i));
    const depth = surface === 'kerb' ? WATER.kerb : surface === 'grass' || surface === 'gravel' ? WATER.grass : WATER.asphalt;
    return { surface, height: (rise && rise * (1 + kerbTeeth(s, step))) + bumpAt(track, s, lateral), water: wetnessAt(track, weather, s, lateral) * depth };
  };
  // how far each skid stands ahead of the car's origin along the lap, and to its right
  const ahead = forwardX(p.yaw) * forwardX(hits[0].heading) + forwardZ(p.yaw) * forwardZ(hits[0].heading);
  const aside = forwardX(p.yaw) * rightX(hits[0].heading) + forwardZ(p.yaw) * rightZ(hits[0].heading);
  const skid = (z: number): number => bumpAt(track, p.s + z * ahead, p.lateral + z * aside) - turned * (a - z) * (b + z);
  return {
    grade, crossGrade, patches: [patch(0), patch(1), patch(2), patch(3)],
    bend: [bends[0] * along * along, bends[1] * along * along],
    skids: [skid(SKIDS[0]), skid(SKIDS[1])],
  };
}

/** How the springs and the plank of a car that somebody else drives take the road here: the host of an online race does not send it. */
export function rideSeen(world: WorldState, track: BuiltTrack, car: CarEntry, accel: number, turn: number, dt: number): void {
  rideAlong(car.phys, car.spec, { wheelRoad: wheelRoad(track, car, world.weather), wake: aeroWake(world, track, car) }, accel, turn, dt);
}

export function buildEnv(world: WorldState, track: BuiltTrack, car: CarEntry): PhysicsEnv {
  const rules = world.config.rules;
  const w = world.weather;
  const human = isHuman(car);
  const performance = human ? 1 : car.ai.performance;
  const wake = aeroWake(world, track, car);
  let assistTargetSpeed: number | null = null;
  if (human && car.assists.braking !== 'off') {
    const p = car.phys;
    const wetness = wetnessAt(track, w, p.s, p.lateral);
    const grip = carGripScale(car, wetness, w.rubber, performance);
    const cap = capability(car.spec, grip, p.fuelKg, ASSIST_LAT, ASSIST_BRAKE, wake, 0, carCondition(car, wetness));
    // it presses by how much too fast the car is, so it has to look as far ahead as the pedal the plan asks for lags behind
    const { gain, most } = ASSIST_PEDAL[car.assists.braking];
    const full = cap.brkMax / ASSIST_BRAKE;
    cap.brkMax = Math.min(cap.brkMax, ASSIST_REACH * most * full);
    assistTargetSpeed = targetSpeedAt(track, cap, p.s + p.speed / (gain * full), p.speed);
  }
  return {
    pitSpeedLimit: track.pit.speedLimit,
    wheelRoad: wheelRoad(track, car, w),
    rubber: fin(w.rubber),
    trackTemp: fin(w.trackTemp, 30),
    airTemp: fin(w.airTemp, 20),
    assists: car.assists,
    assistTargetSpeed,
    wearMultiplier: rules.tyreWear ? (human ? 1 : car.ai.tyreWear) : 0,
    fuelMultiplier: rules.fuel ? fuelSaving(world, track, car) : 0,
    damageMultiplier: damageMultiplier(world),
    performanceScale: performance,
    wake,
  };
}
