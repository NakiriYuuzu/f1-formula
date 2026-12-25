/**
 * The safety car and the virtual safety car, paragraph by paragraph (FIA 2023 Sporting Regulations, Articles 55 and 56).
 * The field runs on paper: every car goes round at the speed the race asks of an AI driver there, without physics, so a
 * whole intervention takes a moment. Whole races are at the end.
 */
import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { neutralPlan, safetyCarCap } from '../src/ai/neutral';
import { computeAIInput } from '../src/ai/index';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { clamp } from '../src/core/math';
import type { BuiltTrack, CarEntry, GameEvent, SessionConfig, WorldState } from '../src/core/types';
import { FILM_GRID } from '../src/data/filmGrid';
import { RULEBOOK } from '../src/data/rulebook';
import { LAYOUTS, getLayout } from '../src/data/tracks/index';
import { ClientSession } from '../src/net/client';
import { HostSession } from '../src/net/host';
import { LoopbackNetwork } from '../src/net/loopback';
import { applyMirrorToWorld, mirrorView } from '../src/net/mirror';
import { decodeSnapshot, encodeSnapshot } from '../src/net/protocol';
import { ReplayRecorder, sampleClip } from '../src/app/replay';
import { buildRenderFrame, createWorld, forceIncident, getPlayerCarId, isSessionOver, stepWorld } from '../src/race/index';
import { updateClassification } from '../src/race/classification';
import { stepRaceControl } from '../src/race/control';
import { overtakingBanned } from '../src/race/legality';
import { minimumTimeSpeed } from '../src/race/neutralPace';
import { LINE_GAP, keepSafetyCarOut, orderSafetyCar } from '../src/race/safetyCar';
import { forwardDistance, poseAt, sampleAt, signedDeltaS, wrapS } from '../src/track/track';
import { installSeasonTracks } from '../src/supernova/seasonTracks';
import { FlagPanelState, PANEL_CELL } from '../src/render/track/flagPanelState';
import { SIGNAL, Signals } from '../src/supernova/effects/signals';
import { flagsOf, stripSpec } from '../src/ui/hud/raceControl';
import { useRealGrid } from './rosterFixture';

beforeAll(() => installSeasonTracks());
beforeEach(useRealGrid);

const RACERS = FILM_GRID.drivers.filter((d) => d.teamId !== '');
const DT = 0.05;

function config(layoutId: string, laps: number, seed = 1, over: Partial<SessionConfig> = {}): SessionConfig {
  return {
    mode: 'grandPrix', kind: 'race', layoutId, laps, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false, timeOfDay: 'day',
    aiDifficulty: 90, players: [],
    grid: RACERS.map((d) => ({ driverId: d.id, teamId: d.teamId, playerIndex: -1 as const, startCompound: 'medium' as const })),
    teams: FILM_GRID.teams, drivers: RACERS, rules: { ...DEFAULT_RULES, safetyCar: 'off', redFlags: false, mandatoryPitStop: false }, seed, ghost: null, objective: null,
    ...over,
  } as SessionConfig;
}

/** A race on paper: the leader on lap `lap` at `share` of it, the others `apart` m behind one another. `player`: the place of
 * a human without the limiter; `watched`: race control looks out for cars that stand on the road. */
function paper({ layoutId = 'silverstone', laps = 20, lap = 5, share = 0.3, apart = 90, cars = RACERS.length, player = 0, watched = false } = {}): { w: WorldState; track: BuiltTrack } {
  const track = getLayout(layoutId);
  const cfg = config(layoutId, laps);
  cfg.grid = cfg.grid.slice(0, cars);
  if (watched) cfg.rules.safetyCar = 'reduced';
  if (player) {
    const seat = cfg.grid[player - 1]!;
    seat.playerIndex = 0;
    cfg.players = [{ playerIndex: 0, driverId: seat.driverId, teamId: seat.teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS, scLimiter: false } }];
  }
  const w = createWorld(cfg, track);
  // (no incidents of its own)
  w.race.incidentDrawLap = laps;
  while (w.session.phase !== 'running') stepWorld(w, track, [], SIM_DT);
  w.race.order.forEach((id, i) => put(w, track, w.cars[id], (lap - 1 + share) * track.length - i * apart));
  settle(w, track);
  stepRaceControl(w, track, DT);
  w.events.length = 0;
  return { w, track };
}

/** Put a car at `progress` metres into its race. */
function put(w: WorldState, track: BuiltTrack, car: CarEntry, progress: number, v = 50): void {
  const { timing: t, race: r, phys: p } = car;
  t.progress = progress;
  t.lapsCompleted = Math.floor(progress / track.length);
  t.lap = t.lapsCompleted + 1;
  p.s = wrapS(track, progress);
  p.lateral = sampleAt(track, track.racingLine, p.s);
  Object.assign(p, poseAt(track, p.s, p.lateral));
  p.speed = v;
  r.lastS = p.s;
  r.ctlS = p.s;
  r.stopTime = 0;
  car.status = 'running';
}

function settle(w: WorldState, track: BuiltTrack): void {
  updateClassification(w, track);
  w.session.leaderLap = w.cars[w.race.order[0]].timing.lap;
}

type Pace = (car: CarEntry, asked: number) => number;

/** Everybody drives on for `sec` s, or until `until`. */
function roll(w: WorldState, track: BuiltTrack, sec: number, until: () => boolean = () => false, pace: Pace = (_, asked) => asked): GameEvent[] {
  const seen: GameEvent[] = [];
  for (let t = 0; t < sec && !until(); t += DT) {
    w.time += DT;
    const speeds = w.cars.map((car) => (car.status !== 'running' ? 0 : pace(car, Math.min(75, sampleAt(track, track.speedProfile, car.phys.s) * 0.9, neutralPlan(w, track, car).cap))));
    for (const car of w.cars) {
      if (car.status !== 'running') continue;
      const { ctlS, stopTime } = car.race;
      put(w, track, car, car.timing.progress + speeds[car.id] * DT, speeds[car.id]);
      Object.assign(car.race, { ctlS, stopTime });
    }
    settle(w, track);
    stepRaceControl(w, track, DT);
    seen.push(...w.events);
    w.events.length = 0;
  }
  return seen;
}

const sc = (w: WorldState) => w.session.control.safetyCar;
const at = (w: WorldState, place: number): CarEntry => w.cars[w.race.order[place - 1]];
const penalties = (events: GameEvent[]) => events.filter((e) => e.type === 'penalty');
const warned = (events: GameEvent[], id: number) => events.filter((e) => e.type === 'controlWarning' && e.carId === id).length;
/** The car crosses `line` in this step. */
function cross(w: WorldState, track: BuiltTrack, car: CarEntry, line: number): void {
  const progress = car.timing.progress + forwardDistance(track, car.phys.s, line);
  put(w, track, car, progress - 1);
  put(w, track, car, progress + 1);
  car.race.ctlS = wrapS(track, line - 1);
  settle(w, track);
  stepRaceControl(w, track, DT);
}

