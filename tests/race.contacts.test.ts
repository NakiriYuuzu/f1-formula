/**
 * Contacts and debris (RULEBOOK.incidents, RULEBOOK.stewards): every car can bring out the safety car, only so often a race;
 * foam markers break once and leave debris; the stewards announce a contact and its outcome, and never add time.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { ReplayRecorder, sampleClip } from '../src/app/replay';
import { SIM_DT } from '../src/core/defaults';
import type { GameEvent, SafetyCarSetting, WorldState } from '../src/core/types';
import { RULEBOOK } from '../src/data/rulebook';
import { getLayout } from '../src/data/tracks';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { buildRenderFrame, buildSessionResult, createWorld, snapshotWorld } from '../src/race';
import { recordRace } from '../src/meta/season';
import { setCarHeld } from '../src/physics';
import { REST, startWreck } from '../src/physics/wreck';
import { carContacts } from '../src/race/contact';
import { forceIncident, stepRaceControl } from '../src/race/control';
import { breakMarkers, trackMarkers } from '../src/race/markers';
import { noteContact, stepStewards } from '../src/race/stewards';
import { poseAt } from '../src/track/track';
import { MARKER_PIECES, MarkerField, type MarkerPiece } from '../src/render/track/markerPieces';
import { controlLines } from '../src/ui/menus/screens/results';
import { useRealGrid } from './rosterFixture';

beforeEach(useRealGrid);

const track = getLayout('silverstone');

function race(safetyCar: SafetyCarSetting = 'standard', laps = 20): WorldState {
  const { config } = buildQuickStart({ kind: 'race', layoutId: 'silverstone', laps, seed: 5, safetyCar, formationLap: false });
  config.players = [];
  for (const g of config.grid) g.playerIndex = -1;
  const w = createWorld(config, track);
  w.session.phase = 'running';
  w.session.leaderLap = 2;
  // the random incidents are another budget
  w.race.incidentDrawLap = 99;
  w.cars.forEach((car, i) => {
    car.status = 'running';
    car.phys.speed = 60;
    car.phys.held = false;
    car.phys.s = 3000 - i * 60;
    car.timing.lap = 2;
  });
  return w;
}

const events = <T extends GameEvent['type']>(w: WorldState, type: T): Extract<GameEvent, { type: T }>[] =>
  w.events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);

/** Two AI cars hit each other, drive on and are judged; what race control answers. */
function contact(w: WorldState, impulse: number): string {
  const [a, b] = w.cars;
  a.race.impactPeak = b.race.impactPeak = impulse;
  a.race.impactCar = b.id;
  b.race.impactCar = a.id;
  a.race.carContactAt = b.race.carContactAt = w.time;
  stepRaceControl(w, track, SIM_DT);
  const [inc] = w.race.incidents;
  w.time += 7;
  stepRaceControl(w, track, SIM_DT);
  return inc?.response ?? 'none';
}

describe('contact table', () => {
  test('two AI cars can bring out the safety car: never below the threshold, more often the harder the hit', () => {
    const count = (impulse: number): Record<string, number> => {
      const out: Record<string, number> = {};
      for (let seed = 1; seed <= 80; seed++) {
        const w = race();
        w.rng.s = seed * 7919;
        const answer = contact(w, impulse);
        out[answer] = (out[answer] ?? 0) + 1;
      }
      return out;
    };
    expect(count(4900)).toEqual({ none: 80 });
    const light = count(6000);
    expect(light.none).toBeGreaterThan(10);
    expect(light.sc ?? 0).toBeLessThan(5);
    const hard = count(30_000);
    expect(hard.none ?? 0).toBe(0);
    expect(hard.sc).toBeGreaterThan(30);
  });

  test('one contact is one incident, not one per car', () => {
    const w = race();
    contact(w, 30_000);
    expect(events(w, 'incident')).toHaveLength(1);
  });

  test('debris neutralises a race only so often, then a yellow flag has to do', () => {
    for (const setting of ['reduced', 'standard', 'increased'] as const) {
      const w = race(setting);
      let neutralised = 0;
      for (let i = 0; i < 40; i++) {
        const answer = contact(w, 30_000);
        if (answer !== 'yellow') neutralised++;
        w.race.incidents = [];
        w.session.control.mode = 'green';
        w.time += 60;
      }
      expect(neutralised).toBe(RULEBOOK.incidents.cap.value[setting]);
    }
    const off = race('off');
    expect(contact(off, 30_000)).toBe('none');
  });

  test('on the last lap only a local yellow', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const w = race();
      w.rng.s = seed * 104729;
      w.session.leaderLap = w.session.totalLaps;
      expect(contact(w, 30_000)).toBe('yellow');
      expect(w.session.control.mode).toBe('green');
    }
  });
});

