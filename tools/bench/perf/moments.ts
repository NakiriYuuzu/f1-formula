/**
 * The dearest moments of a race: what the main thread does in every frame of a real session (simulation, link, HUD, sound and,
 * with --draw, the race view), part by part, with what happened in the frames that took longest. See README.md.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { Session, type Profiler } from 'node:inspector';
import { join } from 'node:path';
import { PerformanceObserver } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { FlashbackBuffer } from '../../../src/app/flashback';
import { rehearse } from '../../../src/app/rehearsal';
import { ReplayRecorder } from '../../../src/app/replay';
import { sceneOptionsFor, type RaceView } from '../../../src/app/sceneCars';
import { SessionRuntime, type SessionNet } from '../../../src/app/SessionRuntime';
import { AudioEngine } from '../../../src/audio/index';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETTINGS, DEFAULT_SETUP, SIM_DT } from '../../../src/core/defaults';
import type { GameEvent, PlayerIndex, QualityLevel, SessionConfig, Settings, TimeOfDay, WorldState } from '../../../src/core/types';
import { FILM_GRID } from '../../../src/data/filmGrid';
import { getLayout, hasLayout } from '../../../src/data/tracks';
import { InputManager, type InputAction } from '../../../src/input/index';
import { ClientSession } from '../../../src/net/client';
import { HostSession } from '../../../src/net/host';
import { LoopbackNetwork } from '../../../src/net/loopback';
import type { NetTransport } from '../../../src/net/transport';
import { createWorld, forceIncident } from '../../../src/race/index';
import { createRaceScene } from '../../../src/supernova/racing';
import { installSeasonTracks } from '../../../src/supernova/seasonTracks';
import { HudLayer } from '../../../src/ui/hud/index';
import { openDevice } from '../render/dawn';
import { advance, openMuteDevice, openPage, work } from './page';

const HZ = 60;
/** The parts of a frame. `steps`: the simulation, for a guest the prediction of its own car. `link`: what the other player costs, also between frames. */
const PARTS = ['steps', 'flashback', 'replay', 'link', 'view', 'sound', 'hud', 'rest'] as const;
type Part = typeof PARTS[number];
const WEATHER = {
  dry: { weather: 'clear', tyre: 'medium', forecast: [] },
  wet: { weather: 'heavyRain', tyre: 'wet', forecast: [] },
  turning: { weather: 'clear', tyre: 'medium', forecast: [{ at: .25, kind: 'lightRain' }, { at: .5, kind: 'heavyRain' }, { at: .75, kind: 'overcast' }] },
} as const;
const ROLES = ['alone', 'host', 'guest'] as const;
/** What every race goes through, each at a second of the race or as soon after it as it can happen. */
const PROGRAMME = 'camera@20 crash@40 mfd@60 camera@75 sc@110 camera@150 crash@170 red@230 camera@260 vsc@400 stall=300@420 hang=474@440 camera@450 crash@480';
/** The guest's link: 130 ms there and back, as between the user and his friend. */
const ROUTE = { delayMs: 50, jitterMs: 30, loss: .03, retransmitMs: 260 };

const { values: flags, positionals: [dir, ...wanted], tokens } = parseArgs({ allowPositionals: true, tokens: true, options: {
  laps: { type: 'string', default: '8' }, runs: { type: 'string', default: '3' }, run: { type: 'string' }, top: { type: 'string', default: '100' },
  time: { type: 'string' }, programme: { type: 'string', default: PROGRAMME }, minutes: { type: 'string', default: '60' }, pace: { type: 'boolean', default: false },
  draw: { type: 'string' }, size: { type: 'string', default: '960x540' }, quality: { type: 'string', default: 'high' }, profile: { type: 'boolean', default: false },
} });
interface Job { name: string; id: string; weather: keyof typeof WEATHER; seed: number; role: typeof ROLES[number] }
const jobs = wanted.map((job): Job => {
  const [id, weather = 'dry', seed = '1', role = 'alone'] = job.split(':');
  assert(hasLayout(id), `Unknown circuit ${id}`);
  assert(Object.hasOwn(WEATHER, weather), `${job}: weather is one of ${Object.keys(WEATHER)}`);
  assert((ROLES as readonly string[]).includes(role), `${job}: role is one of ${ROLES}`);
  return { name: [id, weather, seed, role].join('-') + (flags.draw ? `-${flags.draw}` : '') + (flags.pace ? '-paced' : ''), id, weather: weather as Job['weather'], seed: Number(seed), role: role as Job['role'] };
});
assert(!flags.draw || ['dawn', 'calls'].includes(flags.draw), '--draw is dawn or calls');
assert(dir && jobs.length, 'Pass an output directory and at least one circuit[:dry|wet|turning[:seed[:alone|host|guest]]]');
mkdirSync(dir, { recursive: true });

