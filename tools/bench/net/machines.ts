/**
 * What one machine's trouble does to the other one: a host and a guest on LoopbackNetwork, each with a drawing thread
 * of its own that runs frames, takes time for them and hears the link only between two of them (as a browser's main
 * thread). The frames go through the game's own online clock, HostSession and ClientSession, the way SessionRuntime
 * runs them. Simulated time throughout: the load of this computer changes nothing.
 *
 *   bun run tools/bench/net/machines.ts <troubles> [designs=now] [seeds=9] [cars=20] [json file]
 *
 * Troubles, comma-separated: `none`, or <host|guest|both|same>-<kind> (both: the guest's stalls between the host's; same: at
 * the same moment), with `flags-` before it for a race in which a car breaks down (three quarters of it is behind the
 * safety car; in the others there is none), or `watching-` for a guest whose own car is out. Kinds: s<ms> (a stall that
 * keeps the thread busy, every 5 s; s700+300 on two frames, one after the other), idle<ms> (a stall with no frames, but
 * the thread free: the display or the graphics card holds them back), fps30, fps15 (four times slower, 15 frames a second), uneven (40 to 60 a second), slow (a step takes longer than it lasts),
 * hz<rate> (another display, no trouble). `@<ms a step>/<ms a picture>` behind it is another computer than the good one
 * (@0.5/8): host-s1000@2/16.
 *
 * Designs: now (host and drawing on one thread), worker1 (the world on a thread of its own, the data channel left on
 * the drawing thread), worker2 (the data channel on the world's thread too). In both the host's own player is a guest
 * of that world, over a port that takes no time. BENCH_ROOT=<repo> runs the code of another checkout; GUEST_STEPS=whole
 * draws the guest at whole steps, as SessionRuntime did until 2026-12.
 */
import { writeFileSync } from 'node:fs';
import type { NetChannel, NetPayload, NetTransport } from '../../../src/net/transport';

const R = (process.env.BENCH_ROOT ?? new URL('../../..', import.meta.url).pathname.replace(/\/$/, '')) + '/src';
const { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } = await import(R + '/core/defaults');
const { DRIVERS, TEAMS } = await import(R + '/data/teams');
const { getLayout } = await import(R + '/data/tracks/index');
const { computeAIInput } = await import(R + '/ai/index');
const { buildRenderFrame, createWorld, getPlayerCarId, retireCar, stepWorld } = await import(R + '/race/index');
const { HostSession } = await import(R + '/net/host');
const { ClientSession } = await import(R + '/net/client');
const { LoopbackNetwork } = await import(R + '/net/loopback');
const { FixedStepClock, ONLINE_MAX_BACKLOG, ONLINE_MAX_FRAME_DT, ONLINE_MAX_SUBSTEPS } = await import(R + '/app/clock');
const { smoothFrame } = await import(R + '/supernova/motion');

/** The user's kind of line: 130 ms mean round trip, 30 ms jitter, 3 % loss. */
const LINE = { delayMs: 50, jitterMs: 30, loss: 0.03, retransmitMs: 260 };
/** Race time (s) the trouble starts at, how often a stall comes and how long is watched. */
const WARM = 14;
const EVERY = 5;
const WATCH = 25;
/** A sprung car stops on the track here in the runs with flags. */
const INCIDENT = 16.05;
/** What counts as trouble on a screen: a car moved this far (m) off its speed within a frame, shown time off by this share, a correction (m). */
const JUMP = 0.3;
const RATE = 0.15;
const CORRECTION = 0.1;

/** A drawing thread: display rate, what a step and a drawn frame take (ms), when it stalls. */
export interface Machine {
  hz: number;
  stepMs: number;
  drawMs: number;
  /** a frame comes this much later at random (ms): an uneven rate on a display that waits for it */
  uneven?: number;
  /** (on so many frames, one after the other) */
  stallMs?: number[];
  /** the thread is free during a stall */
  idle?: boolean;
  /** first stall (s after WARM) */
  first?: number;
}
export type Design = 'now' | 'worker1' | 'worker2';

