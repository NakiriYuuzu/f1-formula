import { afterAll, beforeEach, expect, test } from 'bun:test';
import type { SessionConfig } from '../../src/core/types';
import type { SessionContext } from '../../src/meta/context';
import { CALENDAR_2023 } from '../../src/data/filmSeason';

const { DEFAULT_ASSISTS, DEFAULT_SETUP } = await import('../../src/core/defaults');
const { getLayout } = await import('../../src/data/tracks');
const { createWorld, buildSessionResult, simulateLapTimes } = await import('../../src/race');
const { applyCareerRace, applyCareerSprint, createCareer, careerRequest, startNextCareerSeason } = await import('../../src/meta/career');
const { createMyTeam, myTeamRequest, startNextMyTeamSeason } = await import('../../src/meta/myTeam');
const { expandQualifying, weekendSessions, isSegment, findLayout, sprintLaps } = await import('../../src/meta/options');
const { DEFAULT_SEASON_SETTINGS: settings, seasonWeekend, isSprintRound, standingsRecords, driverStandings, teamStandings, createCalendar } = await import('../../src/meta/season');
const { buildSessionConfig, validateSessionConfig, classifyQualifying, afterQualifying, weekendRequest, requestFromConfig } = await import('../../src/meta/sessionBuilder');
const { saveCareer, saveMyTeam, loadCareer, loadMyTeam, loadProfile } = await import('../../src/meta/save');
const { setStore, MemoryStore } = await import('../../src/meta/storage');
const { applyWeekendProgress } = await import('../../src/ui/menus/flow');
const { useFictionalRoster } = await import('../rosterFixture');

const layouts = CALENDAR_2023.flatMap(({ id }) => [
  { id: `${id}-rev`, defId: id, reverse: true, real: true },
  { id, defId: id, reverse: false, real: true },
]).reverse();
const livery = { primary: '#ff0000', secondary: '#000000', accent: '#ffffff' };
const identity = { firstName: 'Test', lastName: 'Driver', abbr: 'TST', number: 2, nationality: 'TWN', helmet: livery };
const player = { assists: DEFAULT_ASSISTS, setup: DEFAULT_SETUP, startCompound: null };
const career = () => createCareer(identity, 'kestrel', settings, 42, layouts);
const team = () => createMyTeam({ name: 'Test', shortName: 'TST', livery, identity, teammateId: '', powerUnit: 'Orion', settings }, 42, layouts);
const round = { layoutId: 'cota', weather: 'clear' } as const;

beforeEach(() => {
  setStore(new MemoryStore());
  useFictionalRoster(); // Stable 20-driver fixture; My Team adds two cars.
});
afterAll(() => {
  setStore(null);
});

test('both season modes: 22 forward races and six scheduled sprints, including after rollover', () => {
  expect(settings).toMatchObject({ format: 'full', laps: 'p100', sprintWeekends: true, calendar: 'real' });
  const c = career(), t = team();
  for (const save of [c, t, startNextCareerSeason(c, 8, layouts), startNextMyTeamSeason(t, 8, layouts)]) {
    expect(save.calendar.map((r) => r.layoutId)).toEqual(CALENDAR_2023.map((r) => r.id));
    const sprintRounds = save.calendar.flatMap((r, i) => isSprintRound(save.settings, i, save.calendar) ? [i + 1] : []);
    expect(sprintRounds).toEqual([4, 9, 12, 17, 18, 20]);
  }
  // the real distances of baku, spielberg, spa, lusail, cota and interlagos in 2023 (spa: 15 scheduled, 11 raced)
  expect(CALENDAR_2023.filter((r) => r.sprint).map((r) => sprintLaps(r.laps))).toEqual([17, 24, 15, 19, 19, 24]);
  expect(sprintLaps(5)).toBe(2);
  expect(createCalendar(1, layouts, 'random')).toHaveLength(12);
  expect(seasonWeekend(settings, 0, c.calendar)).toEqual(['fp1', 'fp2', 'fp3', 'qualifying', 'race']);
  expect(seasonWeekend(settings, 3, c.calendar)).toEqual(['fp1', 'sprintQualifying', 'sprint', 'qualifying', 'race']);
  expect(seasonWeekend({ ...settings, format: 'qualiRace' }, 3, c.calendar)).toEqual(['sprintQualifying', 'sprint', 'qualifying', 'race']);
  expect(seasonWeekend({ ...settings, sprintWeekends: false }, 3, c.calendar)).toEqual(weekendSessions('full'));
  expect(weekendSessions('raceOnly')).toEqual(['race']);
});

