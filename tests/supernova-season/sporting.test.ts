import { afterAll, beforeAll, expect, test } from 'bun:test';
import { SIM_DT } from '../../src/core/defaults';
import type { WorldState } from '../../src/core/types';
import { CALENDAR_2023 } from '../../src/data/filmSeason';
import { getLayout, REAL_TRACK_DEFS, setRealTrackDefs } from '../../src/data/tracks';
import { buildQuickStart } from '../../src/meta/sessionBuilder';
import { buildRenderFrame, buildSessionResult, createWorld, forceIncident, requestPit, snapshotWorld, stepWorld } from '../../src/race';
import { ReplayRecorder, sampleClip } from '../../src/app/replay';
import { stepRaceControl } from '../../src/race/control';
import { overtakingBanned, sectorOf } from '../../src/race/legality';
import { updateDrs } from '../../src/race/drs';
import { engagePit, stepPitLane } from '../../src/race/pitlane';
import { finishCar, mandatoryStopOpen, stepSessionClock } from '../../src/race/session';
import { updateCarTiming } from '../../src/race/timing';
import { applyMirrorToWorld, mirrorView } from '../../src/net/mirror';
import { circuits } from '../../src/supernova/circuit/catalog';
import { installSeasonTracks } from '../../src/supernova/seasonTracks';

const defs = [...REAL_TRACK_DEFS], practice = [...circuits];
beforeAll(() => installSeasonTracks());
afterAll(() => {
  setRealTrackDefs(defs);
  circuits.splice(0, circuits.length, ...practice);
});

function race(layoutId = 'monza', sprint = false) {
  const track = getLayout(layoutId);
  const { config } = buildQuickStart({ kind: 'race', layoutId, laps: 53, formationLap: false, safetyCar: 'off', seed: 51 });
  config.sprint = sprint;
  config.laps = sprint ? 20 : 40;
  config.rules.mandatoryPitStop = false;
  const w = createWorld(config, track);
  while (w.time < 12 && w.session.phase !== 'running') stepWorld(w, track, [], SIM_DT);
  expect(w.session.phase).toBe('running');
  return w;
}

function cross(w: WorldState, index = 0) {
  const c = w.cars[index], track = getLayout(w.config.layoutId);
  c.race.lastS = track.length - 0.15;
  c.phys.s = 0.15;
  c.timing.progress = (c.timing.lapsCompleted + 1) * track.length - 0.15;
  w.time += 2;
  stepSessionClock(w);
  updateCarTiming(w, track, c, w.time - SIM_DT, SIM_DT);
}

test('34.7: the pit lane limit is 80 km/h, and 60 where the event notes of 2023 say so: Monaco, Zandvoort, Singapore', () => {
  const slow = CALENDAR_2023.flatMap(({ id }) => [id, `${id}-rev`]).filter(id => {
    const limit = getLayout(id).pit.speedLimit * 3.6;
    expect([60, 80]).toContain(Math.round(limit * 1e6) / 1e6);
    return limit < 70;
  });
  expect(slow).toEqual(['monaco', 'monaco-rev', 'zandvoort', 'zandvoort-rev', 'singapore', 'singapore-rev']);
});

test('Lusail 2023: the 18th lap on a set is legal, the 19th requires another set even under SC', () => {
  const w = race('lusail'), track = getLayout('lusail');
  const c = w.cars[0];
  w.session.control.mode = 'sc';
  for (let i = c.phys.tire.laps; i < 17; i++) cross(w);
  stepRaceControl(w, track, SIM_DT);
  expect(c.flags.mandatoryStop).toBe(true);
  expect(c.penalties.disqualified).not.toBe(true);
  const finish = snapshotWorld(w);
  finish.session.totalLaps = c.timing.lapsCompleted + 1;
  cross(finish);
  expect(finish.cars[0].status).toBe('finished');
  expect(finish.cars[0].penalties.disqualified).not.toBe(true);
  const box = snapshotWorld(w);
  engagePit(box, track, box.cars[0]);
  cross(box);
  expect(box.cars[0].penalties.disqualified).not.toBe(true);
  cross(w);
  expect(c.penalties.disqualified).toBe(true);
  expect(c.status).toBe('retired');
});

test('55.17: last-lap safety car stays neutralised through the flag for the whole field', () => {
  const w = race(), track = getLayout('monza');
  w.session.totalLaps = 1;
  expect(forceIncident(w, track, 'sc')).toBe(true);
  stepRaceControl(w, track, SIM_DT);
  expect(w.session.control.mode).toBe('scEnding');
  expect(w.session.control.reason).toContain('不得超車');
  cross(w);
  stepRaceControl(w, track, SIM_DT);
  expect(w.session.phase).toBe('chequered');
  expect(overtakingBanned(w, track, w.cars[1])).toBe(true);
  expect(w.events.filter(e => e.type === 'raceControl' && e.mode === 'green')).toHaveLength(0);
});

