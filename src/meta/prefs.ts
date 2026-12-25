/**
 * Player profile & per-mode preferences (pure logic): assists, statistics and the last options used in
 * Grand Prix, Time Trial and split-screen, with defaults and sanitizers.
 */
import type { Assists, SessionKind, SessionRules, TireCompound, WeatherKind } from '../core/types';
import { ASSIST_PRESETS, DRY_COMPOUNDS, DEFAULT_ASSISTS, DEFAULT_RULES } from '../core/defaults';
import { emptyStats, sanitizeStats, type ProfileStats } from './achievements';
import { FILM_ROUNDS } from '../data/filmSeason';
import { asRecord, bool, int, oneOf, sanitizeAssists, sanitizeRules, str } from './guards';
import {
  AI_DIFFICULTY_MAX,
  AI_DIFFICULTY_MIN,
  DEFAULT_ELIMINATION_INTERVAL,
  DEFAULT_ENDURANCE_DURATION,
  ELIMINATION_INTERVALS,
  ENDURANCE_DURATIONS,
  LAPS_CHOICES,
  RACE_FORMATS,
  QUALIFYING_TYPES,
  TIME_OF_DAY_CHOICES,
  WEATHER_CHOICES,
  WEEKEND_FORMATS,
  type LapsChoice,
  type QualifyingType,
  type RaceFormatChoice,
  type TimeOfDayChoice,
  type WeatherChoice,
  type WeekendFormat,
} from './options';
import { DEFAULT_P2_DRIVER, DEFAULT_PLAYER_DRIVER, DEFAULT_PLAYER_TEAM, MAX_SPLIT_AI } from './sessionBuilder';

export interface SeatChoice {
  teamId: string;
  driverId: string;
}

export interface GrandPrixPrefs extends SeatChoice {
  /** '' = first available layout */
  layoutId: string;
  laps: LapsChoice;
  aiDifficulty: number;
  weather: WeatherChoice;
  timeOfDay: TimeOfDayChoice;
  format: WeekendFormat;
  qualifying: QualifyingType;
  rules: SessionRules;
  /** how the races are decided; an elimination or endurance race ignores `laps` */
  raceFormat: RaceFormatChoice;
  /** elimination race: seconds between eliminations (ELIMINATION_INTERVALS) */
  eliminationInterval: number;
  /** endurance race: minutes of racing (ENDURANCE_DURATIONS) */
  enduranceDuration: number;
}

export interface TimeTrialPrefs extends SeatChoice {
  layoutId: string;
  ghost: boolean;
}

export interface SplitPrefs {
  layoutId: string;
  laps: LapsChoice;
  weather: WeatherChoice;
  aiCount: number;
  aiDifficulty: number;
  p1: SeatChoice;
  p2: SeatChoice;
  p2Assists: Assists;
  /** race control (safety car / red flags / formation lap); the other rules stay at their defaults */
  rules: SessionRules;
}

export interface ProfileSave {
  /** player 1 assists used by every mode */
  assists: Assists;
  /** the first-run 選擇駕駛經驗 screen was completed (false = show it after the title) */
  onboarded: boolean;
  stats: ProfileStats;
  gp: GrandPrixPrefs;
  tt: TimeTrialPrefs;
  split: SplitPrefs;
}

export function defaultProfile(): ProfileSave {
  const layoutId = FILM_ROUNDS[0].id;
  return {
    assists: { ...DEFAULT_ASSISTS },
    onboarded: false,
    stats: emptyStats(),
    gp: {
      layoutId,
      teamId: DEFAULT_PLAYER_TEAM,
      driverId: DEFAULT_PLAYER_DRIVER,
      laps: 'l5',
      aiDifficulty: 80,
      weather: 'clear',
      timeOfDay: 'auto',
      format: 'qualiRace',
      qualifying: 'oneShot',
      rules: { ...DEFAULT_RULES },
      raceFormat: 'standard',
      eliminationInterval: DEFAULT_ELIMINATION_INTERVAL,
      enduranceDuration: DEFAULT_ENDURANCE_DURATION,
    },
    tt: { layoutId, ghost: true, teamId: DEFAULT_PLAYER_TEAM, driverId: DEFAULT_PLAYER_DRIVER },
    split: {
      layoutId,
      laps: 'l3',
      weather: 'clear',
      aiCount: 6,
      aiDifficulty: 70,
      p1: { teamId: DEFAULT_PLAYER_TEAM, driverId: DEFAULT_PLAYER_DRIVER },
      p2: { teamId: DEFAULT_PLAYER_TEAM, driverId: DEFAULT_P2_DRIVER },
      p2Assists: { ...DEFAULT_ASSISTS },
      rules: { ...DEFAULT_RULES },
    },
  };
}