describe('Article 55, safety car', () => {
  test('55.4: when it is ordered out, everybody is told and is shown SC for as long as it lasts', () => {
    const { w, track } = paper();
    orderSafetyCar(w, track, '測試');
    stepRaceControl(w, track, DT);
    expect(w.events.find((e) => e.type === 'raceControl')).toMatchObject({ mode: 'sc', previous: 'green' });
    expect(w.session.control.counts.sc).toBe(1);
    expect(w.cars.every((c) => c.flags.shown === 'sc')).toBe(true);
    roll(w, track, 60, undefined, (_, v) => {
      expect(w.cars.every((c) => c.flags.shown === 'sc')).toBe(true);
      return v;
    });
  });

  test.each([0.02, 0.3, 0.6, 0.9])('55.6: it joins the track at once with its orange lights on, wherever the leader is (%p of the lap)', (share) => {
    const { w, track } = paper({ share });
    orderSafetyCar(w, track, '測試');
    expect(sc(w)).toMatchObject({ stage: 'joining', onTrack: true, lightsOn: true });
    roll(w, track, 15, () => sc(w).stage === 'out');
    expect(sc(w)).toMatchObject({ stage: 'out', onTrack: true, lightsOn: true });
    expect(forwardDistance(track, track.pit.exit, sc(w).s)).toBeLessThan(30);
  });

  test('55.7: each car has a minimum time until it crosses the first safety car line for the second time', () => {
    const { w, track } = paper({ share: 0.85 });
    orderSafetyCar(w, track, '測試');
    roll(w, track, DT / 2);
    const crossed = w.cars.map(() => 0);
    let last = w.cars.map((c) => c.phys.s);
    roll(w, track, 600, () => {
      w.cars.forEach((c, i) => {
        if (forwardDistance(track, last[i], track.pit.entry) < forwardDistance(track, last[i], c.phys.s)) crossed[i]++;
      });
      last = w.cars.map((c) => c.phys.s);
      for (const c of w.cars) expect(c.flags.delta !== null).toBe(crossed[c.id] < 2);
      return w.session.control.mode === 'green' && w.cars.every((c) => c.flags.duty === null);
    });
    expect(crossed.every((n) => n >= 2)).toBe(true);
  });

  /** One car alone against the clock: `speed` as a share of the pace of the minimum time, over `metres` m. */
  function against(w: WorldState, track: BuiltTrack, car: CarEntry, metres: number, speed: (s: number) => number): GameEvent[] {
    const to = car.timing.progress + metres;
    return roll(w, track, 200, () => car.timing.progress >= to, (c, v) => (c === car ? minimumTimeSpeed(track, c.phys.s, true) * speed(c.phys.s) : v));
  }

  test('55.7: following the safety car costs nobody anything, on any circuit, from the moment it is out until green; not slowing down does', () => {
    for (const { id: layoutId } of LAYOUTS) {
      const { w, track } = paper({ layoutId, share: 0.05, apart: 30, cars: 3, player: 1 });
      const lead = at(w, 1);
      const racing = (c: CarEntry): number => Math.min(75, sampleAt(track, track.speedProfile, c.phys.s) * 0.9);
      orderSafetyCar(w, track, '測試');
      // the leader comes up to it as late as the minimum time lets him; then he is 30 m behind it where it is slow, 10 m where it is fast
      let joined = false;
      const events = roll(w, track, 900, () => w.session.control.mode === 'green', (c, v) => {
        if (c !== lead) return v;
        const gap = forwardDistance(track, c.phys.s, sc(w).s);
        const out = sc(w).stage === 'out' || sc(w).stage === 'inThisLap';
        joined ||= out && gap < 30;
        if (joined && out) return Math.max(0, sc(w).speed + 0.7 * (gap - 30 + clamp((sc(w).speed - 20) / 35, 0, 1) * 20));
        return (c.flags.delta ?? 0) > 0.3 ? racing(c) : v;
      });
      expect([layoutId, joined, w.session.control.mode]).toEqual([layoutId, true, 'green']);
      expect([layoutId, ...events.filter((e) => (e.type === 'controlWarning' || e.type === 'penalty') && e.carId === lead.id)]).toEqual([layoutId]);
      const alone = paper({ layoutId, cars: 1 });
      orderSafetyCar(alone.w, track, '測試');
      const caught = roll(alone.w, track, 60, () => alone.w.cars[0]!.penalties.timeSec > 0, racing);
      expect([layoutId, penalties(caught)]).toMatchObject([layoutId, [{ reason: '低於安全車最短時間' }]]);
    }
  }, 240_000);

  test('55.7: staying above the minimum time once in each marshalling sector is enough; never above it in one costs a penalty', () => {
    // (far ahead of everybody: only the clock counts; between the pit exit and the pit entry)
    const start = () => {
      const { w, track } = paper({ share: 0.2, apart: 60 });
      orderSafetyCar(w, track, '測試');
      stepRaceControl(w, track, DT);
      w.events.length = 0;
      const car = at(w, 1);
      return { w, track, car };
    };
    const fast = start();
    const events = against(fast.w, fast.track, fast.car, 1800, () => 1.3);
    expect(penalties(events)).toHaveLength(1);
    expect(penalties(events)[0]).toMatchObject({ carId: fast.car.id, seconds: RULEBOOK.vsc.minimumTime.value.seconds });
    // the same average, but slower at first in every sector: above the minimum once in each
    const saw = start();
    const post = saw.track.length / Math.round(saw.track.length / RULEBOOK.flags.post.value.spacing);
    expect(penalties(against(saw.w, saw.track, saw.car, 1800, (s) => ((s / post) % 1 < 0.5 ? 0.8 : 1.35)))).toHaveLength(0);
  });

  test('55.7: whoever slows down when he hears of it is not punished, also right before a safety car line or the last lap', () => {
    for (const { id: layoutId } of LAYOUTS) for (const laps of [20, 6]) for (const line of ['entry', 'exit'] as const) for (const ahead of [3, 5, 7]) {
      const { w, track } = paper({ layoutId, laps, cars: 1 });
      const car = at(w, 1);
      const racing = (s: number): number => sampleAt(track, track.speedProfile, s) * 0.9;
      // at racing speed he is at the line so many seconds later
      let s = track.pit[line];
      for (let t = 0; t < ahead; t += DT) s = wrapS(track, s - racing(s) * DT);
      put(w, track, car, car.timing.progress + forwardDistance(track, car.phys.s, s));
      settle(w, track);
      orderSafetyCar(w, track, '測試');
      // he races on for 1.5 s, lifts, and brakes where he sees the safety car or from 0.7 s after he is told that he is below it
      const called = w.time;
      let told = Infinity;
      let speed = 0;
      const events = roll(w, track, 40, undefined, (c, asked) => {
        if ((c.flags.delta ?? 0) < 0) told = Math.min(told, w.time);
        const brakes = w.time - told > 0.7 || forwardDistance(track, c.phys.s, sc(w).s) < 300;
        const slower = Math.max(asked, speed - (brakes ? 25 : 6) * DT);
        speed = Math.min(racing(c.phys.s), w.time - called < 1.5 ? Infinity : slower);
        return speed;
      });
      expect([layoutId, laps, line, ahead, ...penalties(events)]).toEqual([layoutId, laps, line, ahead]);
    }
  }, 60_000);

  test('55.7: a car must be above the minimum time at both safety car lines, from 10 s after the call', () => {
    for (const line of ['entry', 'exit'] as const) for (const [since, penalty] of [[9, 0], [11, 5]] as const) {
      const { w, track } = paper({ share: 0.3 });
      orderSafetyCar(w, track, '測試');
      stepRaceControl(w, track, DT);
      w.session.control.since = w.time - since;
      const car = at(w, 1);
      const early = snapshotOf(w, car);
      car.flags.delta = -0.2;
      car.race.deltaBest = 1;
      cross(w, track, car, track.pit[line]);
      expect(car.penalties.timeSec - early).toBe(penalty);
    }
  });
  const snapshotOf = (_: WorldState, car: CarEntry): number => car.penalties.timeSec;

  test('55.7, 55.10: it stays out until the leader is behind it and the cars are in line, no more than ten car lengths apart', () => {
    for (const share of [0.1, 0.5, 0.8]) {
      const { w, track } = paper({ share });
      orderSafetyCar(w, track, '測試');
      roll(w, track, 600, () => sc(w).stage !== 'joining' && sc(w).stage !== 'out');
      expect(sc(w).stage).toBe('inThisLap');
      const ten = LINE_GAP * at(w, 1).spec.length;
      const behind = w.cars.filter((c) => c.status === 'running').map((c) => forwardDistance(track, c.phys.s, sc(w).s)).sort((a, b) => a - b);
      expect(behind[0]).toBe(forwardDistance(track, at(w, 1).phys.s, sc(w).s));
      behind.forEach((d, i) => expect(d - (behind[i - 1] ?? 0)).toBeLessThanOrEqual(ten + 5));
    }
  });

  test('55.8: nobody may overtake until he has crossed the Line himself, after the safety car has gone in', () => {
    const { w, track } = paper();
    orderSafetyCar(w, track, '測試');
    roll(w, track, 900, () => {
      if (sc(w).stage !== 'in') expect(w.cars.every((c) => overtakingBanned(w, track, c))).toBe(true);
      return w.session.control.mode === 'green';
    });
    // the leader has just crossed it: he may, the others may not
    expect(at(w, 1).timing.progress % track.length).toBeLessThan(5);
    expect(overtakingBanned(w, track, at(w, 1))).toBe(false);
    for (let i = 2; i <= w.cars.length; i++) expect(overtakingBanned(w, track, at(w, i))).toBe(true);
    roll(w, track, 60, () => {
      for (const c of w.cars) if (c.phys.s > track.length / 2) expect(overtakingBanned(w, track, c)).toBe(true);
      else if (c.phys.s > 5) expect(overtakingBanned(w, track, c)).toBe(false);
      return w.cars.every((c) => c.phys.s < track.length / 2);
    });
    expect(w.cars.every((c) => c.flags.duty === null)).toBe(true);
  });

  /** Behind the safety car, the line formed. */
  function inLine(over: Parameters<typeof paper>[0] = {}, lapped: number[] = []): { w: WorldState; track: BuiltTrack } {
    const p = paper(over);
    for (const place of lapped) put(p.w, p.track, at(p.w, place), at(p.w, place).timing.progress - p.track.length);
    settle(p.w, p.track);
    orderSafetyCar(p.w, p.track, '測試');
    // (nothing is over yet: the incident still needs it)
    p.w.race.incidents.push({ response: 'sc', resolved: false, carId: -1, s: 0, flagS: 0, lateral: 99, onSurface: false } as never);
    return p;
  }

  test('55.8: a place taken in the line has to be given back, on the same lap or another', () => {
    for (const lapped of [[], [6]]) {
      const { w, track } = inLine({ share: 0.5 }, lapped);
      roll(w, track, 300, () => sc(w).stage === 'out' && w.cars.every((c) => c.flags.duty === 'queue') && forwardDistance(track, at(w, 1).phys.s, sc(w).s) < 60);
      const passer = lapped.length ? w.cars.find((c) => c.timing.lapsDown > 0)! : at(w, 6);
      const passed = w.cars.filter((c) => c !== passer).sort((a, b) => forwardDistance(track, passer.phys.s, a.phys.s) - forwardDistance(track, passer.phys.s, b.phys.s))[0];
      const gap = () => signedDeltaS(track, passed.phys.s, passer.phys.s);
      // past it
      roll(w, track, 20, () => passer.flags.giveBack !== null, (c, v) => (c === passer ? v + 15 : v));
      expect(passer.flags.giveBack?.carId).toBe(passed.id);
      expect(gap()).toBeGreaterThan(3);
      // back behind it in time: no penalty
      const back = roll(w, track, 9, () => passer.flags.giveBack === null, (c, v) => (c === passer ? Math.max(0, passed.phys.speed - 10) : v));
      expect(passer.flags.giveBack).toBeNull();
      expect(gap()).toBeLessThan(0);
      expect(penalties(back)).toHaveLength(0);
      // past it again, and staying there: a penalty
      const stays = roll(w, track, 40, () => passer.penalties.timeSec > 0, (c, v) => (c === passer ? Math.max(passed.phys.speed, v) + (gap() < 8 ? 8 : 0) : v));
      expect(penalties(stays)).toHaveLength(1);
    }
  });

  test('55.8: at the restart a lapped car ignores no blue flag as long as the car behind it may not pass yet', () => {
    const { w, track } = inLine({ laps: 8, share: 0.5 }, [6]);
    const car = w.cars.find((c) => c.timing.lapsDown > 0)!;
    w.race.incidents.length = 0;
    roll(w, track, 900, () => w.session.control.mode === 'green');
    expect(car.timing.lapsDown).toBe(1);
    expect(car.flags.duty).toBe('restart');
    const behind = w.cars.filter((c) => c !== car).sort((a, b) => forwardDistance(track, a.phys.s, car.phys.s) - forwardDistance(track, b.phys.s, car.phys.s))[0];
    const events = roll(w, track, 60, () => behind.flags.duty === null);
    expect(car.flags.duty).toBeNull();
    expect(car.flags.shown).toBe('blue');
    expect(events.filter((e) => e.type === 'controlWarning' && e.carId === car.id)).toEqual([]);
  });

  test('55.8 c, d, f, h: a car in the pit lane, or one that slows with an obvious problem, may be passed', () => {
    const { w, track } = inLine({ share: 0.5 });
    roll(w, track, 5);
    const [a, b, c, d] = [4, 5, 6, 7].map((i) => at(w, i));
    a.pit.phase = 'entering' as never;
    const events = roll(w, track, 20, undefined, (car, v) => (car === a || car === c ? 4 : car === b || car === d ? v + 10 : v));
    expect(b.timing.progress).toBeGreaterThan(a.timing.progress);
    expect(d.timing.progress).toBeGreaterThan(c.timing.progress);
    expect(events.filter((e) => e.type === 'controlWarning' && /讓回/.test(e.reason) && [a.abbr, c.abbr].some((n) => e.reason.includes(n)))).toHaveLength(0);
  });

  test('55.9: its green light lets the cars between it and the leader past, and they do not overtake on their way round', () => {
    // the leader has just gone by the pit exit, some of the others have not
    const { w, track } = paper({ share: 0.1 });
    orderSafetyCar(w, track, '測試');
    roll(w, track, 15, () => sc(w).stage === 'out');
    roll(w, track, 1);
    const lead = at(w, 1);
    const between = w.cars.filter((c) => c !== lead && forwardDistance(track, c.phys.s, sc(w).s) < forwardDistance(track, lead.phys.s, sc(w).s));
    expect(between.length).toBeGreaterThan(0);
    expect(between.every((c) => c.flags.duty === 'waved')).toBe(true);
    expect(lead.flags.duty).toBe('queue');
    expect(buildRenderFrame(w, track).safetyCar?.greenLight).toBe(true);
    const events = roll(w, track, 300, () => forwardDistance(track, lead.phys.s, sc(w).s) < 40);
    expect(events.filter((e) => e.type === 'controlWarning')).toHaveLength(0);
    // past it: in line again, the light goes out when the leader is next
    expect(w.cars.every((c) => c.flags.duty === 'queue')).toBe(true);
    expect(buildRenderFrame(w, track).safetyCar?.greenLight).toBe(false);
  });

  test.each([1, 4])('55.9: it comes out beside P%p: he is told to go past it, then to join the line, and it costs him nothing', (place) => {
    const { w, track } = paper({ player: place, apart: 60 });
    const car = at(w, place);
    orderSafetyCar(w, track, '測試');
    roll(w, track, 30, () => forwardDistance(track, sc(w).s, track.pit.exit) < 3);
    expect(sc(w).stage).toBe('joining');
    const shift = signedDeltaS(track, car.phys.s, track.pit.exit) - 4;
    for (const c of w.cars) put(w, track, c, c.timing.progress + shift);
    settle(w, track);
    const events = roll(w, track, 40);
    const heard = events.flatMap((e) => (e.type === 'radio' && e.carId === car.id ? [e.text] : []));
    expect(heard).toEqual([expect.stringContaining('超過它'), expect.stringContaining('跟上隊伍')]);
    expect(events.filter((e) => e.type === 'controlWarning' || e.type === 'penalty')).toEqual([]);
  });

  test('55.8, 55.10: a leader that passes the safety car is warned, and penalised if it does not drop back', () => {
    const { w, track } = inLine({ share: 0.6 });
    roll(w, track, 300, () => sc(w).stage === 'out' && forwardDistance(track, at(w, 1).phys.s, sc(w).s) < 40);
    const lead = at(w, 1);
    const past = roll(w, track, 14, undefined, (c, v) => (c === lead ? 60 : v));
    // (once when he goes past, once with the penalty)
    expect(warned(past, lead.id)).toBe(2);
    expect(penalties(past)).toMatchObject([{ carId: lead.id, reason: '超越安全車' }]);
  });

  /** In line behind it, everybody close up. */
  function formed(over: Parameters<typeof paper>[0] = {}): { w: WorldState; track: BuiltTrack; ahead: (car: CarEntry) => number } {
    const { w, track } = inLine({ share: 0.6, ...over });
    roll(w, track, 400, () => sc(w).stage === 'out' && w.cars.every((c) => c.flags.duty === 'queue' && forwardDistance(track, c.phys.s, sc(w).s) < 450));
    expect(sc(w).stage).toBe('out');
    return { w, track, ahead: (car) => signedDeltaS(track, sc(w).s, car.phys.s) };
  }

  test.each([0.1, 3, 40])('55.9: a leader %p m past it leaves the others where they are: nobody is between it and him, nobody is told to go past it', (over) => {
    const { w, track, ahead } = formed({ player: 1 });
    const lead = at(w, 1);
    let there = false;
    const events = roll(w, track, 60, () => there && ahead(lead) < -12, (c, v) => {
      expect(w.cars.every((o) => o.flags.duty === 'queue')).toBe(true);
      if (c !== lead) return v;
      there ||= ahead(lead) >= over;
      return there ? Math.max(0, sc(w).speed - 8) : sc(w).speed + 8;
    });
    expect(there && ahead(lead) < -12).toBe(true);
    // he is told to drop back once all of his car is ahead, and nothing else
    expect(events.filter((e) => (e.type === 'controlWarning' || e.type === 'radio') && e.carId === lead.id).map((e) => ('reason' in e ? e.reason : e))).toEqual(
      over > 5 ? ['不得超越安全車：請退回安全車後方'] : [],
    );
    expect(penalties(events)).toEqual([]);
  });

  test.each([true, false])('55.8: anybody who passes it without being told to is warned, and penalised if he does not drop back (does: %p)', (drops) => {
    const { w, track, ahead } = formed();
    const car = at(w, 6);
    const past = roll(w, track, 60, () => ahead(car) > 8, (c, v) => (c === car ? 72 : v));
    expect(past.filter((e) => e.type === 'controlWarning' && e.carId === car.id).map((e) => 'reason' in e && e.reason)).toContain('不得超越安全車：請退回安全車後方');
    const after = roll(w, track, 12, undefined, (c, v) => (c !== car ? v : !drops ? 72 : ahead(car) > -15 ? Math.max(0, sc(w).speed - 10) : v));
    expect(penalties(after).filter((e) => 'reason' in e && e.reason === '超越安全車')).toHaveLength(drops ? 0 : 1);
    expect(car.flags.duty).toBe('queue');
  });

  test.each([1, 6])('55.8: P%p races on past it, round to the end of the line: he is told to drop back all the way, and it costs him more than he gains', (place) => {
    const { w, track } = formed();
    const car = at(w, place);
    const best = at(w, place === 1 ? 2 : 1);
    const lead = (): number => ((car.timing.progress - best.timing.progress) / track.length) * track.referenceLapTime;
    const from = lead();
    const events = roll(w, track, 60, () => car.race.scAheadTime > 0, (c, v) => (c === car ? 75 : v));
    let away = 0;
    events.push(...roll(w, track, 400, () => car.race.scAheadTime === 0, (c, v) => {
      if (c !== car) return v;
      away += DT;
      return Math.min(75, sampleAt(track, track.speedProfile, c.phys.s) * 0.9);
    }));
    const gained = lead() - from;
    expect(gained).toBeGreaterThan(30);
    expect(penalties(events).filter((e) => 'reason' in e && e.reason === '超越安全車')).toHaveLength(Math.floor(away / 10));
    expect(events.filter((e) => e.type === 'controlWarning' && e.carId === car.id && e.reason.includes('退回安全車後方'))).toHaveLength(Math.floor(away / 10) + 1);
    expect(car.penalties.timeSec).toBeGreaterThan(gained);
  });

  test('55.8: a leader a long way behind it is behind it, by more than half a lap too', () => {
    // limping round
    const { w, track, ahead } = formed({ player: 1 });
    const lead = at(w, 1);
    let far = 0;
    const events = roll(w, track, 900, () => far > 0.8, (c, v) => {
      far = forwardDistance(track, lead.phys.s, sc(w).s) / track.length;
      return c === lead ? 5 : v;
    });
    expect(far).toBeGreaterThan(0.8);
    expect(ahead(lead)).toBeGreaterThan(0);
    // ordered in the last lap, and he does what he is asked to
    for (const share of [0.428, 0.452, 0.476]) {
      const last = paper({ layoutId: 'hungaroring', laps: 8, lap: 8, share, player: 1 });
      orderSafetyCar(last.w, last.track, '測試');
      events.push(...roll(last.w, last.track, 200, () => at(last.w, 1).timing.lap > 8));
    }
    expect(events.filter((e) => (e.type === 'controlWarning' || e.type === 'penalty') && e.reason.includes('安全車'))).toEqual([]);
  });

  test('55.12: on a wet track the lapped cars stay where they are, and everybody is told', () => {
    const { w, track } = inLine({ share: 0.6, laps: 30 }, [5, 11]);
    w.weather.wetness = 0.6;
    w.race.incidents.length = 0;
    roll(w, track, 900, () => sc(w).stage === 'lapped' || sc(w).stage === 'inThisLap');
    expect(sc(w).stage).toBe('inThisLap');
    expect(w.cars.filter((c) => c.timing.lapsDown > 0)).toHaveLength(2);
  });

  test('55.13: the lapped cars pass the cars on the lead lap and the safety car, which comes in at the end of the following lap', () => {
    const { w, track } = inLine({ share: 0.6, laps: 30 }, [5, 11, 19]);
    const down = w.cars.filter((c) => c.timing.lapsDown > 0);
    expect(down).toHaveLength(3);
    w.race.incidents.length = 0;
    const before = roll(w, track, 900, () => sc(w).stage === 'lapped' || sc(w).stage === 'inThisLap');
    expect(sc(w).stage).toBe('lapped');
    const lap = at(w, 1).timing.lap;
    roll(w, track, DT * 1.5);
    expect(w.cars.filter((c) => c.flags.duty === 'unlap').map((c) => c.id).sort()).toEqual(down.map((c) => c.id).sort());
    const after = roll(w, track, 600, () => sc(w).stage === 'in');
    expect(at(w, 1).timing.lap).toBe(lap + 1);
    expect(down.every((c) => c.timing.lapsDown === 0)).toBe(true);
    // on their way they passed cars and the safety car, and no other
    expect(penalties([...before, ...after])).toHaveLength(0);
    expect([...before, ...after].filter((e) => e.type === 'controlWarning')).toHaveLength(0);
  });

  test('55.13: a car of the line that keeps its pace has not overtaken a lapped car that drops back beside it on its way past', () => {
    const { w, track } = inLine({ share: 0.6, laps: 30 }, [11]);
    const [down] = w.cars.filter((c) => c.timing.lapsDown > 0);
    w.race.incidents.length = 0;
    roll(w, track, 900, () => sc(w).stage === 'lapped');
    roll(w, track, DT * 1.5);
    expect(down.flags.duty).toBe('unlap');
    // past the car ahead of it in the line, and back beside it
    const line = w.cars.filter((c) => c !== down).sort((a, b) => forwardDistance(track, down.phys.s, a.phys.s) - forwardDistance(track, down.phys.s, b.phys.s))[0];
    const gap = () => signedDeltaS(track, line.phys.s, down.phys.s);
    expect(gap()).toBeLessThan(0);
    roll(w, track, 60, () => gap() > 6, (c, v) => (c === down ? line.phys.speed + 10 : v));
    expect(gap()).toBeGreaterThan(6);
    const events = roll(w, track, 20, () => gap() < -8, (c, v) => (c === down ? Math.max(0, line.phys.speed - 4) : v));
    expect(gap()).toBeLessThan(-8);
    expect(down.flags.duty).toBe('unlap');
    expect(events.filter((e) => e.type === 'controlWarning')).toHaveLength(0);
    expect(line.flags.giveBack).toBeNull();
  });

  test('55.13: a lapped car that cannot be past the next car before the corner drops in behind it', () => {
    const { w, track } = inLine({ layoutId: 'hungaroring', share: 0.6, laps: 30 }, [11]);
    const [down] = w.cars.filter((c) => c.timing.lapsDown > 0);
    const lead = at(w, 1);
    w.race.incidents.length = 0;
    roll(w, track, 900, () => sc(w).stage === 'lapped');
    // the leader is about to brake for the corner after the straight; the lapped car comes past the line in the other lane
    roll(w, track, 200, () => lead.phys.s > 3150 && lead.phys.s < 3300, (c, v) => (c === down ? Math.min(v, lead.phys.speed) : v));
    expect(sc(w).stage).toBe('lapped');
    put(w, track, down, down.timing.progress + forwardDistance(track, down.phys.s, lead.phys.s - 103), 54);
    const [next] = w.cars.filter((c) => c !== down).sort((a, b) => forwardDistance(track, down.phys.s, a.phys.s) - forwardDistance(track, down.phys.s, b.phys.s));
    Object.assign(down.ai, { mode: 'attack', attackTarget: next.id, attackSide: 1, attackTimer: 4 });
    for (const c of w.cars) {
      const p = c.phys;
      Object.assign(p, poseAt(track, p.s, c === down ? -1.5 : -4.7), { trackIndex: Math.round(p.s / track.spacing) % track.count });
      Object.assign(p, { vx: Math.sin(p.yaw) * p.speed, vz: Math.cos(p.yaw) * p.speed, vLong: p.speed });
      c.race.ctlS = p.s;
    }
    expect(down.flags.duty).toBe('unlap');
    // before they turn in it never comes up to the car ahead so fast that it could not drop in behind it (s until it is there)
    let time = Infinity;
    while (down.phys.s < 3230) {
      stepWorld(w, track, [], SIM_DT);
      expect(w.events.filter((e) => e.type === 'collision')).toEqual([]);
      w.events.length = 0;
      if (down.phys.s < 3170) continue;
      for (const c of w.cars) {
        const gap = signedDeltaS(track, down.phys.s, c.phys.s) - down.spec.length;
        if (c !== down && gap > 0) time = Math.min(time, gap / Math.max(0.1, down.phys.speed - c.phys.speed));
      }
    }
    expect(down.flags.duty).toBe('unlap');
    expect(time).toBeGreaterThan(1);
  });

  test('55.13: only cars that were lapped at the end of the lap of their second crossing of the first safety car line', () => {
    const { w, track } = inLine({ share: 0.6, laps: 30 }, [5]);
    const [down] = w.cars.filter((c) => c.timing.lapsDown > 0);
    roll(w, track, 900, () => w.cars.every((c) => c.race.scLapped !== null));
    // lapped later on, by a slow stop
    const late = at(w, 9);
    put(w, track, late, late.timing.progress - track.length);
    settle(w, track);
    expect(late.timing.lapsDown).toBe(1);
    w.race.incidents.length = 0;
    roll(w, track, 300, () => sc(w).stage === 'lapped');
    roll(w, track, DT * 1.5);
    expect(down.flags.duty).toBe('unlap');
    expect(late.flags.duty).toBe('queue');
  });

  test('55.13: they are let go only if enough of the race is left for it (the value in the rulebook)', () => {
    const { lapsLeft } = RULEBOOK.safetyCar.lapped.value;
    for (const spare of [0, 1]) {
      const { w, track } = inLine({ share: 0.6, laps: 30 }, [5]);
      roll(w, track, 900, () => w.cars.every((c) => c.race.scLapped !== null));
      // called now, it is in at the end of the next lap: so many laps are left then
      w.session.totalLaps = at(w, 1).timing.lap + 1 + lapsLeft - spare;
      w.race.incidents.length = 0;
      roll(w, track, 90, () => sc(w).stage !== 'out');
      expect(sc(w).stage).toBe(spare ? 'inThisLap' : 'lapped');
    }
  });

  test('55.14: "in this lap" puts its lights out, most of a lap ahead; the race is on when the leader reaches the Line', () => {
    const { w, track } = paper({ share: 0.6 });
    orderSafetyCar(w, track, '測試');
    roll(w, track, 900, () => sc(w).stage === 'inThisLap');
    expect(w.session.control.mode).toBe('scEnding');
    expect(sc(w)).toMatchObject({ lightsOn: false, onTrack: true });
    expect(forwardDistance(track, sc(w).s, track.pit.entry)).toBeGreaterThan(track.length * 0.4);
    const lap = at(w, 1).timing.lap;
    roll(w, track, 300, () => sc(w).stage === 'in');
    expect(at(w, 1).timing.lap).toBe(lap);
    expect(forwardDistance(track, track.pit.entry, sc(w).s)).toBeLessThan(10);
    const restart = roll(w, track, 60, () => w.session.control.mode === 'green');
    expect(at(w, 1).timing.lap).toBe(lap + 1);
    expect(restart.some((e) => e.type === 'raceControl' && e.mode === 'green')).toBe(true);
    // 22.1 h: DRS two laps later
    expect(w.session.control.drsLockUntilLap).toBe(lap + 1 + RULEBOOK.flags.drs.value.laps);
    roll(w, track, 60, () => sc(w).stage === null);
    expect(sc(w)).toMatchObject({ stage: null, onTrack: false });
  });

  test('55.16: out at the start of the last lap, or ordered during it, it goes in at the end and nobody overtakes to the flag', () => {
    for (const lap of [11, 12]) {
      const { w, track } = paper({ laps: 12, lap, share: 0.4 });
      orderSafetyCar(w, track, '測試');
      const events = roll(w, track, 400, () => at(w, 1).timing.lap > 12);
      expect(events.some((e) => e.type === 'raceControl' && e.mode === 'scEnding')).toBe(true);
      expect(w.session.control.mode === 'scEnding' || w.session.control.mode === 'green').toBe(true);
      expect(events.filter((e) => e.type === 'raceControl' && e.mode === 'green' && w.session.leaderLap <= 12)).toHaveLength(0);
      expect(['inThisLap', 'in', null]).toContain(sc(w).stage);
    }
  });

  test('55.15: the laps behind it count, and the race can end behind it', () => {
    const { w, track } = paper({ share: 0.5 });
    const lap = w.session.leaderLap;
    orderSafetyCar(w, track, '測試');
    roll(w, track, 400, () => w.session.control.mode === 'green');
    expect(w.session.leaderLap).toBeGreaterThan(lap);
  });

  test('another incident while it is on its way in: it stays out; once it is in, it comes out again', () => {
    for (const stage of ['inThisLap', 'in'] as const) {
      const { w, track } = paper({ share: 0.6, player: 4 });
      orderSafetyCar(w, track, '測試');
      roll(w, track, 900, () => sc(w).stage === stage);
      w.events.length = 0;
      keepSafetyCarOut(w, track, '又一起');
      // 55.4: everybody is told, also that it does not come in after all
      expect(w.events.filter((e) => e.type === 'radio').map((e) => e.text)).toEqual([expect.stringContaining(stage === 'in' ? '安全車出動' : '安全車這圈不進站')]);
      expect(w.session.control.mode).toBe('sc');
      expect(sc(w)).toMatchObject({ stage: stage === 'in' ? 'joining' : 'out', lightsOn: true, onTrack: true });
      roll(w, track, 900, () => w.session.control.mode === 'green');
      expect(w.session.control.mode).toBe('green');
    }
  });
});

