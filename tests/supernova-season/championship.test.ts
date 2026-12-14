import { afterAll, beforeEach, expect, test } from 'bun:test';
import { CALENDAR_2025, setSupernova2025 } from '../../src/data/championship2025';
import type { SessionContext } from '../../src/meta/context';
import { REAL_TRACK_DEFS, getLayout, setRealTrackDefs } from '../../src/data/tracks';
import { circuits } from '../../src/supernova/circuit/catalog';
import { installSeasonTracks } from '../../src/supernova/seasonTracks';
import { championshipSession, loadChampionship, recordChampionship, resetChampionship } from '../../src/meta/championship';
import { afterQualifying, buildQuickStart, buildSessionConfig, classifyQualifying, validateSessionConfig, weekendRequest } from '../../src/meta/sessionBuilder';
import { driverStandings, recordRace, teamStandings } from '../../src/meta/season';
import { defaultProfile } from '../../src/meta/prefs';
import { resetRosterPackCache, setRosterPack } from '../../src/meta/rosterPack';
import { MemoryStore, readRecord, setStore, writeRecord } from '../../src/meta/storage';
import { applyWeekendProgress } from '../../src/ui/menus/flow';
import { buildSessionResult, createWorld, stepWorld } from '../../src/race';
import { SIM_DT } from '../../src/core/defaults';
import { updateDrs } from '../../src/race/drs';
import { finishCar, mandatoryStopsDue } from '../../src/race/session';

const original = [...REAL_TRACK_DEFS];
const practice = [...circuits];
beforeEach(() => {
  setSupernova2025(true);
  installSeasonTracks();
  setStore(new MemoryStore());
  resetRosterPackCache();
});
afterAll(() => {
  setStore(null);
  resetRosterPackCache();
  setSupernova2025(false);
  setRealTrackDefs(original);
  circuits.splice(0, circuits.length, ...practice);
});

test('2025 is isolated from legacy saves, and a custom roster cannot replace championship seats', () => {
  expect(defaultProfile().gp.layoutId).toBe('melbourne');
  expect(buildQuickStart({ kind: 'race' }).config.layoutId).toBe('melbourne');
  setSupernova2025(false);
  writeRecord('profile', { old: true });
  setSupernova2025(true);
  expect(readRecord('profile')).toBeUndefined();
  writeRecord('profile', { old: false });
  setRosterPack(null);
  const ctx = championshipSession(loadChampionship());
  expect(ctx.plan.request.roster.drivers.map(d => d.id)).toContain('doohan');
  expect(ctx.plan.request.roster.drivers).toHaveLength(20);
  setSupernova2025(false);
  expect(readRecord('profile')).toEqual({ old: true });
});

test('reload after every session: all 180 stages, independent grids, no duplicate score or fastest lap bonus', () => {
  let stages = 0;
  for (const [round, event] of CALENDAR_2025.entries()) {
    const track = getLayout(event.id);
    const steps: string[] = [];
    for (let guard = 0; guard < 10; guard++) {
      const save = loadChampionship();
      expect(save.results).toHaveLength(round);
      const ctx = championshipSession(save);
      const step = ctx.step;
      steps.push(step);
      const config = buildSessionConfig(weekendRequest(ctx.plan, step));
      expect(validateSessionConfig(config)).toEqual([]);
      expect(config.layoutId).toBe(event.id);
      expect(config.regulation).toBe('2025');
      expect(config.teams).toHaveLength(10);
      expect(config.drivers).toHaveLength(20);
      expect(config.grid).toHaveLength(step.endsWith('2') && step.includes('q') ? 15 : step.endsWith('3') && step.includes('q') ? 10 : 20);
      if (step.startsWith('sq')) expect(new Set(config.grid.map(g => g.startCompound))).toEqual(new Set([step === 'sq3' ? 'soft' : 'medium']));
      const world = createWorld(config, track);
      world.session.startTime = 0;
      for (const car of world.cars) {
        car.status = 'finished';
        car.timing.lapsCompleted = config.laps;
        car.timing.finishTime = 90 * config.laps + car.id;
        car.timing.bestLap = 90 + car.id * .1 + (step.startsWith('sq') && car.driverId === 'norris' ? .15 : 0);
      }
      world.session.fastestLap = { carId: 0, lap: 1, time: 90 };
      const result = buildSessionResult(world);
      let next: SessionContext = ctx;
      if (config.kind === 'qualifying') {
        const order = classifyQualifying(result, {}, ctx.plan.request.roster, config.grid);
        next = afterQualifying(ctx, config, order, () => { throw Error('not eliminated'); });
      }
      if (config.kind === 'race') {
        expect(config.grid[0].driverId).toBe(step === 'sprint' ? 'piastri' : 'norris');
        expect(config.laps).toBe(step === 'sprint' ? event.sprintLaps : event.laps);
        expect(config.rules.mandatoryPitStop).toBe(step !== 'sprint');
      }
      const input = { config, ctx: next, result, trackLimitWarnings: 0, ghost: null, qualifyingOrder: next.plan!.qualifyingOrder, date: event.date };
      expect(applyWeekendProgress(input).notes.join('')).toContain('錦標賽已儲存');
      expect(recordChampionship(input)).toBeNull();
      stages++;
      if (step === 'race') break;
    }
    expect(steps).toEqual(event.sprintLaps ? ['fp1', 'sq1', 'sq2', 'sq3', 'sprint', 'q1', 'q2', 'q3', 'race'] : ['fp1', 'fp2', 'fp3', 'q1', 'q2', 'q3', 'race']);
  }
  const save = loadChampionship();
  expect(stages).toBe(180);
  expect(save.results).toHaveLength(24);
  expect(save.results.filter(r => r.sprint)).toHaveLength(6);
  expect(driverStandings(save.results, [])[0]).toMatchObject({ id: 'norris', points: 24 * 25 + 6 * 7, wins: 24 });
  expect(teamStandings(save.results, []).reduce((total, t) => total + t.points, 0)).toBe(2640);
  resetChampionship();
  expect(loadChampionship().results).toHaveLength(0);
}, 30_000);

