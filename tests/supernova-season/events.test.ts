/**
 * What happens to the teams during the championship (RULEBOOK.season): APXGP's package and floors by round, the sanction for
 * safety cars, a seat handed over, and the weather and local start of each round.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import type { SessionConfig, WorldState } from '../../src/core/types';
import { FILM_GRID } from '../../src/data/filmGrid';
import { FILM_ROUNDS } from '../../src/data/filmSeason';
import { RULEBOOK } from '../../src/data/rulebook';
import { getLayout } from '../../src/data/tracks';
import { APXGP_DRIVERS, calendarNews, championshipRoster, championshipSession, filmCar, handSeat, loadChampionship, playerDriver, raceSeats, recordChampionship, roundNews, sanctions, saveChampionship, seasonEnding, seatChange, type Championship } from '../../src/meta/championship';
import type { RoundRecord } from '../../src/meta/season';
import { buildSessionConfig, validateSessionConfig, weekendRequest } from '../../src/meta/sessionBuilder';
import { MemoryStore, setStore } from '../../src/meta/storage';
import { buildSessionResult, createWorld } from '../../src/race';
import { siteOf } from '../../src/supernova/daylight';
import { paddockLines, seatChoices } from '../../src/ui/menus/components/paddock';
import { raceWeatherLabel } from '../../src/ui/menus/labels';
import { controlLines } from '../../src/ui/menus/screens/results';
import { useSeasonTracks } from '../seasonFixture';

useSeasonTracks();
beforeEach(() => setStore(new MemoryStore()));

const QUALIFIED = FILM_GRID.teams.flatMap((t) => t.driverIds);
const TOP_TEN = RULEBOOK.qualifying.topTen.value;

/** Rounds already raced; `safetyCars` has the ones each team is to blame for. */
const raced = (...safetyCars: Record<string, number>[]): RoundRecord[] => safetyCars.map((count, i) => ({
  layoutId: FILM_ROUNDS[i].id, weather: 'clear', fastestLapDriverId: null, safetyCars: count,
  classification: [{ driverId: 'verstappen', teamId: 'redbull', position: 1, gridPosition: 1, points: 25, status: 'finished' }],
}));
/** A championship on the Sunday of the round after `results`. */
function sunday(results: RoundRecord[], driverId = 'hayes'): Championship {
  return { ...loadChampionship(), driverId, results, step: 'race', qualifyingOrder: QUALIFIED };
}
function raceConfig(save: Championship): SessionConfig {
  const config = buildSessionConfig(weekendRequest(championshipSession(save).plan, 'race'));
  expect(validateSessionConfig(config)).toEqual([]);
  return config;
}
const world = (config: SessionConfig): WorldState => createWorld(config, getLayout(config.layoutId));
const rounds = (n: number): RoundRecord[] => raced(...Array<Record<string, number>>(n).fill({}));

describe('the car of the season', () => {
  test('a package from round 1; the combat floor from round 4, off again for round 8 only', () => {
    expect(FILM_ROUNDS.map((_, i) => filmCar(i).floor)).toEqual(['old', 'old', 'old', 'combat', 'combat', 'combat', 'combat', 'old', 'combat']);
    for (let i = 0; i < FILM_ROUNDS.length; i++) expect(filmCar(i).parts).toEqual(RULEBOOK.season.package.value.parts);
    expect(FILM_ROUNDS.map((_, i) => roundNews(i, []).length)).toEqual([1, 0, 0, 1, 0, 0, 0, 1, 1]);
  });

  test('it is on both APXGP cars whoever plays, takes less from the wake, drags a little more, and no other team has it', () => {
    for (const driverId of ['hayes', 'leclerc']) {
      // on one circuit: every car has wings for the circuit it is on
      const spec = (done: number, id: string) => createWorld(raceConfig(sunday(rounds(done), driverId)), getLayout('silverstone')).cars.find((c) => c.driverId === id)!.spec;
      const { dirtyAir, drag } = RULEBOOK.season.combatFloor.value;
      for (const id of ['hayes', 'pearce']) {
        const [old, combat, banned] = [spec(2, id), spec(3, id), spec(7, id)];
        expect([old.dirtyAir, combat.dirtyAir, banned.dirtyAir]).toEqual([1.25, dirtyAir, 1.25]);
        expect(combat.dragArea / old.dragArea).toBeCloseTo(drag, 6);
        expect(combat.downforceArea).toBeCloseTo(old.downforceArea, 6);
        expect(banned.dragArea).toBeCloseTo(old.dragArea, 6);
      }
      expect(spec(3, 'sainz')).toEqual(spec(2, 'sainz'));
    }
  });
});