describe('a car that stands on the road', () => {
  test.each(['out', 'inThisLap', 'in'] as const)('from when the safety car is %p: it stays out for it, and no green flag is taken back a moment later', (stage) => {
    const { w, track } = paper({ share: 0.6, player: 5, watched: true });
    const me = at(w, 5);
    orderSafetyCar(w, track, '測試');
    roll(w, track, 900, () => sc(w).stage === stage);
    const events = roll(w, track, 300, undefined, (c, v) => (c === me ? 0 : v));
    const modes = events.flatMap((e) => (e.type === 'raceControl' ? [e.mode] : []));
    // (it has stood for a few seconds only when the race is on again: a yellow flag first, as at any other time)
    if (stage === 'in') expect(modes).toEqual(['green', 'vsc']);
    else expect(modes).not.toContain('green');
    if (stage !== 'in') expect(w.session.control.mode).toBe('sc');
    // (nor is he asked to go past the safety car that has just gone round him)
    expect(events.filter((e) => e.type === 'radio' && e.text.includes('超過它'))).toEqual([]);
    // he drives on: the race is on again, and stays on
    roll(w, track, 900, () => w.session.control.mode === 'green');
    roll(w, track, 20, () => w.session.control.mode !== 'green');
    expect(w.session.control.mode).toBe('green');
  });
});