const GOOD: Machine = { hz: 60, stepMs: 0.5, drawMs: 8 };
interface Trouble { host: Machine; guest: Machine; flags: boolean; watching: boolean }

function machine(whole: string): Machine {
  const [kind, cost] = whole.split('@') as [string, string?];
  if (cost) {
    const [stepMs, drawMs] = cost.split('/').map(Number) as [number, number];
    return { ...machine(kind), stepMs, drawMs };
  }
  const [, name, n = ''] = /^([a-z]+)([\d+]*)$/.exec(kind) ?? [];
  const x = Number(n);
  if (name === 's' && n) return { ...GOOD, stallMs: n.split('+').map(Number) };
  if (name === 'idle' && x > 0) return { ...GOOD, stallMs: [x], idle: true };
  if (name === 'hz' && x > 0) return { ...GOOD, hz: x, drawMs: Math.min(GOOD.drawMs, 600 / x) };
  if (kind === 'fps30') return { ...GOOD, drawMs: 28 };
  if (kind === 'fps15') return { ...GOOD, stepMs: 2, drawMs: 48 };
  if (kind === 'uneven') return { ...GOOD, uneven: 8.3 };
  if (kind === 'slow') return { ...GOOD, stepMs: 9, drawMs: 30 };
  throw new Error('unknown trouble ' + kind);
}

function troubleOf(name: string): Trouble {
  const flags = name.startsWith('flags-'), watching = name.startsWith('watching-');
  const [who, kind] = name.replace(/^(flags|watching)-/, '').split('-') as [string, string?];
  if (who === 'none') return { host: GOOD, guest: GOOD, flags, watching };
  if (!kind || !['host', 'guest', 'both', 'same'].includes(who)) throw new Error('unknown trouble ' + name);
  return { host: who === 'guest' ? GOOD : machine(kind), guest: who === 'host' ? GOOD : { ...machine(kind), ...(who === 'both' ? { first: 2.5 } : {}) }, flags, watching };
}

const RACERS = DRIVERS.filter((d: any) => d.teamId !== '');
/** Two players in the middle of the field. */
function config(cars: number, flags: boolean, seed: number): any {
  const ids = RACERS.slice(0, cars);
  const mid = Math.floor(ids.length / 2) - 1;
  return {
    mode: 'splitScreen', kind: 'race', layoutId: 'monza', laps: 50, timeLimit: null, qualifyingLaps: 0,
    weather: 'clear', dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 80,
    players: [0, 1].map((pi) => ({ playerIndex: pi, driverId: ids[mid + pi].id, teamId: ids[mid + pi].teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS } })),
    grid: ids.map((d: any, i: number) => ({ driverId: d.id, teamId: d.teamId, playerIndex: i === mid ? 0 : i === mid + 1 ? 1 : -1, startCompound: 'medium' })),
    teams: TEAMS, drivers: RACERS, rules: { ...DEFAULT_RULES, safetyCar: flags ? 'standard' : 'off' }, seed, ghost: null, objective: null,
  };
}

/** A thread: runs one job after another (a generator yielding the ms each part takes); what arrives meanwhile waits for its end. */
class Thread {
  at: number;
  private job: Generator<number, number> | null = null;
  private inbox: (() => void)[] = [];
  constructor(private readonly net: { now: number }, private readonly start: () => Generator<number, number>, first: number) {
    this.at = first;
  }
  hear(fn: () => void): void {
    if (this.job) this.inbox.push(fn);
    else fn();
  }
  run(): void {
    this.job ??= this.start();
    const r = this.job.next();
    if (!r.done) {
      this.at = this.net.now + r.value;
      return;
    }
    // the job returns when the next one starts
    this.job = null;
    this.at = Math.max(r.value, this.net.now);
    for (const fn of this.inbox.splice(0)) fn();
  }
}

