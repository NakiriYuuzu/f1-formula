import { afterEach, beforeEach, expect, test } from 'bun:test';
import { FILM_GRID } from '../../src/data/filmGrid';
import { CALENDAR_2023, FILM_ROUNDS } from '../../src/data/filmSeason';

const { DEFAULT_ASSISTS, DEFAULT_SETUP } = await import('../../src/core/defaults');
const { activeRosterPack, parseRosterPack, resetRosterPackCache, ROSTER_PACK_FORMAT, setLocalRosterPack, setRosterPack, useDefaultRosterPack, useLocalRosterPack } = await import('../../src/meta/rosterPack');
const { builtinRoster, freeNumber, resolveSeat, standardRoster, reserveDrivers, teamStrength, usedNumbers } = await import('../../src/meta/roster');
const { careerRequest, careerRoster, careerTakenNumbers, createCareer } = await import('../../src/meta/career');
const { createMyTeam, myTeamRequest, myTeamRoster, powerUnitOptions } = await import('../../src/meta/myTeam');
const { DEFAULT_SEASON_SETTINGS } = await import('../../src/meta/season');
const { storyRoster, STORY_TEAM_ID } = await import('../../src/meta/story');
const { defaultProfile } = await import('../../src/meta/prefs');
const { quickRacePlan } = await import('../../src/meta/quickRace');
const { buildSessionConfig, MAX_SPLIT_AI, validateSessionConfig } = await import('../../src/meta/sessionBuilder');
const { loadCareer, saveCareer } = await import('../../src/meta/save');
const { getStore, MemoryStore, setStore } = await import('../../src/meta/storage');
const { aiCarTeam } = await import('../../src/ai');
const { predictLapTime } = await import('../../src/race/qualiSim');
const { getLayout } = await import('../../src/data/tracks');
const { HostLobby } = await import('../../src/net/lobby');
const { defaultLobbySettings } = await import('../../src/ui/menus/screens/online');
const { showroomCarFor } = await import('../../src/ui/menus/showroom');

const oldStore = getStore();
const identity = { firstName: '測試', lastName: '車手', abbr: 'TST', number: 88, nationality: 'TWN', helmet: { primary: '#123456', secondary: '#ffffff', accent: '#000000' } };
const player = { setup: DEFAULT_SETUP, assists: DEFAULT_ASSISTS, startCompound: null };

beforeEach(() => {
  setStore(new MemoryStore());
  resetRosterPackCache();
});
afterEach(() => {
  setLocalRosterPack(null);
  setStore(oldStore);
  resetRosterPackCache();
});

test('eleven teams and 22 drivers: the 2023 seats with their numbers, and APXGP', () => {
  const parsed = parseRosterPack({ format: ROSTER_PACK_FORMAT, ...FILM_GRID });
  expect(parsed.ok).toBe(true);
  expect(activeRosterPack()).toBe(FILM_GRID);
  const { teams, drivers } = standardRoster();
  expect(Object.fromEntries(teams.map((t) => [t.id, t.driverIds.map((id) => {
    const d = drivers.find((d) => d.id === id && d.teamId === t.id)!;
    return `${d.abbr}${d.number}`;
  })]))).toEqual({
    'red-bull': ['VER1', 'PER11'], mercedes: ['HAM44', 'RUS63'], ferrari: ['LEC16', 'SAI55'], mclaren: ['NOR4', 'PIA81'],
    'aston-martin': ['ALO14', 'STR18'], alpine: ['GAS10', 'OCO31'], williams: ['ALB23', 'SAR2'], alphatauri: ['TSU22', 'RIC3'],
    'alfa-romeo': ['BOT77', 'ZHO24'], haas: ['MAG20', 'HUL27'], apxgp: ['HYS7', 'PRC9'],
  });
  expect(drivers).toHaveLength(22);
  expect(new Set(FILM_GRID.drivers.map((d) => d.number)).size).toBe(FILM_GRID.drivers.length);
  expect(new Set(FILM_GRID.drivers.map((d) => d.abbr)).size).toBe(FILM_GRID.drivers.length);
  expect(new Set(teams.map((t) => t.shortName)).size).toBe(11);
  expect(reserveDrivers().map((d) => d.id)).toContain('cortez');
  expect(powerUnitOptions().map((p) => p.id).sort()).toEqual(['Ferrari', 'Honda RBPT', 'Mercedes', 'Renault']);
});

