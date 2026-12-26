/**
 * A player's car while his computer stands still (src/net/standIn.ts): the clock makes the time up, he saw nothing of it and
 * his hands are as they were. The game's driver has the car for just those steps, on the host and on a guest's own page, and
 * the host drives the car of a guest it hears nothing from the same way. He plays on a real keyboard (InputCore), ramps and all.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { BuiltTrack, CarEntry, ControlInput, SessionConfig, WorldState } from '../src/core/types';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETTINGS, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { computeAIInput } from '../src/ai/index';
import { COAST_INPUT, createWorld, getPlayerCarId, snapshotWorld, stepWorld } from '../src/race/index';
import { InputCore } from '../src/input/core';
import { LoopbackNetwork } from '../src/net/loopback';
import { ClientSession } from '../src/net/client';
import { HostSession, REWIND_STEPS } from '../src/net/host';
import { ready, standIn, Unseen } from '../src/net/standIn';
import { FixedStepClock, MAX_FRAME_DT, ONLINE_MAX_BACKLOG, ONLINE_MAX_FRAME_DT, ONLINE_MAX_SUBSTEPS } from '../src/app/clock';
import { SessionRuntime, type SessionDeps } from '../src/app/SessionRuntime';
import type { RaceView } from '../src/app/sceneCars';
import type { SessionContext } from '../src/meta/context';
import { poseAt, projectToTrack, sampleAt, signedDeltaS } from '../src/track/track';

const RACERS = DRIVERS.filter((d) => d.teamId !== '');
/** A picture of a race that runs (s). */
const FRAME = 1 / 60;
/** A player acts so long after the picture starts to come back (s; it takes a tenth itself). */
const REACTS = 0.35;
/** How long his page stands (s), by turns. */
const STOPS = [0.3, 0.6, 1, 1.4];

function config(layoutId: string, cars = 6): SessionConfig {
  const ids = RACERS.slice(0, cars);
  const second = cars / 2;
  return {
    mode: 'splitScreen', kind: 'race', layoutId, laps: 50, timeLimit: null, qualifyingLaps: 0,
    weather: 'clear', dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 80,
    players: ([0, 1] as const).map((pi) => ({ playerIndex: pi, driverId: ids[pi * second]!.id, teamId: ids[pi * second]!.teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS } })),
    grid: ids.map((d, i) => ({ driverId: d.id, teamId: d.teamId, playerIndex: i === 0 ? 0 : i === second ? 1 : -1, startCompound: 'medium' })),
    teams: TEAMS, drivers: RACERS, rules: { ...DEFAULT_RULES, safetyCar: 'off', redFlags: false }, seed: 5, ghost: null, objective: null,
  };
}

/** Takes any call and any property: the page, which this test does not look at. */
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

/** How far a car is beyond the edge of the road (m, < 0: on it). */
const beyond = (world: WorldState, id: number, track = getLayout(world.config.layoutId)): number => {
  const p = world.cars[id]!.phys;
  const at = projectToTrack(track, p.x, p.z, p.trackIndex, p.y);
  return Math.abs(at.lateral) - at.halfWidth;
};
const damage = (world: WorldState, id: number): number => {
  const d = world.cars[id]!.phys.damage;
  return d.frontWing + d.rearWing + d.floor + d.suspension;
};

/** A player at his keyboard: the keys that bring what he gives nearer to what a driver would, looked at in every picture. */
class Player {
  readonly input = new InputCore(DEFAULT_SETTINGS);
  /** s until he acts on what he sees */
  blind = 0;
  /** (a mind of his own: the one in the car is the game's driver's) */
  private readonly ai: CarEntry['ai'];

  constructor(car: CarEntry) {
    this.ai = structuredClone(car.ai);
  }

  key(code: string, down: boolean): void {
    if (down) this.input.keyDown(code);
    else this.input.keyUp(code);
  }

  /** What his hands do for the next picture. */
  act(world: WorldState, car: CarEntry, track: BuiltTrack): void {
    if (this.blind > 0) {
      this.blind -= FRAME;
      return;
    }
    const { ai } = car;
    car.ai = this.ai;
    const { steer: turn, throttle, brake } = computeAIInput(world, car, track, FRAME);
    car.ai = ai;
    const { steer } = this.input.getControl(0);
    this.key('KeyD', steer < (turn > 0.04 ? turn : turn - 0.3));
    this.key('KeyA', steer > (turn < -0.04 ? turn : turn + 0.3));
    this.key('KeyW', throttle > 0.4 && brake < 0.1);
    this.key('KeyS', brake > 0.25);
  }
}