/** `end` as the code on `thread` has it: a busy thread hears nothing. */
function onThread(end: NetTransport, thread: () => Thread): NetTransport {
  let handler: ((c: NetChannel, d: NetPayload) => void) | null = null;
  const t: NetTransport = {
    get open() { return end.open; },
    get onMessage() { return handler; },
    set onMessage(fn) { handler = fn; },
    onClose: null,
    send: (c, d) => end.send(c, d),
    buffered: (c) => end.buffered(c),
    close: () => end.close(),
  };
  end.onMessage = (c, d) => thread().hear(() => handler?.(c, d));
  return t;
}

/** Two ends of a port between two threads of one computer: no time on the way, heard when the thread is free. */
function port(a: () => Thread, b: () => Thread): [NetTransport, NetTransport] {
  const make = (): NetTransport => ({ open: true, onMessage: null, onClose: null, send: () => undefined, buffered: () => 0, close: () => undefined });
  const ends: [NetTransport, NetTransport] = [make(), make()];
  const pipe = (from: NetTransport, to: NetTransport, thread: () => Thread): void => {
    from.send = (c, d) => {
      const copy = typeof d === 'string' ? d : d.slice(0);
      thread().hear(() => to.onMessage?.(c, copy));
    };
  };
  pipe(ends[0], ends[1], b);
  pipe(ends[1], ends[0], a);
  return ends;
}

/** The end of a link that a drawing thread passes on to another thread (worker1). */
function relayed(link: NetTransport, main: () => Thread, worker: () => Thread): NetTransport {
  const near = onThread(link, main);
  let handler: ((c: NetChannel, d: NetPayload) => void) | null = null;
  near.onMessage = (c, d) => worker().hear(() => handler?.(c, d));
  return {
    get open() { return link.open; },
    get onMessage() { return handler; },
    set onMessage(fn) { handler = fn; },
    onClose: null,
    send: (c, d) => {
      const copy = typeof d === 'string' ? d : d.slice(0);
      main().hear(() => link.send(c, copy));
    },
    buffered: () => 0,
    close: () => link.close(),
  };
}

/** One drawn frame: when it was made (ms), the race time it shows, and what it says. */
interface Shot {
  w: number;
  t: number;
  own: { x: number; z: number; yaw: number; speed: number };
  cars: Map<number, { x: number; z: number; yaw: number; speed: number }>;
  order: string;
  flags: string;
  contacts: number;
}
interface Truth { cars: { x: number; z: number; yaw: number }[]; order: string; flags: string }

const orderOf = (w: any): string => [...w.cars].sort((a: any, b: any) => (a.timing.position || 99) - (b.timing.position || 99) || a.id - b.id).map((c: any) => c.id).join(',');
const flagsOf = (w: any): string => w.session.control.mode + w.session.control.sectorFlags.join('');

function shoot(w: number, frame: any, world: any, own: number, contacts: number): Shot {
  const cars = new Map<number, { x: number; z: number; yaw: number; speed: number }>();
  let me = { x: 0, z: 0, yaw: 0, speed: 0 };
  for (const c of frame.cars) {
    if (!c.visible) continue;
    if (c.carId === own) me = { x: c.x, z: c.z, yaw: c.yaw, speed: c.speed };
    else cars.set(c.carId, { x: c.x, z: c.z, yaw: c.yaw, speed: c.speed });
  }
  return { w, t: frame.time, own: me, cars, order: orderOf(world), flags: flagsOf(world), contacts };
}