describe('who a safety car is put down to', () => {
  /** Car 0 ahead of car 1 on the road, touching, with these speeds and headings against the track (rad). */
  function touch(front: [speed: number, turned: number], back: [speed: number, turned: number], apart = 5): WorldState {
    const w = race();
    ([[front, 0], [back, -apart]] as const).forEach(([[speed, turned], ds], i) => {
      const at = poseAt(track, 3000 + ds, 0);
      const yaw = at.yaw + turned;
      Object.assign(w.cars[i].phys, { x: at.x, y: at.y, z: at.z, yaw, s: 3000 + ds, lateral: 0, speed, vx: Math.sin(at.yaw) * speed, vz: Math.cos(at.yaw) * speed });
    });
    carContacts(w, track);
    return w;
  }

  test('a wreck stays at rest when it is hit: its speed is what the others go by', () => {
    const w = touch([0, 0], [20, 0], 50);
    const [wreck, other] = w.cars;
    wreck.status = 'retired';
    wreck.race.hazard = true;
    setCarHeld(wreck.phys, true);
    const { x, y, z } = poseAt(track, 2995, 0);
    Object.assign(other.phys, { x, y, z, s: 2995 });
    carContacts(w, track);
    expect(Math.hypot(other.phys.vx, other.phys.vz)).toBeLessThan(19);
    expect([wreck.phys.vx, wreck.phys.vz, wreck.phys.speed]).toEqual([0, 0, 0]);
  });

  test('the car that ran into the other, else the one behind', () => {
    for (const w of [
      touch([40, 0], [70, 0]), // into the back
      touch([5, Math.PI], [50, 0]), // nose to nose: the one that was spun round is not to blame
      touch([30, 0], [60, Math.PI], 4.6), // backwards into the car ahead: tail to tail
    ]) {
      expect(w.cars[0].race.carContactAt).toBe(w.time);
      expect([w.cars[0].race.contactBlame, w.cars[1].race.contactBlame]).toEqual([1, 1]);
    }
    // the car ahead backs into the one behind
    const w = touch([-20, Math.PI], [0, Math.PI]);
    expect([w.cars[0].race.contactBlame, w.cars[1].race.contactBlame]).toEqual([0, 0]);
  });

  test('what a car off its wheels runs into is put down to whoever sent it there; one that lies there is hit by the other', () => {
    /** Car 0 tumbles along the road into the back of car 1 ahead of it. Who answers for what happens to car 1, and to the wreck? */
    const blamed = (sentBy: number | null, still = 0, age = 6): number[] => {
      const w = touch([10, 0], [40, 0], 50);
      const [ahead, wreck] = w.cars;
      const at = poseAt(track, 2996, 0);
      Object.assign(wreck.phys, { x: at.x, y: at.y, z: at.z, s: 2996 });
      Object.assign(startWreck(wreck.phys, wreck.spec, 'wheel'), { age, still });
      if (sentBy !== null) Object.assign(wreck.race, { carContactAt: w.time - 5, contactBlame: sentBy });
      carContacts(w, track);
      expect(ahead.race.carContactAt).toBe(w.time);
      return [ahead.race.contactBlame, wreck.race.contactBlame];
    };
    expect(blamed(7)).toEqual([7, 7]);
    expect(blamed(null)).toEqual([1, 1]); // it went off alone
    expect(blamed(7, 0, 1)).toEqual([1, 1]); // four seconds after the contact it was still driving
    expect(blamed(7, REST)[0]).toBe(0);
  });

  test('its team has it on its record, in the result and in the season', () => {
    const w = race('increased');
    let safetyCars = 0;
    for (let i = 0; i < 12; i++) {
      w.cars[0].race.contactBlame = w.cars[1].race.contactBlame = 1;
      if (contact(w, 30_000) === 'sc') safetyCars++;
      w.race.incidents = [];
      w.session.control.mode = 'green';
      w.time += 60;
    }
    expect(safetyCars).toBeGreaterThan(0);
    expect(w.race.blamed).toEqual(Array(safetyCars).fill(1));
    const result = buildSessionResult(w);
    expect(result.control!.blame).toEqual({ [w.cars[1].teamId]: safetyCars });
    expect(recordRace(result).safetyCars).toEqual({ [w.cars[1].teamId]: safetyCars });
  });

  test('a car that hits a barrier or a marker alone has itself to blame, one that was pushed there has not; random incidents are nobody\'s', () => {
    const alone = race();
    alone.cars[3].race.impactPeak = 30_000;
    stepRaceControl(alone, track, SIM_DT);
    expect(alone.race.incidents[0].blame).toBe(3);
    const pushed = race();
    pushed.time = 100;
    Object.assign(pushed.cars[3].race, { impactPeak: 30_000, carContactAt: 98.5, contactBlame: 7 });
    stepRaceControl(pushed, track, SIM_DT);
    expect(pushed.race.incidents[0].blame).toBe(7);
    const [marker] = trackMarkers(track);
    const wide = race();
    Object.assign(wide.cars[0].phys, { x: marker.x, z: marker.z, yaw: marker.yaw, s: marker.s, lateral: marker.lateral });
    stepRaceControl(wide, track, SIM_DT);
    expect(wide.race.incidents[0].blame).toBe(0);
    const forced = race();
    expect(forceIncident(forced, track, 'sc')).toBe(true);
    expect(forced.race.blamed).toEqual([]);
    expect(buildSessionResult(forced).control!.blame).toBeUndefined();
  });
});

