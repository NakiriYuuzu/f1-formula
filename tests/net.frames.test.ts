/**
 * What a guest's screen shows from frame to frame (src/app/SessionRuntime.ts on the loopback transport): the frames of
 * a display come when they come, the game steps 120 times a second. Between two steps the guest is drawn as the host
 * is, part of the way from one to the next: never standing for a frame, never a whole step too far. And the host's
 * screen (src/net/host.ts): a guest whose own frames stall does not make its car jump there.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ControlInput, RenderFrame, SessionConfig } from '../src/core/types';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETTINGS, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { angleDiff } from '../src/core/math';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { computeAIInput } from '../src/ai/index';
import { COAST_INPUT, buildRenderFrame, createWorld, forceIncident, getPlayerCarId, stepWorld } from '../src/race/index';
import { HostSession } from '../src/net/host';
import { ClientSession } from '../src/net/client';
import { FixedStepClock, ONLINE_MAX_BACKLOG, ONLINE_MAX_FRAME_DT, ONLINE_MAX_SUBSTEPS } from '../src/app/clock';
import { LoopbackNetwork } from '../src/net/loopback';
import { ReplayRuntime, type ReplayDeps } from '../src/app/ReplayRuntime';
import { SessionRuntime, type ReplayPackage, type SessionDeps } from '../src/app/SessionRuntime';
import type { RaceView } from '../src/app/sceneCars';
import type { SessionContext } from '../src/meta/context';

const RACERS = DRIVERS.filter((d) => d.teamId !== '');

function config(safetyCar: 'off' | 'standard' = 'off'): SessionConfig {
  const ids = RACERS.slice(0, 8);
  return {
    mode: 'splitScreen', kind: 'race', layoutId: 'monza', laps: 50, timeLimit: null, qualifyingLaps: 0,
    weather: 'clear', dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 80,
    players: ([0, 1] as const).map((pi) => ({ playerIndex: pi, driverId: ids[pi]!.id, teamId: ids[pi]!.teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS } })),
    grid: ids.map((d, i) => ({ driverId: d.id, teamId: d.teamId, playerIndex: i === 0 ? 0 : i === 1 ? 1 : -1, startCompound: 'medium' })),
    teams: TEAMS, drivers: RACERS, rules: { ...DEFAULT_RULES, safetyCar }, seed: 21, ghost: null, objective: null,
  };
}

/** Takes any call and any property: the page the HUD is built on, which this test does not look at. */
const anything: unknown = new Proxy(function () {}, {
  get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? [][Symbol.iterator] : k === 'length' ? 0 : anything),
  set: () => true,
  apply: () => anything,
});

const g = globalThis as unknown as { document?: unknown; window?: unknown };
const saved = { document: g.document, window: g.window };
beforeAll(() => {
  g.document = g.window = anything;
});
afterAll(() => {
  g.document = saved.document;
  g.window = saved.window;
});

/** What the guest's screen showed, `hz` frames a second, the race under way; `neutral`: the safety car leading it. */
function screen(hz: number, neutral = false): RenderFrame[] {
  const track = getLayout('monza');
  const cfg = config(neutral ? 'standard' : 'off');
  const net = new LoopbackNetwork({ delayMs: 40, jitterMs: 10, loss: 0.02, seed: 3 });
  const [h, c] = net.pair();
  const world = createWorld(cfg, track);
  const host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }], { now: () => net.now });
  const client = new ClientSession(cfg, track, 1, 1, c);
  const shown: RenderFrame[] = [];
  const scene = {
    render: (frame: RenderFrame) => void shown.push(frame),
    getCameraPosition: () => ({ x: 0, y: 0, z: 0 }),
    setRacingLine: () => undefined,
    dispose: () => undefined,
  } as unknown as RaceView;
  const idle: Record<string | symbol, unknown> = { consumePadSteps: () => [], getControl: () => ({ ...COAST_INPUT }), isHeld: () => false };
  const input = new Proxy(idle, { get: (t, k) => t[k] ?? anything });
  const deps = { uiRoot: anything, audio: anything, settings: () => DEFAULT_SETTINGS, input } as unknown as SessionDeps;
  const guest = new SessionRuntime(deps, client.world, { returnTo: 'online', weekendQueue: [], round: null, storyId: null } as SessionContext, track, scene, { role: 'client', client });
  (guest as unknown as { hud: unknown }).hud = anything;
  guest.autopilot = true;
  let next = 0;
  while (world.time < (neutral ? 45 : 16)) {
    if (neutral && world.tick === 12 / SIM_DT) forceIncident(world, track, 'sc');
    const inputs: (ControlInput | null)[] = [computeAIInput(world, world.cars[getPlayerCarId(world, 0)]!, track, SIM_DT), null, null, null];
    host.fillInputs(inputs);
    stepWorld(world, track, inputs, SIM_DT);
    world.events.length = 0;
    host.afterStep();
    const end = net.now + SIM_DT * 1000;
    while (next <= end) {
      net.advance(next - net.now);
      guest.frame(1 / hz, hz, []);
      next += 1000 / hz;
    }
    net.advance(end - net.now);
  }
  guest.dispose();
  return shown.filter((frame) => frame.time > 13);
}