/** One race as it is kept: a value per frame in each column, notes and pauses of the collector by frame. */
interface Run {
  columns: Record<Part | 'time' | 'lap' | 'ms' | 'work' | 'step' | 'writes' | 'layouts' | 'uploadedKB' | 'created' | 'between', number[]>;
  steps: number[];
  notes: Record<number, string[]>;
  pauses: { frame: number; kind: string; ms: number }[];
  memory: { time: number; heapMB: number; outsideMB: number }[];
  loadMs: number; startMs: number; finishMs: number; digest: string;
}

const now = performance.now.bind(performance);
/** What this thread has worked (ms). Other programs on the machine do not show in it, as they do on the clock. */
const worked = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000; };

// ───────────────────────────── what a frame is made of ─────────────────────────────

/** Work of each part, without what it calls of another one, and the time that went by on the clock for all of them. */
const spent = PARTS.map(() => 0);
let passed = 0;
const REST = PARTS.indexOf('rest'), STEPS = PARTS.indexOf('steps'), LINK = PARTS.indexOf('link'), SOUND = PARTS.indexOf('sound');
let open = REST, since = 0, counting = false;
function enter(part: number) {
  const work = worked(), outer = open;
  spent[open] += work - since;
  since = work;
  open = part;
  return outer;
}
/** Counts what `task` does, as the main thread of the page would do it. */
function count(part: number, task: () => void) {
  const began = now();
  since = worked();
  open = part;
  counting = true;
  task();
  enter(REST);
  counting = false;
  const end = now();
  passed += end - began;
  return [began, end];
}
/** Books what a method takes under a part. */
function book(host: object, method: string, part: Part, { before, after }: { before?: (...args: any[]) => void; after?: () => void } = {}) {
  const methods = host as Record<string, (...args: unknown[]) => unknown>, inner = methods[method], index = PARTS.indexOf(part);
  assert(typeof inner === 'function', `${method}() is gone: moments.ts needs its new name`);
  methods[method] = function (this: unknown, ...args: unknown[]) {
    if (!counting) return inner.apply(this, args);
    before?.(...args);
    const outer = enter(index);
    try { return inner.apply(this, args); } finally { enter(outer); after?.(); }
  };
}
/** Single steps of the simulation, and what they had cost up to the last one. */
let stepMs: number[] = [], stepped = 0, longest = 0;
function stepDone() {
  const total = spent[STEPS] + (open === STEPS ? worked() - since : 0);
  stepMs.push(total - stepped);
  longest = Math.max(longest, total - stepped);
  stepped = total;
}
let notes: string[] = [];
const tell = (events: readonly GameEvent[]) => {
  const count = new Map<string, number>();
  for (const { type } of events) count.set(type, (count.get(type) ?? 0) + 1);
  for (const [type, n] of count) notes.push(n > 1 ? `${type} x${n}` : type);
};
book(SessionRuntime.prototype, 'simulate', 'steps');
book(SessionRuntime.prototype, 'afterStep', 'rest', { before: stepDone });
book(ClientSession.prototype, 'step', 'steps', { after: stepDone });
book(FlashbackBuffer.prototype, 'record', 'flashback');
book(ReplayRecorder.prototype, 'maybeRecord', 'replay');
for (const method of ['fillInputs', 'afterStep', 'forwardEvents']) book(HostSession.prototype, method, 'link');
book(ClientSession.prototype, 'renderFrame', 'link');
for (const method of ['update', 'handleEvents']) book(AudioEngine.prototype, method, 'sound');
book(HudLayer.prototype, 'update', 'hud');
book(HudLayer.prototype, 'handleEvents', 'hud', { before: tell });