describe('foam markers', () => {
  test('stand beyond the kerb with room behind them; a street circuit has none', () => {
    const markers = trackMarkers(track);
    expect(markers.length).toBeGreaterThan(10);
    for (const m of markers) {
      const i = Math.round(m.s / track.spacing) % track.count;
      const beyond = Math.abs(m.lateral) - track.halfWidth[i];
      expect(beyond).toBeGreaterThan(2);
      expect((m.lateral > 0 ? track.runoffRight : track.runoffLeft)[i]).toBeGreaterThan(beyond + 2);
    }
    expect(trackMarkers(getLayout('monaco'))).toHaveLength(0);
  });

  test('a car that runs through one breaks it once, and race control has debris to deal with', () => {
    const w = race();
    const [marker] = trackMarkers(track);
    const [car] = w.cars;
    Object.assign(car.phys, { x: marker.x, z: marker.z, yaw: marker.yaw, s: marker.s, lateral: marker.lateral });
    stepRaceControl(w, track, SIM_DT);
    expect(w.session.control.brokenMarkers).toEqual([0]);
    expect(events(w, 'incident')[0]?.reason).toContain('碎片');
    expect(breakMarkers(w, track)).toHaveLength(0);
    // race control off: it still breaks, nothing follows
    const off = race('off');
    Object.assign(off.cars[0].phys, { x: marker.x, z: marker.z, yaw: marker.yaw, s: marker.s, lateral: marker.lateral });
    stepRaceControl(off, track, SIM_DT);
    expect(off.session.control.brokenMarkers).toEqual([0]);
    expect(off.race.incidents).toHaveLength(0);
  });

  test('its pieces fly down the road, stay there, are back after a flashback, and a replay shows them', () => {
    const places = trackMarkers(track);
    const pieces: MarkerPiece[] = [];
    const field = new MarkerField(places, (block, piece) => { pieces[block] = piece; });
    expect(pieces).toHaveLength(places.length * MARKER_PIECES);
    const whole = pieces.slice();
    const reach = (): number => Math.max(...pieces.slice(0, MARKER_PIECES).map((p) => Math.hypot(p.x - places[0].x, p.z - places[0].z)));
    expect(reach()).toBeLessThan(0.5);
    expect(field.update([], 10, false)).toBe(false);
    expect(field.update([0], 10, false)).toBe(true);
    for (let t = 10; t < 13; t += 1 / 60) field.update([0], t, false);
    expect(reach()).toBeGreaterThan(5);
    expect(reach()).toBeLessThan(16); // BROKEN_RADIUS of layers/markers.ts
    expect(field.update([0], 14, false)).toBe(false);
    const landed = pieces.slice();
    for (const p of landed.slice(0, MARKER_PIECES)) expect(p.y - places[0].y).toBeCloseTo(p.height / 2, 5);
    field.update([], 5, true);
    expect(pieces).toEqual(whole);
    field.update([0], 60, true);
    expect(pieces).toEqual(landed);

    const w = race();
    const recorder = new ReplayRecorder();
    recorder.maybeRecord(0, () => buildRenderFrame(w, track));
    w.session.control.brokenMarkers = [0];
    recorder.maybeRecord(1, () => buildRenderFrame(w, track));
    expect(sampleClip(recorder.toClip(), 0.2)?.raceControl?.brokenMarkers ?? []).toEqual([]);
    expect(sampleClip(recorder.toClip(), 1)?.raceControl?.brokenMarkers).toEqual([0]);
  });
});

describe('stewards', () => {
  test('a contact is announced, the outcome follows, no time is added; the same pair is not looked at twice at once', () => {
    const w = race();
    const [a, b] = w.cars;
    noteContact(w, track, a, b, RULEBOOK.stewards.look.value.from - 1);
    expect(events(w, 'stewards')).toHaveLength(0);
    noteContact(w, track, a, b, 4000);
    noteContact(w, track, b, a, 4000);
    expect(events(w, 'stewards')).toMatchObject([{ cars: [a.id, b.id], off: [], stage: 'open' }]);
    stepStewards(w);
    expect(events(w, 'stewards')).toHaveLength(1);
    w.time += RULEBOOK.stewards.look.value.decideSec;
    stepStewards(w);
    expect(events(w, 'stewards')[1]).toMatchObject({ stage: 'closed', off: [] });
    expect([a.penalties.timeSec, b.penalties.timeSec]).toEqual([0, 0]);
  });

  test('a car with no tyre left on the track is noted; the results list it with the neutralisations', () => {
    const w = race();
    const [a, b] = w.cars;
    b.phys.lateral = 12;
    noteContact(w, track, a, b, 4000);
    w.session.control.counts.sc = 2;
    w.session.control.mode = 'scEnding';
    const result = buildSessionResult(snapshotWorld(w));
    const lines = controlLines(result, (id) => id);
    expect(lines[0]).toBe('賽事管制：安全車 2 次');
    expect(lines[1]).toContain('安全車後結束');
    expect(lines[2]).toContain(`${b.driverId} 四輪離開賽道`);
  });
});
