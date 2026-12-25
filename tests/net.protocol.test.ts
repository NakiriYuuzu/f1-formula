/**
 * Online wire formats (src/net/protocol.ts, mirror.ts): input packet / snapshot / own car state / reliable message
 * round trips, quantisation bounds, one packet per snapshot half on a full grid, malformed payloads dropped, one-shot counters firing exactly once under loss / duplication /
 * reordering (through HostSession's input buffer on a lossy loopback), HUD mirror patches.
 */
import { describe, expect, test } from 'bun:test';
import type { CarPhysicsState, ControlInput, PlayerIndex, SessionConfig, WorldState } from '../src/core/types';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { FILM_GRID } from '../src/data/filmGrid';
import { getLayout } from '../src/data/tracks/index';
import { angleDiff } from '../src/core/math';
import { decodeFrame, encodeFrame } from '../src/app/replay';
import { computeAIInput } from '../src/ai/index';
import { buildRenderFrame, createWorld, getPlayerCarId, stepWorld } from '../src/race/index';
import { HostSession } from '../src/net/host';
import { LoopbackNetwork } from '../src/net/loopback';
import { applyMirrorPatch, applyMirrorToWorld, diffMirror, mirrorView } from '../src/net/mirror';
import {
  INPUT_REDUNDANCY,
  ONE_PACKET_BYTES,
  ONE_SHOTS,
  decodeInputPacket,
  decodeMessage,
  decodeOwnState,
  decodeSnapshot,
  encodeInputPacket,
  encodeMessage,
  encodeOwnState,
  encodeSnapshot,
  OWN_LISTS,
  OWN_SINGLES,
  ownStateExtras,
  stateLeaves,
  quantizeInput,
  recordToInput,
  seqNewer,
  type InputRecord,
  type Motion,
  type NetMessage,
} from '../src/net/protocol';
import { newWreck } from '../src/physics/wreck';

const RACERS = DRIVERS.filter((d) => d.teamId !== '');

// (a full online grid: 18 AI + 4 players)
const REAL_RACERS = FILM_GRID.drivers.filter((d) => d.teamId !== '');

function config(layoutId: string, humans: PlayerIndex[] = [0, 1], laps = 3, cars = 6): SessionConfig {
  const racers = cars > RACERS.length ? REAL_RACERS : RACERS;
  const ids = racers.slice(0, cars);
  return {
    mode: 'splitScreen',
    kind: 'race',
    layoutId,
    laps,
    timeLimit: null,
    qualifyingLaps: 0,
    weather: 'clear',
    dynamicWeather: false,
    timeOfDay: 'day',
    aiDifficulty: 80,
    players: humans.map((pi) => ({ playerIndex: pi, driverId: ids[pi]!.id, teamId: ids[pi]!.teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS } })),
    grid: ids.map((d, i) => ({ driverId: d.id, teamId: d.teamId, playerIndex: (humans.includes(i as PlayerIndex) ? i : -1) as -1 | PlayerIndex, startCompound: 'medium' })),
    teams: cars > RACERS.length ? FILM_GRID.teams : TEAMS,
    drivers: racers,
    rules: { ...DEFAULT_RULES, safetyCar: 'off' },
    seed: 11,
    ghost: null,
    objective: null,
  };
}

const control = (o: Partial<ControlInput> = {}): ControlInput => ({
  throttle: 0,
  brake: 0,
  steer: 0,
  shiftUp: false,
  shiftDown: false,
  drsPressed: false,
  ersCycle: false,
  limiterToggle: false,
  overtakeHeld: false,
  ...o,
});