describe('Article 56, virtual safety car', () => {
  const start = () => {
    const p = paper({ share: 0.2 });
    expect(forceIncident(p.w, p.track, 'vsc')).toBe(true);
    // (the stricken car is left out of it: gone after 30 s)
    p.w.race.incidents[0]!.recoverAt = p.w.time + 30;
    return p;
  };

  test('56.2: everybody is told and is shown VSC; 56.5: everybody has a minimum time', () => {
    const { w, track } = start();
    expect(w.session.control.mode).toBe('vsc');
    roll(w, track, DT / 2);
    roll(w, track, 5, undefined, (car, v) => {
      expect(car.flags.shown).toBe('vsc');
      expect(car.flags.delta).not.toBeNull();
      return v;
    });
  });

  test('56.5: above the minimum time once in each marshalling sector, at both safety car lines, and when the panels turn green', () => {
    const { w, track } = start();
    const car = at(w, 1);
    const early = car.penalties.timeSec;
    roll(w, track, 11);
    expect(car.penalties.timeSec).toBe(early);
    car.flags.delta = -0.3;
    car.race.deltaBest = 1;
    cross(w, track, car, track.pit.entry);
    expect(car.penalties.timeSec).toBe(early + 5);
    // the moment it turns green
    const next = start();
    const other = at(next.w, 2);
    roll(next.w, next.track, 200, () => next.w.session.control.mode === 'vscEnding');
    roll(next.w, next.track, 200, () => next.w.time - next.w.session.control.since >= next.w.race.vscEndingSeconds - 2 * DT);
    other.flags.delta = -0.3;
    other.race.deltaBest = 1;
    roll(next.w, next.track, 1, () => next.w.session.control.mode === 'green', (c, v) => (c === other ? 70 : v));
    expect(other.penalties.timeSec).toBe(5);
  });

  test('56.6: nobody may overtake while it lasts, but a car slowing with an obvious problem may be passed', () => {
    const { w, track } = start();
    const [a, b, c, d] = [3, 4, 8, 9].map((i) => at(w, i));
    const events = roll(w, track, 25, undefined, (car, v) => (car === b ? a.phys.speed + 12 : car === c ? 3 : car === d ? v + 6 : v));
    expect(events.some((e) => e.type === 'controlWarning' && e.carId === b.id && e.reason.includes(a.abbr))).toBe(true);
    expect(events.some((e) => e.type === 'controlWarning' && e.carId === d.id && e.reason.includes(c.abbr))).toBe(false);
  });

  test('56.6: the place is not owed to a car that comes to a stop after it was passed (it went off the road)', () => {
    const { w, track } = start();
    const [a, b] = [3, 4].map((i) => at(w, i));
    let passed = false;
    const events = roll(w, track, 30, undefined, (car, v) => {
      passed ||= b.flags.giveBack !== null;
      return car === a && passed ? Math.max(0, a.phys.speed - 8 * DT) : car === b ? (passed ? Math.max(3, a.phys.speed) : a.phys.speed + 12) : v;
    });
    expect(passed).toBe(true);
    expect(events.filter((e) => e.type === 'penalty' && e.reason.includes('超車'))).toEqual([]);
  });

  test('56.7: "ending", then green between 10 and 15 seconds later, and everybody races at once; 56.8: the laps count', () => {
    const { w, track } = start();
    roll(w, track, 200, () => w.session.control.mode === 'vscEnding');
    const ending = w.time;
    roll(w, track, 30, () => w.session.control.mode === 'green');
    expect(w.time - ending).toBeGreaterThanOrEqual(10 - DT);
    expect(w.time - ending).toBeLessThanOrEqual(15 + DT);
    expect(w.cars.filter((c) => c.status === 'running').every((c) => !overtakingBanned(w, track, c) && c.flags.delta === null)).toBe(true);
  });

  test('56.7: the light panels show green for 30 seconds after it', () => {
    const { w, track } = start();
    const panels = new FlagPanelState(track.sectorStarts.length);
    const posts = new Signals(track);
    const green = (): boolean[] => {
      const { raceControl } = buildRenderFrame(w, track);
      panels.update(raceControl, w.time);
      posts.update(w.time, [], raceControl);
      return [panels.cells[0] === PANEL_CELL.green, posts.at({ s: 100, sector: 0 }) === SIGNAL.green];
    };
    roll(w, track, 200, () => green().includes(true));
    const from = w.time;
    expect(w.session.control.mode).toBe('green');
    roll(w, track, 29.9, () => green().includes(false));
    expect(w.time - from).toBeGreaterThan(29.8);
    roll(w, track, 0.2);
    expect(green()).toEqual([false, false]);
  });

  test('a VSC that turns into a safety car: the minimum time goes on, nobody gets a new start value', () => {
    const { w, track } = start();
    roll(w, track, 6);
    const before = w.cars.map((c) => c.flags.delta);
    orderSafetyCar(w, track, '測試');
    expect(w.cars.map((c) => c.flags.delta)).toEqual(before);
    expect(w.session.control.counts).toMatchObject({ vsc: 1, sc: 1 });
    roll(w, track, 10);
    expect(sc(w).stage).toBe('out');
  });
});

