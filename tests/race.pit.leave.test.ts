/**
 * When a car leaves its pit box: a player's stands there until its driver gives throttle, and until no car in the lane is about to drive past
 * (boxRelease, the light on the HUD); the crew sends it out for a team-mate who needs the box. Everybody else leaves as soon as the lane is
 * clear. With the pit assist and without it.
 */
import { describe, expect, test } from 'bun:test';
import type { CarEntry, ControlInput, GameEvent, PlayerIndex, SessionConfig, SessionKind, WorldState } from '../src/core/types';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { computeAIInput } from '../src/ai/index';
import { setCarHeld } from '../src/physics/index';
import { boxRelease, createWorld, isSessionOver, snapshotWorld, stepWorld } from '../src/race/index';
import { engagePit, moveAlong } from '../src/race/pitlane';
import { COAST_INPUT } from '../src/race/step';
import { BOX_SPACING } from '../src/race/world';
import { applyMirrorToWorld, mirrorView } from '../src/net/mirror';
import { forwardDistance, pitLaneOffsetAt, poseAt, projectToTrack, sampleAt, wrapS } from '../src/track/track';

const RACERS = DRIVERS.filter((d) => d.teamId !== '');
const [ME, MATE] = RACERS.filter((d) => d.teamId === RACERS[0]!.teamId);
const OTHER = RACERS.find((d) => d.teamId !== ME!.teamId)!;
const track = getLayout('silverstone');

/** A session under way with these drivers; the first `players` of them are human. */
function start(drivers: (typeof RACERS)[number][], o: { players?: number; pitAssist?: boolean; kind?: SessionKind; timeLimit?: number } = {}): WorldState {
  const seats = drivers.slice(0, o.players ?? 1);
  const config: SessionConfig = {
    mode: seats.length > 1 ? 'splitScreen' : 'grandPrix', kind: o.kind ?? 'race', layoutId: track.def.id, laps: 5, timeLimit: o.timeLimit ?? null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false,
    timeOfDay: 'day', aiDifficulty: 90,
    players: seats.map((d, i) => ({ playerIndex: i as PlayerIndex, driverId: d.id, teamId: d.teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS, pitAssist: o.pitAssist ?? true } })),
    grid: drivers.map((d, i) => ({ driverId: d.id, teamId: d.teamId, playerIndex: (i < seats.length ? i : -1) as -1 | PlayerIndex, startCompound: 'medium' })),
    teams: TEAMS, drivers: RACERS, rules: { ...DEFAULT_RULES, safetyCar: 'off', mandatoryPitStop: false }, seed: 5, ghost: null, objective: null,
  };
  const w = createWorld(config, track);
  Object.assign(w.session, { phase: 'running', startTime: 0 });
  for (const c of w.cars) {
    c.status = 'running';
    c.timing.lap = 1;
    setCarHeld(c.phys, false);
  }
  return w;
}

/** The car in the pit lane, `before` metres short of its box at the speed limit, called in. */
function putInLane(w: WorldState, c: CarEntry, before: number): void {
  const s = wrapS(track, c.pit.boxS - before);
  engagePit(w, track, c);
  c.pit.phase = 'lane';
  c.phys.trackIndex = projectToTrack(track, poseAt(track, s, 0).x, poseAt(track, s, 0).z).index;
  c.race.pitSlope = 0;
  moveAlong(track, c, s, pitLaneOffsetAt(track, s)!, track.pit.speedLimit, 0, SIM_DT, 0);
}

/** The car on the racing line, `before` metres short of the pit entry at racing speed. */
function putOnTrack(c: CarEntry, before: number): void {
  const s = wrapS(track, track.pit.entry - before);
  const line = sampleAt(track, track.racingLine, s);
  c.phys.trackIndex = projectToTrack(track, poseAt(track, s, 0).x, poseAt(track, s, 0).z).index;
  moveAlong(track, c, s, line, sampleAt(track, track.speedProfile, s) * 0.9, 0, SIM_DT, 0);
  c.race.lastS = s;
}

const pedal = (throttle: number): ControlInput => ({ ...COAST_INPUT, brake: 0, throttle });

/** Steps until `done` (at most `seconds`); the events meanwhile. */
function until(w: WorldState, input: () => (ControlInput | null)[], done: () => boolean, seconds = 30): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < seconds / SIM_DT && !done(); i++) {
    stepWorld(w, track, input(), SIM_DT);
    events.push(...w.events);
    w.events.length = 0;
  }
  return events;
}