// ───────────────────────────── the race ─────────────────────────────

function sessionOf({ id, weather, seed, role }: Job): SessionConfig {
  const racers = FILM_GRID.drivers.filter(driver => driver.teamId !== ''), sky = WEATHER[weather];
  // Players start in the middle of the field, where most happens around them.
  const seat = (i: number): PlayerIndex | -1 => i === 9 ? 0 : i === 10 && role !== 'alone' ? 1 : -1;
  return {
    mode: role === 'alone' ? 'grandPrix' : 'splitScreen', kind: 'race', layoutId: id, laps: Number(flags.laps), timeLimit: null, qualifyingLaps: 0,
    weather: sky.weather, dynamicWeather: false, forecast: [...sky.forecast], timeOfDay: (flags.time ?? getLayout(id).def.timeOfDay) as TimeOfDay, aiDifficulty: 85,
    players: racers.flatMap((driver, i) => seat(i) < 0 ? [] : [{ playerIndex: seat(i) as PlayerIndex, driverId: driver.id, teamId: driver.teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS, pitAssist: true } }]),
    grid: racers.map((driver, i) => ({ driverId: driver.id, teamId: driver.teamId, playerIndex: seat(i), startCompound: sky.tyre })),
    // With a stop for everybody, or a short race would see none.
    teams: FILM_GRID.teams, drivers: racers, rules: { ...DEFAULT_RULES, safetyCar: 'standard', redFlags: true, mandatoryPitStop: weather === 'dry' }, seed, ghost: null, objective: null,
  };
}

/** Turns a car in the middle of the field into the nearest wall. */
function crash({ cars }: WorldState) {
  const car = cars.find(c => c.playerIndex < 0 && c.status === 'running' && c.pit.phase === 'none' && c.phys.speed > 50 && c.timing.position > 4);
  if (!car) return false;
  const p = car.phys;
  p.yaw -= p.lateral >= 0 ? .8 : -.8;
  p.vx = Math.sin(p.yaw) * p.speed;
  p.vz = Math.cos(p.yaw) * p.speed;
  return true;
}

/** A view that shows nothing: the camera hangs behind the followed car, for the sound. */
function blindView(): RaceView {
  let eye = { x: 0, y: 0, z: 0 };
  return {
    render(frame, [view]) { const car = frame.cars.find(({ carId }) => carId === view.carId); if (car) eye = { x: car.x - 6 * Math.sin(car.yaw), y: car.y + 2, z: car.z - 6 * Math.cos(car.yaw) }; },
    getCameraPosition: () => eye, setRacingLine() {}, dispose() {},
  };
}

/** The race view of the game on a canvas that nobody sees, on Dawn or on a device that only takes the calls. Every call of the device and its queue is timed. */
async function drawnView(world: WorldState, settings: Settings) {
  const [width, height] = flags.size.split('x').map(Number), { device, errors } = flags.draw === 'dawn' ? await openDevice() : openMuteDevice();
  const format = 'rgba8unorm', gpu = { uploaded: 0, created: 0 };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { gpu: { getPreferredCanvasFormat: () => format } } });
  const timed = (host: object, method: string, count: (args: any[]) => string) => {
    const calls = host as Record<string, (...args: unknown[]) => unknown>, inner = calls[method].bind(host);
    calls[method] = (...args) => {
      const label = count(args), began = now(), result = inner(...args), ms = now() - began;
      if (ms > 1) notes.push(`${method}(${label}) ${ms.toFixed(1)} ms`);
      return result;
    };
  };
  const texture = device.createTexture.bind(device);
  for (const method of ['createBuffer', 'createTexture', 'createBindGroup', 'createShaderModule', 'createRenderPipeline', 'createComputePipeline', 'createRenderPipelineAsync', 'createComputePipelineAsync', 'createQuerySet']) {
    timed(device, method, ([descriptor]) => { gpu.created++; return descriptor?.label ?? ''; });
  }
  timed(device.queue, 'writeBuffer', ([buffer, , data, from = 0, size]) => { gpu.uploaded += size === undefined ? data.byteLength - from : size * (data.BYTES_PER_ELEMENT ?? 1); return buffer.label ?? ''; });
  timed(device.queue, 'writeTexture', ([target, data]) => { gpu.uploaded += data.byteLength; return target.texture.label ?? ''; });
  timed(device.queue, 'submit', () => '');
  let shown: GPUTexture | undefined;
  const context = {
    configure() {}, unconfigure() { shown?.destroy(); },
    getCurrentTexture() {
      if (shown?.width !== canvas.width || shown.height !== canvas.height) { shown?.destroy(); shown = texture({ size: [canvas.width, canvas.height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT }); }
      return shown;
    },
  };
  const canvas = { clientWidth: width, clientHeight: height, width, height, getContext: () => context };
  const own = { ...settings }, scene = await createRaceScene(device, canvas as unknown as HTMLCanvasElement, getLayout(world.config.layoutId), { ...sceneOptionsFor(world), settings: own });
  await device.queue.onSubmittedWorkDone();
  const view: RaceView = { ...scene, applySettings(next) { Object.assign(own, next); } };
  return { view, gpu, errors, done: () => device.queue.onSubmittedWorkDone(), building: () => scene.stats().building, close: () => device.destroy() };
}