describe('the sanction', () => {
  test('three safety cars in three rounds, by any team, once; then the count starts again', () => {
    const teams = (...s: Record<string, number>[]) => sanctions(raced(...s)).teams;
    expect(teams({ apxgp: 2 })).toEqual([]);
    expect(teams({ apxgp: 1 }, { apxgp: 1 }, { apxgp: 1 })).toEqual(['apxgp']);
    expect(teams({ haas: 3, apxgp: 2 }, { apxgp: 1 })).toEqual(['apxgp']); // Haas has served its own
    expect(teams({ haas: 3 })).toEqual(['haas']);
    // three rounds back it no longer counts
    expect(teams({ apxgp: 2 }, {}, {}, { apxgp: 1 })).toEqual([]);
    // a race after the sanction: nothing left of what it was for
    expect(teams({ apxgp: 3 }, { apxgp: 2 })).toEqual([]);
    expect(teams({ apxgp: 3 }, { apxgp: 2 }, { apxgp: 1 })).toEqual(['apxgp']);
    expect(sanctions(raced({ apxgp: 3 }, { apxgp: 2 })).count('apxgp')).toBe(2);
  });

  test('both cars start from the back in the order they qualified, keep the tyres of their qualifying, and it is news', () => {
    const results = raced({ ferrari: 3 });
    const config = raceConfig(sunday(results));
    const ferrari = FILM_GRID.teams.find((t) => t.id === 'ferrari')!.driverIds;
    expect(config.grid.map((g) => g.driverId)).toEqual([...QUALIFIED.filter((id) => !ferrari.includes(id)), ...ferrari]);
    expect(config.grid.slice(-2).map((g) => g.qualified)).toEqual(ferrari.map((id) => QUALIFIED.indexOf(id) + 1));
    const w = world(config);
    for (const car of w.cars) {
      const soft = car.race.sets!.filter((s) => s.compound === 'soft' && s.laps === 0).length;
      expect(soft).toBe(QUALIFIED.indexOf(car.driverId) >= TOP_TEN ? 1 : 0);
    }
    expect(roundNews(1, results).join()).toContain('Ferrari');
    expect(roundNews(2, raced({ ferrari: 3 }, {})).join()).not.toContain('Ferrari');
    // not in practice or qualifying
    const q1 = buildSessionConfig(weekendRequest(championshipSession({ ...sunday(results), step: 'q1' }).plan, 'q1'));
    expect(q1.grid.every((g) => g.qualified === undefined)).toBe(true);
  });
});