test('22.1: a driver must complete two laps after the SC and cannot open DRS under yellow', () => {
  const w = race(), track = getLayout('monza');
  const [leader, follower] = w.cars;
  leader.timing.lapsCompleted = 4;
  follower.timing.lapsCompleted = 3;
  w.session.leaderLap = 5;
  w.session.control.mode = 'scEnding';
  w.session.control.safetyCar.stage = 'in';
  follower.flags.duty = 'restart';
  stepRaceControl(w, track, SIM_DT);
  expect(w.session.control.mode).toBe('green');
  // the follower reaches the Line after the leader
  follower.race.ctlS = track.length - 1;
  follower.phys.s = 1;
  follower.timing.lapsCompleted = 4;
  stepRaceControl(w, track, SIM_DT);
  expect(follower.flags.duty).toBeNull();
  w.session.leaderLap += 2;
  follower.phys.s = track.drsZones[0].activation + 1;
  leader.race.drsDetTimes[0] = 105;
  follower.race.drsDetTimes[0] = 105.8;
  follower.timing.lapsCompleted = 5;
  updateDrs(w, track, 105.799);
  expect(follower.phys.drs.available).toBe(false);
  follower.timing.lapsCompleted = 6;
  updateDrs(w, track, 105.799);
  expect(follower.phys.drs.available).toBe(true);
  follower.phys.drs.open = true;
  w.session.control.sectorFlags[sectorOf(track, follower.phys.s)] = 2;
  updateDrs(w, track, 105.81);
  expect(follower.phys.drs.available).toBe(false);
  expect(follower.phys.drs.open).toBe(false);
});

test('55.17: crossing the finish before giving back an illegal place does not erase the penalty', () => {
  const w = race();
  const [c, other] = w.cars;
  w.session.control.mode = 'scEnding';
  w.session.phase = 'chequered';
  c.flags.giveBack = { carId: other.id, timeLeft: 3 };
  c.timing.progress = 7400;
  other.timing.progress = 7391;
  finishCar(w, c, w.time);
  finishCar(w, c, w.time);
  expect(c.penalties.timeSec).toBe(5);
  expect(c.flags.giveBack).toBeNull();
});

test('blue flags: three marshal posts with the lapping car right behind cost five seconds, and letting it by clears the count', () => {
  const w = race(), track = getLayout('monza');
  const [lead, slow] = w.cars;
  const drive = (from: number, to: number, gap: number): void => {
    for (let s = from; s < to; s += 20) {
      slow.phys.s = s;
      lead.phys.s = s - gap;
      lead.phys.speed = 60;
      lead.timing.progress = 5 * track.length + s - gap;
      slow.timing.progress = 4 * track.length + s;
      stepRaceControl(w, track, .3);
    }
  };
  drive(100, 1200, 40);
  expect(slow.flags.shown).toBe('blue');
  expect(slow.flags.bluePosts).toBe(2);
  expect(slow.penalties.timeSec).toBe(0);
  drive(1200, 1400, -40);
  expect(slow.flags.bluePosts).toBe(0);
  // too far behind to count: more than a second at 60 m/s
  w.time += 60;
  drive(1400, 3400, 75);
  expect(slow.penalties.timeSec).toBe(0);
  // no passing in a yellow sector, so no blue flag to obey there
  expect(forceIncident(w, track, 'yellow')).toBe(true);
  const start = track.sectorStarts[sectorOf(track, w.race.incidents[0].s)] + 50;
  drive(start, start + 1700, 40);
  expect(slow.penalties.timeSec).toBe(0);
  w.race.incidents = [];
  drive(100, 1700, 40);
  expect(slow.penalties.timeSec).toBe(5);
  expect(slow.penalties.log.at(-1)).toContain('藍旗');
});

test('VSC: a car has to be above the minimum time once in each marshal sector, an AI car as well', () => {
  const w = race(), track = getLayout('monza');
  const car = w.cars.find(c => c.playerIndex === -1)!;
  expect(forceIncident(w, track, 'vsc')).toBe(true);
  const at = (s: number, delta: number): number => {
    car.phys.s = s;
    car.race.ctlS = s;
    car.flags.delta = delta;
    stepRaceControl(w, track, SIM_DT);
    return car.penalties.timeSec;
  };
  at(600, 1);
  expect(at(700, -.5)).toBe(0);
  expect(at(1100, -.5)).toBe(0);
  expect(at(1700, -.5)).toBe(5);
  expect(at(2300, -.5)).toBe(5);
});

