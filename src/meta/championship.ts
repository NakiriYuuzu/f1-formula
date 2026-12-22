import { DEFAULT_RULES } from '../core/defaults';
import { APXGP_OBJECTIVE, FILM_ROUNDS, TITLE_OBJECTIVE, type SeasonObjective } from '../data/filmSeason';
import { FILM_GRID } from '../data/filmGrid';
import type { SessionContext, WeekendPlan } from './context';
import { asRecord, int } from './guards';
import { expandQualifying, weekendSessions, type WeekendStep } from './options';
import type { ProgressInput } from './progression';
import { cloneRoster, type Roster } from './roster';
import { loadProfile, loadSetup } from './save';
import { classifiedFinish, driverStandings, recordRace, sanitizeRoundRecords, type CalendarRound, type RoundRecord } from './season';
import { DEFAULT_PLAYER_DRIVER } from './sessionBuilder';
import { readRecord, removeRecord, writeRecord } from './storage';

const KEY = 'championship';
export const championshipCalendar: CalendarRound[] = FILM_ROUNDS.map(event => ({ layoutId: event.id, weather: 'dynamic' }));
const WEEKEND = expandQualifying(weekendSessions('full'), 'knockout');

// A championship always uses the film's entries, even when the other modes use an imported roster.
export function championshipGrid(): Roster {
  return cloneRoster({ teams: FILM_GRID.teams, drivers: FILM_GRID.drivers.filter(d => d.teamId) });
}

export interface Championship {
  driverId: string;
  aiDifficulty: number;
  results: RoundRecord[];
  step: WeekendStep;
  qualifyingOrder: string[] | null;
}

export function loadChampionship(): Championship {
  const saved = asRecord(readRecord(KEY));
  const results = sanitizeRoundRecords(saved.results, FILM_ROUNDS.length);
  if (results.some((r, i) => r.layoutId !== FILM_ROUNDS[i].id)) results.length = 0;
  const { drivers } = championshipGrid();
  const ids = new Set(drivers.map(d => d.id));
  const order = saved.qualifyingOrder;
  return {
    driverId: drivers.find(d => d.id === saved.driverId)?.id ?? DEFAULT_PLAYER_DRIVER,
    aiDifficulty: int(saved.aiDifficulty, 0, 110, 80), results,
    step: WEEKEND.find(step => step === saved.step) ?? 'fp1',
    qualifyingOrder: Array.isArray(order) && order.length === ids.size && new Set(order).size === ids.size &&
      order.every(id => ids.has(id)) ? order : null,
  };
}

export function resetChampionship() { removeRecord(KEY); }

/** What the player's team needs from the season, and where that stands after the races so far. */
export function objectiveState({ driverId, results }: Pick<Championship, 'driverId' | 'results'>): { objective: SeasonObjective; status: 'open' | 'met' | 'failed' } {
  const teamId = FILM_GRID.drivers.find(d => d.id === driverId)?.teamId;
  const objective = teamId === 'apxgp' ? APXGP_OBJECTIVE : TITLE_OBJECTIVE;
  const over = results.length >= FILM_ROUNDS.length;
  const met = objective.kind === 'win'
    ? results.some(r => r.classification.some(e => e.teamId === teamId && e.position === 1 && classifiedFinish(e)))
    : over && driverStandings(results, [])[0]?.id === driverId;
  return { objective, status: met ? 'met' : over ? 'failed' : 'open' };
}

export function championshipSession(save: Championship): SessionContext & { plan: WeekendPlan; step: WeekendStep } {
  const round = save.results.length;
  const event = FILM_ROUNDS[round];
  const roster = championshipGrid();
  const driver = roster.drivers.find(d => d.id === save.driverId)!;
  const request: WeekendPlan['request'] = {
    mode: 'grandPrix', kind: 'race', layoutId: event.id, raceLaps: event.laps, weather: 'dynamic', timeOfDay: 'auto',
    aiDifficulty: save.aiDifficulty, qualifying: 'knockout',
    rules: { ...DEFAULT_RULES, mandatoryPitStop: true, damage: 'full', formationLap: true },
    seed: Number(event.date.replaceAll('-', '')), roster, aiCount: null, gridOrder: null,
    playerStartPosition: null, ghost: null, objective: null,
    players: [{ playerIndex: 0, driverId: driver.id, teamId: driver.teamId, setup: loadSetup(event.id),
      assists: loadProfile().assists, startCompound: null }],
  };
  return {
    returnTo: 'championship', round, storyId: null, step: save.step, weekendQueue: WEEKEND.slice(WEEKEND.indexOf(save.step) + 1),
    plan: { request, qualifyingOrder: save.qualifyingOrder },
  };
}

/** Save the next stage, not a second copy of the race world. A replay or stale result cannot advance it twice. */
export function recordChampionship({ result, ctx, config }: ProgressInput): string | null {
  const save = loadChampionship();
  const round = save.results.length;
  const event = FILM_ROUNDS[round];
  if (!event || ctx.round !== round || ctx.step !== save.step || result.layoutId !== event.id) return null;
  save.driverId = config.players[0].driverId;
  save.aiDifficulty = config.aiDifficulty;
  const before = objectiveState(save).status;
  if (result.kind === 'race') {
    save.results.push(recordRace(result));
    save.qualifyingOrder = null;
    save.step = 'fp1';
  } else {
    save.qualifyingOrder = ctx.plan?.qualifyingOrder ?? null;
    save.step = ctx.weekendQueue[0];
  }
  if (!writeRecord(KEY, save)) return '瀏覽器無法儲存，錦標賽進度只保留到關閉頁面為止。';
  const { objective, status } = objectiveState(save);
  const news = status === before || status === 'open' ? '' : `。${objective[status]}。`;
  return `錦標賽已儲存・已完成 ${save.results.length} / ${FILM_ROUNDS.length} 站${news}`;
}