test('the cars rank as the 2023 constructors did, APXGP last, on every round of the season', () => {
  const order = ['red-bull', 'mercedes', 'ferrari', 'mclaren', 'aston-martin', 'alpine', 'williams', 'alphatauri', 'alfa-romeo', 'haas', 'apxgp'];
  const strengths = FILM_GRID.teams.map(teamStrength);
  expect(FILM_GRID.teams.map((t) => t.id)).toEqual(order);
  expect([...strengths].sort((a, b) => b - a)).toEqual(strengths);
  const { teams, drivers } = FILM_GRID;
  for (const id of ['silverstone', 'monza', 'suzuka', 'spa', 'las-vegas', 'yas-marina']) {
    const laps = (car: typeof aiCarTeam) => teams.map((t) => predictLapTime(getLayout(id), car(t), drivers[2]!, 90, 0));
    for (const times of [laps((t) => t), laps(aiCarTeam)]) {
      expect(times.indexOf(Math.min(...times))).toBe(0);
      expect(times.indexOf(Math.max(...times))).toBe(10);
    }
  }
});

test('nine film rounds out of the 22 of 2023, with their real laps', () => {
  expect(CALENDAR_2023).toHaveLength(22);
  expect(FILM_ROUNDS.map(({ id, laps }) => [id, laps])).toEqual([
    ['silverstone', 52], ['hungaroring', 70], ['monza', 53], ['zandvoort', 72], ['suzuka', 53], ['mexico-city', 71], ['spa', 44], ['las-vegas', 50], ['yas-marina', 58],
  ]);
});

test('the showroom car and deep copies', () => {
  const field = standardRoster();
  expect(showroomCarFor(field, 'pearce', 'apxgp')).toMatchObject({ teamId: 'apxgp', teamShort: 'APX', number: 9, livery: { primary: '#0b0b0d' } });
  field.drivers[0]!.helmet.primary = '#000000';
  expect(standardRoster().drivers[0]!.helmet.primary).not.toBe('#000000');
});

test('career at APXGP keeps 22 cars; My Team is the twelfth team of 24', () => {
  const career = createCareer(identity, 'apxgp', DEFAULT_SEASON_SETTINGS, 42, []);
  const team = createMyTeam({ name: '新星', shortName: 'NVA', powerUnit: 'Renault', identity, livery: identity.helmet, teammateId: 'cortez', settings: DEFAULT_SEASON_SETTINGS }, 42, []);
  expect(usedNumbers(standardRoster()).size).toBe(22);
  expect(careerTakenNumbers('apxgp').has(9)).toBe(false);
  expect(careerTakenNumbers('apxgp').has(7)).toBe(true);
  // the number both wizards start with is free in every seat and beside every signing
  for (const { id } of standardRoster().teams) expect(careerTakenNumbers(id).has(freeNumber())).toBe(false);
  expect([...usedNumbers(standardRoster()), ...reserveDrivers().map((d) => d.number)]).not.toContain(freeNumber());
  const calendar = [{ layoutId: 'monza', weather: 'clear' as const }];
  const careerSave = { ...career, calendar }, teamSave = { ...team, calendar };
  const { roster, replacedId } = careerRoster(careerSave);
  const mine = myTeamRoster(teamSave);
  expect(replacedId).toBe('pearce');
  expect(roster.teams.find((t) => t.id === 'apxgp')?.driverIds).toEqual(['hayes', 'player']);
  expect(roster.drivers).toHaveLength(22);
  expect(mine.teams).toHaveLength(12);
  expect(mine.teams.at(-1)).toMatchObject({ id: 'myteam', driverIds: ['player', 'cortez'], powerUnit: 'Renault' });
  for (const [request, cars] of [[careerRequest(careerSave, 'race', 53, player, null)!, 22], [myTeamRequest(teamSave, 'race', 53, player, null)!, 24]] as const) {
    const config = buildSessionConfig(request);
    expect(validateSessionConfig(config)).toEqual([]);
    expect(config.grid).toHaveLength(cars);
    expect(config.grid.some((g) => g.driverId === 'hayes')).toBe(true);
  }
});