test('56.5: a negative delta at green is a violation even below the running grace threshold', () => {
  const w = race(), track = getLayout('monza');
  const c = w.cars.find(car => car.playerIndex === 0)!;
  w.session.control.mode = 'vscEnding';
  w.time += 20;
  c.flags.delta = -.4;
  c.race.ctlS = c.phys.s;
  stepRaceControl(w, track, SIM_DT);
  expect(w.session.control.mode).toBe('green');
  expect(c.penalties.timeSec).toBe(5);
  expect(c.flags.delta).toBeNull();
});

test('a stop under way when the red flag comes out is finished: its 5 seconds count once, and nothing of it is left at the restart', () => {
  const w = race(), track = getLayout('monza');
  const c = w.cars.find(car => car.playerIndex === 0)!;
  c.penalties.timeSec = 5;
  c.phys.s = c.pit.boxS;
  c.phys.speed = 0;
  engagePit(w, track, c);
  c.pit.phase = 'lane';
  c.race.pitAuto = true;
  stepPitLane(w, track, c, SIM_DT);
  expect(forceIncident(w, track, 'red')).toBe(true);
  for (let n = 0; n < 48_000 && w.session.control.mode === 'red'; n++) stepWorld(w, track, [], SIM_DT);
  expect(w.session.phase).toBe('formation');
  expect(c.pit.stops).toBe(1);
  expect(c.penalties.servedSec).toBe(5);
  expect(buildRenderFrame(w, track).cars[c.id].pitWork).toBeUndefined();
});

test('56.7: VSC ending has a seeded 10 to 15 second warning, reproducible from a snapshot', () => {
  const w = race(), track = getLayout('monza');
  const durations = new Set<number>();
  for (let seed = 1; seed <= 4; seed++) {
    const a = snapshotWorld(w);
    a.rng.s = seed * 123456;
    expect(forceIncident(a, track, 'vsc')).toBe(true);
    a.race.incidents = [];
    a.time += 60;
    stepRaceControl(a, track, SIM_DT);
    expect(a.session.control.mode).toBe('vscEnding');
    const b = snapshotWorld(a);
    for (const x of [a,b]) {
      const start = x.time;
      while (x.session.control.mode !== 'green' && x.time - start < 16) {
        x.time += .05;
        stepRaceControl(x, track, .05);
      }
      expect(x.time - start).toBeGreaterThanOrEqual(10);
      expect(x.time - start).toBeLessThanOrEqual(15.05);
      durations.add(x.time - start);
    }
    expect(b.time).toBe(a.time);
  }
  expect(durations.size).toBeGreaterThan(1);
});

test('a rain tyre fitted at a red flag waives the two dry compounds and does not invent a pit stop', () => {
  const w = race('monaco'), track = getLayout('monaco');
  const c = w.cars.find(car => car.playerIndex === 0)!;
  w.config.rules.mandatoryPitStop = true;
  expect(mandatoryStopOpen(w, c)).toBe(true);
  expect(forceIncident(w, track, 'red')).toBe(true);
  for (let n = 0; n < 48_000 && w.session.control.mode === 'red'; n++) {
    stepWorld(w, track, [], SIM_DT);
    if (w.session.control.red?.stage === 'work' && c.pit.nextCompound !== 'inter') requestPit(w, c.id, 'inter');
  }
  expect(c.phys.tire.compound).toBe('inter');
  expect(c.pit.stops).toBe(0);
  expect(mandatoryStopOpen(w, c)).toBe(false);
});

test('the work order follows actual damage and replays without rewinding the pit crew clock', () => {
  const w = race(), track = getLayout('monza'), c = w.cars[0];
  c.penalties.timeSec = 5;
  Object.assign(c.phys.damage, { frontWing: .4, rearWing: .4, floor: .4, suspension: .625 });
  c.phys.damageCorner = 3;
  c.phys.s = c.pit.boxS;
  c.phys.speed = 0;
  engagePit(w, track, c);
  c.pit.phase = 'lane';
  stepPitLane(w, track, c, SIM_DT);
  const recorder = new ReplayRecorder();
  const guest = race();
  const start = w.time;
  for (const [elapsed, kind] of [[2, 'penalty'], [8, 'frontWing'], [15, 'rearWing'], [24, 'floor'], [31.5, 'suspension'], [35, 'tyres']] as const) {
    w.time = start + elapsed;
    c.pit.timer = c.race.pitStopTotal - elapsed;
    const frame = buildRenderFrame(w, track);
    expect(frame.cars[0].pitWork?.kind).toBe(kind);
    applyMirrorToWorld(guest, mirrorView(w));
    expect(buildRenderFrame(guest, track).cars[0].pitWork?.kind).toBe(kind);
    if (kind !== 'tyres' && kind !== 'penalty') expect(frame.cars[0].pitWork?.progress).toBeCloseTo(.5);
    expect(recorder.maybeRecord(w.time, () => frame)).toBe(true);
  }
  const clip = recorder.toClip();
  expect(sampleClip(clip, start + 31.5)?.cars[0].pitWork).toMatchObject({ kind: 'suspension', corner: 3 });
  expect(sampleClip(clip, start + 2)?.cars[0].pitWork?.kind).toBe('penalty');
  expect(sampleClip(clip, start + 15)?.cars[0].pitWork?.kind).toBe('rearWing');
});