/** The host's page, the whole game behind it, with its player. */
function hostPage(layoutId: string, cars = 6) {
  const track = getLayout(layoutId);
  const world = createWorld(config(layoutId, cars), track);
  const [far] = new LoopbackNetwork({ delayMs: 40, jitterMs: 0, loss: 0, seed: 1 }).pair();
  const car = world.cars[getPlayerCarId(world, 0)]!;
  const player = new Player(car);
  const scene = { render: () => undefined, getCameraPosition: () => ({ x: 0, y: 0, z: 0 }), setRacingLine: () => undefined, dispose: () => undefined } as unknown as RaceView;
  const page: Record<string | symbol, unknown> = {
    consumePadSteps: () => [], getControl: () => player.input.getControl(0), hands: () => player.input.hands(0), isHeld: () => false,
    setVehicleSpeed: (_: number, speed: number | null) => player.input.setVehicleSpeed(0, speed),
  };
  const deps = { uiRoot: anything, audio: anything, settings: () => DEFAULT_SETTINGS, input: new Proxy(page, { get: (t, k) => t[k] ?? anything }) } as unknown as SessionDeps;
  const runtime = new SessionRuntime(deps, world, { returnTo: 'online', weekendQueue: [], round: null, storyId: null } as SessionContext, track, scene, {
    role: 'host', session: 1, players: [{ playerIndex: 1, name: 'Ann', transport: far }],
  });
  (runtime as unknown as { hud: unknown }).hud = anything;
  /** One picture, `dt` s after the last one. */
  const frame = (dt = FRAME): void => {
    player.input.update(Math.min(dt, MAX_FRAME_DT));
    runtime.frame(Math.min(dt, MAX_FRAME_DT), 60, [], [], { simDt: dt });
  };
  return { track, world, car, player, frame, end: () => runtime.dispose() };
}

/** Whether the road goes straight on for the next `m` metres. */
function straightOn(track: BuiltTrack, s: number, m: number): boolean {
  for (let d = 0; d < m; d += 10) if (Math.abs(sampleAt(track, track.curvature, s + d)) > 1e-4) return false;
  return true;
}