const turn = () => new Promise<void>(resolve => setImmediate(resolve));

async function race(job: Job): Promise<Run> {
  installSeasonTracks();
  const root = openPage(), track = getLayout(job.id), config = sessionOf(job), settings: Settings = { ...DEFAULT_SETTINGS, quality: flags.quality as QualityLevel, showFps: true, musicSource: 'original', musicInRace: true };
  const columns = Object.fromEntries([...PARTS, 'time', 'lap', 'ms', 'work', 'step', 'writes', 'layouts', 'uploadedKB', 'created', 'between'].map(name => [name, [] as number[]])) as Run['columns'];
  const run: Run = { columns, steps: stepMs = [], notes: {}, pauses: [], memory: [], loadMs: 0, startMs: 0, finishMs: 0, digest: '' };
  const spans: number[] = [], collected: PerformanceEntry[] = [];
  new PerformanceObserver(list => collected.push(...list.getEntries())).observe({ entryTypes: ['gc'] });
  const profiler = flags.profile ? startProfile() : undefined, loading = worked();

  // The two computers of an online race run in this one process. Only the one the job names is counted.
  const net = job.role === 'alone' ? undefined : new LoopbackNetwork({ ...ROUTE, seed: job.seed }), ends = net?.pair();
  // As App does while the race view loads.
  if (job.role !== 'guest') await rehearse(config, track);
  const world = createWorld(config, track), drawn = flags.draw ? await drawnView(world, settings) : undefined;
  run.loadMs = worked() - loading;
  if (drawn) book(drawn.view, 'render', 'view');
  function computer(world: WorldState, view: RaceView, net: SessionNet | null, settings: Settings) {
    const audio = new AudioEngine(settings, { youtube: null }), input = new InputManager(settings);
    void audio.resume();
    audio.setMusicScene('session');
    const runtime = new SessionRuntime({ uiRoot: root, audio, input, settings: () => settings, quit() {}, openSettings() {}, toggleFullscreen() {}, fastForwardStarted() {} },
      world, { returnTo: net ? 'online' : 'main', weekendQueue: [], round: null, storyId: null }, track, view, net);
    runtime.autopilot = true;
    return { runtime, input };
  }
  const started = now(), hosting = job.role !== 'guest', quiet = { ...settings, musicInRace: false };
  const host = computer(world, hosting && drawn ? drawn.view : blindView(), ends ? { role: 'host', session: 1, players: [{ playerIndex: 1, name: 'Ann', transport: ends[0] }] } : null, hosting ? settings : quiet);
  const client = ends && new ClientSession(config, track, 1, 1, ends[1]);
  const guest = client && computer(client.world, !hosting && drawn ? drawn.view : blindView(), { role: 'client', client }, hosting ? quiet : settings);
  run.startMs = now() - started;
  const own = hosting ? host : guest!, other = hosting ? guest : host;
  /** Messages that wait for a page that hangs. */
  let waiting: (() => void)[] | undefined;
  if (ends) {
    const end: NetTransport = ends[hosting ? 0 : 1], handle = end.onMessage!;
    end.onMessage = (...message) => {
      // Each message is a task of its own between two frames.
      const task = () => {
        const before = spent[LINK];
        count(LINK, () => handle(...message));
        if (spent[LINK] - before > 2) notes.push(`message ${(spent[LINK] - before).toFixed(1)} ms`);
      };
      if (waiting) waiting.push(task); else task();
    };
  }

  const programme = flags.programme.split(' ').filter(entry => entry.includes('@')).map(entry => { const [what, at] = entry.split('@'), [name, value] = what.split('='); return { name, value, at: Number(at) }; });
  /** One entry of the programme. False when it cannot happen yet. */
  let hang = 0;
  const actions: InputAction[] = [];
  function happen({ name, value }: typeof programme[number]) {
    switch (name) {
      case 'crash': return crash(host.runtime.world);
      case 'yellow': case 'vsc': case 'sc': case 'red': return forceIncident(host.runtime.world, track, name);
      case 'camera': case 'mfd': actions.push({ playerIndex: 0, action: name } as InputAction); return true;
      case 'tier': own.runtime.applySettings({ ...settings, quality: value as QualityLevel }); return true;
      case 'scale': own.runtime.applySettings({ ...settings, graphics: { ...settings.graphics, scale: value } }); return true;
      case 'stall': net?.stall(Number(value)); return true;
      case 'hang': hang = Number(value) / 1000; return true;
      default: throw Error(`Unknown entry ${name} in --programme`);
    }
  }

  const hash = createHash('sha1'), began = now();
  let hashed = 0;
  for (let frame = 0; !host.runtime.fastForwarding && !host.runtime.isOver() && frame < Number(flags.minutes) * 60 * HZ; frame++) {
    const { session, weather } = own.runtime.world, was = { mode: session.control.mode, phase: session.phase, sky: weather.kind };
    if (flags.pace) while (now() < began + 1000 * frame / HZ) await (began + 1000 * frame / HZ - now() > 2 ? new Promise(resolve => setTimeout(resolve, 1)) : turn());
    else if (frame % 30 === 0) await turn();
    for (let i = 0; i < programme.length; i++) if (host.runtime.world.time >= programme[i].at && happen(programme[i])) { const [{ name, value }] = programme.splice(i--, 1); notes.push(`[${name}${value ? ` ${value}` : ''}]`); }
    const slices = Math.max(1, Math.round(hang * HZ)), dt = slices / HZ;
    hang = 0;
    if (slices > 1) waiting = [];
    for (let slice = 0; slice < slices; slice++) {
      count(SOUND, () => advance(1000 / HZ));
      net?.advance(1000 / HZ);
      if (other) { other.input.update(1 / HZ); other.runtime.frame(1 / HZ, HZ, []); }
    }
    const late = waiting ?? [];
    waiting = undefined;
    for (const task of late) task();

    const before = { ...work, uploaded: drawn?.gpu.uploaded ?? 0, created: drawn?.gpu.created ?? 0 };
    spans.push(...count(REST, () => {
      own.input.update(Math.min(.1, dt));
      own.runtime.frame(Math.min(.1, dt), HZ, actions.splice(0), [], { simDt: dt });
    }));

    // What the messages and the timers since the last frame took is in `spent` too.
    const { session: s, weather: sky, time, cars } = own.runtime.world;
    PARTS.forEach((part, i) => { columns[part].push(spent[i]); spent[i] = 0; });
    columns.time.push(time);
    columns.lap.push(s.leaderLap);
    columns.ms.push(passed);
    passed = 0;
    columns.work.push(PARTS.reduce((sum, part) => sum + columns[part].at(-1)!, 0));
    columns.step.push(longest);
    longest = stepped = 0;
    columns.writes.push(work.writes - before.writes + work.nodes - before.nodes);
    columns.layouts.push(work.layouts - before.layouts);
    columns.uploadedKB.push(((drawn?.gpu.uploaded ?? 0) - before.uploaded) / 1024);
    columns.created.push((drawn?.gpu.created ?? 0) - before.created);
    if (s.control.mode !== was.mode) notes.push(`${was.mode} -> ${s.control.mode}`);
    if (s.phase !== was.phase) notes.push(`${was.phase} -> ${s.phase}`);
    if (sky.kind !== was.sky) notes.push(`${was.sky} -> ${sky.kind}`);
    let blocked = 0;
    if (drawn) {
      // Between two frames the renderer may be building another one: the most it works at a time.
      let idle = false;
      void drawn.done().then(() => { idle = true; });
      for (let last = worked(); !idle;) { await turn(); const time = worked(); blocked = Math.max(blocked, time - last); last = time; }
    }
    columns.between.push(blocked);
    if (notes.length) run.notes[frame] = notes;
    notes = [];
    if (time >= hashed + 1) {
      hashed = Math.floor(time);
      hash.update(JSON.stringify([time, s.control.mode, s.phase, cars.map(({ phys: p, status, timing, pit }) => [p.x, p.y, p.z, p.vx, p.vz, p.yaw, p.damage, p.tire.compound, p.tire.wear, status, timing.lap, timing.position, pit.phase])]));
      if (hashed % 10 === 0) { const { heapUsed, external } = process.memoryUsage(); run.memory.push({ time, heapMB: heapUsed / 2 ** 20, outsideMB: external / 2 ** 20 }); }
    }
  }
  await turn();
  profiler?.stop(job, columns, spans);
  // The rest of the race behind the App's curtain, in one go: the page's clock stands still.
  while (!host.runtime.isOver() && Number(flags.minutes) >= 60) host.runtime.frame(1 / HZ, HZ, []);
  const finish = now(), outcome = own.runtime.finish();
  run.finishMs = now() - finish;
  run.digest = hash.update(JSON.stringify(outcome.result)).digest('hex').slice(0, 12);
  for (const { startTime, duration, detail } of collected as (PerformanceEntry & { detail: { kind: number } })[]) {
    let from = 0, to = spans.length / 2;
    while (from < to) { const middle = from + to >> 1; if (spans[2 * middle + 1] <= startTime) from = middle + 1; else to = middle; }
    if (from < spans.length / 2) run.pauses.push({ frame: from, kind: { 1: 'minor', 4: 'major', 8: 'marking', 16: 'weak' }[detail.kind] ?? `kind ${detail.kind}`, ms: duration });
  }
  own.runtime.dispose();
  if (drawn) { for (const error of new Set(drawn.errors)) console.error(error); drawn.close(); }
  return run;
}