function race(id: string) {
  const { config } = buildQuickStart({ kind: 'race', layoutId: id, seed: 2025, laps: 3 });
  config.rules.mandatoryPitStop = true;
  return createWorld(config, getLayout(id));
}

test('Monaco: three sets even in rain, and two dry compounds unless the car ran rain tyres', () => {
  const w = race('monaco');
  const [rain, dry, same] = w.cars;
  w.race.maxWetness = .8;
  expect(mandatoryStopsDue(w, rain)).toBe(2);
  rain.race.usedWetTyre = true;
  rain.pit.stops = 1;
  expect(mandatoryStopsDue(w, rain)).toBe(1);
  finishCar(w, rain, 220);
  expect(rain.penalties.disqualified).toBe(true);
  dry.pit.stops = 2;
  dry.race.usedCompounds = ['medium', 'hard'];
  expect(mandatoryStopsDue(w, dry)).toBe(0);
  same.pit.stops = 2;
  expect(mandatoryStopsDue(w, same)).toBe(1);
  same.race.usedWetTyre = true;
  expect(mandatoryStopsDue(w, same)).toBe(0);
  w.config.sprint = true;
  expect(mandatoryStopsDue(w, w.cars[4])).toBe(0);
});

test('full distances: 90% rounded down ranks a late retirement above a short-distance finisher', () => {
  for (const [laps, sprint, points] of [[56, false, 18], [19, true, 7]] as const) {
    const { config } = buildQuickStart({ kind: 'race', layoutId: 'shanghai', seed: 1, laps: 56, sprint });
    const w = createWorld(config, getLayout('shanghai'));
    for (const [i, car] of w.cars.entries()) {
      car.status = i === 0 || i === 2 ? 'finished' : 'retired';
      car.timing.finishTime = car.status === 'finished' ? 90 * laps + i : null;
      car.timing.lapsCompleted = i === 0 ? laps : Math.max(0, Math.floor(.9 * laps) - i + 1);
    }
    const result = buildSessionResult(w);
    expect(result.rows[1]).toMatchObject({ status: 'retired', classified: true, points });
    expect(result.rows[2]).toMatchObject({ status: 'finished', classified: false, points: 0 });
    if (!sprint) expect(driverStandings([recordRace(result)], [])[1]).toMatchObject({ points, podiums: 1 });
  }
});

test('DRS starts on lap two, only below one second and after the following car completed a lap', () => {
  const w = race('monza'), track = getLayout('monza');
  while (w.session.phase !== 'running' && w.time < 20) stepWorld(w, track, [], SIM_DT);
  expect(w.session.drsEnabled).toBe(false);
  w.session.leaderLap = 2;
  const [lead, car] = w.cars;
  car.phys.s = track.drsZones[0].activation + 1;
  lead.race.drsDetTimes[0] = 60;
  car.race.drsDetTimes[0] = 60.99;
  updateDrs(w, track, 60.9);
  expect(w.session.drsEnabled).toBe(true);
  expect(car.phys.drs.available).toBe(false);
  car.timing.lapsCompleted = 1;
  car.race.drsDetTimes[0] = 61;
  updateDrs(w, track, 60.9);
  expect(car.phys.drs.available).toBe(false);
  car.race.drsDetTimes[0] = 60.99;
  updateDrs(w, track, 60.9);
  expect(car.phys.drs.available).toBe(true);
});