/** The first car comes in, stops and is served, its driver off the throttle. */
function served(o: Parameters<typeof start>[1] = {}, drivers = [ME!]): { w: WorldState; me: CarEntry } {
  const w = start(drivers, o);
  const me = w.cars.find((c) => c.playerIndex === 0)!;
  // (the others out of the way, across the track from the pits)
  for (const c of w.cars) if (c !== me) putOnTrack(c, track.length / 2);
  putInLane(w, me, 80);
  until(w, () => [pedal(0)], () => me.pit.stops === 1);
  expect(me.pit.stops).toBe(1);
  return { w, me };
}

const radio = (events: GameEvent[], car: CarEntry): string[] => events.flatMap((e) => (e.type === 'radio' && e.carId === car.id ? [e.text] : []));

describe('a player leaves the box when he likes', () => {
  for (const pitAssist of [true, false]) {
    test(`the car stands until its driver gives throttle, then leaves as always (pit assist ${pitAssist ? 'on' : 'off'})`, () => {
      const { w, me } = served({ pitAssist });
      const { x, z } = me.phys;
      until(w, () => [pedal(0)], () => false, 20);
      // a finger that rests on the trigger, no input at all
      until(w, () => [pedal(0.1)], () => false, 1);
      until(w, () => [null], () => false, 1);
      expect([me.pit.phase, me.phys.speed, me.phys.x, me.phys.z]).toEqual(['lane', 0, x, z]);
      expect(boxRelease(w, track, me)).toBe('green');

      stepWorld(w, track, [pedal(1)], SIM_DT);
      expect(me.phys.speed).toBeGreaterThan(0);
      expect(boxRelease(w, track, me)).toBeNull();
      // one press is enough: the car does not stop again when the foot comes off
      const drive = () => [pitAssist || me.race.pitAuto ? pedal(0) : computeAIInput(w, me, track, SIM_DT)];
      if (!pitAssist) {
        until(w, drive, () => !me.race.pitAuto);
        // the driver has the car back on the lane centre, 14 m past the box
        expect(forwardDistance(track, me.pit.boxS, me.phys.s)).toBeCloseTo(14, 0);
      }
      const events = until(w, drive, () => me.pit.phase === 'none');
      expect(events.some((e) => e.type === 'pitExit' && e.carId === me.id)).toBe(true);
    }, 30_000);
  }

  test('who already holds the throttle as the stop ends leaves in the next step', () => {
    for (const pitAssist of [true, false]) {
      const w = start([ME!], { pitAssist });
      const me = w.cars[0]!;
      putInLane(w, me, 80);
      until(w, () => [pedal(1)], () => me.pit.stops === 1);
      expect(me.phys.speed).toBe(0);
      stepWorld(w, track, [pedal(1)], SIM_DT);
      expect(me.phys.speed).toBeGreaterThan(0);
    }
  });

  test('a car about to drive past: held on a red light with the throttle down, green as soon as it is by', () => {
    const { w, me } = served({}, [ME!, OTHER]);
    const other = w.cars.find((c) => c !== me)!;
    // on its way out of the pits, 40 m behind
    putInLane(w, other, 0);
    const s = wrapS(track, me.pit.boxS - 40);
    other.race.pitStopTotal = 2;
    other.pit.boxS = wrapS(track, me.pit.boxS - 60);
    moveAlong(track, other, s, pitLaneOffsetAt(track, s)!, track.pit.speedLimit, 0, SIM_DT, 0);
    until(w, () => [pedal(0)], () => boxRelease(w, track, me) === 'red', 5);
    expect(boxRelease(w, track, me)).toBe('red');
    let red = 0;
    let closest = Infinity;
    until(w, () => [pedal(1)], () => {
      closest = Math.min(closest, Math.hypot(other.phys.x - me.phys.x, other.phys.z - me.phys.z));
      if (boxRelease(w, track, me) !== 'red') return true;
      red++;
      expect(me.phys.speed).toBe(0);
      return false;
    });
    expect(red * SIM_DT).toBeGreaterThan(0.5);
    expect(closest).toBeGreaterThan(2.2);
    // the other is past, and the light goes green or the car leaves at once
    expect(forwardDistance(track, me.pit.boxS, other.phys.s)).toBeLessThan(10);
    until(w, () => [pedal(1)], () => me.pit.phase === 'none');
    expect(me.pit.phase).toBe('none');
  });

  test('an online guest sees the same light, also while a car that queued beside the lane pulls back into it', () => {
    const { w, me } = served({}, [ME!, OTHER]);
    const other = w.cars.find((c) => c !== me)!;
    // its box is the second one on: it waits just past mine, beside the lane, and now drives on to it
    other.pit.boxS = wrapS(track, me.pit.boxS + 2 * BOX_SPACING);
    const s = wrapS(track, me.pit.boxS + 2);
    putInLane(w, other, 30);
    moveAlong(track, other, s, pitLaneOffsetAt(track, s)! - 3 * track.pit.side, 2, 0, SIM_DT, 0);
    Object.assign(other.race, { pitQueued: true, pitStopS: other.pit.boxS });
    const guest = createWorld(w.config, track);
    // (where the cars are comes with the snapshots)
    w.cars.forEach((c, i) => Object.assign(guest.cars[i]!.phys, structuredClone(c.phys)));
    guest.cars[other.id]!.pit.boxS = other.pit.boxS;
    applyMirrorToWorld(guest, mirrorView(w, me.id));
    expect(boxRelease(w, track, me)).toBe('red');
    expect(boxRelease(guest, track, guest.cars[me.id]!)).toBe('red');
  });

  test('a flashback into the wait: the copy of the world stands as well, and leaves on the throttle', () => {
    const { w, me } = served();
    const copy = snapshotWorld(w);
    until(w, () => [pedal(1)], () => me.pit.phase === 'none');
    const again = copy.cars[me.id]!;
    until(copy, () => [pedal(0)], () => false, 3);
    expect([again.pit.phase, again.phys.speed]).toEqual(['lane', 0]);
    stepWorld(copy, track, [pedal(1)], SIM_DT);
    expect(again.phys.speed).toBeGreaterThan(0);
  });
});