// ───────────────────────────── which functions ─────────────────────────────

/** The functions behind the dearest frames of this run, by V8's sampling profiler. The profile itself opens in the browser's DevTools. */
function startProfile() {
  const session = new Session();
  session.connect();
  const ask = <T>(method: string, params?: object) => { let answer!: T; session.post(method, params, (error, result) => { if (error) throw error; answer = result as T; }); return answer; };
  ask('Profiler.enable');
  ask('Profiler.setSamplingInterval', { interval: 100 });
  ask('Profiler.start');
  // The profiler has a clock of its own: a function that shows in both ties them together.
  const marked = now();
  (function clockMark() { while (now() < marked + 20); })();
  return {
    stop({ name }: Job, { work, between }: Run['columns'], spans: number[]) {
      const { profile } = ask<{ profile: Profiler.Profile }>('Profiler.stop'), { nodes, samples = [], timeDeltas = [] } = profile;
      writeFileSync(join(dir, `${name}.cpuprofile`), JSON.stringify(profile));
      const times: number[] = [], byId = new Map(nodes.map(node => [node.id, node])), parents = new Map(nodes.flatMap(node => (node.children ?? []).map(child => [child, node.id] as const)));
      const end = timeDeltas.reduce((time, delta) => { times.push((time + delta) / 1000); return time + delta; }, profile.startTime), seconds = (to: number) => ((to - profile.startTime) / 1e6).toFixed();
      if (end - profile.startTime < .9 * (profile.endTime - profile.startTime)) console.error(`the profile holds ${seconds(end)} of ${seconds(profile.endTime)} s: the machine was too busy for the sampler`);
      const mark = samples.findIndex(id => byId.get(id)!.callFrame.functionName === 'clockMark'), offset = marked - times[mark];
      const windows = work.flatMap((ms, i) => [{ name: `frame ${i}`, ms, from: spans[2 * i], to: spans[2 * i + 1] }, { name: `after frame ${i}`, ms: between[i], from: spans[2 * i + 1], to: spans[2 * i + 2] ?? Infinity }]);
      const lines: string[] = [];
      for (const { name, ms, from, to } of windows.sort((a, b) => b.ms - a.ms).slice(0, 60)) {
        const inside = new Map<number, number>();
        for (let i = 0; i < samples.length - 1; i++) {
          const time = times[i] + offset;
          if (time < from) continue;
          if (time > to) break;
          for (let id: number | undefined = samples[i]; id !== undefined; id = parents.get(id)) inside.set(id, (inside.get(id) ?? 0) + timeDeltas[i + 1] / 1000);
        }
        lines.push(`${name}: ${ms.toFixed(1)} ms`);
        const show = (id: number, depth: number) => {
          let node = byId.get(id)!, path = node.callFrame.functionName || '(anonymous)';
          // A chain in which nothing else costs anything is one line.
          for (;;) {
            const dear = (node.children ?? []).filter(child => (inside.get(child) ?? 0) > .3);
            const only = dear.length === 1 && inside.get(dear[0])! > .85 * inside.get(node.id)! ? byId.get(dear[0])! : undefined;
            if (!only) break;
            node = only;
            path += ` > ${node.callFrame.functionName || '(anonymous)'}`;
          }
          lines.push(`${'  '.repeat(depth + 1)}${inside.get(id)!.toFixed(1)} ${path}`);
          for (const child of (node.children ?? []).filter(child => (inside.get(child) ?? 0) > Math.max(.3, .04 * ms)).sort((a, b) => inside.get(b)! - inside.get(a)!)) show(child, depth + 1);
        };
        for (const { id } of nodes) if (parents.get(id) === undefined && inside.has(id)) show(id, 0);
      }
      writeFileSync(join(dir, `${name}.functions.txt`), lines.join('\n') + '\n');
    },
  };
}