/** The guest's car on the host's screen at 60 frames a second, m off its speed in one of them, while the guest's frames stall. */
function stalledGuest(ms: number, seed: number): number {
  const track = getLayout('monza');
  const cfg = config();
  const net = new LoopbackNetwork({ delayMs: 40, jitterMs: 10, loss: 0.02, seed });
  const [h, c] = net.pair();
  const world = createWorld(cfg, track);
  const host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }], { now: () => net.now });
  const client = new ClientSession(cfg, track, 1, 1, c);
  const clock = new FixedStepClock(SIM_DT, ONLINE_MAX_SUBSTEPS, { maxFrameDt: ONLINE_MAX_FRAME_DT, maxBacklog: ONLINE_MAX_BACKLOG });
  client.useClock({ now: () => net.now, owed: (s) => clock.owed(s) });
  let was: { x: number; z: number; yaw: number; speed: number } | null = null;
  let worst = 0;
  let last = 0;
  let free = 0;
  let next = 14;
  for (let frame = 1; world.time < 34; frame++) {
    for (let k = 0; k < 2; k++) {
      const inputs: (ControlInput | null)[] = [computeAIInput(world, world.cars[getPlayerCarId(world, 0)]!, track, SIM_DT), null, null, null];
      host.fillInputs(inputs);
      stepWorld(world, track, inputs, SIM_DT);
      world.events.length = 0;
      host.afterStep();
    }
    net.advance((frame * 1000) / 60 - net.now);
    if (world.time >= next) {
      free = net.now + ms;
      next += 2;
    }
    if (net.now >= free) {
      const steps = clock.advance((net.now - last) / 1000);
      last = net.now;
      const input = computeAIInput(client.world, client.car!, track, SIM_DT);
      for (let k = 0; k < steps; k++) client.step(input);
      client.takeEvents();
    }
    const car = buildRenderFrame(world, track).cars.find((o) => o.carId === client.carId)!;
    if (was && world.time > 13) {
      const yaw = was.yaw + angleDiff(was.yaw, car.yaw) / 2;
      const due = (car.speed + was.speed) / 120;
      worst = Math.max(worst, Math.hypot(car.x - was.x - Math.sin(yaw) * due, car.z - was.z - Math.cos(yaw) * due));
    }
    was = { x: car.x, z: car.z, yaw: car.yaw, speed: car.speed };
  }
  return worst;
}

describe('the frames a guest sees', () => {
  test.each([60, 75, 144, 165])('at %d a second every car moves by its speed in every one', (hz) => {
    const shown = screen(hz);
    let worst = 0;
    let stood = 0;
    for (let i = 1; i < shown.length; i++) {
      for (const car of shown[i]!.cars) {
        const was = shown[i - 1]!.cars.find((o) => o.carId === car.carId)!;
        const due = (car.speed + was.speed) / 2 / hz;
        if (car.speed < 15) continue;
        const went = Math.hypot(car.x - was.x, car.z - was.z);
        worst = Math.max(worst, Math.abs(went - due));
        if (went < due / 4) stood++;
      }
    }
    expect(shown.length).toBeGreaterThan(2 * hz);
    expect(stood).toBe(0);
    expect(worst).toBeLessThan(0.15);
  });
});

test('the view says which refreshes of the screen get a frame, but the rest of a race that is over for the player is worked out in all of them', () => {
  const track = getLayout('monza');
  const cfg = { ...config(), mode: 'grandPrix' as const, players: config().players.slice(0, 1), grid: config().grid.map((e, i) => ({ ...e, playerIndex: i === 0 ? 0 : -1 })) };
  const world = createWorld(cfg, track);
  const scene = { render: () => undefined, getCameraPosition: () => ({ x: 0, y: 0, z: 0 }), setRacingLine: () => undefined, dispose: () => undefined, due: (at: number) => at % 2 === 0 } as unknown as RaceView;
  const input = new Proxy({ consumePadSteps: () => [], getControl: () => ({ ...COAST_INPUT }), isHeld: () => false } as Record<string | symbol, unknown>, { get: (t, k) => t[k] ?? anything });
  const deps = { uiRoot: anything, audio: anything, settings: () => DEFAULT_SETTINGS, input, fastForwardStarted: () => undefined } as unknown as SessionDeps;
  const race = new SessionRuntime(deps, world, { returnTo: 'main', weekendQueue: [], round: null, storyId: null } as SessionContext, track, scene);
  (race as unknown as { hud: unknown }).hud = anything;
  expect([race.due(1), race.due(2)]).toEqual([false, true]);
  world.cars[getPlayerCarId(world, 0)]!.status = 'retired';
  for (let i = 0; i < 60 * 30 && !race.fastForwarding; i++) race.frame(1 / 60, 60, []);
  expect(race.fastForwarding).toBe(true);
  expect([race.due(1), race.due(2)]).toEqual([true, true]);
  race.dispose();
  const replay = new ReplayRuntime(deps as unknown as ReplayDeps, { clip: { times: [], frames: [] }, track, focusCarId: 0 } as unknown as ReplayPackage, world, scene, () => undefined);
  expect([replay.due(1), replay.due(2)]).toEqual([false, true]);
});

describe('the safety car between two steps', () => {
  test.each([60, 75, 120, 144])('at %d pictures a second it goes with the cars: no shaking against them', (hz) => {
    const shown = screen(hz, true);
    const off: number[] = [];
    for (let i = 1; i < shown.length; i++) {
      const now = shown[i]!.safetyCar;
      const was = shown[i - 1]!.safetyCar;
      if (now && was && now.speed > 15) off.push(Math.abs((Math.hypot(now.x - was.x, now.z - was.z) / ((now.speed + was.speed) / 2)) * 1000 - 1000 / hz));
    }
    expect(off.length).toBeGreaterThan(5 * hz);
    // ms of its way too much or too little (a picture at a whole step or the next one: up to 8)
    expect(off.sort((a, b) => a - b)[Math.floor(0.9 * off.length)]).toBeLessThan(0.5);
  }, 240_000);
});

describe('the frames a host sees', () => {
  test.each([[250, 3], [250, 4], [400, 3], [400, 4]])('a guest stalls for %d ms at a time (link %d): its car goes on without a jump', (ms, seed) => {
    expect(stalledGuest(ms, seed)).toBeLessThan(0.3);
  });
});