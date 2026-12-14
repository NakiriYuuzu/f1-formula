/**
 * Session option vocabulary shared by menus and session building: lap-distance choices, weather choices,
 * race formats (standard / elimination / endurance), weekend formats, qualifying types, assist presets, and safe access to layout metadata from the track registry.
 */
import type {
  Assists,
  Biome,
  LayoutInfo,
  RaceFormat,
  RealCircuitInfo,
  SessionKind,
  TimeOfDay,
  TrackDef,
  WeatherKind,
} from '../core/types';
import { ASSIST_PRESETS } from '../core/defaults';
import { CALENDAR_2025, isSupernova2025 } from '../data/championship2025';
import { LAYOUTS, TRACK_DEFS } from '../data/tracks';
import { eliminationFormat, enduranceFormat } from '../race/index';

export type LapsChoice = 'l3' | 'l5' | 'l10' | 'p25' | 'p50' | 'p100';
export const LAPS_CHOICES: readonly LapsChoice[] = ['l3', 'l5', 'l10', 'p25', 'p50', 'p100'];

/** Fallback full race distance when a layout reports none. */
const DEFAULT_FULL_LAPS = 50;

/** Race laps for a distance choice (always ≥ 1). */
export function resolveLaps(choice: LapsChoice, fullLaps: number): number {
  const full = Number.isFinite(fullLaps) && fullLaps >= 1 ? Math.round(fullLaps) : DEFAULT_FULL_LAPS;
  switch (choice) {
    case 'l3':
      return 3;
    case 'l5':
      return 5;
    case 'l10':
      return 10;
    case 'p25':
      return Math.max(1, Math.round(full * 0.25));
    case 'p50':
      return Math.max(1, Math.round(full * 0.5));
    case 'p100':
      return full;
  }
}

export type WeatherChoice = WeatherKind | 'dynamic';
export const WEATHER_CHOICES: readonly WeatherChoice[] = ['clear', 'overcast', 'lightRain', 'heavyRain', 'dynamic'];

/** Starting weather and dynamic flag for a menu weather choice. */
export function resolveWeather(choice: WeatherChoice): { weather: WeatherKind; dynamic: boolean } {
  return choice === 'dynamic' ? { weather: 'overcast', dynamic: true } : { weather: choice, dynamic: false };
}

export type TimeOfDayChoice = TimeOfDay | 'auto';
export const TIME_OF_DAY_CHOICES: readonly TimeOfDayChoice[] = ['auto', 'day', 'dusk', 'night'];

/** How a race is decided: its laps (standard), the elimination countdown, or the clock (endurance). */
export type RaceFormatChoice = 'standard' | 'elimination' | 'endurance';
export const RACE_FORMATS: readonly RaceFormatChoice[] = ['standard', 'elimination', 'endurance'];
/** Elimination countdown choices (s). */
export const ELIMINATION_INTERVALS: readonly number[] = [30, 45, 60, 90];
export const DEFAULT_ELIMINATION_INTERVAL = 45;
/** Endurance race lengths (min). */
export const ENDURANCE_DURATIONS: readonly number[] = [20, 40, 60, 90];
export const DEFAULT_ENDURANCE_DURATION = 40;

/** SessionRequest.raceFormat for a menu choice (undefined = a standard race over its laps). */
export function raceFormatFor(choice: RaceFormatChoice, interval: number, minutes = DEFAULT_ENDURANCE_DURATION): RaceFormat | undefined {
  return choice === 'elimination' ? eliminationFormat(interval) : choice === 'endurance' ? enduranceFormat(minutes) : undefined;
}

/** The race format of an online room's settings (an unknown choice: a standard race; an unknown option: its default). */
export function lobbyRaceFormat(s: { raceFormat?: string; eliminationInterval?: number; enduranceDuration?: number }): RaceFormat | undefined {
  const choice = RACE_FORMATS.find((f) => f === s.raceFormat) ?? 'standard';
  const interval = ELIMINATION_INTERVALS.find((n) => n === s.eliminationInterval) ?? DEFAULT_ELIMINATION_INTERVAL;
  return raceFormatFor(choice, interval, ENDURANCE_DURATIONS.find((n) => n === s.enduranceDuration) ?? DEFAULT_ENDURANCE_DURATION);
}