test('quick race, split screen and time trial seat APXGP; split screen keeps the whole field', () => {
  const profile = defaultProfile();
  const plan = quickRacePlan(profile, standardRoster(), () => DEFAULT_SETUP, 7)!;
  expect(plan).toMatchObject({ driverId: 'hayes', teamId: 'apxgp' });
  const { roster } = plan.request;
  // the seats the earlier games saved: neither the team nor the driver is on this grid
  for (const seat of [{ teamId: 'nordlys', driverId: 'hsu' }, { teamId: 'racing-bulls', driverId: 'hadjar' }]) {
    expect(resolveSeat(roster, seat)).toEqual({ teamId: 'apxgp', driverId: 'hayes' });
    expect(resolveSeat(roster, seat, 'hayes')).toEqual({ teamId: 'apxgp', driverId: 'pearce' });
  }
  expect(resolveSeat(roster, { teamId: 'apxgp', driverId: 'gone' }, 'hayes')).toEqual({ teamId: 'apxgp', driverId: 'pearce' });
  const seats = [profile.split.p1, profile.split.p2, { teamId: 'haas', driverId: 'hulkenberg' }, { teamId: 'williams', driverId: 'sargeant' }];
  const players = seats.map((seat, i) => ({ ...player, ...seat, playerIndex: i as 0 | 1 | 2 | 3 }));
  const gp = buildSessionConfig(plan.request);
  const split = buildSessionConfig({ ...plan.request, mode: 'splitScreen', players: players.slice(0, 2), aiCount: MAX_SPLIT_AI });
  const online = buildSessionConfig({ ...plan.request, mode: 'online', players, aiCount: MAX_SPLIT_AI });
  const tt = buildSessionConfig({ ...plan.request, mode: 'timeTrial', kind: 'timeTrial' });
  for (const config of [gp, split, online, tt]) expect(validateSessionConfig(config)).toEqual([]);
  expect([gp, split, online, tt].map((c) => c.grid.length)).toEqual([22, 22, 22, 1]);
  expect(split.grid.some((g) => g.driverId === 'sargeant')).toBe(true);
  expect(split.players.map((p) => p.driverId)).toEqual(['hayes', 'pearce']);
});

test('an online host offers the 22 seats, APXGP included', () => {
  const host = new HostLobby({ code: 'ABC123', name: '房主', roster: standardRoster(), settings: defaultLobbySettings() });
  expect(host.state.settings).toMatchObject({ layoutId: 'silverstone' });
  expect(host.state.roster.drivers).toHaveLength(22);
  expect(host.setHostPick('apxgp', 'pearce')).toBe(true);
  expect(host.host).toMatchObject({ teamId: 'apxgp', driverId: 'pearce' });
});

test('story, local pack, import and fictional selection remain separate, and the saves stay', () => {
  expect(storyRoster(STORY_TEAM_ID).teams.map((t) => t.id)).toEqual(builtinRoster().teams.map((t) => t.id));
  saveCareer(createCareer(identity, 'haas', DEFAULT_SEASON_SETTINGS, 1, []));
  const pack = { ...FILM_GRID, name: 'mine', teams: FILM_GRID.teams.slice(0, 2), drivers: FILM_GRID.drivers.slice(0, 4) };
  setLocalRosterPack(pack);
  expect(standardRoster().drivers).toHaveLength(22);
  useLocalRosterPack();
  expect(standardRoster().drivers).toHaveLength(4);
  setRosterPack(pack);
  expect(standardRoster().teams.map((t) => t.id)).toEqual(['red-bull', 'mercedes']);
  setRosterPack(null);
  expect(standardRoster()).toEqual(builtinRoster());
  useDefaultRosterPack();
  expect(activeRosterPack()).toBe(FILM_GRID);
  expect(loadCareer()?.teamId).toBe('haas');
});
