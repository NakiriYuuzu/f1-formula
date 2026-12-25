/**
 * Neutralised paces shared by race control and the AI: safety-car pace, the speed of the minimum time and formation-lap pace,
 * each derived from the track's reference speed profile, plus a look-ahead version that brakes in time for the
 * slower paced speed of the next corner. Pure functions (no world state).
 */
import type { BuiltTrack } from '../core/types';
import { clamp } from '../core/math';
import { RULEBOOK } from '../data/rulebook';
import { sampleAt } from '../track/track';

/**
 * A racing car's lap time against the reference speed profile (the fastest car, soft tyres, light fuel): on race fuel and
 * medium tyres the median AI car (difficulty 90, 20 of them) laps 1.045–1.113 × referenceLapTime on 14 layouts.
 */
export const RACE_PACE = 1.065;
/** Speed of the minimum time under the VSC (fraction of the reference profile): the race pace, as much slower as the rulebook asks. */
export const MINIMUM_TIME_FACTOR = 1 / (RACE_PACE * RULEBOOK.vsc.minimumTime.value.slower);
/** Safety-car pace: fraction of the reference profile and cap (m/s) — brisk enough through the corners not to bore (was 0.58 / 52). */
const SC_SPEED_FACTOR = 0.7;
const SC_MAX_SPEED = 60;
/** Formation-lap pace: fraction of the reference profile and cap (m/s). */
export const FORMATION_SPEED_FACTOR = 0.62;
export const FORMATION_MAX_SPEED = 55;
/** Minimum paced speed (m/s) and the deceleration (m/s²) assumed when looking ahead. */
const MIN_PACE = 10;
const PACE_DECEL = 7;
/** Look-ahead sample distances (m). */
const LOOK_AHEAD = [0, 25, 50, 80, 120, 170, 230];

/** Paced speed exactly at s. */
export function pacedSpeedAt(track: BuiltTrack, s: number, factor: number, maxSpeed: number): number {
  return clamp(sampleAt(track, track.speedProfile, s) * factor, MIN_PACE, maxSpeed);
}

/** Paced speed at s that also allows braking down to the paced speed of the next ~230 m. */
export function pacedSpeedAhead(track: BuiltTrack, s: number, factor: number, maxSpeed: number): number {
  let v = Infinity;
  for (const d of LOOK_AHEAD) {
    const t = pacedSpeedAt(track, s + d, factor, maxSpeed);
    v = Math.min(v, Math.sqrt(t * t + 2 * PACE_DECEL * d));
  }
  return v;
}

/** The safety car's own pace at s. */
export const safetyCarPace = (track: BuiltTrack, s: number): number => pacedSpeedAhead(track, s, SC_SPEED_FACTOR, SC_MAX_SPEED);

/** Speed of the minimum time at s (the delta is measured against it): under the virtual safety car, or with the real one out,
 * where it is quicker than that one drives (following it costs nobody anything). */
export const minimumTimeSpeed = (track: BuiltTrack, s: number, behindSafetyCar: boolean): number =>
  behindSafetyCar ? safetyCarPace(track, s) * RULEBOOK.safetyCar.minimumTime.value.quicker : pacedSpeedAt(track, s, MINIMUM_TIME_FACTOR, Infinity);
