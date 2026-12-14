import { afterEach, beforeEach, expect, test } from 'bun:test';
import { CALENDAR_2025, isSupernova2025, setSupernova2025 } from '../../src/data/championship2025';

const previousMode = isSupernova2025();
setSupernova2025(true);
const { grid2025 } = await import('../../src/data/grid2025');
const { REAL_GRID } = await import('../../src/data/realGrid');
const { DEFAULT_ASSISTS, DEFAULT_SETUP } = await import('../../src/core/defaults');
const { activeRosterPack, defaultRosterPack, parseRosterPack, resetRosterPackCache, ROSTER_PACK_FORMAT, setDefaultRosterPack, setRosterPack, useDefaultRosterPack } = await import('../../src/meta/rosterPack');
const { builtinRoster, roundSeat, seasonNumbers, standardRoster, reserveDrivers } = await import('../../src/meta/roster');
const { careerRequest, careerRoster, careerTakenNumbers, createCareer } = await import('../../src/meta/career');
const { createMyTeam, myTeamRequest, myTeamRoster, powerUnitOptions } = await import('../../src/meta/myTeam');
const { DEFAULT_SEASON_SETTINGS } = await import('../../src/meta/season');
const { storyRoster, STORY_TEAM_ID } = await import('../../src/meta/story');
const { defaultProfile } = await import('../../src/meta/prefs');
const { quickRacePlan } = await import('../../src/meta/quickRace');
const { buildSessionConfig, validateSessionConfig } = await import('../../src/meta/sessionBuilder');
const { loadCareer, saveCareer } = await import('../../src/meta/save');
const { getStore, MemoryStore, setStore } = await import('../../src/meta/storage');
const { designForTeam, BASE_DESIGN } = await import('../../src/render/car/designs');
const { HostLobby } = await import('../../src/net/lobby');
const { defaultLobbySettings, setLobbyLayout } = await import('../../src/ui/menus/screens/online');
const { showroomCarFor } = await import('../../src/ui/menus/showroom');
setSupernova2025(previousMode);

const oldStore = getStore();
const identity = { firstName: '測試', lastName: '車手', abbr: 'TST', number: 88, nationality: 'TWN', helmet: { primary: '#123456', secondary: '#ffffff', accent: '#000000' } };
const player = { setup: DEFAULT_SETUP, assists: DEFAULT_ASSISTS, startCompound: null };
const calendar = CALENDAR_2025.map(({ id }) => ({ layoutId: id, weather: 'clear' as const }));
const completed = (count: number) => calendar.slice(0, count).map(({ layoutId }) => ({ layoutId, weather: 'clear' as const, classification: [], fastestLapDriverId: null }));

beforeEach(() => {
  setSupernova2025(true);
  setStore(new MemoryStore());
  resetRosterPackCache();
});
afterEach(() => {
  setDefaultRosterPack(null);
  setStore(oldStore);
  resetRosterPackCache();
  setSupernova2025(previousMode);
});

test('24 published rounds, 20 unique race entries each, correct numbers and both transfer boundaries', () => {
  expect(CALENDAR_2025).toHaveLength(24);
  for (const [i, { id }] of CALENDAR_2025.entries()) {
    const pack = grid2025(id);
    expect(parseRosterPack({ format: ROSTER_PACK_FORMAT, ...pack }).ok).toBe(true);
    expect(pack.drivers.filter((d) => d.teamId)).toHaveLength(20);
    const field = standardRoster(id);
    expect(field.teams).toHaveLength(10);
    expect(field.drivers).toHaveLength(20);
    expect(new Set(field.drivers.map((d) => d.number)).size).toBe(20);
    const seats = Object.fromEntries(field.teams.map((team) => [team.id, team.driverIds.map((driverId) => {
      const d = field.drivers.find((d) => d.id === driverId && d.teamId === team.id);
      return `${d?.abbr}${d?.number}`;
    })]));
    expect(seats).toEqual({
      mclaren: ['NOR4', 'PIA81'], ferrari: ['LEC16', 'HAM44'], mercedes: ['RUS63', 'ANT12'],
      'red-bull': ['VER1', i < 2 ? 'LAW30' : 'TSU22'], 'racing-bulls': ['HAD6', i < 2 ? 'TSU22' : 'LAW30'],
      alpine: ['GAS10', i < 6 ? 'DOO7' : 'COL43'], haas: ['OCO31', 'BEA87'],
      williams: ['ALB23', 'SAI55'], sauber: ['HUL27', 'BOR5'], 'aston-martin': ['ALO14', 'STR18'],
    });
    expect(standardRoster(`${id}-rev`)).toEqual(field);
  }
});