describe('the car of a player whose page stood still', () => {
  test.each(['monaco', 'monza', 'silverstone', 'suzuka'])('on the host in %s: it stays on the road and whole', (layoutId) => {
    const { track, world, car, player, frame, end } = hostPage(layoutId);
    let off = -Infinity;
    for (let n = 0; world.time < 64; ) {
      const stops = world.time > 16 + 4 * n;
      if (stops) player.blind = REACTS;
      else player.act(world, car, track);
      frame(stops ? STOPS[n++ % STOPS.length] : FRAME);
      if (world.time > 16) off = Math.max(off, beyond(world, car.id, track));
    }
    end();
    expect(off).toBeLessThan(0);
    expect(damage(world, car.id)).toBe(0);
  }, 240_000);

  test('a guest\'s, on his own page and on the host that hears nothing from him: likewise', () => {
    const track = getLayout('monaco');
    const cfg = config('monaco');
    const world = createWorld(cfg, track);
    const net = new LoopbackNetwork({ delayMs: 40, jitterMs: 0, loss: 0, seed: 1 });
    const [h, c] = net.pair();
    const session = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }]);
    const guest = new ClientSession(cfg, track, 1, 1, c);
    const player = new Player(guest.car!);
    const clock = new FixedStepClock(SIM_DT, ONLINE_MAX_SUBSTEPS, { maxFrameDt: ONLINE_MAX_FRAME_DT, maxBacklog: ONLINE_MAX_BACKLOG });
    const unseen = new Unseen();
    const id = getPlayerCarId(world, 1);
    let off = -Infinity;
    /** the time since his last picture (s), and until the next one */
    let since = 0;
    let stands = 0;
    for (let n = 0; world.time < 64; ) {
      for (let k = 0; k < 2; k++) {
        const inputs: (ControlInput | null)[] = [computeAIInput(world, world.cars[getPlayerCarId(world, 0)]!, track, SIM_DT), null, null, null];
        session.fillInputs(inputs);
        stepWorld(world, track, inputs, SIM_DT);
        world.events.length = 0;
        session.afterStep();
        net.advance(SIM_DT * 1000);
        if (world.time > 16) off = Math.max(off, beyond(world, id, track));
      }
      since += FRAME;
      stands -= FRAME;
      if (stands > 1e-6) continue;
      if (since > 2 * FRAME) player.blind = REACTS;
      else player.act(guest.world, guest.car!, track);
      player.input.update(Math.min(since, MAX_FRAME_DT));
      const steps = clock.advance(since);
      unseen.frame(since, steps + Math.floor(clock.pending / SIM_DT), player.input.hands(0));
      for (let k = 0; k < steps; k++) guest.step(unseen.drive(guest.world, guest.car, track, player.input.getControl(0))!);
      since = 0;
      if (world.time > 16 + 4 * n) stands = STOPS[n++ % STOPS.length]!;
    }
    expect(off).toBeLessThan(0);
    expect(damage(world, id)).toBe(0);
  }, 240_000);

  test('a pedal he pressed or let go meanwhile counts from the first picture on', () => {
    for (const stop of [0.25, 0.5]) {
      for (const brakes of [true, false]) {
        const { track, world, car, player, frame, end } = hostPage('monza', 2);
        while (car.phys.speed < 80 || !straightOn(track, car.phys.s, 400)) {
          player.act(world, car, track);
          frame();
        }
        player.key('KeyW', false);
        player.key('KeyS', brakes);
        // the same steps with nothing but his keys
        const bare = snapshotWorld(world);
        const speeds: number[] = [];
        for (let k = 0; k < 9; k++) {
          frame(k === 0 ? stop : FRAME);
          while (bare.tick < world.tick) {
            stepWorld(bare, track, [player.input.getControl(0), null, null, null], SIM_DT);
            speeds.push(bare.cars[car.id]!.phys.speed);
          }
          expect(car.phys.throttle).toBeLessThan(bare.cars[car.id]!.phys.throttle + 0.01);
          // (as slow within a tenth of a second)
          expect(car.phys.speed).toBeLessThan(speeds.at(-12)!);
        }
        end();
      }
    }
  }, 240_000);

  test('a key held on is nothing he does, though its ramp goes on, nor is one pressed blindly; one let go gives him the wheel', () => {
    const track = getLayout('monza');
    const world = createWorld(config('monza', 2), track);
    const car = world.cars[getPlayerCarId(world, 0)]!;
    while (car.phys.speed < 70 || !straightOn(track, car.phys.s, 400)) stepWorld(world, track, [computeAIInput(world, car, track, SIM_DT), null, null, null], SIM_DT);
    const unseen = new Unseen();
    const input = new InputCore(DEFAULT_SETTINGS);
    /** A picture `dt` s after the last one: how far the wheel is from where he has it. */
    const frame = (dt: number): number => {
      input.update(Math.min(dt, MAX_FRAME_DT));
      const steps = Math.round(dt / SIM_DT);
      unseen.frame(dt, steps, input.hands(0));
      const own = input.getControl(0);
      let given = own;
      for (let k = 0; k < steps; k++) {
        given = unseen.drive(world, car, track, own)!;
        stepWorld(world, track, [given, null, null, null], SIM_DT);
      }
      return Math.abs(given.steer - own.steer);
    };
    input.keyDown('KeyD');
    expect(frame(FRAME)).toBe(0);
    frame(0.3);
    // (half a second: as long as he may need to see where he is)
    for (let k = 0; k < 20; k++) expect(frame(FRAME)).toBeGreaterThan(0.3);
    input.keyUp('KeyD');
    for (let k = 0; k < 14; k++) frame(FRAME);
    expect(frame(FRAME)).toBeLessThan(0.05);
    expect(frame(FRAME)).toBe(0);
    // (turned for a place the car is not at any more)
    input.keyDown('KeyD');
    frame(0.3);
    for (let k = 0; k < 20; k++) expect(frame(FRAME)).toBeGreaterThan(0.3);
  });

  test('on a straight it goes straight on, wherever the line runs', () => {
    const track = getLayout('monza');
    const world = createWorld(config('monza', 2), track);
    const id = getPlayerCarId(world, 0);
    let places = 0;
    for (let next = 16; world.time < 90; ) {
      stepWorld(world, track, [computeAIInput(world, world.cars[id]!, track, SIM_DT), null, null, null], SIM_DT);
      const { s, speed } = world.cars[id]!.phys;
      if (world.time < next || speed < 55 || !straightOn(track, s, 1.6 * speed)) continue;
      next = world.time + 1.5;
      for (const beside of [-5, -3, 3, 5]) {
        const lateral = sampleAt(track, track.racingLine, s) + beside;
        if (Math.abs(lateral) > sampleAt(track, track.halfWidth, s) - 1.3) continue;
        places++;
        const w = snapshotWorld(world);
        const car = w.cars[id]!;
        const p = car.phys;
        const { x, z, yaw } = poseAt(track, s, lateral);
        Object.assign(p, { x, z, yaw, vx: Math.sin(yaw) * speed, vz: Math.cos(yaw) * speed, vLat: 0, yawRate: 0, steerAngle: 0 });
        const unseen = new Unseen();
        const hands = { steer: 0, throttle: 1, brake: 0 };
        unseen.frame(FRAME, 2, hands);
        unseen.frame(0.25, 30, hands);
        for (let k = 0; k < 120; k++) {
          stepWorld(w, track, [unseen.drive(w, car, track, { ...COAST_INPUT, throttle: 1 }), null, null, null], SIM_DT);
          expect(Math.abs(p.lateral - lateral)).toBeLessThan(0.3);
          expect(Math.abs(Math.sin(p.yaw - poseAt(track, p.s, 0).yaw))).toBeLessThan(0.5 * (Math.PI / 180));
        }
      }
    }
    expect(places).toBeGreaterThan(10);
  }, 240_000);

  test('without traction control the wheels do not spin it off the road', () => {
    // bends out of which full throttle did, in the dry and in heavy rain
    for (const [layoutId, weather] of [['cota', 'clear'], ['monaco', 'clear'], ['spa', 'heavyRain'], ['singapore', 'heavyRain']] as const) {
      const track = getLayout(layoutId);
      const cfg = config(layoutId, 2);
      const world = createWorld({ ...cfg, weather, grid: cfg.grid.map((g) => ({ ...g, startCompound: weather === 'clear' ? 'soft' : 'wet' })) }, track);
      const car = world.cars[getPlayerCarId(world, 0)]!;
      const held: ControlInput = { ...COAST_INPUT, throttle: 1 };
      let share = 0, off = -Infinity, way = 0, blind = 0;
      // he drives (as the game's driver would, with traction control) for 3.25 s of every 5
      for (let i = 0; i < 100 / SIM_DT; i++) {
        const k = i % 600, stands = world.time > 10 && k < 210;
        if (k === 0) share = ready(car, track);
        car.assists.traction = stands ? 'off' : 'medium';
        stepWorld(world, track, [stands ? standIn(world, car, track, held, share) : computeAIInput(world, car, track, SIM_DT), null, null, null], SIM_DT);
        world.events.length = 0;
        if (world.time > 10) off = Math.max(off, beyond(world, car.id, track));
        if (stands) [way, blind] = [way + car.phys.speed * SIM_DT, blind + SIM_DT];
      }
      expect({ layoutId, off: off < 0 }).toEqual({ layoutId, off: true });
      // and he gets on
      expect(way / blind).toBeGreaterThan(weather === 'clear' ? 40 : 36);
    }
  }, 240_000);

  test('a car that stands, as in its box after a stop, is not driven off for him', () => {
    const track = getLayout('monza');
    const world = createWorld(config('monza', 2), track);
    const car = world.cars[getPlayerCarId(world, 0)]!;
    world.session.phase = 'running';
    car.status = 'running';
    car.phys.speed = 0;
    // (he was driving when the game's driver was made ready)
    expect(standIn(world, car, track, COAST_INPUT, 0.3)).toEqual(COAST_INPUT);
  });

  test('at the start he waits for the lights and gets away as he would have', () => {
    /** How far he is 5 s after the lights with the throttle down, his page standing for `stop` s until `ends` s after them. */
    const start = (stop = 0, ends = 0, lights = Infinity): { lights: number; way: number } => {
      const { world, car, player, frame, end } = hostPage('monza');
      player.key('KeyW', true);
      for (let stood = stop === 0; world.time < lights + 5; ) {
        const stops = !stood && world.time > lights + ends - stop;
        frame(stops ? stop : FRAME);
        stood ||= stops;
        if (lights === Infinity && world.session.phase === 'running') lights = world.time;
      }
      end();
      return { lights, way: car.timing.progress - car.phys.speed * (world.time - lights - 5) };
    };
    const { lights, way } = start();
    for (const [stop, ends] of [[0.25, -0.2], [0.6, 0.1], [0.25, 0.3]] as const) {
      const stood = start(stop, ends, lights).way - way;
      expect(stood).toBeGreaterThan(-0.5);
      expect(stood).toBeLessThan(1);
    }
  }, 240_000);

  test('nor does the host keep back a guest at the start it hears nothing from', () => {
    const track = getLayout('monza');
    /** How far his car is half a second after the lights, nothing heard from him since `silent` steps before them. */
    const start = (silent: number, lights = Infinity): { lights: number; way: number } => {
      const cfg = config('monza');
      const world = createWorld(cfg, track);
      const net = new LoopbackNetwork({ delayMs: 40, jitterMs: 0, loss: 0, seed: 1 });
      const [h, c] = net.pair();
      const session = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }]);
      const guest = new ClientSession(cfg, track, 1, 1, c);
      for (; world.tick < lights + 60; ) {
        const inputs: (ControlInput | null)[] = [null, null, null, null];
        session.fillInputs(inputs);
        stepWorld(world, track, inputs, SIM_DT);
        session.afterStep();
        net.advance(SIM_DT * 1000);
        if (world.tick < lights - silent) guest.step({ ...COAST_INPUT, throttle: 1 });
        if (lights === Infinity && world.session.phase === 'running') lights = world.tick;
      }
      return { lights, way: world.cars[getPlayerCarId(world, 1)]!.timing.progress };
    };
    const { lights, way } = start(-Infinity);
    expect(start(25, lights).way).toBeCloseTo(way, 3);
  }, 240_000);

  test('what a guest drove in a gap longer than the host can go back is not played from its middle, whatever arrives first', () => {
    const track = getLayout('monza');
    for (const newestFirst of [false, true]) {
      for (const gap of [REWIND_STEPS - 30, REWIND_STEPS + 30]) {
        const cfg = config('monza', 2);
        const world = createWorld(cfg, track);
        const net = new LoopbackNetwork({ delayMs: 40, jitterMs: 0, loss: 0, seed: 1 });
        const [h, c] = net.pair();
        const session = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }]);
        const guest = new ClientSession(cfg, track, 1, 1, c);
        const send = c.send.bind(c);
        const later: Parameters<typeof send>[] = [];
        const from = 16 / SIM_DT;
        /** the most steps played again at once */
        let again = 0;
        for (let k = 0; k < from + gap + 60; k++) {
          const inputs: (ControlInput | null)[] = [computeAIInput(world, world.cars[getPlayerCarId(world, 0)]!, track, SIM_DT), null, null, null];
          const { replayed } = session;
          session.fillInputs(inputs);
          again = Math.max(again, session.replayed - replayed);
          stepWorld(world, track, inputs, SIM_DT);
          world.events.length = 0;
          session.afterStep();
          net.advance(SIM_DT * 1000);
          for (const m of later.splice(0)) send(...m);
          if (k > from && k < from + gap) continue;
          const goesOn = k === from + gap;
          if (goesOn && newestFirst) c.send = (...m) => void later.push(m);
          for (let i = goesOn ? gap : 1; i > 0; i--) guest.step(computeAIInput(guest.world, guest.car!, track, SIM_DT));
          c.send = send;
          // (over a way that has become shorter: there before any record of the gap)
          if (goesOn && newestFirst) {
            net.setDelay(5);
            send(...later.pop()!);
            net.setDelay(40);
          }
        }
        expect(again > 30).toBe(gap < REWIND_STEPS);
      }
    }
  }, 240_000);

  test('his hands count as soon as the line is back, also when it is a little slower than before', () => {
    const track = getLayout('monza');
    for (const slower of [0, 35]) {
      const cfg = config('monza', 2);
      const world = createWorld(cfg, track);
      const net = new LoopbackNetwork({ delayMs: 60, jitterMs: 10, loss: 0, seed: 5 });
      const [h, c] = net.pair();
      const session = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }]);
      const guest = new ClientSession(cfg, track, 1, 1, c);
      const send = c.send.bind(c);
      const car = world.cars[getPlayerCarId(world, 1)]!;
      /** the line dies for .8 s; he brakes .35 s after it is back */
      let dead = Infinity;
      let took = Infinity;
      c.send = (...m) => {
        if (world.time < dead || world.time > dead + 0.8) send(...m);
      };
      while (took === Infinity && world.time < Math.min(80, dead + 3)) {
        const inputs: (ControlInput | null)[] = [computeAIInput(world, world.cars[getPlayerCarId(world, 0)]!, track, SIM_DT), null, null, null];
        session.fillInputs(inputs);
        stepWorld(world, track, inputs, SIM_DT);
        world.events.length = 0;
        session.afterStep();
        net.advance(SIM_DT * 1000);
        if (dead === Infinity && world.time > 20 && car.phys.speed > 70 && straightOn(track, car.phys.s, 3 * car.phys.speed)) dead = world.time;
        if (world.time > dead + 0.8) net.setDelay(60 + slower);
        const brakes = world.time - dead - 1.15;
        guest.step(brakes > 0 ? { ...COAST_INPUT, brake: 1 } : computeAIInput(guest.world, guest.car!, track, SIM_DT));
        if (brakes > 0 && car.phys.brake > 0.5) took = brakes;
      }
      expect(took).toBeLessThan(0.25);
    }
  }, 240_000);

  test('he is no faster for it, and the wheel does not turn at once when he has it back', () => {
    const track = getLayout('monza');
    const world = createWorld(config('monza'), track);
    const id = getPlayerCarId(world, 0);
    /** The race from here: he drives, or (`stop`) sees nothing of the first second and leaves the keys as they are. How far he comes, and the most the front wheels turn in a step from there. */
    const drive = (stop: boolean): { way: number; turned: number } => {
      const w = snapshotWorld(world);
      const car = w.cars[id]!;
      const unseen = new Unseen();
      const held = computeAIInput(w, car, track, SIM_DT);
      unseen.frame(SIM_DT, 1, held);
      if (stop) unseen.frame(1, 120, held);
      let way = 0;
      let turned = 0;
      for (let k = 0; k < 210; k++) {
        const s = car.phys.s;
        const input = stop ? unseen.drive(w, car, track, held)! : computeAIInput(w, car, track, SIM_DT);
        const wheel = car.phys.steerAngle;
        stepWorld(w, track, [input, null, null, null], SIM_DT);
        if (k > 118) turned = Math.max(turned, Math.abs(car.phys.steerAngle - wheel));
        way += signedDeltaS(track, s, car.phys.s);
      }
      return { way, turned };
    };
    let gained = -Infinity;
    let turned = 0;
    for (let next = 16; world.time < 80; ) {
      stepWorld(world, track, [computeAIInput(world, world.cars[id]!, track, SIM_DT), null, null, null], SIM_DT);
      world.events.length = 0;
      if (world.time < next) continue;
      next += 4;
      const stood = drive(true);
      gained = Math.max(gained, stood.way - drive(false).way);
      turned = Math.max(turned, stood.turned);
    }
    expect(gained).toBeLessThan(1);
    // (rad a step: handed back at once it turns as quick as the gear can, 0.025)
    expect(turned).toBeLessThan(0.0125);
  }, 240_000);

  test('a computer that shows four pictures a second is one he has to drive with', () => {
    const track = getLayout('monza');
    const world = createWorld(config('monza'), track);
    const own: ControlInput = { ...COAST_INPUT, steer: 0.123 };
    const unseen = new Unseen();
    let his = 0;
    for (let frame = 0; frame < 40; frame++) {
      unseen.frame(0.25, 30, own);
      for (let k = 0; k < 24; k++) if (unseen.drive(world, world.cars[0], track, own) === own) his++;
    }
    expect(his).toBeGreaterThan(0.75 * 40 * 24);
  });
});