export function simulate(name: string, design: Design, seed: number, cars = 20) {
  const trouble = troubleOf(name);
  const track = getLayout('monza');
  const cfg = config(cars, trouble.flags, seed);
  const net = new LoopbackNetwork({ ...LINE, seed });
  const [h, c] = net.pair() as [NetTransport, NetTransport];
  const world = createWorld(cfg, track);
  const ids = [getPlayerCarId(world, 0), getPlayerCarId(world, 1)] as const;
  let rng = seed * 7919;
  const random = (): number => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const newClock = () => new FixedStepClock(SIM_DT, ONLINE_MAX_SUBSTEPS, { maxFrameDt: ONLINE_MAX_FRAME_DT, maxBacklog: ONLINE_MAX_BACKLOG });

  // what really happened, by race time
  const truth: Truth[] = [];
  const contacts: { t: number; w: number }[] = [];
  let warmAt = -1;
  const past = (t: number): Truth | undefined => truth[Math.max(0, Math.min(truth.length - 1, Math.round(t / SIM_DT) - 1))];

  const shots: [Shot[], Shot[]] = [[], []];
  const corrections: [{ w: number; m: number }[], { w: number; m: number }[]] = [[], []];
  const heard: [number[], number[]] = [[], []];
  const lost = { host: 0, longest: [0, 0] };

  /** One step of the world and what the host session makes of it. */
  let host: any;
  let incident = false;
  const worldStep = (own: any): void => {
    const inputs: any[] = [own, null, null, null];
    host.fillInputs(inputs);
    if (trouble.flags && !incident && world.time >= INCIDENT) {
      incident = true;
      const victim = world.cars.find((x: any) => x.timing.position === 3)!;
      victim.phys.damage.suspension = 1;
    }
    // (the events of a frame's earlier steps are still there)
    const before = world.events.length;
    stepWorld(world, track, inputs, SIM_DT);
    if (warmAt < 0 && world.time >= WARM) warmAt = net.now;
    truth.push({ cars: world.cars.map((x: any) => ({ x: x.phys.x, z: x.phys.z, yaw: x.phys.yaw })), order: orderOf(world), flags: flagsOf(world) });
    for (const e of world.events.slice(before)) if (e.type === 'collision' && e.otherCarId !== null) contacts.push({ t: world.time, w: net.now });
    if (trouble.watching && warmAt < 0 && world.time >= WARM - 1) retireCar(world, ids[1], '');
    host.afterStep();
  };

  /** When machine `i` starts its next frame, and the stall (ms) of the one that starts now. */
  const pacing = [trouble.host, trouble.guest].map((m, i) => {
    let next = 0;
    const pieces: number[] = [];
    const period = 1000 / m.hz;
    const phase = i * 5.3;
    return {
      stall: (): number => {
        if (!m.stallMs || warmAt < 0) return 0;
        if (pieces.length) return pieces.shift()!;
        const s = (net.now - warmAt) / 1000 - (m.first ?? 0);
        if (s < next * EVERY || s > WATCH - EVERY) return 0;
        next++;
        pieces.push(...m.stallMs.slice(1));
        return m.stallMs[0]!;
      },
      start: (began: number, idle: number): number => {
        const free = net.now + idle;
        if (m.uneven) return Math.max(free, began + period + random() * m.uneven);
        return phase + Math.ceil((free - phase) / period - 1e-6) * period;
      },
    };
  });

  /** The frames of a machine that shows a ClientSession, as SessionRuntime runs them. */
  const clientFrames = (i: 0 | 1, client: any): (() => Generator<number, number>) => {
    const m = i === 0 ? trouble.host : trouble.guest;
    const clock = newClock();
    client.useClock({ now: () => net.now, owed: (s: number) => clock.owed(s) });
    const reconcile = client.reconcile.bind(client);
    client.reconcile = (own: any): void => {
      const n = client.corrections;
      client.maxCorrection = 0;
      reconcile(own);
      if (client.corrections > n) corrections[i].push({ w: net.now, m: client.maxCorrection });
    };
    let last: number | null = null;
    let previous: any;
    let known = 0;
    return function* () {
      const began = net.now;
      const raw = last === null ? 0 : (began - last) / 1000;
      last = began;
      lost.longest[i] = Math.max(lost.longest[i]!, warmAt < 0 ? 0 : raw * 1000);
      const steps = clock.advance(raw);
      const input = client.car ? computeAIInput(client.world, client.car, track, SIM_DT) : null;
      client.setSpectating(client.car?.status === 'retired');
      for (let k = 0; k < steps; k++) {
        if (k === steps - 1 && process.env.GUEST_STEPS !== 'whole') previous = client.renderFrame(0);
        client.step(input);
        yield m.stepMs / 2;
      }
      if (steps > 0 && process.env.GUEST_STEPS === 'whole') previous = undefined;
      for (const e of client.takeEvents()) if (e.type === 'collision' && e.otherCarId !== null) heard[i][known++] = net.now;
      const frame = client.renderFrame(Math.min(0.1, raw));
      if (previous) smoothFrame(previous, frame, Math.min(1, clock.pending / SIM_DT));
      if (warmAt >= 0) shots[i].push(shoot(began, frame, client.world, client.carId, known));
      const held = pacing[i]!.stall();
      yield m.drawMs + (m.idle ? 0 : held);
      return pacing[i]!.start(began, m.idle ? held : 0);
    };
  };

  /** The frames of today's host: the world, the link and the picture in one. */
  const hostFrames = (): (() => Generator<number, number>) => {
    const m = trouble.host;
    const clock = newClock();
    let last: number | null = null;
    let left = 0;
    host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: onThread(h, () => threads[0]!) }], { now: () => net.now, owed: () => clock.owed((net.now - (last ?? net.now)) / 1000) + left * SIM_DT });
    let previous: any;
    return function* () {
      const began = net.now;
      const raw = last === null ? 0 : (began - last) / 1000;
      last = began;
      lost.longest[0] = Math.max(lost.longest[0]!, warmAt < 0 ? 0 : raw * 1000);
      const steps = clock.advance(raw);
      const own = computeAIInput(world, world.cars[ids[0]]!, track, SIM_DT);
      for (let k = 0; k < steps; k++) {
        if (k === steps - 1) previous = buildRenderFrame(world, track);
        left = steps - 1 - k;
        worldStep(own);
        yield m.stepMs;
      }
      host.forwardEvents(world.events.splice(0));
      const frame = buildRenderFrame(world, track);
      if (previous) smoothFrame(previous, frame, Math.min(1, clock.pending / SIM_DT));
      if (warmAt >= 0) shots[0].push(shoot(began, frame, world, ids[0], contacts.length));
      const held = pacing[0]!.stall();
      yield m.drawMs + (m.idle ? 0 : held);
      return pacing[0]!.start(began, m.idle ? held : 0);
    };
  };

  /** The world on its own thread: a timer about every 8 ms, its frames through the same clock. */
  const worldFrames = (link: NetTransport, local: NetTransport): (() => Generator<number, number>) => {
    const clock = newClock();
    host = new HostSession(world, track, 1, [{ playerIndex: 0, name: 'Bo', transport: local }, { playerIndex: 1, name: 'Ann', transport: link }], { now: () => net.now, owed: (s: number) => clock.owed(s) });
    let last: number | null = null;
    return function* () {
      const began = net.now;
      const steps = clock.advance(last === null ? 0 : (began - last) / 1000);
      last = began;
      for (let k = 0; k < steps; k++) {
        worldStep(null);
        yield trouble.host.stepMs;
      }
      host.forwardEvents(world.events.splice(0));
      return Math.max(net.now, began + 7.5 + random() * 1.5);
    };
  };

  const threads: Thread[] = [];
  if (design === 'now') threads[0] = new Thread(net, hostFrames(), 0);
  else {
    const [near, far] = port(() => threads[0]!, () => threads[2]!);
    const link = design === 'worker1' ? relayed(h, () => threads[0]!, () => threads[2]!) : onThread(h, () => threads[2]!);
    threads[2] = new Thread(net, worldFrames(link, far), 1);
    threads[0] = new Thread(net, clientFrames(0, new ClientSession(cfg, track, 1, 0, near)), 0);
  }
  threads[1] = new Thread(net, clientFrames(1, new ClientSession(cfg, track, 1, 1, onThread(c, () => threads[1]!))), 5.3);

  const order = design === 'now' ? [0, 1] : [0, 1, 2];
  let end = Infinity;
  while (net.now < end) {
    let t = threads[order[0]!]!;
    for (const i of order) if (threads[i]!.at < t.at) t = threads[i]!;
    if (t.at > net.now) net.advance(t.at - net.now);
    t.run();
    if (warmAt >= 0) end = warmAt + (WATCH + 1) * 1000;
  }
  lost.host = net.now - world.time * 1000;
  return { name, design, seed, trouble, warmAt, shots, corrections, heard, contacts, past, lost, ids, truth };
}