test('opening active field, supplier market, Sauber preview, spare seats and deep copies', () => {
  expect(activeRosterPack()?.name).toBe('2025 F1 賽季');
  expect(standardRoster()).toEqual(standardRoster('melbourne'));
  expect(powerUnitOptions().map((p) => p.id).sort()).toEqual(['Ferrari', 'Honda RBPT', 'Mercedes', 'Renault']);
  expect(reserveDrivers().map((d) => d.id)).toContain('bottas');
  expect(reserveDrivers().map((d) => d.id)).not.toContain('colapinto');
  const field = standardRoster('imola');
  const car = showroomCarFor(field, 'hulkenberg', 'sauber');
  expect(car).toMatchObject({ teamId: 'sauber', teamShort: 'SAU', number: 27, livery: { primary: '#00e701' } });
  expect(designForTeam(car.teamId).id).toBe('sauber');
  field.drivers[0]!.helmet.primary = '#000000';
  expect(standardRoster('imola').drivers[0]!.helmet.primary).not.toBe('#000000');
  expect(standardRoster('suzuka').teams.find((t) => t.id === 'red-bull')?.livery.primary).not.toBe(standardRoster('shanghai').teams.find((t) => t.id === 'red-bull')?.livery.primary);
});

test('career and My Team use the saved event, keep custom seats and protect drivers joining mid-season', () => {
  const career = createCareer(identity, 'sauber', DEFAULT_SEASON_SETTINGS, 42, []);
  const team = createMyTeam({ name: '新星', shortName: 'NVA', powerUnit: 'Renault', identity, livery: identity.helmet, teammateId: 'bottas', settings: DEFAULT_SEASON_SETTINGS }, 42, []);
  expect(seasonNumbers().size).toBe(21);
  expect(careerTakenNumbers('red-bull').has(30)).toBe(true);
  expect(careerTakenNumbers('sauber').has(43)).toBe(true);
  expect(careerTakenNumbers('alpine').has(43)).toBe(false);
  expect(careerTakenNumbers('alpine').has(7)).toBe(false);
  for (const i of [0, 1, 2, 5, 6, 23, 24]) {
    const progress = { calendar, results: completed(i) };
    const careerSave = { ...career, ...progress };
    const teamSave = { ...team, ...progress };
    const mine = myTeamRoster(teamSave);
    const { roster, replacedId } = careerRoster(careerSave);
    expect(replacedId).toBe('bortoleto');
    expect(roster.drivers).toHaveLength(20);
    expect(mine.drivers).toHaveLength(22);
    expect(mine.teams.at(-1)).toMatchObject({ id: 'myteam', driverIds: ['player', 'bottas'], powerUnit: 'Renault' });
    for (const field of [mine, roster]) {
      expect(field.drivers.find((d) => d.id === 'tsunoda')?.teamId).toBe(i < 2 ? 'racing-bulls' : 'red-bull');
      expect(field.drivers.find((d) => d.id === (i < 6 ? 'doohan' : 'colapinto'))?.teamId).toBe('alpine');
      expect(field.drivers.find((d) => d.id === 'player')).toMatchObject({ number: 88, helmet: identity.helmet });
    }
    if (i < 24) {
      const laps = CALENDAR_2025[i]!.laps;
      expect(careerRequest(careerSave, 'race', laps, player, null)?.roster).toEqual(roster);
      expect(myTeamRequest(teamSave, 'race', laps, player, null)?.roster).toEqual(mine);
    }
  }
});