describe('who shows it', () => {
  test('the HUD, the AI and the limiter of an online guest, the snapshots and a replay say the same as the host in every stage', () => {
    const { w, track } = paper({ share: 0.1, laps: 30, lap: 3 });
    for (const place of [6, 14]) put(w, track, at(w, place), at(w, place).timing.progress - track.length);
    settle(w, track);
    const guest = createWorld(config('silverstone', 30), track);
    const recorder = new ReplayRecorder();
    const seen = new Set<string>();
    const lights = new Set<string>();
    orderSafetyCar(w, track, '測試');
    let next = 0;
    roll(w, track, 1200, () => {
      const over = w.session.control.mode === 'green' && w.cars.every((c) => !c.flags.duty);
      if (over || w.time < next) return over;
      next = w.time + 0.5;
      // (a guest works out where the other cars are from the snapshots)
      applyMirrorToWorld(guest, mirrorView(w));
      guest.cars.forEach((c, i) => {
        c.phys.s = w.cars[i].phys.s;
        c.phys.speed = w.cars[i].phys.speed;
        c.phys.lateral = w.cars[i].phys.lateral;
      });
      const { mode, reason, red, safetyCar } = w.session.control;
      seen.add(String(safetyCar.stage));
      expect(stripSpec(mode, reason, red, w.time, guest.session.control.safetyCar.stage)).toEqual(stripSpec(mode, reason, red, w.time, safetyCar.stage));
      guest.cars.forEach((c, i) => {
        expect(flagsOf(c).duty).toBe(w.cars[i].flags.duty);
        if (w.cars[i].status === 'running') {
          // (what is sent is rounded to a thousandth)
          const [hers, his] = [safetyCarCap(guest, track, c), safetyCarCap(w, track, w.cars[i])];
          if (Number.isFinite(his)) expect(hers).toBeCloseTo(his, 0);
          else expect(hers).toBe(his);
        }
      });
      const frame = buildRenderFrame(w, track);
      const sent = decodeSnapshot(encodeSnapshot({ seq: 1, tick: w.tick, time: w.time, frame, motion: [], safetyCarMotion: null }))!.frame;
      expect(sent.raceControl?.mode).toBe(mode);
      expect(!!sent.safetyCar).toBe(safetyCar.onTrack);
      if (frame.safetyCar) {
        expect([sent.safetyCar?.lightsOn, sent.safetyCar?.greenLight]).toEqual([frame.safetyCar.lightsOn, frame.safetyCar.greenLight]);
        lights.add(`${frame.safetyCar.lightsOn}${frame.safetyCar.greenLight}`);
      }
      recorder.maybeRecord(w.time, () => frame);
      const replayed = sampleClip(recorder.toClip(), w.time)!;
      expect(replayed.raceControl?.mode).toBe(mode);
      expect([replayed.safetyCar?.lightsOn, replayed.safetyCar?.greenLight]).toEqual([frame.safetyCar?.lightsOn, frame.safetyCar?.greenLight]);
      return false;
    });
    expect([...seen].sort()).toEqual(['in', 'inThisLap', 'joining', 'lapped', 'out']);
    expect([...lights].sort()).toEqual(['falsefalse', 'truefalse', 'truetrue']);
  });
});