/** Driving-experience choices of the first-run screen (ids = ASSIST_PRESETS keys). */
export type ExperienceLevel = 'beginner' | 'intermediate' | 'expert';

export const EXPERIENCE_LEVELS: readonly ExperienceLevel[] = ['beginner', 'intermediate', 'expert'];

/** Default assists of every mode's new sessions become the chosen preset; the rest of the profile (stats, prefs) is kept. */
export function applyExperience(profile: ProfileSave, level: ExperienceLevel): ProfileSave {
  return { ...profile, assists: { ...ASSIST_PRESETS[level] }, onboarded: true };
}

export function needsOnboarding(profile: ProfileSave): boolean {
  return !profile.onboarded;
}

function seat(v: unknown, fallback: SeatChoice): SeatChoice {
  const r = asRecord(v);
  return { teamId: str(r.teamId, fallback.teamId, 32), driverId: str(r.driverId, fallback.driverId, 32) };
}

export function sanitizeProfile(v: unknown): ProfileSave {
  const d = defaultProfile();
  const r = asRecord(v);
  const gp = asRecord(r.gp);
  const tt = asRecord(r.tt);
  const sp = asRecord(r.split);
  return {
    assists: sanitizeAssists(r.assists, d.assists),
    onboarded: bool(r.onboarded, d.onboarded),
    stats: sanitizeStats(r.stats),
    gp: {
      ...seat(gp, d.gp),
      layoutId: str(gp.layoutId, '', 64, true),
      laps: oneOf(gp.laps, LAPS_CHOICES, d.gp.laps),
      aiDifficulty: int(gp.aiDifficulty, AI_DIFFICULTY_MIN, AI_DIFFICULTY_MAX, d.gp.aiDifficulty),
      weather: oneOf(gp.weather, WEATHER_CHOICES, d.gp.weather),
      timeOfDay: oneOf(gp.timeOfDay, TIME_OF_DAY_CHOICES, d.gp.timeOfDay),
      format: oneOf(gp.format, WEEKEND_FORMATS, d.gp.format),
      qualifying: oneOf(gp.qualifying, QUALIFYING_TYPES, d.gp.qualifying),
      rules: sanitizeRules(gp.rules, d.gp.rules),
      raceFormat: oneOf(gp.raceFormat, RACE_FORMATS, d.gp.raceFormat),
      eliminationInterval: ELIMINATION_INTERVALS.includes(gp.eliminationInterval as number) ? (gp.eliminationInterval as number) : d.gp.eliminationInterval,
      enduranceDuration: ENDURANCE_DURATIONS.includes(gp.enduranceDuration as number) ? (gp.enduranceDuration as number) : d.gp.enduranceDuration,
    },
    tt: {
      ...seat(tt, d.tt),
      layoutId: str(tt.layoutId, '', 64, true),
      ghost: bool(tt.ghost, d.tt.ghost),
    },
    split: {
      layoutId: str(sp.layoutId, '', 64, true),
      laps: oneOf(sp.laps, LAPS_CHOICES, d.split.laps),
      weather: oneOf(sp.weather, WEATHER_CHOICES, d.split.weather),
      aiCount: int(sp.aiCount, 0, MAX_SPLIT_AI, d.split.aiCount),
      aiDifficulty: int(sp.aiDifficulty, AI_DIFFICULTY_MIN, AI_DIFFICULTY_MAX, d.split.aiDifficulty),
      p1: seat(sp.p1, d.split.p1),
      p2: seat(sp.p2, d.split.p2),
      p2Assists: sanitizeAssists(sp.p2Assists, d.split.p2Assists),
      rules: sanitizeRules(sp.rules, d.split.rules),
    },
  };
}

/** Whose car: the player's, split-screen player 2's, or the player's in online rooms. */
export type CarOwner = 'p1' | 'p2' | 'online';

/** A start tyre as chosen: 'auto' = the one for the weather. */
export type StartTyre = TireCompound | 'auto';

/** The sessions a start tyre is remembered for, by kind and grid: `race:dry`, `sprint:lightRain`. */
export type TyreSlot = `${SessionKind | 'sprint'}:${'dry' | 'lightRain' | 'heavyRain'}`;

export function tyreSlot(kind: SessionKind, sprint: boolean | undefined, weather: WeatherKind): TyreSlot {
  return `${sprint ? 'sprint' : kind}:${weather === 'lightRain' || weather === 'heavyRain' ? weather : 'dry'}`;
}

/** Slicks belong on a dry grid, rain tyres on a wet one: anything else is a gamble for one session and is not remembered. */
export function suitsGrid(slot: TyreSlot, tyre: StartTyre): boolean {
  return tyre === 'auto' || DRY_COMPOUNDS.includes(tyre) === slot.endsWith(':dry');
}
