import { afterAll, expect, test } from 'bun:test';
import { CALENDAR_2025, isSupernova2025, setSupernova2025 } from '../../src/data/championship2025';

const previousMode = isSupernova2025();
setSupernova2025(true);
const { installSeasonTracks } = await import('../../src/supernova/seasonTracks');
const { circuits, buildLayout } = await import('../../src/supernova/circuit/catalog');
const { REAL_TRACK_DEFS, TRACK_DEFS, LAYOUTS, getLayout, getTrackDef, hasLayout, setRealTrackDefs } = await import('../../src/data/tracks');
const previousDefs = [...REAL_TRACK_DEFS];
const previousPractice = [...circuits];
const originalSingapore = getTrackDef('singapore');
const oldSingapore = structuredClone(originalSingapore);
installSeasonTracks();
afterAll(() => {
  setSupernova2025(previousMode);
  setRealTrackDefs(previousDefs);
  circuits.splice(0, circuits.length, ...previousPractice);
});

const { DEFAULT_SETUP, SIM_DT } = await import('../../src/core/defaults');
const { filterLayouts } = await import('../../src/meta/circuits');
const { listLayouts } = await import('../../src/meta/options');
const { defaultProfile } = await import('../../src/meta/prefs');
const { quickRacePlan } = await import('../../src/meta/quickRace');
const { standardRoster } = await import('../../src/meta/roster');
const { buildSessionConfig, buildQuickStart, validateSessionConfig } = await import('../../src/meta/sessionBuilder');
const { createWorld, isSessionOver, stepWorld } = await import('../../src/race');
const { checkBuiltTrack } = await import('../../src/track/validate');

const seasonIds = CALENDAR_2025.map(round => round.id);
const lengths = [5278, 5451, 5807, 5412, 6174, 5412, 4909, 3337, 4657, 4361, 4326, 5891,
  7004, 4381, 4259, 5793, 6003, 4927, 5513, 4304, 4309, 6201, 5419, 5281];
const zones = [4, 2, 1, 3, 3, 3, 1, 1, 2, 3, 3, 2, 2, 2, 2, 2, 2, 4, 2, 3, 2, 2, 1, 2];
const night = new Set(['bahrain', 'jeddah', 'singapore', 'las-vegas', 'lusail']);

test('one 2025 catalogue, with no duplicate practice options or changes to the legacy definitions', () => {
  installSeasonTracks();
  expect(originalSingapore).toEqual(oldSingapore);
  expect(REAL_TRACK_DEFS).toHaveLength(40);
  expect(TRACK_DEFS).toHaveLength(45);
  expect(LAYOUTS).toHaveLength(90);
  expect(new Set(LAYOUTS.map(l => l.id)).size).toBe(90);
  expect(filterLayouts(listLayouts(), 'real')).toHaveLength(80);
  expect(filterLayouts(listLayouts(), 'original')).toHaveLength(10);
  expect(circuits).toHaveLength(40);
  expect(new Set(circuits.map(c => c.id))).toEqual(new Set(previousPractice.map(c => c.id)));
  expect(circuits.filter(c => !c.classic).map(c => c.id)).toEqual(seasonIds);
  expect(REAL_TRACK_DEFS.slice(0, 24).map(d => d.id)).toEqual(seasonIds);
  expect(hasLayout('unknown-rev')).toBeFalse();
  expect(() => getLayout('unknown-rev')).toThrow();
});

test('all 24 full-distance Grands Prix use the scheduled race distance, light and DRS count', () => {
  const profile = defaultProfile();
  const roster = standardRoster();
  for (const [i, { id, laps }] of CALENDAR_2025.entries()) {
    const def = getTrackDef(id);
    expect(def.real?.length).toBe(lengths[i]);
    expect(def.drsZones).toHaveLength(zones[i]);
    Object.assign(profile.gp, { layoutId: id, laps: 'p100', timeOfDay: 'auto', regulation: '2025' });
    const plan = quickRacePlan(profile, roster, () => ({ ...DEFAULT_SETUP }), 2025);
    if (!plan) throw new Error(id);
    const config = buildSessionConfig(plan.request);
    expect(validateSessionConfig(config)).toEqual([]);
    expect(config).toMatchObject({ kind: 'race', layoutId: id, laps, regulation: '2025',
      timeOfDay: night.has(id) ? 'night' : id === 'yas-marina' ? 'dusk' : 'day' });
  }
});

for (const { id, name } of circuits) {
  test(`${id}: both directions pass the real track validator and share practice geometry`, () => {
    const def = getTrackDef(id);
    expect(def.name).toBe(name);
    expect(def.fullLaps).toBeGreaterThan(40);
    expect(def.location).toMatch(/\p{Script=Han}/u);
    expect(def.country).toMatch(/\p{Script=Han}/u);
    expect(def.real?.source).toBeTruthy();
    const forward = getLayout(id);
    const reverse = getLayout(`${id}-rev`);
    for (const track of [forward, reverse]) {
      expect(hasLayout(track.id)).toBeTrue();
      expect(buildLayout(track.id)).toBe(track);
      expect(track.def).toBe(def);
      expect(checkBuiltTrack(track)).toEqual([]);
      expect(Math.abs(track.length / def.real!.length - 1)).toBeLessThan(.006);
    }
    expect(reverse.length).toBeCloseTo(forward.length, 4);
    expect(reverse.pit.side).toBe(-forward.pit.side);
    expect(reverse.sectorStarts[1]).toBeCloseTo(forward.length - forward.sectorStarts[2], 4);
    expect(reverse.drsZones).toHaveLength(def.drsZones.length);
  });
}

for (const id of ['melbourne', 'miami', 'imola', 'baku', 'baku-rev', 'magny-cours']) {
  test(`${id}: the shared race AI finishes a standing-start lap`, () => {
    const track = getLayout(id);
    const { config } = buildQuickStart({ kind: 'race', layoutId: id, laps: 1, seed: 2025, formationLap: false, safetyCar: 'off' });
    const grid = config.grid.filter(g => g.playerIndex === -1).slice(0, 1);
    const world = createWorld({ ...config, grid, players: [] }, track);
    while (!isSessionOver(world) && world.time < 180) stepWorld(world, track, [], SIM_DT);
    expect(world.cars[0].status).toBe('finished');
    expect(world.cars[0].timing.lapsCompleted).toBe(1);
    expect(world.cars[0].timing.lastLap).toBeGreaterThan(60);
  });
}