test("a guest's own car, held by the safety car limiter, is where the guest predicted it: the link's delay does not pull it about", () => {
  const track = getLayout('silverstone');
  const seats = RACERS.slice(0, 8);
  const cfg = config('silverstone', 20, 5, {
    mode: 'splitScreen',
    players: [0, 1].map((i) => ({ playerIndex: i, driverId: seats[i].id, teamId: seats[i].teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS } })),
    grid: seats.map((d, i) => ({ driverId: d.id, teamId: d.teamId, playerIndex: i < 2 ? i : -1, startCompound: 'medium' })),
  } as Partial<SessionConfig>);
  const net = new LoopbackNetwork({ delayMs: 62, jitterMs: 0, loss: 0, seed: 1 });
  const [h, c] = net.pair();
  const w = createWorld(cfg, track);
  const host = new HostSession(w, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }], { now: () => net.now });
  const guest = new ClientSession(cfg, track, 1, 1, c);
  const corrections: number[] = [];
  let started = Infinity;
  let ordered = false;
  // (in the line: no minimum time any more, and the car ahead close by)
  let inLineSince = Infinity;
  while (w.time < inLineSince + 40 && w.time < 600) {
    net.advance(SIM_DT * 1000);
    const inputs = [computeAIInput(w, w.cars[getPlayerCarId(w, 0)]!, track, SIM_DT), null, null, null];
    host.fillInputs(inputs);
    stepWorld(w, track, inputs, SIM_DT);
    w.events.length = 0;
    host.afterStep();
    // (behind the safety car a foot flat on the throttle: the limiter decides)
    const input = computeAIInput(guest.world, guest.car!, track, SIM_DT);
    guest.step(guest.car!.flags.duty ? { ...input, throttle: 1 } : input);
    guest.takeEvents();
    guest.renderFrame(SIM_DT);
    const seen = guest as unknown as { maxCorrection: number };
    if (w.time > inLineSince + 10 && seen.maxCorrection > 0) corrections.push(seen.maxCorrection);
    seen.maxCorrection = 0;
    if (w.session.phase === 'running') started = Math.min(started, w.time);
    const mine = w.cars[getPlayerCarId(w, 1)]!;
    const ahead = Math.min(...w.cars.filter((o) => o !== mine).map((o) => forwardDistance(track, mine.phys.s, o.phys.s)), forwardDistance(track, mine.phys.s, sc(w).s));
    if (sc(w).stage === 'out' && mine.flags.delta === null && ahead < 25) inLineSince = Math.min(inLineSince, w.time);
    if (!ordered && w.time > started + 25) {
      orderSafetyCar(w, track, '測試');
      w.race.incidents.push({ response: 'sc', resolved: false, carId: -1, s: 0, flagS: 0, lateral: 99, onSurface: false } as never);
      ordered = true;
    }
  }
  corrections.sort((a, b) => a - b);
  expect(w.cars[getPlayerCarId(w, 1)]!.flags.duty).not.toBeNull();
  expect(corrections.length).toBeGreaterThan(500);
  expect(corrections[Math.floor(corrections.length * 0.9)]).toBeLessThan(0.02);
}, 600_000);