export type WeekendFormat = 'raceOnly' | 'qualiRace' | 'full' | 'sprint';
export const WEEKEND_FORMATS: readonly WeekendFormat[] = ['raceOnly', 'qualiRace', 'full', 'sprint'];

/** The grid cut for each segment applies at its start. All drivers enter Q1 / SQ1. */
export const QUALIFYING_SEGMENTS = {
  q1: { minutes: 18, field: Infinity }, q2: { minutes: 15, field: 15 }, q3: { minutes: 12, field: 10 },
  sq1: { minutes: 12, field: Infinity }, sq2: { minutes: 10, field: 15 }, sq3: { minutes: 8, field: 10 },
};
export type QualifyingSegment = keyof typeof QUALIFYING_SEGMENTS;
export type WeekendStep = SessionKind | 'sprint' | 'fp1' | 'fp2' | 'fp3' | 'sprintQualifying' | QualifyingSegment;

export function isSegment(step: WeekendStep | undefined): step is QualifyingSegment {
  return step !== undefined && Object.hasOwn(QUALIFYING_SEGMENTS, step);
}

export function isSprintQualifying(step: WeekendStep | undefined): boolean {
  return step === 'sprintQualifying' || (isSegment(step) && step.startsWith('sq'));
}

export function expandQualifying(steps: readonly WeekendStep[], type: QualifyingType): WeekendStep[] {
  if (!isSupernova2025() || type !== 'knockout') return [...steps];
  return steps.flatMap<WeekendStep>((step) => {
    if (step === 'qualifying') return ['q1', 'q2', 'q3'];
    if (step === 'sprintQualifying') return ['sq1', 'sq2', 'sq3'];
    return [step];
  });
}

/** Ordered sessions of a race weekend. */
export function weekendSessions(format: WeekendFormat): WeekendStep[] {
  switch (format) {
    case 'raceOnly':
      return ['race'];
    case 'qualiRace':
      return ['qualifying', 'race'];
    case 'full':
      return isSupernova2025() ? ['fp1', 'fp2', 'fp3', 'qualifying', 'race'] : ['practice', 'qualifying', 'race'];
    case 'sprint':
      return isSupernova2025() ? ['fp1', 'sprintQualifying', 'sprint', 'qualifying', 'race'] : ['qualifying', 'sprint', 'race'];
  }
}

/** The same weekend with a sprint race inserted before the race (no-op when it already has one). */
export function withSprint(steps: readonly WeekendStep[]): WeekendStep[] {
  if (steps.includes('sprint')) return [...steps];
  if (isSupernova2025() && steps.includes('qualifying') && steps.includes('race')) {
    const weekend = steps.filter((step) => step !== 'fp2' && step !== 'fp3');
    weekend.splice(weekend.indexOf('qualifying'), 0, 'sprintQualifying', 'sprint');
    return weekend;
  }
  const i = steps.indexOf('race');
  return i < 0 ? [...steps] : [...steps.slice(0, i), 'sprint', ...steps.slice(i)];
}

/** Scheduled distance at 100%; shorter and custom races use the original scaling. */
export function sprintLaps(raceLaps: number, layoutId?: string): number {
  const event = isSupernova2025() && CALENDAR_2025.find((r) => r.id === layoutId);
  if (event && event.sprintLaps && raceLaps === event.laps) return event.sprintLaps;
  const n = Number.isFinite(raceLaps) ? raceLaps : 3;
  return Math.max(2, Math.round(n / 3));
}

export type QualifyingType = 'oneShot' | 'short' | 'knockout';
export const QUALIFYING_TYPES: readonly QualifyingType[] = isSupernova2025() ? ['oneShot', 'short', 'knockout'] : ['oneShot', 'short'];

