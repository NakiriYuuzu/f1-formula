/**
 * PhysicsEnv per car and step: surface, weather, regulation, assists, rule multipliers (wear / fuel / damage),
 * AI performanceScale, the aero wake of the cars ahead (wake.ts), the human braking-assist target speed (look-ahead
 * braking curve on this car's own capability in that wake) and fuel saving when the tank cannot reach the flag.
 */
import type { BuiltTrack, CarEntry, PhysicsEnv, WorldState } from '../core/types';
import { capability, carGripScale, targetSpeedAt } from '../ai/index';
import { fuelPerKm } from '../physics/index';
import type { WheelRoad } from '../physics/types';
import { clamp01, forwardX, forwardZ } from '../core/math';
import { isSupernova2025 } from '../data/championship2025';
import { projectToTrack, sampleAt } from '../track/track';
import { kerbRise } from '../supernova/circuit/route';
import { WATER } from '../supernova/contract';
import { damageMultiplier } from './contact';
import { fin, isHuman } from './events';
import { aeroWake } from './wake';

/** Fractions of the car's capability the braking assist plans with. */
const ASSIST_LAT = 0.9;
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

/** Resolve the road plane separately from kerb height so riding a kerb deflects the spring, not gravity. */
function wheelRoad(track: BuiltTrack, car: CarEntry, wet: number): WheelRoad {
  const { phys: p, spec } = car;
  const sin = forwardX(p.yaw), cos = forwardZ(p.yaw);
  const half = spec.trackWidth / 2;
  const patch = (x: number, z: number) => {
    const hit = projectToTrack(track, p.x + x * cos + z * sin, p.z - x * sin + z * cos, p.trackIndex, p.y);
    const { surface, height, s, lateral } = hit;
    const rise = surface === 'kerb'
      ? kerbRise(Math.abs(lateral) - hit.halfWidth, sampleAt(track, lateral > 0 ? track.kerbRight : track.kerbLeft, s)) : 0;
    const depth = surface === 'kerb' ? WATER.kerb : surface === 'grass' || surface === 'gravel' ? WATER.grass : WATER.asphalt;
    return { surface, height: rise, water: wet * depth, elevation: height };
  };
  const fl = patch(half, spec.cgToFront), fr = patch(-half, spec.cgToFront);
  const rl = patch(half, -spec.cgToRear), rr = patch(-half, -spec.cgToRear);
  return {
    grade: (fl.elevation + fr.elevation - rl.elevation - rr.elevation) / (2 * spec.wheelbase),
    crossGrade: (fr.elevation + rr.elevation - fl.elevation - rl.elevation) / (2 * spec.trackWidth),
    spring: 200_000 * (1 + 0.04 * (car.setup.suspension - 6)),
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
    const grip = carGripScale(car, w.wetness, w.rubber, performance);
    const cap = capability(car.spec, grip, p.fuelKg, ASSIST_LAT, ASSIST_BRAKE, wake);
    assistTargetSpeed = targetSpeedAt(track, cap, p.s, p.speed);
  }
  return {
    surface: car.phys.surface,
    pitSpeedLimit: track.pit.speedLimit,
    ...(isSupernova2025() ? { wheelRoad: wheelRoad(track, car, clamp01(fin(w.wetness))) } : {}),
    wetness: fin(w.wetness),
    rubber: fin(w.rubber),
    trackTemp: fin(w.trackTemp, 30),
    regulation: world.config.regulation,
    assists: car.assists,
    assistTargetSpeed,
    wearMultiplier: rules.tyreWear ? (human ? 1 : car.ai.tyreWear) : 0,
    fuelMultiplier: rules.fuel ? fuelSaving(world, track, car) : 0,
    damageMultiplier: damageMultiplier(world),
    performanceScale: performance,
    wake,
  };
}