export type Run = ReturnType<typeof simulate>;

/** What one side saw. */
export interface Seen {
  frames: number;
  /** frames in which the other cars stood still / one of them jumped (JUMP), the largest jump (m); the same of the own car */
  still: number;
  jumps: number;
  jump: number;
  ownJumps: number;
  ownJump: number;
  /** slowest and fastest shown time over 100 ms, as a share of real time */
  slowest: number;
  fastest: number;
  /** corrections of the own car over CORRECTION, the largest (m) */
  corrected: number;
  correction: number;
  /** ms from the start of a stall until nothing is wrong any more: the longest */
  over: number;
  /** share of frames whose order / flags are not the race's at the time shown, the oldest one shown (ms) */
  orderWrong: number;
  orderAge: number;
  flagsWrong: number;
  flagsAge: number;
  /** how often the shown order changed to one the race did not have (any more) */
  orderMadeUp: number;
  /** ms of race time a contact between two cars is heard after it is shown: mean, longest */
  contactLate: number;
  contactLatest: number;
  /** contacts between two cars, and how many of them this side has heard of by the end */
  contacts: number;
  contactsHeard: number;
  /** m the gap from the own car to one within 15 m is off the race's at the time shown: 99th percentile, largest */
  gap99: number;
  gap: number;
  /** frames that draw the own car inside another it is clear of at that time in the race, or clear of one it is in */
  touchWrong: number;
  /** race time shown ahead of the host's world when the frame is made (ms, mean) */
  ahead: number;
}