test('quick race, split and trial follow the selected driver or the replacement in the same seat', () => {
  const profile = defaultProfile();
  Object.assign(profile.gp, { layoutId: 'monza', teamId: 'red-bull', driverId: 'lawson' });
  const plan = quickRacePlan(profile, standardRoster(), () => DEFAULT_SETUP, 7)!;
  expect(quickRacePlan(profile, standardRoster, () => DEFAULT_SETUP, 7)?.request).toEqual(plan.request);
  expect(plan).toMatchObject({ driverId: 'lawson', teamId: 'racing-bulls' });
  const roster = plan.request.roster;
  const other = roundSeat(roster, { teamId: 'alpine', driverId: 'doohan' }, plan.driverId);
  expect(other).toEqual({ teamId: 'alpine', driverId: 'colapinto' });
  const choice = { ...player, ...other, playerIndex: 1 as const };
  const gp = buildSessionConfig(plan.request);
  const split = buildSessionConfig({ ...plan.request, mode: 'splitScreen', players: [...plan.request.players, choice], aiCount: 18 });
  const tt = buildSessionConfig({ ...plan.request, mode: 'timeTrial', kind: 'timeTrial' });
  for (const config of [gp, split, tt]) expect(validateSessionConfig(config)).toEqual([]);
  expect([gp.grid.length, split.grid.length, tt.grid.length]).toEqual([20, 20, 1]);
  expect(split.players.map((p) => p.driverId)).toEqual(['lawson', 'colapinto']);
  expect(tt.grid[0]).toMatchObject({ driverId: 'lawson', teamId: 'racing-bulls' });
});

test('online host broadcasts valid round seats, including a team takeover and an outgoing driver', () => {
  const host = new HostLobby({ code: 'ABC123', name: '房主', roster: standardRoster(), settings: defaultLobbySettings() });
  expect(host.setHostPick('red-bull', 'lawson')).toBe(true);
  host.state.players.push({ ...host.host, playerIndex: 1, teamId: 'alpine', driverId: 'doohan' });
  setLobbyLayout(host, 'imola', 63);
  expect(host.host).toMatchObject({ teamId: 'racing-bulls', driverId: 'lawson' });
  expect(host.state.players[1]?.driverId).toBe('colapinto');
  host.state.players.push({ ...host.host, playerIndex: 2, teamId: 'red-bull', driverId: 'verstappen', entry: { kind: 'team', driver: '新星' } });
  setLobbyLayout(host, 'shanghai', 56);
  expect(host.host).toMatchObject({ teamId: 'racing-bulls', driverId: 'tsunoda' });
  expect(host.state.players[1]?.driverId).toBe('doohan');
  expect(host.state.settings).toMatchObject({ layoutId: 'shanghai', laps: 56 });
  expect(host.state.roster.drivers).toHaveLength(20);
});

test('story, personal default, import, fictional selection, 2026 mode and its saves remain separate', () => {
  expect(storyRoster(STORY_TEAM_ID).teams.map((t) => t.id)).toEqual(builtinRoster().teams.map((t) => t.id));
  saveCareer(createCareer(identity, 'sauber', DEFAULT_SEASON_SETTINGS, 1, []));
  setDefaultRosterPack(REAL_GRID);
  expect(defaultRosterPack('monza')).toBe(REAL_GRID);
  expect(standardRoster('monza').drivers).toHaveLength(22);
  setRosterPack(grid2025('melbourne'));
  expect(standardRoster('imola').drivers.some((d) => d.id === 'doohan')).toBe(true);
  setRosterPack(null);
  expect(standardRoster('monza')).toEqual(builtinRoster());
  setDefaultRosterPack(null);
  useDefaultRosterPack();
  setSupernova2025(false);
  expect(activeRosterPack('imola')).toBe(REAL_GRID);
  expect(designForTeam('sauber')).toBe(BASE_DESIGN);
  expect(standardRoster().drivers.find((d) => d.id === 'norris')?.number).toBe(1);
  expect(loadCareer()).toBeNull();
  saveCareer(createCareer(identity, 'audi', DEFAULT_SEASON_SETTINGS, 2, []));
  setSupernova2025(true);
  expect(loadCareer()?.teamId).toBe('sauber');
});