// The real classifier awards points, not the test. Supply deterministic times rather than driving 75 laps.
function classify(config: SessionConfig, order: string[]) {
  const world = createWorld(config, getLayout(config.layoutId));
  world.session.startTime = 0;
  for (const car of world.cars) {
    const rank = order.indexOf(car.driverId);
    car.status = 'finished';
    car.timing.lapsCompleted = config.kind === 'race' ? config.laps : 1;
    car.timing.finishTime = config.laps * 95 + rank;
    car.timing.bestLap = 90 + rank / 10;
  }
  world.session.fastestLap = { carId: world.cars.findIndex((car) => car.driverId === order[0]), time: 90, lap: 1 };
  return buildSessionResult(world);
}

for (const mode of ['career', 'myTeam'] as const) {
  test(`${mode}: SQ and Q cut independently, sprint and GP grids differ, one scored round`, () => {
    const c = { ...career(), calendar: [round] }, t = { ...team(), calendar: [round] };
    saveCareer(c);
    saveMyTeam(t);
    const load = () => mode === 'career' ? loadCareer()! : loadMyTeam()!;
    const base = mode === 'career' ? careerRequest(c, 'race', 56, player, null)! : myTeamRequest(t, 'race', 56, player, null)!;
    const ids = ['player', ...base.roster.drivers.map((d) => d.id).filter((id) => id !== 'player')];
    const raceOrder = [ids[1], ids[0], ...ids.slice(2).reverse()];
    const steps = expandQualifying(seasonWeekend(settings, 0, [round]), base.qualifying);
    expect(steps).toEqual(['fp1', 'sq1', 'sq2', 'sq3', 'sprint', 'q1', 'q2', 'q3', 'race']);
    let ctx: SessionContext = { returnTo: mode, plan: { request: base, qualifyingOrder: null }, round: 0, storyId: null, weekendQueue: steps };
    const durations: number[] = [], fields: number[] = [];
    const cut = mode === 'career' ? 15 : 16; // of 20 and 22 cars
    for (const step of steps) {
      expect(ctx.weekendQueue[0]).toBe(step);
      ctx = { ...ctx, step, weekendQueue: ctx.weekendQueue.slice(1) };
      const config = buildSessionConfig(weekendRequest(ctx.plan!, step));
      expect(validateSessionConfig(config)).toEqual([]);
      const order = step.startsWith('sq') || step === 'sprint' ? ids : raceOrder;
      const result = classify(config, order);
      if (config.timeLimit) durations.push(config.timeLimit / 60);
      if (isSegment(step)) {
        fields.push(config.grid.length);
        const entries = classifyQualifying(result, {}, base.roster, config.grid);
        ctx = afterQualifying(ctx, config, entries, () => { throw new Error('player should advance'); });
      }
      if (config.kind === 'race') {
        expect(config.grid.map((g) => g.driverId)).toEqual(order);
        expect(config.laps).toBe(step === 'sprint' ? 19 : 56);
        expect(requestFromConfig(config).raceLaps).toBe(56);
      }
      const input = { result, config, ctx, trackLimitWarnings: 0, ghost: null, qualifyingOrder: ctx.plan!.qualifyingOrder, date: '2025-03-23' };
      applyWeekendProgress(input);
      if (step === 'sprint') applyWeekendProgress(input);
      const saved = load();
      expect(saved.results.length).toBe(step === 'race' ? 1 : 0);
      if (step === 'sprint') {
        expect(saved.pendingSprint?.entries[0].points).toBe(8);
        expect(seasonWeekend(settings, 0, saved.calendar, saved.pendingSprint)).toEqual(['qualifying', 'race']);
        expect(driverStandings(standingsRecords(saved), [])[0]).toMatchObject({ points: 8, wins: 0, podiums: 0 });
        expect(loadProfile().stats.poles).toBe(0);
        expect(loadCareer()!.teammate.qualiRound).toBe(-1);
      }
    }
    expect(durations).toEqual([60, 12, 10, 8, 18, 15, 12]);
    expect(fields).toEqual([ids.length, cut, 10, ids.length, cut, 10]);
    const saved = load();
    expect(saved.pendingSprint).toBeUndefined();
    expect(saved.history[0]).toMatchObject({ points: 26, wins: 0, podiums: 1 }); // P2 and the sprint win: the winner has the fastest lap
    expect(loadProfile().stats).toMatchObject({ poles: 0, racesFinished: 1, wins: 0, podiums: 1 });
    for (const standings of [driverStandings(saved.results, []), teamStandings(saved.results, [])]) {
      expect(standings.reduce((sum, d) => sum + d.points, 0)).toBe(138);
      expect(standings.reduce((sum, d) => sum + d.wins, 0)).toBe(1);
    }
    expect(saved.results[0].sprint?.[0].driverId).toBe('player');
    expect(saved.results[0].classification[1].gridPosition).toBe(2);
  });
}

