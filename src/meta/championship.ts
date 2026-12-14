import { DEFAULT_RULES } from '../core/defaults';
import { CALENDAR_2025 } from '../data/championship2025';
import { grid2025 } from '../data/grid2025';
import type { SessionContext, WeekendPlan } from './context';
import { asRecord, int } from './guards';
import { expandQualifying, weekendSessions, type WeekendStep } from './options';
import type { ProgressInput } from './progression';
import type { Roster } from './roster';
import { loadProfile, loadSetup } from './save';
import { attachSprint, recordRace, sanitizePendingSprint, sanitizeRoundRecords, withPendingSprint, type CalendarRound, type PendingSprint, type RoundRecord } from './season';
import { readRecord, removeRecord, writeRecord } from './storage';

const KEY = 'championship';
export const championshipCalendar: CalendarRound[] = CALENDAR_2025.map(event => ({ layoutId: event.id, weather: 'dynamic' }));

// A championship always uses that event's entries, even when the other modes use an imported roster.
export function championshipGrid(layoutId: string): Roster {
  const { teams, drivers } = grid2025(layoutId);
  return { teams, drivers: drivers.filter(d => d.teamId) };
}

export interface Championship {
  driverId: string;
  aiDifficulty: number;
  results: RoundRecord[];
  pendingSprint: PendingSprint | null;
  step: WeekendStep;
  qualifyingOrder: string[] | null;
  sprintQualifyingOrder: string[] | null;
}

function weekend(round: number) {
  return expandQualifying(weekendSessions(CALENDAR_2025[round]?.sprintLaps ? 'sprint' : 'full'), 'knockout');
}

export function loadChampionship(): Championship {
  const saved = asRecord(readRecord(KEY));
  const results = sanitizeRoundRecords(saved.results, CALENDAR_2025.length);
  if (results.some((r, i) => r.layoutId !== CALENDAR_2025[i].id)) results.length = 0;
  const round = results.length;
  const event = CALENDAR_2025[round] ?? CALENDAR_2025[round - 1];
  const { drivers } = championshipGrid(event.id);
  const ids = new Set(drivers.map(d => d.id));
  const order = (value: unknown): string[] | null => Array.isArray(value) && value.length === ids.size &&
    new Set(value).size === ids.size && value.every(id => ids.has(id)) ? value : null;
  const pending = sanitizePendingSprint(saved.pendingSprint);
  const pendingSprint = event.sprintLaps && pending?.round === round ? pending : null;
  const steps = weekend(round);
  const next = steps.find(step => step === saved.step);
  const step = pendingSprint && (!next || steps.indexOf(next) <= steps.indexOf('sprint')) ? 'q1' : next ?? 'fp1';
  const driverId = saved.driverId === 'doohan' && ids.has('colapinto') ? 'colapinto' : saved.driverId;
  return {
    driverId: drivers.find(d => d.id === driverId)?.id ?? drivers[0].id,
    aiDifficulty: int(saved.aiDifficulty, 0, 110, 80), results, pendingSprint, step,
    qualifyingOrder: order(saved.qualifyingOrder), sprintQualifyingOrder: order(saved.sprintQualifyingOrder),
  };
}

export function resetChampionship() { removeRecord(KEY); }

export function championshipSession(save: Championship): SessionContext & { plan: WeekendPlan; step: WeekendStep } {
  const round = save.results.length;
  const event = CALENDAR_2025[round];
  const roster = championshipGrid(event.id);
  const driver = roster.drivers.find(d => d.id === save.driverId)!;
  const steps = weekend(round);
  const request: WeekendPlan['request'] = {
    mode: 'grandPrix', kind: 'race', layoutId: event.id, raceLaps: event.laps, weather: 'dynamic', timeOfDay: 'auto',
    regulation: '2025', aiDifficulty: save.aiDifficulty, qualifying: 'knockout',
    rules: { ...DEFAULT_RULES, mandatoryPitStop: true, damage: 'full', formationLap: true },
    seed: Number(event.date.replaceAll('-', '')), roster, aiCount: null, gridOrder: null,
    playerStartPosition: null, ghost: null, objective: null,
    players: [{ playerIndex: 0, driverId: driver.id, teamId: driver.teamId, setup: loadSetup(event.id),
      assists: loadProfile().assists, startCompound: null }],
  };
  return {
    returnTo: 'championship', round, storyId: null, step: save.step, weekendQueue: steps.slice(steps.indexOf(save.step) + 1),
    plan: { request, qualifyingOrder: save.qualifyingOrder, sprintQualifyingOrder: save.sprintQualifyingOrder },
  };
}

/** Save the next stage, not a second copy of the race world. A replay or stale result cannot advance it twice. */
export function recordChampionship({ result, ctx, config }: ProgressInput): string | null {
  const save = loadChampionship();
  const round = save.results.length;
  const event = CALENDAR_2025[round];
  if (!event || ctx.round !== round || ctx.step !== save.step || result.layoutId !== event.id) return null;
  save.driverId = config.players[0].driverId;
  save.aiDifficulty = config.aiDifficulty;
  if (result.kind === 'race' && !result.sprint) {
    save.results.push(attachSprint(recordRace(result), save.pendingSprint, round));
    save.pendingSprint = null;
    save.qualifyingOrder = save.sprintQualifyingOrder = null;
    save.step = 'fp1';
  } else {
    if (result.kind === 'race') save.pendingSprint = withPendingSprint(round, result);
    save.qualifyingOrder = ctx.plan?.qualifyingOrder ?? null;
    save.sprintQualifyingOrder = ctx.plan?.sprintQualifyingOrder ?? null;
    save.step = ctx.weekendQueue[0];
  }
  if (!writeRecord(KEY, save)) return '瀏覽器無法儲存，錦標賽進度只保留到關閉頁面為止。';
  return `2025 錦標賽已儲存・已完成 ${save.results.length} / ${CALENDAR_2025.length} 站`;
}