describe('input packets', () => {
  test('round trip, quantisation within half a step, newest first', () => {
    const recs: InputRecord[] = [];
    for (let i = 0; i < INPUT_REDUNDANCY; i++) {
      recs.push(quantizeInput(65534 + i, control({ throttle: 0.123 * i, brake: 1 - 0.1 * i, steer: -1 + 0.37 * i, overtakeHeld: i % 2 === 0 }), [i, 2 * i, 255, 0, 7]));
    }
    expect(recs[2]!.seq).toBe(0);
    const back = decodeInputPacket(encodeInputPacket(recs))!;
    expect(back).toEqual(recs);
    for (let i = 0; i < recs.length; i++) {
      const c = recordToInput(back[i]!);
      expect(Math.abs(c.throttle - Math.min(1, 0.123 * i))).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
      expect(Math.abs(c.brake - (1 - 0.1 * i))).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
      expect(Math.abs(c.steer - Math.max(-1, Math.min(1, -1 + 0.37 * i)))).toBeLessThanOrEqual(0.5 / 127 + 1e-9);
      expect(c.shiftUp || c.shiftDown || c.drsPressed || c.ersCycle || c.limiterToggle).toBe(false);
    }
    // out-of-range / non-finite inputs are clamped
    const wild = quantizeInput(1, control({ throttle: 7, brake: Number.NaN, steer: -9 }), []);
    expect([wild.throttle, wild.brake, wild.steer]).toEqual([255, 0, -127]);
    expect(seqNewer(0, 65535)).toBe(true);
    expect(seqNewer(65535, 0)).toBe(false);
  });

  test('malformed packets are dropped', () => {
    const good = encodeInputPacket([quantizeInput(1, control(), [0, 0, 0, 0, 0])]);
    expect(decodeInputPacket(good)).not.toBeNull();
    expect(decodeInputPacket(good.slice(0, good.byteLength - 1))).toBeNull();
    expect(decodeInputPacket(new ArrayBuffer(0))).toBeNull();
    expect(decodeInputPacket('hello')).toBeNull();
    const wrongType = good.slice(0);
    new DataView(wrongType).setUint8(0, 9);
    expect(decodeInputPacket(wrongType)).toBeNull();
    const badSteer = good.slice(0);
    new DataView(badSteer).setInt8(2 + 4, -128);
    expect(decodeInputPacket(badSteer)).toBeNull();
  });

  test('one-shots fire exactly once on the host despite loss, duplicates and reordering', () => {
    const track = getLayout('monza');
    for (const seed of [1, 2, 3]) {
      const world = createWorld(config('monza', [0, 1]), track);
      const net = new LoopbackNetwork({ delayMs: 80, jitterMs: 40, loss: 0.2, duplicate: 0.15, seed });
      const [clientEnd, hostEnd] = net.pair();
      const host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'P2', transport: hostEnd }]);
      const counters = ONE_SHOTS.map(() => 0);
      const sent: InputRecord[] = [];
      const pressed = ONE_SHOTS.map(() => 0);
      const fired = ONE_SHOTS.map(() => 0);
      for (let step = 0; step < 600; step++) {
        // press some one-shot every 7 steps (never two of the same kind in a row closer than the packet cadence)
        if (step % 7 === 0 && step < 560) {
          const k = (step / 7) % ONE_SHOTS.length;
          counters[k] = (counters[k]! + 1) & 0xff;
          pressed[k]!++;
        }
        sent.unshift(quantizeInput(step, control({ throttle: 0.5 }), counters));
        if (sent.length > INPUT_REDUNDANCY) sent.length = INPUT_REDUNDANCY;
        if (step % 2 === 1) clientEnd.send('state', encodeInputPacket(sent));
        net.advance(SIM_DT * 1000);
        const inputs: (ControlInput | null)[] = [null, null, null, null];
        host.fillInputs(inputs);
        const c = inputs[1];
        if (c) ONE_SHOTS.forEach((k, i) => (fired[i] += c[k] ? 1 : 0));
      }
      // drain what is still in flight
      for (let i = 0; i < 60; i++) {
        clientEnd.send('state', encodeInputPacket(sent));
        net.advance(SIM_DT * 1000);
        const inputs: (ControlInput | null)[] = [null, null, null, null];
        host.fillInputs(inputs);
        const c = inputs[1];
        if (c) ONE_SHOTS.forEach((k, j) => (fired[j] += c[k] ? 1 : 0));
      }
      expect(net.droppedState).toBeGreaterThan(20);
      expect(fired).toEqual(pressed);
    }
  });
});