// ───────────────────────────── the table ─────────────────────────────

const at = (sorted: number[], share: number) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
const ascending = (values: number[]) => values.toSorted((a, b) => a - b);
const median = (values: number[]) => at(ascending(values), .5);
const row = (name: string, values: number[]) => {
  const sorted = ascending(values), over = (ms: number) => String(values.filter(value => value > ms).length).padStart(6);
  return [name.padEnd(34), ...[.5, .9, .99, .999, 1].map(share => at(sorted, share).toFixed(2).padStart(8)), over(4), over(8), over(16.7)].join(' ');
};

/** Runs of the same race have the same frames: what the machine and the collector did meanwhile is gone from the least of them, and what the race does stays. */
function report() {
  const lines: string[] = [], dearest: { ms: number; text: string }[] = [];
  for (const { name } of jobs) {
    const runs = readdirSync(dir).filter(file => file.startsWith(`${name}.run`) && file.endsWith('.json')).map(file => JSON.parse(readFileSync(join(dir, file), 'utf8')) as Run);
    assert(runs.length, `No run of ${name} in ${dir}`);
    const [first] = runs, count = first.columns.ms.length, frames = Array.from({ length: count }, (_, i) => i);
    const best = frames.map(i => runs.reduce((least, { columns }, r) => columns.work[i] < runs[least].columns.work[i] ? r : least, 0)), least = frames.map(i => runs[best[i]].columns.work[i]), middle = frames.map(i => median(runs.map(({ columns }) => columns.ms[i])));
    lines.push('', `${name}: ${runs.length} runs of ${count} frames, ${(first.columns.time.at(-1)! / 60).toFixed(1)} min, results ${[...new Set(runs.map(({ digest }) => digest))]}`,
      `${'ms'.padEnd(34)} ${['p50', 'p90', 'p99', 'p99.9', 'most', '>4', '>8', '>16.7'].map((head, i) => head.padStart(i < 5 ? 8 : 6)).join(' ')}`,
      row('frame on the clock, median run', middle), row('frame, work of the least run', least),
      ...PARTS.map(part => row(`  ${part}`, frames.map(i => Math.min(...runs.map(({ columns }) => columns[part][i]))))),
      ...(flags.draw ? [row('between two frames, at a time', first.columns.between)] : []),
      row('one step', first.steps.map((_, i) => Math.min(...runs.map(({ steps }) => steps[i] ?? Infinity)))));
    const pauses = runs.flatMap(({ pauses }) => pauses);
    for (const kind of new Set(pauses.map(pause => pause.kind))) lines.push(row(`GC ${kind}, ${(pauses.filter(pause => pause.kind === kind).length / runs.length).toFixed(0)} a race`, pauses.filter(pause => pause.kind === kind).map(({ ms }) => ms)));
    lines.push(`${flags.draw ? `loading ${(median(runs.map(({ loadMs }) => loadMs)) / 1000).toFixed(1)} s of work, ` : ''}start of the session ${median(runs.map(({ startMs }) => startMs)).toFixed(0)} ms, end ${median(runs.map(({ finishMs }) => finishMs)).toFixed(0)} ms; heap ${Math.max(...first.memory.map(({ heapMB }) => heapMB)).toFixed(0)} MB, outside it ${Math.max(...first.memory.map(({ outsideMB }) => outsideMB)).toFixed(0)} MB; `
      + `page: ${Math.max(...first.columns.writes)} writes and ${Math.max(...first.columns.layouts)} layouts in one frame at most`);
    const kinds = new Map<string, number[]>();
    for (const [frame, list] of Object.entries(first.notes)) for (const kind of new Set(list.map(note => note.replace(/ x\d+$| ?[\d.]+ ms.*$/, '')))) kinds.set(kind, [...kinds.get(kind) ?? [], least[Number(frame)]]);
    lines.push('what happened                      times  median    most', ...Array.from(kinds, ([kind, ms]) => ({ kind, ms, most: Math.max(...ms) })).sort((a, b) => b.most - a.most).slice(0, 25)
      .map(({ kind, ms, most }) => `  ${kind.slice(0, 32).padEnd(32)} ${String(ms.length).padStart(5)} ${median(ms).toFixed(2).padStart(7)} ${most.toFixed(2).padStart(7)}`));
    // A race view that is being built works between the frames, and not after the same ones in every run: those of the first run count.
    const most = Number(flags.top), { between, time } = first.columns;
    for (const i of frames.toSorted((a, b) => between[b] - between[a]).slice(0, most)) if (between[i] > 4) dearest.push({ ms: between[i], text: `${between[i].toFixed(1).padStart(6)}      -  ${name} ${time[i].toFixed(1)} s, between frame ${i} and the next` });
    for (const i of frames.toSorted((a, b) => least[b] - least[a]).slice(0, most)) {
      const { columns } = runs[best[i]], shares = PARTS.filter(part => columns[part][i] > .05 * least[i]).sort((a, b) => columns[b][i] - columns[a][i]).map(part => `${part} ${columns[part][i].toFixed(1)}`);
      dearest.push({ ms: least[i], text: `${least[i].toFixed(1).padStart(6)} ${middle[i].toFixed(1).padStart(6)}  ${name} ${columns.time[i].toFixed(1)} s, lap ${columns.lap[i]}, frame ${i}: ${shares.join(', ')} | ${(first.notes[i] ?? []).join(', ') || '-'}` });
    }
  }
  lines.push('', `The ${flags.top} dearest moments: work in ms of the least run, then ms on the clock of the median run`, ...dearest.sort((a, b) => b.ms - a.ms).slice(0, Number(flags.top)).map(({ text }) => text));
  const text = lines.join('\n') + '\n';
  writeFileSync(join(dir, 'moments.txt'), text);
  console.log(text);
}

if (flags.run !== undefined) {
  assert(jobs.length === 1, '--run is for one job');
  const run = await race(jobs[0]), file = join(dir, `${jobs[0].name}.run${flags.run}.json`);
  writeFileSync(file, JSON.stringify(run, (_, value) => typeof value === 'number' ? Math.round(value * 1000) / 1000 : value));
  console.log(`${jobs[0].name} run ${flags.run}: ${run.columns.ms.length} frames, dearest ${Math.max(...run.columns.work).toFixed(1)} ms of work, result ${run.digest}`);
  process.exit(0);
}
// Each run is a process of its own: the first crash of a race is also the first that its code has ever run.
const options = tokens.flatMap(token => token.kind === 'option' ? [token.value === undefined ? token.rawName : `${token.rawName}=${token.value}`] : []);
for (let run = 1; run <= Number(flags.runs); run++) for (const job of wanted) {
  const { status } = spawnSync(process.execPath, [process.argv[1], dir, job, ...options, `--run=${run}`], { stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}
report();