describe('what he sees while he waits', () => {
  test('the gap to the car ahead grows with every second in the box, and is still right as he drives out', () => {
    const w = start([ME!, OTHER]);
    const [me, other] = [ME!, OTHER].map((d) => w.cars.find((c) => c.driverId === d.id)!) as [CarEntry, CarEntry];
    putOnTrack(me, 600);
    putOnTrack(other, 450);
    me.pit.requested = true;
    until(w, () => [computeAIInput(w, me, track, SIM_DT)], () => me.pit.stops === 1, 60);
    expect(me.timing.position).toBe(2);
    const before = me.timing.interval;
    until(w, () => [pedal(0)], () => false, 30);
    expect(me.timing.interval - before).toBeGreaterThan(27);
    let least = Infinity;
    until(w, () => [pedal(1)], () => {
      least = Math.min(least, me.timing.interval);
      return me.pit.phase === 'none';
    });
    expect(me.pit.phase).toBe('none');
    expect(least).toBeGreaterThan(before + 27);
  });

  test('the safety car has gone in and the race is green: no waiting for the line any more, his box may lie past it', () => {
    const { w, me } = served();
    w.session.control.safetyCar.stage = 'in';
    me.flags.duty = 'restart';
    stepWorld(w, track, [pedal(0)], SIM_DT);
    expect(w.session.control.mode).toBe('green');
    expect(me.flags.duty).toBeNull();
  });

  test('freed in the pits just before the Line or just past it: DRS is his from the same lap on', () => {
    const [before, past] = [-20, 20].map((at) => {
      const { w, me } = served();
      const s = wrapS(track, at);
      moveAlong(track, me, s, pitLaneOffsetAt(track, s)!, 10, 0, SIM_DT, 0);
      me.race.lastS = me.race.ctlS = s;
      me.timing.lapsCompleted = at < 0 ? 3 : 4;
      w.session.control.safetyCar.stage = 'in';
      me.flags.duty = 'restart';
      stepWorld(w, track, [pedal(0)], SIM_DT);
      expect(me.flags.duty).toBeNull();
      return me.race.drsAfterLap;
    });
    expect(before).toBe(past!);
  });

  test('after more than a lap in the box the gap does not leap either, as the lap with the wait in it is counted', () => {
    const w = start([ME!, OTHER]);
    const [me, other] = [ME!, OTHER].map((d) => w.cars.find((c) => c.driverId === d.id)!) as [CarEntry, CarEntry];
    putOnTrack(me, 600);
    putOnTrack(other, 450);
    me.pit.requested = true;
    until(w, () => [computeAIInput(w, me, track, SIM_DT)], () => me.pit.stops === 1, 60);
    until(w, () => [pedal(0)], () => false, 120);
    const laps = me.timing.lapsCompleted;
    let last = me.timing.interval;
    let leap = 0;
    until(w, () => [computeAIInput(w, me, track, SIM_DT)], () => {
      leap = Math.max(leap, Math.abs(me.timing.interval - last));
      last = me.timing.interval;
      return me.timing.lapsCompleted > laps && me.phys.s > 500;
    }, 200);
    expect(me.timing.lapsCompleted).toBe(laps + 1);
    expect(leap).toBeLessThan(12);
  }, 60_000);
});

