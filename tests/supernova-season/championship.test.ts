import { afterAll, beforeEach, expect, test } from 'bun:test';
import { FILM_GRID } from '../../src/data/filmGrid';
import { FILM_ROUNDS } from '../../src/data/filmSeason';
import type { SessionContext } from '../../src/meta/context';
import { REAL_TRACK_DEFS, getLayout, setRealTrackDefs } from '../../src/data/tracks';
import { circuits } from '../../src/supernova/circuit/catalog';
import { installSeasonTracks } from '../../src/supernova/seasonTracks';
import { championshipSession, loadChampionship, objectiveState, recordChampionship, resetChampionship } from '../../src/meta/championship';
import { afterQualifying, buildQuickStart, buildSessionConfig, classifyQualifying, validateSessionConfig, weekendRequest } from '../../src/meta/sessionBuilder';
import { driverStandings, recordRace, teamStandings, type RoundRecord } from '../../src/meta/season';
import { defaultProfile } from '../../src/meta/prefs';
import { resetRosterPackCache, setRosterPack } from '../../src/meta/rosterPack';
import { MemoryStore, setStore } from '../../src/meta/storage';
import { applyWeekendProgress } from '../../src/ui/menus/flow';
import { buildSessionResult, createWorld, stepWorld } from '../../src/race';
import { SIM_DT } from '../../src/core/defaults';
import { updateDrs } from '../../src/race/drs';
import { finishCar, mandatoryStopsDue } from '../../src/race/session';

const original = [...REAL_TRACK_DEFS];
const practice = [...circuits];
beforeEach(() => {
  installSeasonTracks();
  setStore(new MemoryStore());
  resetRosterPackCache();
});
afterAll(() => {
  setStore(null);
  resetRosterPackCache();
  setRealTrackDefs(original);
  circuits.splice(0, circuits.length, ...practice);
});

test('the season opens at Silverstone with Hayes at APXGP, and a custom roster cannot replace championship seats', () => {
  const profile = defaultProfile();
  expect(profile.gp).toMatchObject({ layoutId: 'silverstone', teamId: 'apxgp', driverId: 'hayes' });
  expect(profile.split.p2).toEqual({ teamId: 'apxgp', driverId: 'pearce' });
  const { config } = buildQuickStart({ kind: 'race' });
  expect(config.layoutId).toBe('silverstone');
  expect(config.players[0]).toMatchObject({ teamId: 'apxgp', driverId: 'hayes' });
  setRosterPack(null);
  const ctx = championshipSession(loadChampionship());
  expect(ctx.plan.request.players[0]).toMatchObject({ teamId: 'apxgp', driverId: 'hayes' });
  expect(ctx.plan.request.roster.drivers.map(d => d.id)).toEqual(FILM_GRID.teams.flatMap(t => t.driverIds));
});

test('reload after every session: nine full weekends without a sprint, 22 > 16 > 10, one score per race', () => {
  let stages = 0;
  for (const [round, event] of FILM_ROUNDS.entries()) {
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
      expect(config.sprint).not.toBe(true);
      expect(config.teams).toHaveLength(11);
      expect(config.drivers).toHaveLength(22);
      expect(config.grid).toHaveLength(step === 'q2' ? 16 : step === 'q3' ? 10 : 22);
      const world = createWorld(config, track);
      world.session.startTime = 0;
      for (const car of world.cars) {
        car.status = 'finished';
        car.timing.lapsCompleted = config.laps;
        car.timing.finishTime = 90 * config.laps + car.id;
        car.timing.bestLap = 90 + car.id * .1;
      }
      world.session.fastestLap = { carId: 0, lap: 1, time: 90 };
      const result = buildSessionResult(world);
      let next: SessionContext = ctx;
      if (config.kind === 'qualifying') {
        const order = classifyQualifying(result, {}, ctx.plan.request.roster, config.grid);
        next = afterQualifying(ctx, config, order, () => { throw Error('not eliminated'); });
      }
      if (config.kind === 'race') {
        expect(config.grid[0].driverId).toBe('hayes');
        expect(config.laps).toBe(event.laps);
        expect(config.rules.mandatoryPitStop).toBe(true);
      }
      const input = { config, ctx: next, result, trackLimitWarnings: 0, ghost: null, qualifyingOrder: next.plan!.qualifyingOrder, date: event.date };
      const notes = applyWeekendProgress(input).notes.join('');
      expect(notes).toContain('錦標賽已儲存');
      expect(notes.includes('車隊保住了')).toBe(round === 0 && step === 'race'); // the first win, told once
      expect(recordChampionship(input)).toBeNull();
      stages++;
      if (step === 'race') break;
    }
    expect(steps).toEqual(['fp1', 'fp2', 'fp3', 'q1', 'q2', 'q3', 'race']);
  }
  const save = loadChampionship();
  expect(stages).toBe(63);
  expect(save.results).toHaveLength(9);
  expect(driverStandings(save.results, [])[0]).toMatchObject({ id: 'hayes', points: 9 * 26, wins: 9 });
  expect(teamStandings(save.results, []).reduce((total, t) => total + t.points, 0)).toBe(9 * 102);
  expect(objectiveState(save).status).toBe('met');
  resetChampionship();
  expect(loadChampionship().results).toHaveLength(0);
}, 30_000);

