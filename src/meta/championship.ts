import type { CarPartGains } from '../core/types';
import { DEFAULT_RULES } from '../core/defaults';
import { APXGP_OBJECTIVE, FILM_ROUNDS, TITLE_OBJECTIVE, type SeasonObjective } from '../data/filmSeason';
import { FILM_GRID } from '../data/filmGrid';
import { RULEBOOK } from '../data/rulebook';
import type { SessionContext, WeekendPlan } from './context';
import { asRecord, int } from './guards';
import { expandQualifying, isSegment, weekendSessions, type WeekendStep } from './options';
import type { ProgressInput } from './progression';
import { cloneRoster, type Roster } from './roster';
import { loadProfile, loadSetup } from './save';
import { classifiedFinish, driverStandings, recordRace, sanitizeRoundRecords, type CalendarRound, type RoundRecord } from './season';
import { DEFAULT_PLAYER_DRIVER } from './sessionBuilder';
import { readRecord, removeRecord, writeRecord } from './storage';

const KEY = 'championship';
export const championshipCalendar: CalendarRound[] = FILM_ROUNDS.map(({ id, weather, changes, start }) => ({ layoutId: id, weather, changes, start }));
const WEEKEND = expandQualifying(weekendSessions('full'), 'knockout');

const APXGP = 'apxgp';
type Seats = [string, string];
const LISTED: Seats = FILM_GRID.teams.find(t => t.id === APXGP)!.driverIds;
/** Everyone who may drive for APXGP: the listed pair and the reserve. */
export const APXGP_DRIVERS: readonly string[] = [...LISTED, 'cortez'];

/** The film's entries, whatever roster the other modes use, with `seats` in APXGP's cars. */
export function championshipGrid(seats: Seats = LISTED): Roster {
  const { teams, drivers } = cloneRoster(FILM_GRID);
  teams.find(t => t.id === APXGP)!.driverIds = [...seats];
  return { teams, drivers: teams.flatMap(t => t.driverIds.map(id => ({ ...drivers.find(d => d.id === id)!, teamId: t.id }))) };
}

export interface Championship {
  driverId: string;
  aiDifficulty: number;
  results: RoundRecord[];
  step: WeekendStep;
  qualifyingOrder: string[] | null;
  /** APXGP's drivers this weekend */
  seats: Seats;
  /** a seat handed over after qualifying: that car starts the race last */
  substitute: { out: string; in: string } | null;
}

const has = (seats: Seats, id: unknown) => seats.some(seat => seat === id);
const spare = (seats: Seats) => APXGP_DRIVERS.find(id => !has(seats, id))!;
const handOver = (seats: Seats, change: Championship['substitute']) =>
  seats.map(id => id === change?.out ? change.in : id) as Seats;

export function loadChampionship(): Championship {
  const saved = asRecord(readRecord(KEY));
  const results = sanitizeRoundRecords(saved.results, FILM_ROUNDS.length);
  if (results.some((r, i) => r.layoutId !== FILM_ROUNDS[i].id)) results.length = 0;
  const pair = Array.isArray(saved.seats) ? saved.seats : [];
  const seats: Seats = pair.length === 2 && pair[0] !== pair[1] && pair.every(id => APXGP_DRIVERS.includes(id)) ? [pair[0], pair[1]] : [...LISTED];
  const { drivers } = championshipGrid(seats);
  const ids = new Set(drivers.map(d => d.id));
  const order = saved.qualifyingOrder;
  const step = WEEKEND.find(s => s === saved.step) ?? 'fp1';
  const { out } = asRecord(saved.substitute);
  return {
    driverId: drivers.find(d => d.id === saved.driverId)?.id ?? (has(seats, DEFAULT_PLAYER_DRIVER) ? DEFAULT_PLAYER_DRIVER : seats[0]),
    aiDifficulty: int(saved.aiDifficulty, 0, 110, 80), results, step,
    qualifyingOrder: Array.isArray(order) && order.length === ids.size && new Set(order).size === ids.size &&
      order.every(id => ids.has(id)) ? order : null,
    seats, substitute: step === 'race' && has(seats, out) ? { out: String(out), in: spare(seats) } : null,
  };
}

export function saveChampionship(save: Championship): boolean { return writeRecord(KEY, save); }
export function resetChampionship() { removeRecord(KEY); }

// ───────────────────────────── the season's events ─────────────────────────────

/** Who drives APXGP's cars in the next session, and the player: a seat handed over late counts. */
export const raceSeats = (save: Championship): Seats => handOver(save.seats, save.substitute);
export const playerDriver = (save: Championship) => save.driverId === save.substitute?.out ? save.substitute.in : save.driverId;

const teamOf = (driverId: string) => APXGP_DRIVERS.includes(driverId) ? APXGP : FILM_GRID.drivers.find(d => d.id === driverId)?.teamId ?? '';

/** Can the player change APXGP's drivers now? Freely before qualifying, at the price of the last place on the grid after it. */
export function seatChange(save: Championship): 'free' | 'late' | null {
  if (teamOf(save.driverId) !== APXGP || save.results.length >= FILM_ROUNDS.length) return null;
  return save.step === 'race' ? 'late' : isSegment(save.step) && save.step !== 'q1' ? null : 'free';
}

/** Hand `out`'s seat to the driver without one. After qualifying the same call for the same seat takes it back. */
export function handSeat(save: Championship, out: string): void {
  const change = seatChange(save);
  if (change === 'late') save.substitute = save.substitute?.out === out ? null : { out, in: spare(save.seats) };
  if (change !== 'free' || !has(save.seats, out)) return;
  const next = { out, in: spare(save.seats) };
  save.seats = handOver(save.seats, next);
  if (save.driverId === out) save.driverId = next.in;
}