describe('it never holds anybody else up', () => {
  /** Seconds the called-in team-mate needs from 1500 m before the entry to the start of its own stop. */
  function mateStops(standing: boolean, players: number): { seconds: number; heard: string[]; stood: number } {
    const w = start([ME!, MATE!], { players });
    const [me, mate] = [ME!, MATE!].map((d) => w.cars.find((c) => c.driverId === d.id)!) as [CarEntry, CarEntry];
    const drive = (): (ControlInput | null)[] => [pedal(0), players > 1 ? computeAIInput(w, mate, track, SIM_DT) : null];
    putOnTrack(mate, track.length / 2);
    putInLane(w, me, 80);
    until(w, drive, () => me.pit.stops === 1);
    if (!standing) {
      // the box is free: the same moment without the car
      putOnTrack(me, track.length / 2);
      me.pit.phase = 'none';
      me.status = 'retired';
      setCarHeld(me.phys, true);
    }
    putOnTrack(mate, 1500);
    mate.pit.requested = true;
    const t0 = w.time;
    let stood = 0;
    const events = until(w, drive, () => {
      if (standing && me.phys.speed === 0) stood = forwardDistance(track, mate.phys.s, track.pit.entry);
      return mate.pit.phase === 'stopped';
    }, 60);
    expect(mate.pit.phase).toBe('stopped');
    return { seconds: w.time - t0, heard: radio(events, me), stood };
  }

  for (const players of [1, 2]) {
    test(`the crew sends the car out in time for ${players > 1 ? 'the other player of the team' : 'an AI team-mate'}, who loses nothing, and says so`, () => {
      const free = mateStops(false, players);
      const { seconds, heard, stood } = mateStops(true, players);
      expect(seconds).toBeCloseTo(free.seconds, 6);
      expect(heard.filter((text) => text.startsWith(`${MATE!.abbr} 要進站`))).toHaveLength(1);
      // not before he is on the last few hundred metres to the entry
      expect(stood).toBeGreaterThan(400);
      expect(stood).toBeLessThan(460);
    }, 30_000);
  }

  test('sent out with nobody at the wheel, the car drives on to the exit, also without the pit assist', () => {
    const { w, me } = served({ pitAssist: false }, [ME!, MATE!]);
    const mate = w.cars.find((c) => c !== me)!;
    putOnTrack(mate, 600);
    mate.pit.requested = true;
    const events = until(w, () => [pedal(0)], () => mate.pit.phase === 'none' && mate.pit.stops === 1, 60);
    expect(events.some((e) => e.type === 'pitExit' && e.carId === me.id)).toBe(true);
    expect(mate.pit.stops).toBe(1);
  });

  test('an AI car, one its player has left, on the formation autopilot or finished does not wait for a throttle', () => {
    const changes: ((c: CarEntry) => void)[] = [
      (c) => { c.playerIndex = -1; },
      (c) => { c.race.formationAuto = true; },
      (c) => { c.status = 'finished'; },
    ];
    for (const change of changes) {
      const { w, me } = served();
      change(me);
      expect(boxRelease(w, track, me)).toBeNull();
      stepWorld(w, track, [], SIM_DT);
      expect(me.phys.speed).toBeGreaterThan(0);
    }
  });

  test('a player on the AI controller (autopilot, away from the computer) leaves by itself', () => {
    for (const pitAssist of [true, false]) {
      const { w, me } = served({ pitAssist });
      until(w, () => [computeAIInput(w, me, track, SIM_DT)], () => me.pit.phase === 'none', 40);
      expect(me.pit.phase).toBe('none');
    }
  });

  test('it has its foot on the throttle at any moment of the wait, however long the car has stood there', () => {
    const { w, me } = served();
    // (on the road it lets go now and then in a car that does not move, and tries to get it free)
    until(w, () => {
      expect(computeAIInput(w, me, track, SIM_DT).throttle).toBe(1);
      return [pedal(0)];
    }, () => false, 10);
    expect(me.phys.speed).toBe(0);
  });

  test('practice: he may stand there until the time is up, and the session does not wait for him then', () => {
    const { w, me } = served({ kind: 'practice', timeLimit: 40 });
    until(w, () => [pedal(0)], () => w.time > 39.9, 60);
    expect([w.session.phase, me.phys.speed, me.status]).toEqual(['running', 0, 'pitting']);
    until(w, () => [pedal(0)], () => isSessionOver(w), 1);
    expect([isSessionOver(w), me.status]).toEqual([true, 'finished']);
  });
});
