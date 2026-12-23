/**
 * Qualifying lap-time simulation for cars not driven by humans. Each AI driver's lap is predicted with a
 * quasi-steady lap on the racing line (track/speedProfile.ts) using the same capability model and pace parameters
 * as the on-track AI (car spec from team ratings — the closer AI ratings for AI-only teams — and part development, difficulty, driver pace, wet skill, weather / compound, rubber,
 * DRS on straights, trail braking and kerb use from pace / consistency, the one-lap trait), scaled by a calibration factor fitted to headless AI flying laps, plus ~0.15 % seeded noise.
 */
import type { BuiltTrack, CarPartGains, CarSpec, DriverDef, SessionConfig, TeamDef, TireCompound, WeatherKind } from '../core/types';
import { nextRandom } from '../core/math';
import { DEFAULT_SETUP } from '../core/defaults';
import {
  aiCarTeam,
  capability,
  difficulty01,
  driverStyle,
  limitShare,
  kerbSkill,
  paceParams,
  fitStyle,
  ONE_LAP_QUALI,
  styleFactors,
  trailBraking,
  wetBrakeFactor,
  wetPaceFactor,
  wetTechnique,
  type Capability,
} from '../ai/index';
import { circuitTrim, createCarSpec, dampGrip, filmUnder } from '../physics/index';
import { inRangeS } from '../track/track';
import { FLYING_LAP_FUEL, computeSpeedProfile, lapTime } from '../track/speedProfile';
import { kerbData, lineData, scaleAero } from '../ai/profile';
import { WATER } from '../supernova/contract';

/**
 * Calibration: real AI flying laps / point-mass prediction, fitted in headless runs (best of 2 solo laps). Over all 90
 * layouts × 4 drivers of the film grid × difficulty 0 / 30 / 60 / 90 / 110 in the dry, and 24 circuits × 2 drivers in
 * light and heavy rain (2088 runs), it is within 0.39 % rms, −1.9 / +1.2 % at the extremes. (With tyre heat per wheel and
 * aquaplaning, on 12 circuits at 90: 0.47 % rms in the dry, 0.37 % in light and 0.42 % in heavy rain.)
 * Above difficulty 90 an AI car in clean air gives up part of its high-speed margin (pace.ts limitShare), which the
 * point-mass lap does not model: LIMIT_CAL × limitShare off.
 */
export function qualiCalibration(difficulty: number): number {
  return (0.9945 + 0.02 * difficulty01(difficulty)) * (1 - LIMIT_CAL * limitShare(difficulty));
}
const LIMIT_CAL = 0.009;
/** Seeded per-driver noise amplitude (fraction of the lap time). */
const NOISE = 0.0015;
/**
 * Average ERS deployment fraction on full throttle over a flying lap (ERS assist cycles medium / hotlap): measured
 * 0.67–0.81 on the straights.
 */
const ERS_SHARE = 0.7;
/** Share of the peak ICE + ERS wheel power a flying lap averages on full throttle (power curve, shift cuts; fitted). */
const POWER_SHARE = 0.9;
const QUALI_RUBBER = 0.45;
const WETNESS: Record<WeatherKind, number> = { clear: 0, overcast: 0, lightRain: 0.45, heavyRain: 0.9 };

/** Compound an AI picks for a flying lap at this wetness. */
export function qualifyingCompound(wetness: number): TireCompound {
  if (wetness > 0.7) return 'wet';
  if (wetness > 0.35) return 'inter';
  return 'soft';
}

export interface LapPrediction {
  spec: CarSpec;
  cap: Capability;
  power: number;
  mass: number;
}

/**
 * Point-mass lap time (s) on the racing line for a capability, power (W) and mass: corner limits, forward pass
 * (power, traction share, drag), backward braking pass, iterated around the closed loop. `kerbUse` (0..1) blends the
 * line's curvature toward the kerb-use line (as the on-track AI drives it).
 */
export function pointMassLap(track: BuiltTrack, spec: CarSpec, cap: Capability, power: number, mass: number, kerbUse = 0): number {
  const n = track.count;
  if (n < 4) return track.referenceLapTime;
  const line = lineData(track);
  const ku = Number.isFinite(kerbUse) ? Math.min(1, Math.max(0, kerbUse)) : 0;
  let curv = line.curv;
  let ds = line.ds;
  if (ku > 0) {
    const kerb = kerbData(track);
    curv = new Float64Array(n);
    ds = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      curv[i] = line.curv[i] + ku * (kerb.curv[i] - line.curv[i]);
      ds[i] = line.ds[i] + ku * (kerb.ds[i] - line.ds[i]);
    }
  }
  const drs = new Float64Array(n);
  for (const z of track.drsZones) {
    for (let i = 0; i < n; i++) if (inRangeS(track, i * track.spacing, z.activation, z.end)) drs[i] = cap.drag * (1 - spec.drsDragScale);
  }
  const t = lapTime(computeSpeedProfile({ cap, power: power / mass }, curv, ds, track.bend, drs), ds);
  return Number.isFinite(t) && t > 0 ? t : track.referenceLapTime;
}

/**
 * Predicted flying-lap time (s) of an AI driver in a team car with its part development (no calibration / noise);
 * `performanceBonus` adds to its performanceScale (the one-lap trait in qualifying).
 */
