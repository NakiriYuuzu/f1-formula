/**
 * Contacts and debris (RULEBOOK.incidents, RULEBOOK.stewards): every car can bring out the safety car, only so often a race;
 * foam markers break once and leave debris; the stewards announce a contact and its outcome, and never add time.
 */
import { describe, expect, test } from 'bun:test';
import { ReplayRecorder, sampleClip } from '../src/app/replay';
import { SIM_DT } from '../src/core/defaults';
import type { GameEvent, SafetyCarSetting, WorldState } from '../src/core/types';
import { RULEBOOK } from '../src/data/rulebook';
import { getLayout } from '../src/data/tracks';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { buildRenderFrame, buildSessionResult, createWorld, snapshotWorld } from '../src/race';
import { stepRaceControl } from '../src/race/control';
import { breakMarkers, trackMarkers } from '../src/race/markers';
import { noteContact, stepStewards } from '../src/race/stewards';
import { MARKER_PIECES, MarkerField, type MarkerPiece } from '../src/render/track/markerPieces';
import { controlLines } from '../src/ui/menus/screens/results';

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