describe('snapshots', () => {
  function raceWorld(cars = 6): { world: WorldState; track: ReturnType<typeof getLayout> } {
    const track = getLayout('silverstone');
    const world = createWorld(config('silverstone', [0, 1], 3, cars), track);
    for (let i = 0; i < 1200; i++) stepWorld(world, track, [control({ throttle: 1 }), control({ throttle: 0.8 })], SIM_DT);
    return { world, track };
  }

  /** Largest quantisation error allowed per render field (the rest travel as float32: exact after replay's packing). */
  const TOLERANCE: Record<string, number> = {
    yaw: 1e-4,
    pitch: 1e-4,
    roll: 1e-4,
    steerAngle: 1e-4,
    groundPitch: 1e-4,
    speed: 0.006,
    throttle: 0.5 / 255 + 1e-9,
    brake: 0.5 / 255 + 1e-9,
    slip: 0.5 / 255 + 1e-9,
    lockup: 0.5 / 255 + 1e-9,
    rpm: 0.5 + 1e-9,
    // (1/256 of a wheel turn, 2 N·s)
    wheelSpin: Math.PI / 256 + 1e-6,
    impact: 1 + 1e-9,
  };

  /** A motion per car of a frame (told apart by the car's place). */
  const motions = (cars: number): Motion[] =>
    Array.from({ length: cars }, (_, i) => ({ course: 0.3 * i - 2, accel: 4.5 * i - 20, turn: 0.25 * i - 1, spin: 0.37 * i - 2.2 }));

  test('round trip: every field of every car as replay packs it, within its quantisation step; seq, tick, marshal panels', () => {
    const { world, track } = raceWorld();
    const frame = buildRenderFrame(world, track);
    frame.cars[2]!.damage = { frontWing: 0.0004, rearWing: 0.5, floor: 1, suspension: 0.4, corner: 3 };
    frame.cars[3]!.damage = { frontWing: 0, rearWing: 1, floor: 0, suspension: 0.999, corner: 1 };
    frame.cars[1]!.impact = 23456.7;
    const motion = motions(frame.cars.length);
    const s = decodeSnapshot(encodeSnapshot({ seq: 4242, tick: world.tick, time: world.time, frame, motion, safetyCarMotion: null }))!;
    expect(s).not.toBeNull();
    expect(s.seq).toBe(4242);
    expect(s.tick).toBe(world.tick);
    expect(s.time).toBe(world.time);
    // what replay's float32 packing keeps of the frame: a field it packs that the snapshot forgot would differ here
    const packed = decodeFrame(world.time, encodeFrame(frame), null, 0);
    expect(s.frame.cars).toHaveLength(frame.cars.length);
    expect(s.frame.cars[2]!.damage.corner).toBe(3);
    // a suspension about to break still reads as bent, a broken part as broken
    expect(s.frame.cars[3]!.damage.suspension).toBeLessThan(1);
    expect(s.frame.cars[3]!.damage.rearWing).toBe(1);
    for (let i = 0; i < frame.cars.length; i++) {
      const want = packed.cars[i] as unknown as Record<string, unknown>;
      const got = s.frame.cars[i] as unknown as Record<string, unknown>;
      for (const [k, w] of Object.entries(want)) {
        const g = got[k];
        if (k === 'damage') {
          for (const [part, d] of Object.entries(w as Record<string, number>)) {
            const gd = (g as Record<string, number>)[part]!;
            // (a scratch below half a step reads as one step)
            expect(Math.abs(gd - d)).toBeLessThanOrEqual(1 / 255 + 1e-9);
            // a scratch never reads as intact
            expect(gd > 0).toBe(d > 0);
          }
        } else if (k === 'yaw' || k === 'wheelSpin') expect(Math.abs(angleDiff(w as number, g as number))).toBeLessThan(TOLERANCE[k]!);
        else if (typeof w === 'number') expect(Math.abs((g as number) - w)).toBeLessThanOrEqual(TOLERANCE[k] ?? 0);
        else expect(g).toEqual(w);
      }
      expect(Math.abs((s.frame.cars[i]!.groundPitch ?? 0) - (frame.cars[i]!.groundPitch ?? 0))).toBeLessThan(TOLERANCE.groundPitch!);
      // how the car is moving: its course as a heading, its acceleration in 0.5 m/s² steps, its turn rate in 0.2 mrad/s
      // steps, its yaw rate in 0.05 rad/s steps
      expect(Math.abs(angleDiff(motion[i]!.course, s.motion[i]!.course))).toBeLessThan(1e-4);
      expect(Math.abs(s.motion[i]!.accel - motion[i]!.accel)).toBeLessThanOrEqual(0.25);
      expect(Math.abs(s.motion[i]!.turn - motion[i]!.turn)).toBeLessThanOrEqual(1e-4);
      expect(Math.abs(s.motion[i]!.spin - motion[i]!.spin)).toBeLessThanOrEqual(0.025);
    }
    expect(s.frame.raceControl?.mode).toBe(frame.raceControl?.mode ?? 'green');
    expect(s.frame.safetyCar).toBeNull();
    expect(s.safetyCarMotion).toBeNull();
  });

  test('a full 22-car grid with the safety car out: the frame and the own car each fit one packet', () => {
    const { world, track } = raceWorld(22);
    expect(world.cars.length).toBe(22);
    const frame = { ...buildRenderFrame(world, track), safetyCar: { x: 1, y: 2, z: 3, yaw: 0.5, pitch: 0.01, speed: 40, wheelSpin: 3, lightsOn: true } };
    const snap = encodeSnapshot({ seq: 1, tick: world.tick, time: world.time, frame, motion: motions(22), safetyCarMotion: { course: 0.5, accel: -2, turn: 0.1, spin: 0.1 } });
    const own = encodeOwnState({ seq: 1, ack: 7, carId: 1, time: world.time, target: null, phys: world.cars[1]!.phys });
    // 13 bytes to spare in the frame: each car's motion (6 bytes) is paid for by its wheel spin in one byte and its impact
    // in two, not four each; the safety car's motion is a car's (6)
    expect(snap.byteLength).toBe(1137);
    // (8 bytes to spare: each wheel's tyre took 6 more, paid for by the speeds the guest works out itself; what the
    // safety-car limiter follows 4)
    expect(own.byteLength).toBe(562);
    expect(snap.byteLength).toBeLessThanOrEqual(ONE_PACKET_BYTES);
    expect(own.byteLength).toBeLessThanOrEqual(ONE_PACKET_BYTES);
    // both at 30 Hz: well under 50 KB/s (the JSON-and-float32 format took about 110 KB/s)
    expect(((snap.byteLength + own.byteLength) * 30) / 1024).toBeLessThan(50);
  });

  test('the phase of the session and the steps the host is behind come with every frame, the flag and the orders with the own car', () => {
    const { world, track } = raceWorld();
    const frame = buildRenderFrame(world, track);
    const snapshot = { seq: 1, tick: 1, time: 1, frame, motion: motions(frame.cars.length), safetyCarMotion: null };
    for (const phase of ['pre', 'formation', 'lights', 'running', 'chequered', 'finished'] as const) {
      expect(decodeSnapshot(encodeSnapshot({ ...snapshot, phase, behind: 204 }))).toMatchObject({ phase, behind: 204 });
    }
    expect(decodeSnapshot(encodeSnapshot({ ...snapshot, behind: 999 }))!.behind).toBe(255);
    const own = { seq: 1, ack: 1, carId: 1, time: 1, target: null, phys: world.cars[1]!.phys };
    for (const duty of [null, 'queue', 'waved', 'unlap', 'restart'] as const) {
      for (const blue of [false, true]) expect(decodeOwnState(encodeOwnState({ ...own, duty, blue }))).toMatchObject({ duty, blue, ack: 1 });
    }
  });

  test('a safety car pose survives; truncated / corrupted / foreign snapshots are dropped', () => {
    const { world, track } = raceWorld();
    const frame = { ...buildRenderFrame(world, track), safetyCar: { x: 1, y: 2, z: 3, yaw: 0.5, pitch: 0.01, speed: 40, wheelSpin: 3, lightsOn: true } };
    const buf = encodeSnapshot({ seq: 9, tick: 9, time: 10, frame, motion: motions(frame.cars.length), safetyCarMotion: { course: 0.5, accel: -2, turn: 0.125, spin: -0.4 } });
    expect(decodeSnapshot(buf)!.frame.safetyCar).toMatchObject({ x: 1, y: 2, z: 3, speed: 40, lightsOn: true });
    expect(decodeSnapshot(buf)!.safetyCarMotion).toMatchObject({ accel: -2, turn: 0.125, spin: -0.4 });
    expect(decodeSnapshot(buf)!.safetyCarMotion!.course).toBeCloseTo(0.5, 4);
    expect(decodeSnapshot(buf.slice(0, buf.byteLength - 3))).toBeNull();
    expect(decodeSnapshot(buf.slice(0, 10))).toBeNull();
    expect(decodeSnapshot('x')).toBeNull();
    // the first car's x (float32, after the 19-byte header, the 5 frame header floats and its id byte)
    const nan = buf.slice(0);
    new DataView(nan).setFloat32(19 + 5 * 4 + 1, Number.NaN);
    expect(decodeSnapshot(nan)).toBeNull();
    // another frame layout (another build)
    const layout = buf.slice(0);
    new DataView(layout).setUint8(18, 7);
    expect(decodeSnapshot(layout)).toBeNull();
    // an own state is no snapshot and the other way round
    const own = encodeOwnState({ seq: 9, ack: null, carId: 1, time: 10, target: null, phys: world.cars[1]!.phys });
    expect(decodeSnapshot(own)).toBeNull();
    expect(decodeOwnState(buf)).toBeNull();
  });

  /** The state arrived as it was: exactly, but for its wheels and body motion, each within its own step. */
  const expectSame = (got: CarPhysicsState, want: CarPhysicsState): void => {
    const g = structuredClone(got);
    const w = structuredClone(want);
    const a = g.internal.suspension!;
    const b = w.internal.suspension!;
    for (const k of ['heave', 'heaveRate', 'pitchRate', 'rollRate'] as const) expect(a[k]).toBe(Math.fround(b[k]));
    const steps = { omega: 1e-5, height: 1e-7, spin: 1e-5, compression: 5.1e-5, slip: 0, load: 0, taken: 0, bendX: 0, bendY: 0, rate: 0, water: 5.1e-6, spray: 0.002 };
    expect(a.wheels).toHaveLength(4);
    b.wheels.forEach((wheel, i) => {
      expect(Object.keys(a.wheels[i]!).sort()).toEqual(Object.keys(wheel).sort());
      for (const [k, step] of Object.entries(steps)) {
        expect(Math.abs(a.wheels[i]![k as keyof typeof steps] - wheel[k as keyof typeof steps])).toBeLessThanOrEqual(step);
      }
    });
    delete g.internal.suspension;
    delete w.internal.suspension;
    // readouts and the heat of tyres and discs come as float32
    const leaves = stateLeaves(w as never);
    for (const path of [...OWN_SINGLES, ...Object.keys(OWN_LISTS)]) {
      const keys = path.split('.');
      const last = keys.pop()!;
      const at = keys.reduce((o, k) => o[k] as Record<string, unknown>, w as unknown as Record<string, unknown>);
      const x = leaves.get(path);
      if (Array.isArray(x)) at[last] = x.map(Math.fround);
      else if (typeof x === 'number') at[last] = Math.fround(x);
    }
    expect(g).toEqual(w);
  };

  test('own car state: exact (float64, float32 where no step builds on more) round trip with seq, ack and host time, its wheels within their steps; every leaf of real states in binary', () => {
    const { world } = raceWorld();
    const phys = world.cars[1]!.phys;
    const o = decodeOwnState(encodeOwnState({ seq: 65535, ack: 4242, carId: 1, time: 12.25, target: null, phys }))!;
    expect(o).not.toBeNull();
    expect(o.seq).toBe(65535);
    expect(o.ack).toBe(4242);
    expect(o.carId).toBe(1);
    expect(o.time).toBe(12.25);
    expect(o.target).toBeNull();
    const { target } = decodeOwnState(encodeOwnState({ seq: 1, ack: 1, carId: 1, time: 1, target: { gap: 399.9, speed: 61.5 }, phys }))!;
    expect(target!.gap).toBeCloseTo(399.9, 1);
    expect(target!.speed).toBeCloseTo(61.5, 2);
    expectSame(o.phys, phys);
    // 700 km in, the wheels' turned angles still arrive to 0.01 mrad
    const late = structuredClone(phys);
    late.wheelSpin += 2e6;
    for (const wheel of late.internal.suspension!.wheels) wheel.spin += 2e6;
    expectSame(decodeOwnState(encodeOwnState({ seq: 1, ack: 1, carId: 1, time: 1, target: null, phys: late }))!.phys, late);
    expect(decodeOwnState(encodeOwnState({ seq: 0, ack: null, carId: 1, time: 0, target: null, phys }))!.ack).toBeNull();
    // a state field missing from the binary list would travel as JSON: list it in protocol.ts OWN_NUMBERS / FLAGS / TEXTS
    const fresh = createWorld(config('silverstone'), getLayout('silverstone'));
    for (const c of [...world.cars, ...fresh.cars]) expect(ownStateExtras(c.phys)).toEqual([]);
  });

  test('own car state: a field not in the binary list, of another kind or absent still arrives as it was', () => {
    const { world } = raceWorld();
    const phys = structuredClone(world.cars[1]!.phys) as unknown as Record<string, unknown>;
    (phys.internal as Record<string, unknown>).later = 3.25;
    (phys.tire as Record<string, unknown>).laps = null;
    phys.extra = { list: [1, 2] };
    delete phys.lateral;
    const o = decodeOwnState(encodeOwnState({ seq: 1, ack: 1, carId: 1, time: 1, target: null, phys: phys as never }))!;
    expectSame(o.phys, phys as never);
    expect('lateral' in o.phys).toBe(false);
    expect(ownStateExtras(phys as never).sort()).toEqual(['extra.list', 'internal.later', 'tire.laps']);
  });

  test('own car state: off its wheels it says so and which wheels are torn, 4 bytes; how it tumbles stays with the host', () => {
    const { world } = raceWorld();
    const phys = structuredClone(world.cars[1]!.phys);
    const state = { seq: 1, ack: 1, carId: 1, time: 1, target: null };
    const size = encodeOwnState({ ...state, phys }).byteLength;
    expect(decodeOwnState(encodeOwnState({ ...state, phys }))!.phys.internal.wreck).toBeNull();
    phys.internal.wreck = { ...newWreck('wheel'), lift: 1.5, wx: 4, over: true };
    phys.torn = 0b0101;
    expect(ownStateExtras(phys)).toEqual([]);
    const buf = encodeOwnState({ ...state, phys });
    expect(buf.byteLength).toBe(size + 4);
    const got = decodeOwnState(buf)!.phys;
    expect(got.internal.wreck).not.toBeNull();
    expect(got.torn).toBe(0b0101);
    expectSame({ ...got, internal: { ...got.internal, wreck: phys.internal.wreck } }, phys);
  });

  test('own car state: truncated, unsafe paths and non-finite essentials are dropped', () => {
    const { world } = raceWorld();
    const phys = world.cars[1]!.phys;
    const buf = encodeOwnState({ seq: 1, ack: 1, carId: 1, time: 1, target: null, phys });
    expect(decodeOwnState(buf.slice(0, buf.byteLength - 1))).toBeNull();
    expect(decodeOwnState(buf.slice(0, 12))).toBeNull();
    expect(decodeOwnState('x')).toBeNull();
    const nan = decodeOwnState(encodeOwnState({ seq: 1, ack: 1, carId: 1, time: 1, target: null, phys: { ...phys, x: Number.NaN } }));
    expect(nan).toBeNull();
    const unsafe = { ...structuredClone(phys), ['__proto__.polluted' as string]: 1 } as never;
    expect(decodeOwnState(encodeOwnState({ seq: 1, ack: 1, carId: 1, time: 1, target: null, phys: unsafe }))).toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // the same key deeper down, in the value of a path that is not
    const withRest = (json: string): ArrayBuffer => {
      const rest = new TextEncoder().encode(json);
      const out = new Uint8Array(buf.byteLength + rest.length);
      out.set(new Uint8Array(buf));
      out.set(rest, buf.byteLength);
      new DataView(out.buffer).setUint16(buf.byteLength - 2, rest.length);
      return out.buffer;
    };
    expect(decodeOwnState(withRest('{"tire":{"later":1}}'))!.phys.tire).toMatchObject({ later: 1 });
    expect(decodeOwnState(withRest('{"tire":{"__proto__":{"polluted":1}}}'))).toBeNull();
  });
});