export function predictLapTime(
  track: BuiltTrack,
  team: TeamDef,
  driver: DriverDef,
  difficulty: number,
  wetness: number,
  parts: CarPartGains = {},
  performanceBonus = 0,
): number {
  const spec = createCarSpec(team, DEFAULT_SETUP, parts, circuitTrim(track.def.id));
  const sk = driver.skill;
  const base = paceParams(difficulty, sk.pace);
  const pace = { ...base, performance: base.performance + performanceBonus };
  const wetF = wetPaceFactor(wetness, sk.wet);
  const wetT = wetTechnique(wetness, sk.wet);
  const compound = qualifyingCompound(wetness);
  // new tyres in their window, warm brakes
  const grip = dampGrip(compound, wetness) * (1 + 0.03 * QUALI_RUBBER) * (1 + (pace.performance - 1) * 0.6);
  // the driver's style, as the on-track AI applies it (createAIState / driveAI)
  const style = fitStyle(styleFactors(driverStyle(driver)), pace.latFactor);
  const brakeF = Math.min(0.99, Math.min(0.97, pace.brakeFactor * style.brake) * wetF * wetBrakeFactor(wetness, sk.wet));
  const trail = trailBraking(difficulty, sk.pace, sk.consistency) * wetT;
  const cap = capability(spec, grip, FLYING_LAP_FUEL, pace.latFactor * wetF, brakeF, undefined, trail, { film: filmUnder(compound, 0, wetness * WATER.asphalt, spec.tyrePressure[0]) });
  cap.latA *= style.low;
  scaleAero(cap, style.high);
  const mass = spec.mass + FLYING_LAP_FUEL;
  const power = (spec.icePower * pace.performance + spec.ersPower * ERS_SHARE * pace.performance) * spec.drivetrainEfficiency * POWER_SHARE;
  return pointMassLap(track, spec, cap, power, mass, kerbSkill(difficulty, sk.pace, sk.consistency) * wetT);
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Solo qualifying benchmark: the best simulated lap of the AI field that is not on track, split into sectors by
 * the reference speed profile. Purple (overall best) timing must beat it, otherwise a lone player would see
 * every lap and sector purple while the classification (which includes these simulated laps) ranks them lower.
 */
export function qualifyingBenchmark(config: SessionConfig, track: BuiltTrack, onTrack: readonly string[]): { lap: number; sectors: [number, number, number] } | null {
  const sim = simulateQualifying(config, track);
  let lap = Infinity;
  for (const [id, t] of Object.entries(sim)) if (!onTrack.includes(id) && t < lap) lap = t;
  if (!Number.isFinite(lap)) return null;
  const ref = [0, 0, 0];
  for (let i = 0; i < track.count; i++) {
    const s = track.s[i] ?? i * track.spacing;
    const k = s >= track.sectorStarts[2] ? 2 : s >= track.sectorStarts[1] ? 1 : 0;
    ref[k] += track.spacing / Math.max(1, track.speedProfile[i] ?? 1);
  }
  const total = ref[0] + ref[1] + ref[2];
  if (!(total > 0)) return null;
  return { lap, sectors: [(lap * ref[0]) / total, (lap * ref[1]) / total, (lap * ref[2]) / total] };
}

/** Simulated best lap (s) per non-human driverId in the session roster. */
export function simulateQualifying(config: SessionConfig, track: BuiltTrack): Record<string, number> {
  const out: Record<string, number> = {};
  const humans = new Set(config.players.map((p) => p.driverId));
  const humanTeams = new Set(config.players.map((p) => p.teamId));
  for (const g of config.grid) {
    if (g.playerIndex === -1) continue;
    humans.add(g.driverId);
    humanTeams.add(g.teamId);
  }
  const wetness = WETNESS[config.weather] ?? 0;
  const cache = new Map<string, number>();
  const calibration = qualiCalibration(config.aiDifficulty);
  const seed = Number.isFinite(config.seed) ? Math.floor(Math.abs(config.seed)) >>> 0 : 1;
  for (const driver of config.drivers) {
    if (humans.has(driver.id)) continue;
    const team = config.teams.find((t) => t.id === driver.teamId);
    if (!team) continue;
    const key = `${team.id}|${driver.id}|${driver.skill.pace}|${driver.skill.wet}|${driver.skill.consistency}`;
    let base = cache.get(key);
    if (base === undefined) {
      // same car as on track (world.ts): AI-only teams run the closer AI car ratings, plus the team's part development
      const carTeam = humanTeams.has(team.id) ? team : aiCarTeam(team);
      const parts = config.development?.[team.id] ?? {};
      const oneLap = ONE_LAP_QUALI * driverStyle(driver).oneLap;
      base = predictLapTime(track, carTeam, driver, config.aiDifficulty, wetness, parts, oneLap) * calibration;
      cache.set(key, base);
    }
    const rng = { s: (seed ^ hashString(driver.id) ^ hashString(track.id)) >>> 0 };
    const noise = (nextRandom(rng) * 2 - 1) * NOISE;
    const time = base * (1 + noise);
    if (Number.isFinite(time) && time > 0) out[driver.id] = Math.round(time * 1000) / 1000;
  }
  return out;
}