/** Whole races with the real cars. Seconds of racing cost seconds of testing here, so each one goes through as much as it can. */
describe('whole races', () => {
  /** `by`: how many of the lapped cars get by, if not all */
  type Act = { lap: number; share: number; kind: 'sc' | 'vsc' | 'vscThenSc'; lapped?: number; by?: number };

  /** Some cars of the field, spread over it, are a lap down. */
  function lap(w: WorldState, track: BuiltTrack, count: number): CarEntry[] {
    // (not the one that has just broken down)
    const run = w.race.order.map((id) => w.cars[id]).filter((c) => c.status === 'running' && !c.ai.failing);
    return Array.from({ length: count }, (_, k) => {
      const car = run[Math.floor(((k + 1) * run.length) / (count + 1))];
      car.timing.progress -= track.length;
      car.timing.lapsCompleted -= 1;
      car.timing.lap -= 1;
      car.race.stuckProgress -= track.length;
      car.race.cpLast = Math.floor(car.timing.progress / w.race.cpSpacing);
      car.ai.stintStartProgress -= track.length;
      return car;
    });
  }

  interface Neutral {
    act: Act;
    modes: string[];
    stages: string[];
    down: CarEntry[];
    /** laps down when the race is on again */
    downAtGreen: number[];
    penalties: string[];
    /** car nearest to the safety car on the track (m, between their centres), the hardest contact (N s) */
    clear: number;
    contact: number;
    /** who has been in the pit lane or stopped since; the order when the line was complete */
    off: Set<number>;
    line: number[] | null;
  }

  function run(layoutId: string, laps: number, seed: number, acts: Act[]): { w: WorldState; neutrals: Neutral[] } {
    const track = getLayout(layoutId);
    const w = createWorld(config(layoutId, laps, seed), track);
    const neutrals: Neutral[] = [];
    let turnsAt = Infinity;
    let was = 'green';
    while (!isSessionOver(w)) {
      const lead = at(w, 1);
      const act = acts[neutrals.length];
      const { control } = w.session;
      if (act && w.session.phase === 'running' && lead.timing.lap >= act.lap && lead.phys.s >= act.share * track.length) {
        expect(forceIncident(w, track, act.kind === 'sc' ? 'sc' : 'vsc')).toBe(true);
        const down = lap(w, track, act.lapped ?? 0);
        if (act.kind === 'vscThenSc') turnsAt = w.time + 12;
        neutrals.push({ act, modes: [], stages: [], down, downAtGreen: [], penalties: [], clear: Infinity, contact: 0, off: new Set(), line: null });
      }
      if (w.time >= turnsAt) {
        turnsAt = Infinity;
        orderSafetyCar(w, track, '第二起事故');
      }
      stepWorld(w, track, [], SIM_DT);
      const now = neutrals.at(-1);
      if (now) {
        const stage = control.safetyCar.stage;
        const quiet = control.mode === 'green' && stage === null;
        if (control.mode !== was) now.modes.push(control.mode);
        if (stage !== null && now.stages.at(-1) !== stage) now.stages.push(stage);
        if (control.mode === 'green' && was !== 'green') now.downAtGreen = now.down.map((c) => c.timing.lapsDown);
        if (stage === 'inThisLap') now.line ??= [...w.race.order];
        for (const c of w.cars) {
          if (c.pit.phase !== 'none' || c.ai.failing || c.status === 'retired') now.off.add(c.id);
          else if (stage !== null && stage !== 'joining' && stage !== 'in' && c.status === 'running') now.clear = Math.min(now.clear, Math.hypot(c.phys.x - sc(w).x, c.phys.z - sc(w).z));
        }
        for (const e of quiet ? [] : w.events) {
          // (a blue flag ignored once the race is on again is not the procedure's: the same cars ignore it without a safety car)
          if (e.type === 'penalty' && !(control.mode === 'green' && e.reason === '未理會藍旗')) now.penalties.push(`${w.cars[e.carId].abbr} ${e.reason}`);
          if (e.type === 'collision') now.contact = Math.max(now.contact, e.impulse);
        }
        was = control.mode;
      }
      w.events.length = 0;
    }
    return { w, neutrals };
  }

  test('ordered in lap 1 with the field nose to tail in a hairpin: everybody drives on, nobody stands and waits for the car beside him', () => {
    const track = getLayout('hungaroring');
    for (const seed of [2, 3]) {
      const w = createWorld(config('hungaroring', 8, seed), track);
      while (at(w, 1).timing.progress < 0.1 * track.length) stepWorld(w, track, [], SIM_DT);
      expect(forceIncident(w, track, 'sc')).toBe(true);
      const stood = w.cars.map(() => 0);
      const events: GameEvent[] = [];
      let longest = 0;
      for (const end = w.time + 20; w.time < end; ) {
        w.events.length = 0;
        stepWorld(w, track, [], SIM_DT);
        events.push(...w.events);
        for (const c of w.cars) stood[c.id] = c.status === 'running' && !c.ai.failing && c.phys.speed < 1 ? stood[c.id]! + SIM_DT : 0;
        longest = Math.max(longest, ...stood);
      }
      // (after 6 s they were put back on the road past the others, which cost them 5 s)
      expect(longest).toBeLessThan(2);
      expect(penalties(events)).toEqual([]);
    }
  });

  const FULL = ['joining', 'out', 'lapped', 'inThisLap', 'in'];
  test.each<[string, number, number, Act[]]>([
    ['hungaroring', 8, 1, [{ lap: 2, share: 0.3, kind: 'sc', lapped: 3 }, { lap: 7, share: 0.3, kind: 'sc' }]],
    // (55.13: it comes in at the end of the following lap, whoever is still behind it. In Monaco the last of the three is)
    ['monaco', 9, 1, [{ lap: 2, share: 0.4, kind: 'vscThenSc', lapped: 3, by: 2 }, { lap: 8, share: 0.3, kind: 'sc' }]],
    ['silverstone', 9, 1, [{ lap: 2, share: 0.6, kind: 'sc', lapped: 3 }, { lap: 7, share: 0.2, kind: 'vsc' }, { lap: 8, share: 0.3, kind: 'sc' }]],
  ])('%s, %p laps, seed %p: deployment, line, lapped cars, restart, and a finish behind the safety car', (layoutId, laps, seed, acts) => {
    const { w, neutrals } = run(layoutId, laps, seed, acts);
    expect(neutrals).toHaveLength(acts.length);
    for (const n of neutrals) {
      const last = n === neutrals.at(-1);
      if (n.act.kind === 'vsc') expect(n.modes).toEqual(['vsc', 'vscEnding', 'green']);
      else {
        expect(n.modes.slice(0, 2)).toEqual(n.act.kind === 'sc' ? ['sc', 'scEnding'] : ['vsc', 'sc']);
        expect(n.stages).toEqual(last ? FULL.filter((s) => s !== 'lapped').slice(0, n.stages.length) : FULL);
        expect(n.clear).toBeGreaterThan(2);
      }
      if (n.act.lapped) expect(n.downAtGreen.filter((laps) => laps === 0)).toHaveLength(n.act.by ?? n.act.lapped);
      // the procedure itself costs nobody a penalty, and nobody a wing
      expect(n.penalties).toEqual([]);
      expect(n.contact).toBeLessThan(5000);
    }
    // behind the safety car to the flag: in the order of the line
    const end = neutrals.at(-1)!;
    expect(w.session.control.mode).not.toBe('sc');
    const kept = (ids: readonly number[]) => ids.filter((id) => !end.off.has(id));
    expect(kept(w.race.order)).toEqual(kept(end.line!));
  }, 600_000);
});