describe('reliable messages', () => {
  test('valid messages round trip; wrong shapes, unknown types and non-JSON are dropped', () => {
    const msgs: NetMessage[] = [
      { t: 'join', version: 1, name: 'Ann' },
      { t: 'welcome', playerIndex: 2 },
      { t: 'ready', ready: true },
      { t: 'pick', teamId: 'a', driverId: 'b', setup: { frontWing: 3 } },
      { t: 'cmd', session: 3, command: { cmd: 'pit', compound: 'soft' } },
      { t: 'cmd', session: 3, command: { cmd: 'ers', mode: 'overtake' } },
      { t: 'cmd', session: 3, command: { cmd: 'plan', id: 'C' } },
      { t: 'cmd', session: 3, command: { cmd: 'bluff' } },
      { t: 'cmd', session: 3, command: { cmd: 'order', kind: 'holdUp' } },
      { t: 'events', session: 1, seq: 0, events: [{ type: 'lightsOut' }] },
      { t: 'pause', paused: false },
      { t: 'left', playerIndex: 3, name: 'Bo' },
      { t: 'ping', at: 12.5 },
      { t: 'ping', at: 3, pings: [null, 42, null, 180] },
    ];
    for (const m of msgs) expect(decodeMessage(encodeMessage(m))).toEqual(m);
    for (const bad of [
      '{"t":"welcome","playerIndex":4}',
      '{"t":"cmd","session":1,"command":{"cmd":"pit","compound":"slick"}}',
      '{"t":"cmd","session":1,"command":{"cmd":"warp"}}',
      '{"t":"cmd","session":1,"command":{"cmd":"plan","id":"D"}}',
      '{"t":"cmd","session":1,"command":{"cmd":"order","kind":"crash"}}',
      '{"t":"events","session":1,"seq":0,"events":[1]}',
      '{"t":"nope"}',
      '{"t":"ping","at":"soon"}',
      '{"t":"ping","at":1,"pings":["fast"]}',
      '{"t":"ping","at":1,"pings":[1,2,3,4,5]}',
      '[1,2]',
      'not json',
    ]) {
      expect(decodeMessage(bad)).toBeNull();
    }
    expect(decodeMessage(new ArrayBuffer(4))).toBeNull();
  });

  test('a message that reaches for the prototype of all objects is dropped, however deep and however it is spelt', () => {
    const mirror = (patch: string): string => `{"t":"mirror","session":1,"seq":1,"patch":${patch}}`;
    expect(decodeMessage(mirror('{"a":{"b":1}}'))).not.toBeNull();
    for (const patch of [
      '{"__proto__":{"polluted":1}}',
      '{"a":{"b":[{"__proto__":{"polluted":1}}]}}',
      '{"a":{"\\u005f_proto__":{"polluted":1}}}',
      '{"constructor":{"prototype":{"polluted":1}}}',
    ]) {
      const m = decodeMessage(mirror(patch));
      if (m?.t === 'mirror') applyMirrorPatch({ a: {} }, m.patch);
      const polluted = 'polluted' in {};
      delete (Object.prototype as Record<string, unknown>).polluted;
      expect({ patch, polluted, dropped: m === null }).toEqual({ patch, polluted: false, dropped: true });
    }
  });
});