describe('a seat handed over', () => {
  test('free until qualifying starts, at the back after it, never in between; only APXGP', () => {
    const at = (step: Championship['step'], driverId = 'hayes') => seatChange({ ...sunday([], driverId), step });
    expect((['fp1', 'fp3', 'q1', 'q2', 'q3', 'race'] as const).map((s) => at(s))).toEqual(['free', 'free', 'free', null, null, 'late']);
    expect(at('fp1', 'leclerc')).toBeNull();
    expect(at('race', 'pearce')).toBe('late');
  });

  test('before qualifying the reserve simply takes the seat, and the player goes with it', () => {
    const save = loadChampionship();
    handSeat(save, 'pearce');
    expect(save).toMatchObject({ driverId: 'hayes', seats: ['hayes', 'cortez'], substitute: null });
    handSeat(save, 'hayes');
    expect(save).toMatchObject({ driverId: 'pearce', seats: ['pearce', 'cortez'] });
    saveChampionship(save);
    expect(loadChampionship()).toEqual(save);
    const { request } = championshipSession(loadChampionship()).plan;
    expect(request.players[0]).toMatchObject({ driverId: 'pearce', teamId: 'apxgp' });
    expect(request.roster.drivers.filter((d) => d.teamId === 'apxgp').map((d) => d.id)).toEqual(['pearce', 'cortez']);
    expect(request.roster.drivers).toHaveLength(22);
  });

  test('after qualifying that car starts last, whoever drove it to its place; the other one keeps its own', () => {
    for (const [out, player] of [['hayes', 'cortez'], ['pearce', 'hayes']] as const) {
      const save = sunday(rounds(8));
      handSeat(save, out);
      saveChampionship(save);
      const loaded = loadChampionship();
      expect(loaded.substitute).toEqual({ out, in: 'cortez' });
      expect(playerDriver(loaded)).toBe(player);
      const config = raceConfig(loaded);
      expect(config.players[0].driverId).toBe(player);
      const order = config.grid.map((g) => g.driverId);
      expect(order).toHaveLength(22);
      expect(order.at(-1)).toBe('cortez');
      expect(order).not.toContain(out);
      expect(order.slice(0, -1)).toEqual(QUALIFIED.filter((id) => id !== out));
      // changed back: as if nothing had happened
      handSeat(loaded, out);
      expect(loaded.substitute).toBeNull();
      expect(raceConfig(loaded).grid.map((g) => g.driverId)).toEqual(QUALIFIED);
    }
  });

  test('it starts last behind a team with a sanction, and behind its own team-mate when that team is APXGP', () => {
    for (const [teamId, back] of [['ferrari', ['leclerc', 'sainz', 'cortez']], ['apxgp', ['hayes', 'cortez']]] as const) {
      const save = sunday(raced({ [teamId]: 3 }));
      handSeat(save, 'pearce');
      const { grid } = raceConfig(save);
      expect(grid).toHaveLength(22);
      expect(grid.slice(-back.length).map((g) => g.driverId)).toEqual([...back]);
      expect(grid.at(-1)!.qualified).toBeUndefined();
    }
  });

  test('the race is recorded with who drove it, and that pair opens the next weekend', () => {
    const save = sunday(rounds(1));
    handSeat(save, 'hayes');
    saveChampionship(save);
    const ctx = championshipSession(loadChampionship());
    const config = raceConfig(loadChampionship());
    const w = world(config);
    w.cars.forEach((car, i) => { car.status = 'finished'; car.timing.lapsCompleted = config.laps; car.timing.finishTime = 5000 + i; });
    recordChampionship({ config, ctx, result: buildSessionResult(w), trackLimitWarnings: 0, ghost: null, qualifyingOrder: null, date: '' });
    const next = loadChampionship();
    expect(next.results).toHaveLength(2);
    expect(next.results[1].classification.some((e) => e.driverId === 'cortez' && e.teamId === 'apxgp')).toBe(true);
    expect(next).toMatchObject({ driverId: 'cortez', seats: ['cortez', 'pearce'], substitute: null, step: 'fp1' });
  });

  test('a save that names nobody\'s seats or a stranger falls back to the listed pair', () => {
    for (const seats of [['hayes', 'hayes'], ['hayes', 'leclerc'], 'x', null]) {
      saveChampionship({ ...loadChampionship(), seats: seats as Championship['seats'] });
      expect(raceSeats(loadChampionship())).toEqual(['hayes', 'pearce']);
    }
    expect(APXGP_DRIVERS).toEqual(['hayes', 'pearce', 'cortez']);
  });
});

