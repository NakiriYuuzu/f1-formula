/**
 * The running order and the flags on a guest's screen (loopback, 130 ms there and back with loss): whatever happens in the
 * race, they are the host's own, one after the other as the host had them and none twice, at most OLD s after it had
 * something else; and in the end the order is that of the result.
 */
import { describe, expect, test } from 'bun:test';
import type { ControlInput, PlayerIndex, SessionConfig, WorldState } from '../src/core/types';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { computeAIInput } from '../src/ai/index';
import { RETIRE_BY_CHOICE, buildRenderFrame, buildSessionResult, createWorld, eliminationFormat, forceIncident, getPlayerCarId, isSessionOver, requestPit, retireCar, stepWorld } from '../src/race/index';
import { HostSession } from '../src/net/host';
import { ClientSession } from '../src/net/client';
import { LoopbackNetwork } from '../src/net/loopback';
import { decodeSnapshot, encodeSnapshot } from '../src/net/protocol';

const RACERS = DRIVERS.filter((d) => d.teamId !== '');
/** A snapshot every 33 ms, two of them lost and the third slow. */
const OLD = 0.25;

function config(over: Partial<SessionConfig>): SessionConfig {
  const ids = RACERS.slice(0, 10);
  const seat = (i: number): -1 | PlayerIndex => (i === 4 ? 0 : i === 5 ? 1 : -1);
  return {
    mode: 'splitScreen', kind: 'race', layoutId: 'monza', laps: 3, timeLimit: null, qualifyingLaps: 0,
    weather: 'clear', dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 80,
    players: ids.flatMap((d, i) => {
      const pi = seat(i);
      return pi === -1 ? [] : [{ playerIndex: pi, driverId: d.id, teamId: d.teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS, pitAssist: true } }];
    }),
    grid: ids.map((d, i) => ({ driverId: d.id, teamId: d.teamId, playerIndex: seat(i), startCompound: 'medium' })),
    teams: TEAMS, drivers: RACERS, rules: { ...DEFAULT_RULES, safetyCar: 'off', redFlags: false }, seed: 11, ghost: null, objective: null,
    ...over,
  };
}

/** The places as the HUD reads them, and the flags. */
const places = (w: WorldState): string => [...w.cars].sort((a, b) => a.timing.position - b.timing.position).map((c) => c.id).join(' ');
const flags = (w: WorldState): string => w.session.control.mode + ' ' + w.session.control.sectorFlags.join('');

/** What the host had, one after the other, and how the guest follows it. */
class Followed {
  private readonly had: { what: string; until: number }[] = [];
  private at = 0;
  /** shown but never the host's from there on: made up, or gone back to */
  strange = 0;
  oldest = 0;
  get count(): number {
    return this.had.length;
  }
  host(what: string, now: number): void {
    const last = this.had[this.had.length - 1];
    if (last?.what === what) last.until = now;
    else this.had.push({ what, until: now });
  }
  guest(what: string, now: number): void {
    const i = this.had.findIndex((h, k) => k >= this.at && h.what === what);
    if (i < 0) {
      this.strange++;
      return;
    }
    this.at = i;
    // (two cars change places and back again between two snapshots: the guest may be at either)
    this.oldest = Math.max(this.oldest, now - this.had.findLast((h) => h.what === what)!.until);
  }
}

function follow(cfg: SessionConfig, act: (world: WorldState, track: ReturnType<typeof getLayout>) => void) {
  const track = getLayout(cfg.layoutId);
  const net = new LoopbackNetwork({ delayMs: 50, jitterMs: 30, loss: 0.03, retransmitMs: 260, seed: 5 });
  const [h, c] = net.pair();
  const world = createWorld(cfg, track);
  const host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }]);
  const guest = new ClientSession(cfg, track, 1, 1, c);
  const order = new Followed(), flag = new Followed();
  const modes = new Set<string>();
  let result: ReturnType<typeof buildSessionResult> | null = null;
  for (let wait = 1; wait > 0 && world.time < 900; ) {
    act(world, track);
    const inputs: (ControlInput | null)[] = [computeAIInput(world, world.cars[getPlayerCarId(world, 0)]!, track, SIM_DT), null, null, null];
    host.fillInputs(inputs);
    stepWorld(world, track, inputs, SIM_DT);
    host.forwardEvents(world.events.splice(0));
    host.afterStep();
    if (isSessionOver(world)) {
      if (!result) host.sendResult((result = buildSessionResult(world)), true);
      wait -= SIM_DT;
    }
    const now = net.now / 1000;
    order.host(places(world), now);
    flag.host(flags(world), now);
    modes.add(world.session.control.mode);
    guest.step(computeAIInput(guest.world, guest.car!, track, SIM_DT));
    net.advance(SIM_DT * 1000);
    if (guest.world.session.phase === 'pre') continue;
    order.guest(places(guest.world), now);
    flag.guest(flags(guest.world), now);
  }
  return { order, flag, modes, world, shown: places(guest.world).split(' ').map(Number), rows: result!.rows.map((r) => r.carId), final: guest.result };
}