describe('HUD mirror', () => {
  test('patches carry only what changed and rebuild the host view on the client world', () => {
    const track = getLayout('monza');
    const host = createWorld(config('monza'), track);
    const client = createWorld(config('monza'), track);
    const v0 = mirrorView(host);
    let state = applyMirrorPatch(undefined, diffMirror(undefined, v0));
    for (let i = 0; i < 2400; i++) stepWorld(host, track, [control({ throttle: 1 }), control({ throttle: 1 })], SIM_DT);
    const v1 = mirrorView(host);
    const patch = diffMirror(v0, v1);
    expect(patch).toBeDefined();
    expect(JSON.stringify(patch).length).toBeLessThan(JSON.stringify(v1).length);
    state = applyMirrorPatch(state, patch);
    expect(state).toEqual(JSON.parse(JSON.stringify(v1)));
    expect(diffMirror(v1, mirrorView(host))).toBeUndefined();
    // (a distinctive own-car value the mirror must not overwrite)
    client.cars[0]!.phys.fuelKg = 42.125;
    applyMirrorToWorld(client, state as Record<string, unknown>, 0);
    expect(client.session.phase).toBe(host.session.phase);
    expect(client.race.order).toEqual(host.race.order);
    for (let i = 0; i < host.cars.length; i++) {
      expect(client.cars[i]!.timing.position).toBe(host.cars[i]!.timing.position);
      expect(client.cars[i]!.timing.lapsCompleted).toBe(host.cars[i]!.timing.lapsCompleted);
      if (i !== 0) expect(client.cars[i]!.phys.tire.compound).toBe(host.cars[i]!.phys.tire.compound);
    }
    // the skipped car keeps its own (predicted) physics; the others take the mirrored one
    expect(client.cars[0]!.phys.fuelKg).toBe(42.125);
    expect(client.cars[1]!.phys.fuelKg).toBeCloseTo(host.cars[1]!.phys.fuelKg, 1);
    // which wheels a car lost comes the same way, and goes again with a new car
    for (const torn of [0b0110, 0]) {
      host.cars[1]!.phys.torn = torn || undefined;
      const now = mirrorView(host);
      state = applyMirrorPatch(state, diffMirror(state as ReturnType<typeof mirrorView>, now));
      applyMirrorToWorld(client, state as Record<string, unknown>, 0);
      expect(client.cars[1]!.phys.torn ?? 0).toBe(torn);
    }
  });

  test("each receiver's view: its own car's live timing and no physics; the other cars' tower data, not what the snapshots carry", () => {
    const track = getLayout('monza');
    const world = createWorld(config('monza'), track);
    for (let i = 0; i < 2400; i++) stepWorld(world, track, [control({ throttle: 1 }), control({ throttle: 1 })], SIM_DT);
    type View = { cars: { timing: Record<string, number>; phys?: Record<string, unknown> & { ers: Record<string, unknown>; tire: Record<string, unknown> } }[] };
    const v = mirrorView(world, 1) as unknown as View;
    const own = v.cars[1]!;
    const host1 = world.cars[1]!;
    expect(own.phys).toBeUndefined();
    expect(own.timing.currentLapTime).toBeCloseTo(host1.timing.currentLapTime, 3);
    expect(own.timing.progress).toBeCloseTo(host1.timing.progress, 3);
    const other = v.cars[2]!;
    const host2 = world.cars[2]!;
    expect(other.timing.currentLapTime).toBeUndefined();
    expect(other.timing.progress).toBeUndefined();
    // motion comes with every snapshot (ClientSession.syncOthers), the per-lap energy counters are the car's own
    for (const k of ['speed', 'gear', 'rpm', 'throttle', 'brake', 's', 'lateral']) expect(other.phys![k]).toBeUndefined();
    expect(other.phys!.ers.deployedLap).toBeUndefined();
    expect(other.phys!.ers.harvestedLap).toBeUndefined();
    // what the tower shows, exact; the rest in coarse steps
    expect(other.timing.position).toBe(host2.timing.position);
    expect(other.timing.gapToLeader).toBeCloseTo(host2.timing.gapToLeader, 3);
    expect(other.timing.interval).toBeCloseTo(host2.timing.interval, 3);
    expect(other.phys!.tire.compound).toBe(host2.phys.tire.compound);
    expect(Math.abs((other.phys!.fuelKg as number) - host2.phys.fuelKg)).toBeLessThanOrEqual(0.05 + 1e-9);
    (other.phys!.tire.carcass as number[]).forEach((t, i) => expect(Math.abs(t - host2.phys.tire.carcass[i]!)).toBeLessThanOrEqual(2.5 + 1e-9));
    // the guest works these out itself (ClientSession.heatOthers)
    for (const k of ['tread', 'graining', 'blistering']) expect(other.phys!.tire[k]).toBeUndefined();
    expect(other.phys!.discs).toBeUndefined();
    expect(Math.abs((other.phys!.ers.charge as number) - host2.phys.ers.charge)).toBeLessThanOrEqual(0.05 + 1e-9);
  });

  test(
    "a 22-car race as a guest gets it: patches of about half a packet, past the start nearly all in one packet",
    () => {
      const track = getLayout('monza');
      const world = createWorld(config('monza', [0, 1], 30, 22), track);
      const own = getPlayerCarId(world, 1);
      let prev: ReturnType<typeof mirrorView> | undefined;
      const sizes: number[] = [];
      for (let i = 0; world.time < 70; i++) {
        const inputs = [0, 1].map((pi) => computeAIInput(world, world.cars[getPlayerCarId(world, pi as PlayerIndex)]!, track, SIM_DT));
        stepWorld(world, track, inputs, SIM_DT);
        if (i % 24 !== 0) continue;
        const view = mirrorView(world, own);
        const patch = diffMirror(prev, view);
        // (the start: every car's top speed and gaps still forming)
        if (prev !== undefined && patch !== undefined && world.time > 20) sizes.push(JSON.stringify(patch).length);
        prev = view;
      }
      expect(sizes.length).toBeGreaterThan(200);
      // (measured 522 B on average; the view for every car's own HUD sent 5.7 KB)
      expect(sizes.reduce((a, b) => a + b, 0) / sizes.length).toBeLessThan(800);
      expect(sizes.filter((n) => n <= ONE_PACKET_BYTES).length / sizes.length).toBeGreaterThan(0.95);
    },
    60_000,
  );
});