/** Practice length (s). */
export const PRACTICE_TIME_LIMIT = 15 * 60;

/** Qualifying time limit (s) and maximum timed laps. */
export function qualifyingFormat(type: QualifyingType, step?: WeekendStep): { timeLimit: number; timedLaps: number } {
  if (isSegment(step)) {
    const { minutes } = QUALIFYING_SEGMENTS[step];
    return { timeLimit: minutes * 60, timedLaps: minutes };
  }
  return type === 'oneShot' ? { timeLimit: 5 * 60, timedLaps: 1 } : { timeLimit: 10 * 60, timedLaps: 3 };
}

export type AssistPreset = 'beginner' | 'intermediate' | 'expert' | 'custom';
export const ASSIST_PRESET_IDS: readonly AssistPreset[] = ['beginner', 'intermediate', 'expert', 'custom'];

export function assistsEqual(a: Assists, b: Assists): boolean {
  return (
    a.steering === b.steering &&
    a.braking === b.braking &&
    a.abs === b.abs &&
    a.traction === b.traction &&
    a.gearbox === b.gearbox &&
    a.racingLine === b.racingLine &&
    a.ersAssist === b.ersAssist &&
    a.drsAssist === b.drsAssist &&
    a.scLimiter === b.scLimiter &&
    a.pitAssist === b.pitAssist
  );
}

/** Which preset (if any) an assist set matches exactly. */
export function detectAssistPreset(assists: Assists): AssistPreset {
  if (assistsEqual(assists, ASSIST_PRESETS.beginner)) return 'beginner';
  if (assistsEqual(assists, ASSIST_PRESETS.intermediate)) return 'intermediate';
  if (assistsEqual(assists, ASSIST_PRESETS.expert)) return 'expert';
  return 'custom';
}

/** AI difficulty bounds (SessionConfig.aiDifficulty). */
export const AI_DIFFICULTY_MIN = 0;
export const AI_DIFFICULTY_MAX = 110;

// ───────────────────────────── layouts ─────────────────────────────

/** Everything menus / session building need to know about a layout without building it. */
export interface LayoutMeta {
  id: string;
  defId: string;
  reverse: boolean;
  displayName: string;
  /** circuit name (def.name) */
  circuitName: string;
  location: string;
  country: string;
  biome: Biome;
  timeOfDay: TimeOfDay;
  street: boolean;
  fullLaps: number;
  description: string;
  /** real-world circuit data (absent on the original circuits) */
  real?: RealCircuitInfo;
}

export function toLayoutMeta(info: LayoutInfo, def: TrackDef): LayoutMeta {
  return {
    id: info.id,
    defId: def.id,
    reverse: info.reverse,
    displayName: info.displayName || def.name,
    circuitName: def.name,
    location: def.location,
    country: def.country,
    biome: def.biome,
    timeOfDay: def.timeOfDay,
    street: def.street,
    fullLaps: Number.isFinite(def.fullLaps) && def.fullLaps >= 1 ? Math.round(def.fullLaps) : DEFAULT_FULL_LAPS,
    description: def.description,
    ...(def.real ? { real: def.real } : {}),
  };
}

/** Every registered layout (forward + reverse) in registry order. Empty while the registry is unavailable. */
export function listLayouts(): LayoutMeta[] {
  const out: LayoutMeta[] = [];
  for (const info of LAYOUTS) {
    const def = TRACK_DEFS.find((d) => d.id === info.defId);
    if (def) out.push(toLayoutMeta(info, def));
  }
  return out;
}

export function findLayout(layoutId: string): LayoutMeta | null {
  return listLayouts().find((l) => l.id === layoutId) ?? null;
}

/** The requested layout, or the first registered one. Throws only when no layout is registered at all. */
export function layoutOrDefault(layoutId: string): LayoutMeta {
  const all = listLayouts();
  const found = all.find((l) => l.id === layoutId) ?? all[0];
  if (!found) throw new Error('沒有可用的賽道佈局');
  return found;
}