/** How far `o` is from `me` in cars, lengthways or sideways: under 1 the two overlap (level cars). */
const apart = (me: { x: number; z: number; yaw: number }, o: { x: number; z: number }): number => {
  const dx = o.x - me.x, dz = o.z - me.z;
  return Math.max(Math.abs(dx * Math.sin(me.yaw) + dz * Math.cos(me.yaw)) / 5.4, Math.abs(dx * Math.cos(me.yaw) - dz * Math.sin(me.yaw)) / 1.9);
};

const max = (xs: readonly number[]): number => xs.reduce((a, b) => Math.max(a, b), 0);
const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (xs: readonly number[], p: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] ?? 0;

export function judge(run: Run, side: 0 | 1): Seen {
  const shots = run.shots[side];
  const own = run.ids[side];
  const bad: number[] = [];
  const jumps: number[] = [], ownJumps: number[] = [], rates: number[] = [], gaps: number[] = [], orderAges: number[] = [], flagAges: number[] = [];
  let still = 0;
  let touchWrong = 0;
  const age = (t: number, shown: string, key: 'order' | 'flags'): number => {
    const from = Math.min(run.truth.length - 1, Math.round(t / SIM_DT) - 1);
    // (a frame between two steps says what the later one left)
    if (run.truth[from + 1]?.[key] === shown || run.truth[from + 2]?.[key] === shown) return 0;
    for (let i = from; i >= Math.max(0, from - 600); i--) if (run.truth[i]![key] === shown) return (from - i) * SIM_DT * 1000;
    return 5000;
  };
  for (let i = 1; i < shots.length; i++) {
    const a = shots[i - 1]!, b = shots[i]!, dt = (b.w - a.w) / 1000;
    if (dt <= 0) continue;
    let stood = 0, moving = 0, worst = 0;
    for (const [id, car] of b.cars) {
      const was = a.cars.get(id);
      const due = car.speed * dt;
      if (!was || car.speed < 15) continue;
      const yaw = was.yaw + Math.atan2(Math.sin(car.yaw - was.yaw), Math.cos(car.yaw - was.yaw)) / 2;
      const along = (car.x - was.x) * Math.sin(yaw) + (car.z - was.z) * Math.cos(yaw);
      const across = (car.x - was.x) * Math.cos(yaw) - (car.z - was.z) * Math.sin(yaw);
      moving++;
      if (along < 0.25 * due) stood++;
      worst = Math.max(worst, Math.hypot(along - ((car.speed + was.speed) / 2) * dt, across));
    }
    const mine = Math.abs(Math.hypot(b.own.x - a.own.x, b.own.z - a.own.z) - ((a.own.speed + b.own.speed) / 2) * dt);
    const froze = moving > 0 && stood > moving / 2;
    if (froze) still++;
    jumps.push(worst);
    ownJumps.push(mine);
    if (froze || worst > JUMP || mine > JUMP) bad.push(b.w);
    let k = i - 1;
    while (k > 0 && b.w - shots[k]!.w < 99) k--;
    if (b.w - shots[k]!.w >= 99) {
      const rate = (b.t - shots[k]!.t) / ((b.w - shots[k]!.w) / 1000);
      rates.push(rate);
      if (Math.abs(rate - 1) > RATE) bad.push(b.w);
    }
    if (b.t / SIM_DT < run.truth.length - 1) {
      orderAges.push(age(b.t, b.order, 'order'));
      flagAges.push(age(b.t, b.flags, 'flags'));
      const then = run.past(b.t)!, me = then.cars[own]!;
      for (const [id, car] of b.cars) {
        if (Math.hypot(car.x - b.own.x, car.z - b.own.z) > 15) continue;
        const o = then.cars[id]!;
        gaps.push(Math.hypot(car.x - b.own.x - (o.x - me.x), car.z - b.own.z - (o.z - me.z)));
        const here = apart(b.own, car), there = apart(me, o);
        if ((here < 0.8 && there > 1.2) || (here > 1.2 && there < 0.8)) touchWrong++;
      }
    }
  }
  const corr = run.corrections[side].filter((x) => x.w >= run.warmAt);
  for (const x of corr) if (x.m > CORRECTION) bad.push(x.w);
  // how long each stall lasts on this screen
  const m = [run.trouble.host, run.trouble.guest].find((x) => x.stallMs);
  let over = 0;
  if (m) {
    for (let n = 0; n * EVERY < WATCH - EVERY; n++) {
      const from = run.warmAt + (n * EVERY + (m.first ?? 0)) * 1000;
      over = Math.max(over, max(bad.filter((w) => w >= from && w < from + EVERY * 1000 - 200).map((w) => w - from)));
    }
  }
  const late = run.contacts.flatMap((x, i) => {
    const w = side === 0 && run.design === 'now' ? x.w : run.heard[side][i];
    if (x.w < run.warmAt || w === undefined) return [];
    const shot = shots.find((s) => s.w >= w - 17);
    return shot ? [(shot.t - x.t) * 1000] : [];
  });
  const ahead = shots.map((s) => {
    let lo = 0, hi = run.shots[1 - side]!.length - 1;
    const o = run.shots[1 - side]!;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (o[mid]!.w < s.w) lo = mid + 1; else hi = mid; }
    return (s.t - (o[lo]?.t ?? s.t)) * 1000;
  });
  return {
    frames: shots.length, still, jumps: jumps.filter((x) => x > JUMP).length, jump: max(jumps),
    ownJumps: ownJumps.filter((x) => x > JUMP).length, ownJump: max(ownJumps),
    slowest: Math.min(...rates), fastest: Math.max(...rates),
    corrected: corr.filter((x) => x.m > CORRECTION).length, correction: max(corr.map((x) => x.m)), over,
    orderWrong: mean(orderAges.map((x) => (x > 0 ? 1 : 0))), orderAge: max(orderAges),
    flagsWrong: mean(flagAges.map((x) => (x > 0 ? 1 : 0))), flagsAge: max(flagAges),
    orderMadeUp: madeUp(shots, run.truth),
    contactLate: mean(late), contactLatest: max(late),
    contacts: run.contacts.filter((x) => x.w >= run.warmAt).length,
    contactsHeard: side === 0 && run.design === 'now' ? run.contacts.filter((x) => x.w >= run.warmAt).length : run.contacts.filter((x, i) => x.w >= run.warmAt && run.heard[side][i] !== undefined).length,
    touchWrong, gap99: pct(gaps, 0.99), gap: max(gaps), ahead: mean(ahead),
  };
}