/** What is on APXGP's cars in a round (0-based): the package, and which floor. */
export function filmCar(round: number): { floor: 'old' | 'combat'; parts: CarPartGains; dirtyAir?: number; drag?: number } {
  const { package: kit, combatFloor, floorBan } = RULEBOOK.season;
  const parts = round + 1 >= kit.value.from ? { ...kit.value.parts } : {};
  if (round + 1 < combatFloor.value.from || round + 1 === floorBan.value) return { floor: 'old', parts };
  return { floor: 'combat', parts, dirtyAir: combatFloor.value.dirtyAir, drag: combatFloor.value.drag };
}

/** Teams that start round `results.length` from the back, and the safety cars each team has on its count (RULEBOOK.season.sanction). */
export function sanctions(results: readonly RoundRecord[]): { teams: string[]; count: (teamId: string) => number } {
  const { safetyCars, rounds } = RULEBOOK.season.sanction.value;
  // a sanction wipes the count: only the rounds from it on are added up again
  const since = new Map<string, number>();
  const count = (id: string, round: number) => results.slice(Math.max(since.get(id) ?? 0, round - rounds), round)
    .reduce((sum, r) => sum + (r.safetyCars?.[id] ?? 0), 0);
  let teams: string[] = [];
  for (let round = 1; round <= results.length; round++) {
    teams = FILM_GRID.teams.map(t => t.id).filter(id => count(id, round) >= safetyCars);
    if (round < results.length) for (const id of teams) since.set(id, round);
  }
  return { teams, count: id => count(id, results.length) };
}

/** The news of a round (0-based) of the season so far, zh-TW. */
export function roundNews(round: number, results: readonly RoundRecord[]): string[] {
  const { package: kit, combatFloor, floorBan, sanction } = RULEBOOK.season;
  const news: string[] = [];
  if (round + 1 === kit.value.from) news.push('APXGP 的升級套件到位：新的前翼、尾翼、底板與懸吊');
  if (round + 1 === combatFloor.value.from) news.push('APXGP 換上戰鬥底板：跟車時更穩，直線稍慢');
  if (round + 1 === floorBan.value) news.push('賽會接獲檢舉，APXGP 的戰鬥底板停用一站，裝回舊底板');
  if (round === floorBan.value) news.push('檢舉不成立，APXGP 恢復使用戰鬥底板');
  for (const id of sanctions(results.slice(0, round)).teams) {
    news.push(`${FILM_GRID.teams.find(t => t.id === id)!.name} 近 ${sanction.value.rounds} 站的碰撞造成 ${sanction.value.safetyCars} 次以上安全車，本站兩台車從最後起跑`);
  }
  return news;
}

/** What the player's team needs from the season, and where that stands after the races so far. */
export function objectiveState({ driverId, results }: Pick<Championship, 'driverId' | 'results'>): { objective: SeasonObjective; status: 'open' | 'met' | 'failed' } {
  const teamId = teamOf(driverId);
  const objective = teamId === APXGP ? APXGP_OBJECTIVE : TITLE_OBJECTIVE;
  const over = results.length >= FILM_ROUNDS.length;
  const met = objective.kind === 'win'
    ? results.some(r => r.classification.some(e => e.teamId === teamId && e.position === 1 && classifiedFinish(e)))
    : over && driverStandings(results, [])[0]?.id === driverId;
  return { objective, status: met ? 'met' : over ? 'failed' : 'open' };
}

// ───────────────────────────── the weekend ─────────────────────────────

export function championshipSession(save: Championship): SessionContext & { plan: WeekendPlan; step: WeekendStep } {
  const round = save.results.length;
  const event = FILM_ROUNDS[round];
  const roster = championshipGrid(raceSeats(save));
  const { parts, dirtyAir, drag } = filmCar(round);
  Object.assign(roster.teams.find(t => t.id === APXGP)!, dirtyAir ? { dirtyAir, drag } : {});
  const penalised = sanctions(save.results).teams;
  const driver = roster.drivers.find(d => d.id === playerDriver(save))!;
  const request: WeekendPlan['request'] = {
    mode: 'grandPrix', kind: 'race', layoutId: event.id, raceLaps: event.laps, weather: event.weather, forecast: [...event.changes], timeOfDay: 'auto',
    aiDifficulty: save.aiDifficulty, qualifying: 'knockout',
    rules: { ...DEFAULT_RULES, mandatoryPitStop: true, damage: 'full', formationLap: true },
    seed: Number(event.date.replaceAll('-', '')), roster, aiCount: null, gridOrder: null,
    backOfGrid: roster.drivers.filter(d => penalised.includes(d.teamId)).map(d => d.id),
    playerStartPosition: null, ghost: null, objective: null, development: { [APXGP]: parts },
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
    save.seats = raceSeats(save);
    save.substitute = null;
  } else {
    save.qualifyingOrder = ctx.plan?.qualifyingOrder ?? null;
    save.step = ctx.weekendQueue[0];
  }
  if (!saveChampionship(save)) return '瀏覽器無法儲存，錦標賽進度只保留到關閉頁面為止。';
  const { objective, status } = objectiveState(save);
  const news = status === before || status === 'open' ? '' : `。${objective[status]}。`;
  return `錦標賽已儲存・已完成 ${save.results.length} / ${FILM_ROUNDS.length} 站${news}`;
}