describe('what the pages say', () => {
  const winner = (driverId: string, teamId: string, position = 1) => ({ driverId, teamId, position, gridPosition: 5, points: position === 1 ? 25 : 0, status: 'finished' as const });
  /** Nine rounds: Verstappen wins them all, except round `won` (0-based), which `by` wins. */
  const season = (won: number, by = 'pearce'): RoundRecord[] => rounds(9).map((r, i) => ({
    ...r,
    classification: i === won ? [winner(by, 'apxgp'), winner('verstappen', 'redbull', 2)] : [winner('verstappen', 'redbull'), winner('hayes', 'apxgp', 4), winner('pearce', 'apxgp', 9)],
  }));

  test('the paddock: floor, package and the safety cars on the count of the player\'s own team', () => {
    const lines = (save: Championship) => Object.fromEntries(paddockLines(save));
    expect(lines(sunday(raced({ apxgp: 2, ferrari: 1 })))).toEqual({ 底板: '舊底板', 升級套件: '已裝上', 碰撞造成的安全車或紅旗: '近 3 站 2 次（滿 3 次受罰）' });
    expect(lines(sunday(rounds(3))).底板).toBe('戰鬥底板');
    expect(lines(sunday(rounds(7))).底板).toBe('舊底板（戰鬥底板停用中）');
    expect(lines(sunday(raced({ apxgp: 2, ferrari: 1 }), 'leclerc'))).toEqual({ 碰撞造成的安全車或紅旗: '近 3 站 1 次（滿 3 次受罰）' });
    const save = sunday(raced({ apxgp: 1 }));
    handSeat(save, 'hayes');
    expect(lines(save).碰撞造成的安全車或紅旗).toContain('1 次');
  });

  test('the seat buttons name who comes in, and take a late change back', () => {
    const labels = (save: Championship) => seatChoices(save).map((c) => c.label);
    const save = sunday([]);
    expect(labels(save)).toEqual(['Cortez 接替 Hayes', 'Cortez 接替 Pearce']);
    handSeat(save, 'pearce');
    expect(labels(save)).toEqual(['Cortez 接替 Hayes', '取消換人：Pearce 回到車上']);
    expect(labels({ ...save, step: 'q3' })).toEqual([]);
    expect(labels(sunday([], 'norris'))).toEqual([]);
  });

  test('the calendar has the news of the rounds that are due, and the win that saves the team', () => {
    const results = season(1).slice(0, 5);
    expect(calendarNews(1, results)).toEqual(['APXGP 在這一站獲勝']);
    expect(calendarNews(3, results).join()).toContain('戰鬥底板');
    expect(calendarNews(7, results)).toEqual([]);
    expect(calendarNews(7, season(1)).join()).toContain('停用');
    const [dry, wet] = ['monza', 'zandvoort'].map((id) => FILM_ROUNDS.find((r) => r.id === id)!);
    expect([raceWeatherLabel(dry.weather, dry.changes), raceWeatherLabel(wet.weather, wet.changes)]).toEqual(['晴天', '陰天・賽中有小雨、大雨']);
  });

  test('an ending for a season that was saved, sold, won and lost', () => {
    const ending = (driverId: string, results: RoundRecord[]) => {
      const { heading, cards } = seasonEnding({ ...loadChampionship(), driverId, results });
      return [heading, ...cards.map((c) => c.text)].join('\n');
    };
    const saved = ending('hayes', season(8));
    expect(saved).toContain('車隊保住了');
    expect(saved).toMatch(/第 9 站.*Pearce 為 APXGP 贏下正賽/);
    expect(saved).not.toContain('售出');
    const sold = ending('hayes', season(-1));
    expect(sold).toContain('遭到出售');
    expect(sold).toContain('第 4 名');
    expect(ending('verstappen', season(-1))).toMatch(/你是本季車手冠軍[^]*九站 9 勝/);
    expect(ending('leclerc', season(-1))).toMatch(/沒有拿下車手冠軍[^]*Verstappen，225 分，比你多 225 分/);
  });

  test('the results say which team brought the safety car out, and the save who starts the next round from the back', () => {
    const save = sunday(raced({ ferrari: 2 }));
    saveChampionship(save);
    const ctx = championshipSession(loadChampionship());
    const config = raceConfig(loadChampionship());
    const w = world(config);
    w.cars.forEach((car, i) => { car.status = 'finished'; car.timing.lapsCompleted = config.laps; car.timing.finishTime = 5000 + i; });
    w.race.blamed.push(w.cars.find((c) => c.teamId === 'ferrari')!.id);
    const result = buildSessionResult(w);
    expect(controlLines(result, (id) => id, (id) => id.toUpperCase())).toContain('因碰撞造成的安全車或紅旗：FERRARI 1 次');
    const note = recordChampionship({ config, ctx, result, trackLimitWarnings: 0, ghost: null, qualifyingOrder: null, date: '' });
    expect(note).toContain('下一站 Ferrari 的兩台車從最後面起跑');
  });

  test('the standings keep an APXGP driver who raced and lost the seat', () => {
    const save = { ...loadChampionship(), results: season(-1).slice(0, 2), seats: ['hayes', 'cortez'] as [string, string] };
    const ids = (s: Championship) => championshipRoster(s).drivers.filter((d) => d.teamId === 'apxgp').map((d) => d.id);
    expect(ids(save)).toEqual(['hayes', 'cortez', 'pearce']);
    expect(ids(loadChampionship())).toEqual(['hayes', 'pearce']);
  });
});

describe('weather and time of each round', () => {
  test('the race has that round\'s weather to come; practice and qualifying the weather of the weekend', () => {
    for (const [i, round] of FILM_ROUNDS.entries()) {
      const config = raceConfig(sunday(rounds(i)));
      const w = world(config);
      expect(w.weather.kind).toBe(round.weather);
      expect(w.weather.forecast.map((f) => f.kind)).toEqual(round.changes.map((c) => c.kind));
      const times = w.weather.forecast.map((f) => f.time);
      expect(times).toEqual([...times].sort((a, b) => a - b));
      const { plan } = championshipSession({ ...sunday(rounds(i)), step: 'fp1' });
      expect(world(buildSessionConfig(weekendRequest(plan, 'fp1'))).weather).toMatchObject({ kind: round.weather, forecast: [] });
    }
    expect(FILM_ROUNDS.filter((r) => r.changes.some((c) => c.kind === 'lightRain')).map((r) => r.id)).toEqual(['zandvoort', 'spa']);
  });

  test('the start on the calendar is the hour the sky is drawn for: Abu Dhabi at dusk, Las Vegas at night', () => {
    for (const { id, start } of FILM_ROUNDS) expect(Number(start.slice(0, 2)) + Number(start.slice(3)) / 60).toBe(siteOf(id)[8]);
    const light = (id: string) => getLayout(id).def.timeOfDay;
    expect([light('silverstone'), light('las-vegas'), light('yas-marina')]).toEqual(['day', 'night', 'dusk']);
  });
});