test('54.4: no penalty credit until the hold has elapsed, before tyres change', () => {
  const w = race(), track = getLayout('monza'), c = w.cars[0];
  c.penalties.timeSec = 5;
  c.phys.s = c.pit.boxS;
  c.phys.speed = 0;
  engagePit(w, track, c);
  c.pit.phase = 'lane';
  stepPitLane(w, track, c, SIM_DT);
  expect(c.pit.phase).toBe('stopped');
  for (let i = 0; i < 599; i++) stepPitLane(w, track, c, SIM_DT);
  expect(c.penalties.servedSec ?? 0).toBe(0);
  stepPitLane(w, track, c, SIM_DT);
  expect(c.penalties.servedSec).toBe(5);
  expect(c.pit.stops).toBe(0);
  for (let i = 0; i < 450; i++) stepPitLane(w, track, c, SIM_DT);
  expect(c.pit.stops).toBe(1);
  expect(w.events.filter(e => e.type === 'penaltyServed')).toHaveLength(1);
});

for (const sprint of [false, true]) {
  test(`5.3/5.4: ${sprint ? 'sprint' : 'GP'} time limit adds one lap, suspension extends only up to the absolute cap`, () => {
    const w = race('monza', sprint);
    const duration = sprint ? 3600 : 7200;
    const start = w.session.startTime!;
    w.time = start + duration - 30;
    expect(forceIncident(w, getLayout('monza'), 'red')).toBe(true);
    stepSessionClock(w);
    w.time += duration / 2 + 15;
    w.session.control.mode = 'green';
    stepSessionClock(w);
    expect(w.session.totalLaps).toBe(w.config.laps);
    w.time += 15;
    stepSessionClock(w);
    expect(w.session.totalLaps).toBe(2);
    cross(w);
    expect(w.session.phase).toBe('running');
    cross(w);
    expect(w.session.phase).toBe('chequered');
  });
}

// The winner also has the fastest lap: one point from half distance on, none in a sprint.
for (const [sprint, laps, expected] of [[false, 2, 6], [false, 10, 13], [false, 19, 13], [false, 20, 20], [false, 30, 26], [true, 9, 0], [true, 10, 8]] as const) {
  test(`6.5/6.6: ${sprint ? 'sprint' : 'GP'} flagged at ${laps} laps pays ${expected}, based on scheduled distance`, () => {
    const w = race('monza', sprint);
    for (let i = 0; i < laps - 2; i++) cross(w);
    w.time = w.session.startTime! + (sprint ? 3600 : 7200);
    stepSessionClock(w);
    cross(w);
    cross(w);
    expect(w.cars[0].status).toBe('finished');
    expect(buildSessionResult(w).rows[0].points).toBe(expected);
  });
}

test('the fastest lap pays one point, to a driver classified in the top ten only', () => {
  const w = race();
  for (const [i, car] of w.cars.entries()) {
    car.status = 'finished';
    car.timing.finishTime = 5000 + i;
    car.timing.lapsCompleted = w.config.laps;
  }
  const points = (carId: number) => {
    w.session.fastestLap = { carId, time: 80, lap: 9 };
    return buildSessionResult(w).rows.map((r) => r.points).slice(0, 11);
  };
  expect(points(9)).toEqual([25, 18, 15, 12, 10, 8, 6, 4, 2, 2, 0]);
  expect(points(10)).toEqual([25, 18, 15, 12, 10, 8, 6, 4, 2, 1, 0]);
  w.cars[4].penalties.disqualified = true;
  expect(points(4)).toEqual([25, 18, 15, 12, 10, 8, 6, 4, 2, 1, 0]);
});

test('6.5(b): a partially neutralised lap does not count as a second green lap', () => {
  const w = race();
  w.session.control.mode = 'vsc';
  w.time += 5;
  stepSessionClock(w);
  w.session.control.mode = 'green';
  w.time = w.session.startTime! + 7200;
  stepSessionClock(w);
  cross(w); cross(w);
  expect(w.cars[0].status).toBe('finished');
  expect(buildSessionResult(w).rows[0].points).toBe(0);
});