test('the objective: APXGP keeps its team with one win by either car, every other driver needs the title', () => {
  const season = (winners: string[]): RoundRecord[] => winners.map((winner, i) => ({
    layoutId: FILM_ROUNDS[i].id, weather: 'clear', fastestLapDriverId: null,
    classification: [winner, 'verstappen', 'hayes'].map((driverId, k) => ({
      driverId, teamId: FILM_GRID.drivers.find(d => d.id === driverId)!.teamId, position: k + 1, gridPosition: k + 1,
      points: [25, 18, 15][k], status: 'finished',
    })),
  }));
  const state = (driverId: string, winners: string[]) => {
    const { objective, status } = objectiveState({ driverId, results: season(winners) });
    return [objective.kind, status];
  };
  const none = Array<string>(9).fill('leclerc');
  expect(state('hayes', [])).toEqual(['win', 'open']);
  expect(state('hayes', none.slice(1))).toEqual(['win', 'open']);
  expect(state('hayes', none)).toEqual(['win', 'failed']);
  expect(state('hayes', ['leclerc', 'pearce'])).toEqual(['win', 'met']);
  expect(state('pearce', [...none.slice(1), 'pearce'])).toEqual(['win', 'met']);
  expect(state('leclerc', none.slice(1))).toEqual(['title', 'open']);
  expect(state('leclerc', none)).toEqual(['title', 'met']);
  expect(state('norris', none)).toEqual(['title', 'failed']);
  const lost = season(['hayes']);
  lost[0].classification[0].disqualified = true;
  expect(objectiveState({ driverId: 'hayes', results: lost }).status).toBe('open');
});

function race(id: string) {
  const { config } = buildQuickStart({ kind: 'race', layoutId: id, seed: 2025, laps: 3 });
  config.rules.mandatoryPitStop = true;
  return createWorld(config, getLayout(id));
}

test('Monaco: three sets even in rain, and two dry compounds unless the car ran rain tyres', () => {
  const w = race('monaco');
  const [rain, dry, same] = w.cars;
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

test('a race classifies the cars that took the flag, whatever distance a retired car covered', () => {
  for (const [laps, sprint, points] of [[56, false, 18], [19, true, 7]] as const) {
    const { config } = buildQuickStart({ kind: 'race', layoutId: 'shanghai', seed: 1, laps: 56, sprint });
    expect(config.laps).toBe(laps);
    const w = createWorld(config, getLayout('shanghai'));
    for (const [i, car] of w.cars.entries()) {
      car.status = i === 0 || i === 2 ? 'finished' : 'retired';
      car.timing.finishTime = car.status === 'finished' ? 90 * laps + i : null;
      car.timing.lapsCompleted = i === 0 ? laps : Math.max(0, Math.floor(.9 * laps) - i + 1);
    }
    const result = buildSessionResult(w);
    expect(result.rows[1]).toMatchObject({ carId: 2, status: 'finished', points });
    expect(result.rows.slice(2).every(r => r.status === 'retired' && r.points === 0)).toBe(true);
    if (!sprint) expect(driverStandings([recordRace(result)], [])[1]).toMatchObject({ points, podiums: 1 });
  }
});

test('DRS starts after two laps, only below one second and after the following car completed a lap', () => {
  const w = race('monza'), track = getLayout('monza');
  while (w.session.phase !== 'running' && w.time < 20) stepWorld(w, track, [], SIM_DT);
  expect(w.session.drsEnabled).toBe(false);
  w.session.leaderLap = 2;
  updateDrs(w, track, 0);
  expect(w.session.drsEnabled).toBe(false);
  w.session.leaderLap = 3;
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