function check(r: ReturnType<typeof follow>): void {
  expect(r.final?.final).toBe(true);
  expect(r.shown).toEqual(r.rows);
  expect(r.order.strange).toBe(0);
  expect(r.flag.strange).toBe(0);
  expect(r.order.oldest).toBeLessThan(OLD);
  expect(r.flag.oldest).toBeLessThan(OLD);
}

describe("the order and the flags on a guest's screen", () => {
  test('a snapshot has the order without a byte more: every car and its motion are told apart by id', () => {
    const cfg = config({});
    const track = getLayout(cfg.layoutId);
    const world = createWorld(cfg, track);
    const frame = buildRenderFrame(world, track);
    const order = [3, 0, 9, 1, 2, 8, 4, 7, 5, 6];
    const motion = frame.cars.map((c) => ({ course: 0, accel: c.carId, turn: 0, spin: 0 }));
    const snapshot = { seq: 1, tick: 2, time: 3, frame, motion, safetyCarMotion: null };
    const buf = encodeSnapshot({ ...snapshot, order });
    expect(buf.byteLength).toBe(encodeSnapshot(snapshot).byteLength);
    const s = decodeSnapshot(buf)!;
    expect(s.order).toEqual(order);
    expect(s.frame.cars.map((c) => c.carId)).toEqual(frame.cars.map((c) => c.carId));
    s.frame.cars.forEach((c, i) => expect(Math.hypot(c.x - frame.cars[i]!.x, c.z - frame.cars[i]!.z)).toBeLessThan(0.01));
    s.motion.forEach((o, i) => expect(o.accel).toBeCloseTo(i, 1));
  });

  test('pit stops, a retirement and a lapped car, to the chequered flag', () => {
    const r = follow(config({ laps: 3 }), (w) => {
      if (w.tick === 60 / SIM_DT) for (const id of [0, 2, 7]) requestPit(w, id, 'hard');
      if (w.tick === 150 / SIM_DT) retireCar(w, 3, RETIRE_BY_CHOICE);
      // (it stands until the leader has gone round once more)
      const slow = w.cars[8]!;
      if (w.time > 40 && w.time < 145) slow.phys.vx = slow.phys.vz = slow.phys.speed = 0;
    });
    expect(r.world.cars[8]!.timing.lapsCompleted).toBeLessThan(3);
    expect(r.world.cars.filter((c) => c.pit.stops > 0).length).toBeGreaterThanOrEqual(3);
    expect(r.order.count).toBeGreaterThan(10);
    check(r);
  }, 240_000);

  test('a red flag, the lap to the new start, a safety car, the chequered flag', () => {
    const r = follow(config({ laps: 5, rules: { ...DEFAULT_RULES, safetyCar: 'standard', redFlags: true } }), (w, track) => {
      if (w.tick === 50 / SIM_DT) forceIncident(w, track, 'red');
      if (w.race.order[0] !== undefined && w.cars[w.race.order[0]]!.timing.lap === 3 && w.session.control.counts.sc === 0) forceIncident(w, track, 'sc');
    });
    for (const mode of ['red', 'formation', 'sc', 'green']) expect([...r.modes]).toContain(mode);
    check(r);
  }, 240_000);

  test('the host runs the rest of the race off screen (its player is out): its last word stands, not the last picture before', () => {
    const cfg = config({ laps: 2 });
    const track = getLayout(cfg.layoutId);
    const net = new LoopbackNetwork({ delayMs: 50, jitterMs: 0, loss: 0, seed: 5 });
    const [h, c] = net.pair();
    const world = createWorld(cfg, track);
    const host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }]);
    const guest = new ClientSession(cfg, track, 1, 1, c);
    const drivers = (): (ControlInput | null)[] => [0, 1].map((pi) => computeAIInput(world, world.cars[getPlayerCarId(world, pi as PlayerIndex)]!, track, SIM_DT)).concat([null, null] as never[]);
    const guestSteps = (): void => {
      guest.step(computeAIInput(guest.world, guest.car!, track, SIM_DT));
      net.advance(SIM_DT * 1000);
    };
    while (world.time < 30) {
      stepWorld(world, track, drivers(), SIM_DT);
      host.afterStep();
      guestSteps();
    }
    const before = places(world);
    retireCar(world, world.race.order[0]!, RETIRE_BY_CHOICE);
    while (!isSessionOver(world)) stepWorld(world, track, drivers(), SIM_DT);
    host.sendResult(buildSessionResult(world), true);
    for (let k = 0; k < 120; k++) guestSteps();
    expect(places(world)).not.toBe(before);
    expect(places(guest.world)).toBe(places(world));
    expect(guest.world.session.phase).toBe(world.session.phase);
  }, 240_000);

  test('an elimination race', () => {
    const r = follow(config({ raceFormat: eliminationFormat(30) }), () => undefined);
    expect(r.world.session.elimination!.out.length).toBeGreaterThan(5);
    check(r);
  }, 240_000);

  test('an endurance race', () => {
    check(follow(config({ laps: 50, raceFormat: { kind: 'endurance', duration: 200 } }), () => undefined));
  }, 240_000);
});