/** Changes of the shown order to one the race did not have from there on: made up, or gone back to. */
function madeUp(shots: { order: string }[], truth: { order: string }[]): number {
  let count = 0, at = 0, last = '';
  for (const { order } of shots) {
    if (order === last) continue;
    last = order;
    let k = at;
    while (k < truth.length && truth[k]!.order !== order) k++;
    if (k < truth.length) at = k;
    else count++;
  }
  return count;
}

const n = (x: number, d = 2): string => (Number.isFinite(x) ? x.toFixed(d) : '-');
export const HEAD = ['trouble', 'design', 'seed', 'screen', 'frames', 'still', 'jumps', 'jump m', 'own jumps', 'own jump m', 'time min', 'time max', 'corr n', 'corr m', 'over ms', 'order wrong %', 'order age ms', 'flags wrong %', 'flags age ms', 'order made up', 'contacts', 'heard', 'contact late ms', 'latest', 'touch wrong', 'gap p99 m', 'gap m', 'ahead ms', 'host lost ms'];
export const row = (run: Run, side: 0 | 1, s: Seen): string[] => [run.name, run.design, String(run.seed), side ? 'guest' : 'host', String(s.frames), String(s.still), String(s.jumps), n(s.jump), String(s.ownJumps), n(s.ownJump), n(s.slowest), n(s.fastest), String(s.corrected), n(s.correction), n(s.over, 0), n(s.orderWrong * 100, 1), n(s.orderAge, 0), n(s.flagsWrong * 100, 1), n(s.flagsAge, 0), String(s.orderMadeUp), String(s.contacts), String(s.contactsHeard), n(s.contactLate, 0), n(s.contactLatest, 0), String(s.touchWrong), n(s.gap99), n(s.gap), n(s.ahead, 0), n(run.lost.host, 0)];

if (import.meta.main) {
  const [names = 'none', designs = 'now', seeds = '9', cars = '20', out] = process.argv.slice(2);
  console.log(HEAD.join('\t'));
  const rows: unknown[] = [];
  for (const name of names.split(',')) {
    for (const design of designs.split(',') as Design[]) {
      for (const seed of seeds.split(',').map(Number)) {
        const run = simulate(name, design, seed, Number(cars));
        for (const side of [0, 1] as const) {
          const seen = judge(run, side);
          console.log(row(run, side, seen).join('\t'));
          rows.push({ name, design, seed, side: side ? 'guest' : 'host', lostMs: run.lost.host, ...seen });
        }
      }
    }
  }
  if (out) writeFileSync(out, JSON.stringify(rows, null, 1));
}
