/**
 * PhysicsEnv per car and step: surface, weather, assists, rule multipliers (wear / fuel / damage),
 * AI performanceScale, the aero wake of the cars ahead (wake.ts), the human braking-assist target speed (look-ahead
 * braking curve on this car's own capability in that wake) and fuel saving when the tank cannot reach the flag.
 */
import type { BuiltTrack, CarEntry, PhysicsEnv, WeatherState, WorldState } from '../core/types';
import { capability, carCondition, carGripScale, targetSpeedAt } from '../ai/index';
import { fuelPerKm } from '../physics/index';
import type { WheelRoad } from '../physics/types';
import { SIM_DT } from '../core/defaults';
import { TAU, clamp01, forwardX, forwardZ } from '../core/math';
import { projectToTrack, sampleAt } from '../track/track';
import { kerbRise } from '../supernova/circuit/route';
import { WATER } from '../supernova/contract';
import { damageMultiplier } from './contact';
import { fin, isHuman } from './events';
import { aeroWake } from './wake';
import { wetnessAt } from './weather';

/** Fractions of the car's limits the braking assist plans with: what is left is for a driver who misses the line. */
const ASSIST_LAT = 0.82;
const ASSIST_BRAKE = 0.82;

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

/** Resolve the road plane separately from kerb height so riding a kerb deflects the spring, not gravity. */
function wheelRoad(track: BuiltTrack, car: CarEntry, weather: WeatherState): WheelRoad {
  const { phys: p, spec } = car;
  const sin = forwardX(p.yaw), cos = forwardZ(p.yaw);
  const half = spec.trackWidth / 2;
  const step = Math.max(1e-3, p.speed * SIM_DT);
  const patch = (x: number, z: number) => {
    const hit = projectToTrack(track, p.x + x * cos + z * sin, p.z - x * sin + z * cos, p.trackIndex, p.y);
    const { surface, height, s, lateral } = hit;
    const rise = surface === 'kerb'
      ? kerbRise(Math.abs(lateral) - hit.halfWidth, sampleAt(track, lateral > 0 ? track.kerbRight : track.kerbLeft, s)) * (1 + kerbTeeth(s, step)) : 0;
    const depth = surface === 'kerb' ? WATER.kerb : surface === 'grass' || surface === 'gravel' ? WATER.grass : WATER.asphalt;
    return { surface, height: rise, water: wetnessAt(track, weather, s, lateral) * depth, elevation: height };
  };
  const fl = patch(half, spec.cgToFront), fr = patch(-half, spec.cgToFront);
  const rl = patch(half, -spec.cgToRear), rr = patch(-half, -spec.cgToRear);
  return {
    grade: (fl.elevation + fr.elevation - rl.elevation - rr.elevation) / (2 * spec.wheelbase),
    crossGrade: (fr.elevation + rr.elevation - fl.elevation - rl.elevation) / (2 * spec.trackWidth),
    patches: [fl, fr, rl, rr],
  };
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
    assistTargetSpeed = targetSpeedAt(track, cap, p.s, p.speed);
  }
  return {
    pitSpeedLimit: track.pit.speedLimit,
    wheelRoad: wheelRoad(track, car, w),
    rubber: fin(w.rubber),
    trackTemp: fin(w.trackTemp, 30),
    airTemp: fin(w.airTemp, 20),
    assists: car.assists,
    slideHelp: human && car.assists.traction !== 'off',
    hands: human,
    assistTargetSpeed,
    wearMultiplier: rules.tyreWear ? (human ? 1 : car.ai.tyreWear) : 0,
    fuelMultiplier: rules.fuel ? fuelSaving(world, track, car) : 0,
    damageMultiplier: damageMultiplier(world),
    performanceScale: performance,
    wake,
  };
}