test('22 GPs plus six sprints: 1,327 + 118 laps, 2,460 points: a fastest-lap point per race, none per sprint', () => {
  let save = career();
  const cota = findLayout('cota')!;
  const fixture = careerRequest({ ...save, calendar: [round] }, 'race', 56, player, null)!;
  const order = ['player', ...fixture.roster.drivers.map((d) => d.id).filter((id) => id !== 'player')];
  const gp = classify(buildSessionConfig(fixture), order);
  const sprint = classify(buildSessionConfig({ ...fixture, sprint: true }), order);
  let laps = 0, sprintLaps = 0;
  for (const event of CALENDAR_2023) {
    const request = careerRequest(save, 'race', event.laps, player, null)!;
    const layout = { ...cota, id: event.id, defId: event.id, fullLaps: event.laps };
    expect(request.layoutId).toBe(event.id);
    laps += buildSessionConfig(request, layout).laps;
    if (isSprintRound(settings, save.results.length, save.calendar)) {
      sprintLaps += buildSessionConfig({ ...request, sprint: true }, layout).laps;
      save = applyCareerSprint(save, { ...sprint, layoutId: event.id });
    }
    save = applyCareerRace(save, { ...gp, layoutId: event.id }, 0).save;
  }
  expect([laps, sprintLaps]).toEqual([1327, 118]);
  expect(save.history).toHaveLength(1);
  expect(save.history[0]).toMatchObject({ points: 22 * 26 + 6 * 8, wins: 22, podiums: 22 });
  expect(teamStandings(save.results, []).reduce((sum, s) => sum + s.points, 0)).toBe(22 * 102 + 6 * 36);
});

test('Q1 elimination simulates only the remaining cuts and retains the last five slots', () => {
  const base = careerRequest({ ...career(), calendar: [round] }, 'race', 56, player, null)!;
  const plan = { request: base, qualifyingOrder: null };
  const config = buildSessionConfig(weekendRequest(plan, 'q1'), findLayout('cota')!);
  const order = config.grid.map((g) => g.driverId).reverse();
  const result = classify(config, order);
  const ctx = afterQualifying({ returnTo: 'career', step: 'q1', plan, weekendQueue: ['q2', 'q3', 'race'], round: 0, storyId: null }, config,
    classifyQualifying(result, {}, base.roster), (seed) => simulateLapTimes({ ...config, seed }, getLayout('cota')));
  expect(ctx.weekendQueue).toEqual(['race']);
  const grid = buildSessionConfig(weekendRequest(ctx.plan!, 'race')).grid.map((g) => g.driverId);
  expect(grid.slice(15)).toEqual(order.slice(15));
  expect(new Set(grid.slice(0, 15))).toEqual(new Set(order.slice(0, 15)));
  expect(grid.at(-1)).toBe('player');
});
