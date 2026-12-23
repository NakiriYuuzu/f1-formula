/** The real race view (createRaceScene) on a headless race: PNG, GPU time per pass, draws, triangles, memory. See README.md. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { PNG } from 'pngjs';
import { sceneOptionsFor } from '../../../src/app/sceneCars';
import { DEFAULT_RULES, DEFAULT_SETTINGS, SIM_DT } from '../../../src/core/defaults';
import type { CameraMode, ControlInput, RenderFrame, SessionConfig, Settings, TimeOfDay, ViewSpec, WeatherKind } from '../../../src/core/types';
import { FILM_GRID } from '../../../src/data/filmGrid';
import { getLayout, hasLayout } from '../../../src/data/tracks';
import { buildRenderFrame, createWorld, requestPit, stepWorld } from '../../../src/race/index';
import { CameraRig } from '../../../src/render/cameras';
import { createRaceScene } from '../../../src/supernova/racing';
import { installSeasonTracks } from '../../../src/supernova/seasonTracks';
import { poseAt, projectToTrack } from '../../../src/track/project';
import { openDevice } from './dawn';
import { meter, type PassSample } from './meter';

const TIMES: TimeOfDay[] = ['day', 'dusk', 'night'];
const START_TYRES = { clear: 'medium', overcast: 'medium', lightRain: 'inter', heavyRain: 'wet' } as const;
const CAMERAS = ['chase', 'chaseFar', 'tcam', 'cockpit', 'nose', 'tv', 'trackside', 'close', 'aerial'];
const SKYWARD = /^sky(\d+)$/;
/** From here to there: metres into the lap, metres right of the middle of the road, metres above it. */
const STAND = /^s(\d+)_(-?[\d.]+)_([\d.]+)_to(\d+)_(-?[\d.]+)_([\d.]+)(?:_(\d+))?$/;
/** Frames drawn before the picture is taken: spray, damped cameras and the GPU clock settle. A crash takes as many as it is old. */
const WARM = 60;
/** Mistakes the AI does not make, by the real physics without driving aids. They begin at the moment, STUNT seconds before the first frame. */
const STUNTS: Record<string, Partial<ControlInput>> = { lock: { brake: 1 }, slide: { throttle: 1, steer: .55 }, off: { throttle: .35, steer: .16 }, crash: { throttle: 1, steer: .12 } };
const STUNT = .7;
/** A crash is recorded from so many frames before the first hit harder than this. */
const BEFORE = 20, HIT = 2500;
/** The AI takes a crashed car back after so many seconds, and race control follows. */
const GIVEN_BACK = 2;
/** Frames that the view knows of when it draws its first one, as after a jump in a replay. Spray hangs in the air for seconds: without them it would begin at a straight wall. */
const PAST = 300;
/** More frames than this after a crash are not drawn: the view jumps to the last `WARM`. */
const PLAYED = 700;
/** Grid slot of the followed car, from 0: cars ahead of it and behind it. */
const FOLLOWED = 9;

const BASELINE = ['spa', 'monaco', 'monza', 'silverstone', 'las-vegas:night', 'yas-marina:dusk', 'suzuka', 'zandvoort'].flatMap(place => {
  const [id, time = 'day'] = place.split(':');
  return ['clear', 'heavyRain'].flatMap(weather => ['chase', 'trackside', 'aerial'].map(camera => `${id}:${time}:${weather}:${camera}`));
});

// The season this checkout plays. Everything the harness assumes about the game's rules is in these lines and session().
installSeasonTracks();
const { teams } = FILM_GRID, racers = FILM_GRID.drivers.filter(d => d.teamId !== '');

function session(layoutId: string, timeOfDay: TimeOfDay, weather: WeatherKind, count: number, safetyCar: 'off' | 'normal'): SessionConfig {
  const field = racers.filter(d => d.id !== flags.follow).slice(0, count - 1);
  field.splice(FOLLOWED, 0, racers.find(d => d.id === flags.follow)!); // the end of a shorter grid
  return {
    mode: 'grandPrix', kind: 'race', layoutId, laps: 5, timeLimit: null, qualifyingLaps: 0, weather, dynamicWeather: false, timeOfDay,
    aiDifficulty: 85, players: [], teams, drivers: racers, rules: { ...DEFAULT_RULES, safetyCar },
    grid: field.map(d => ({ driverId: d.id, teamId: d.teamId, playerIndex: -1, startCompound: START_TYRES[weather] })),
    seed: 20251, ghost: null, objective: null,
  };
}

const { values: flags, positionals: [dir, ...wanted] } = parseArgs({ allowPositionals: true, options: {
  size: { type: 'string', default: '2560x1440' }, cars: { type: 'string', default: String(racers.length) }, follow: { type: 'string', default: 'hayes' },
  views: { type: 'string', default: '1' }, settings: { type: 'string', default: '{}' }, guests: { type: 'boolean', default: false }, wetness: { type: 'string' }, control: { type: 'string', default: '{}' }, damage: { type: 'string', default: '{}' }, runs: { type: 'string', default: '3' }, frames: { type: 'string', default: '60' }, strip: { type: 'string', default: '0' },
} });
const [width, height] = flags.size.split('x').map(Number);
const cars = Number(flags.cars), views = Number(flags.views), runs = Number(flags.runs), frames = Number(flags.frames), strip = Number(flags.strip);
const settings: Settings = { ...DEFAULT_SETTINGS, ...JSON.parse(flags.settings) };
assert(width > 0 && height > 0, '--size is WIDTHxHEIGHT');
assert(cars >= 1 && cars <= racers.length, `--cars is 1 to ${racers.length}`);
assert(racers.some(d => d.id === flags.follow), `--follow is one of ${racers.map(d => d.id)}`);
assert([1, 2, 4].includes(views) && cars >= views, '--views is 1, 2 or 4, with at least as many cars');
assert(runs >= 1 && frames >= 1, '--runs and --frames are at least 1');
assert(strip >= 0 && strip <= frames + 1, '--strip is at most one more than --frames');

const jobs = wanted.flatMap(job => job === 'baseline' ? BASELINE : [job]).map(name => {
  const [id, time, weather = 'clear', camera = 'chase', moment = '28s'] = name.split(':');
  assert(hasLayout(id), `Unknown circuit ${id}`);
  const clock = /^(\d+)h(\d\d)$/.exec(time ?? '');
  const hour = clock ? Number(clock[1]) + Number(clock[2]) / 60 : undefined;
  const timeOfDay = (clock ? 'day' : time || getLayout(id).def.timeOfDay) as TimeOfDay;
  assert(TIMES.includes(timeOfDay), `${name}: time is one of ${TIMES}, or a local time like 20h45`);
  assert(Object.hasOwn(START_TYRES, weather), `${name}: weather is one of ${Object.keys(START_TYRES)}`);
  assert(CAMERAS.includes(camera) || SKYWARD.test(camera) || STAND.test(camera), `${name}: camera is one of ${CAMERAS}, sky and a compass bearing like sky270, or a place like s1200_8_2_to1230_-4_1`);
  assert(/^(\d+(\.\d+)?[sm](\+\w+(@[\d.]+)?)?|lights|pit)$/.test(moment), `${name}: moment is seconds into the race (28s), metres into the lap (1200m), lights or pit`);
  const [, stunt] = moment.split(/[+@]/);
  assert(!stunt || STUNTS[stunt], `${name}: after a + comes one of ${Object.keys(STUNTS)}`);
  return { name: [id, clock ? time : timeOfDay, weather, camera, moment].join(':'), id, timeOfDay, hour, weather: weather as WeatherKind, camera, moment };
});
assert(dir && jobs.length, 'Pass an output directory and at least one circuit[:time[:weather[:camera[:moment]]]], or baseline');
mkdirSync(dir, { recursive: true });

// Cameras the game does not have, for looking at the surroundings. The rig still follows the car, then the camera moves off.
const update = CameraRig.prototype.update;
CameraRig.prototype.update = function (mode, lookBack, carId, target, aspect, dt, context) {
  const bearing = SKYWARD.exec(mode)?.[1], stand = STAND.exec(mode);
  const extra = ['aerial', 'trackside', 'close'].includes(mode) || bearing || stand;
  update.call(this, extra ? 'chase' : mode, lookBack, carId, target, aspect, dt, context);
  const { camera } = this, { track } = context;
  if (!extra || !target || !track) return;
  camera.up.set(0, 1, 0);
  if (stand) {
    const [s, side, up, to, across, height] = stand.slice(1).map(Number), eye = poseAt(track, s, side), aim = poseAt(track, to, across);
    camera.position.set(eye.x, eye.y + up, eye.z);
    camera.lookAt(aim.x, aim.y + height, aim.z);
    camera.near = .2;
  } else if (bearing) {
    // 40 m above the car, looking 13 degrees up.
    const angle = Number(bearing) * Math.PI / 180;
    camera.position.set(target.x, target.y + 40, target.z);
    camera.lookAt(target.x + Math.sin(angle), camera.position.y + .23, target.z - Math.cos(angle));
    camera.near = .5;
  } else if ((mode as string) === 'aerial') {
    const sin = Math.sin(target.yaw), cos = Math.cos(target.yaw);
    camera.position.set(target.x - 230 * sin + 90 * cos, target.y + 130, target.z - 230 * cos - 90 * sin);
    camera.lookAt(target.x + 120 * sin, target.y, target.z + 120 * cos);
    camera.near = 2;
  } else if ((mode as string) === 'close') {
    // A photographer's look at the paint: 3.4 m from the left front of the car.
    const sin = Math.sin(target.yaw), cos = Math.cos(target.yaw);
    camera.position.set(target.x + 2.1 * cos + 3.9 * sin, target.y + 1.15, target.z - 2.1 * sin + 3.9 * cos);
    camera.lookAt(target.x + .15 * cos + .6 * sin, target.y + .42, target.z - .15 * sin + .6 * cos);
    camera.near = .1;
  } else {
    // Eye level inside the right-hand barrier, 16 m ahead of the car and looking back at it.
    const { s, index } = projectToTrack(track, target.x, target.z, undefined, target.y);
    const stand = poseAt(track, s + 16, track.halfWidth[index] + Math.min(4, track.runoffRight[index] - 1));
    camera.position.set(stand.x, stand.y + 1.8, stand.z);
    camera.lookAt(target.x, target.y + 1.5, target.z);
    camera.near = .2;
  }
  camera.fov = bearing ? 65 : Number(stand?.[7] ?? 55);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
};

const { adapter, device, errors } = await openDevice();
const rawTexture = device.createTexture.bind(device), rawBuffer = device.createBuffer.bind(device);
const gpu = meter(device);
const format = 'rgba8unorm';
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { gpu: { getPreferredCanvasFormat: () => format } } });
Object.assign(globalThis, { devicePixelRatio: 1 });

/** A canvas whose WebGPU context hands out one texture that can be read back. */
function screen() {
  let texture: GPUTexture | undefined;
  let usage = 0;
  const context = {
    configure(c: GPUCanvasConfiguration) { usage = (c.usage ?? GPUTextureUsage.RENDER_ATTACHMENT) | GPUTextureUsage.COPY_SRC; },
    unconfigure() { texture?.destroy(); },
    getCurrentTexture() {
      if (texture?.width !== canvas.width || texture.height !== canvas.height) {
        texture?.destroy();
        texture = rawTexture({ size: [canvas.width, canvas.height], format, usage });
      }
      return texture;
    },
  };
  const canvas = { clientWidth: width, clientHeight: height, width, height, getContext: () => context };
  async function read() {
    const image = context.getCurrentTexture(), { width, height } = image, bytesPerRow = Math.ceil(width / 64) * 256;
    const buffer = rawBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: image }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const mapped = Buffer.from(buffer.getMappedRange()), png = new PNG({ width, height });
    for (let y = 0; y < height; y++) mapped.copy(png.data, 4 * y * width, y * bytesPerRow, y * bytesPerRow + 4 * width);
    // The game's canvas is opaque. Alpha left by alpha-to-coverage would make fences and leaves look pale in a viewer.
    for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255;
    buffer.destroy();
    return png;
  }
  return { canvas: canvas as unknown as HTMLCanvasElement, read };
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b), half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}
const round = (n: number) => +n.toFixed(3);

/** A ghost beside the followed car and the safety car ahead of it. */
function invite(frame: RenderFrame, track: ReturnType<typeof getLayout>, target: number) {
  const car = frame.cars.find(c => c.carId === target)!;
  const { s } = projectToTrack(track, car.x, car.z, undefined, car.y);
  frame.cars.push({ ...car, ...poseAt(track, s + 5, 3.4), carId: -1, ghost: true });
  frame.safetyCar = { ...poseAt(track, s + 13, -2.5), speed: car.speed, wheelSpin: car.wheelSpin, lightsOn: true };
}

/** Runs the race up to the moment and records the frames to draw. Cameras and runs share one recording. */
function record({ id, timeOfDay, weather, moment: when }: typeof jobs[number]) {
  const [moment, stunt, after = '1.7'] = when.split(/[+@]/), crash = stunt === 'crash';
  const track = getLayout(id);
  const world = createWorld(session(id, timeOfDay, weather, cars, stunt === 'crash' ? 'normal' : 'off'), track);
  const input = { throttle: 0, brake: 0, steer: 0, shiftUp: false, shiftDown: false, drsPressed: false, ersCycle: false, limiterToggle: false, overtakeHeld: false, ...STUNTS[stunt] };
  const target = world.cars[Math.min(FOLLOWED, cars - 1)].id;
  const shot = () => {
    const frame = structuredClone(buildRenderFrame(world, track));
    if (flags.guests) invite(frame, track, target);
    // The rain has stopped, and this much of the water is left.
    if (flags.wetness) Object.assign(frame.weather, { kind: 'overcast', rain: 0, wetness: Number(flags.wetness) });
    if (flags.control !== '{}') frame.raceControl = { ...frame.raceControl!, ...JSON.parse(flags.control) };
    if (flags.damage !== '{}') Object.assign(frame.cars.find(c => c.carId === target)!.damage, JSON.parse(flags.damage));
    return frame;
  };
  const recorded: RenderFrame[] = [];
  let steps = 0, most = 2 * PAST;
  const step = () => {
    stepWorld(world, track, [input], SIM_DT);
    world.events.length = 0;
    if (++steps % 2 === 0) recorded.push(shot());
    if (recorded.length > most) recorded.splice(0, PAST);
  };
  const value = parseFloat(moment);
  const until = (reached: (frame: RenderFrame) => boolean) => {
    for (let i = 0; !reached(buildRenderFrame(world, track)); i++) {
      assert(i < 900 / SIM_DT, `The race did not reach ${moment} in 900 s`);
      step();
    }
  };
  if (moment === 'lights') until(({ startLights }) => startLights.lit === 3);
  else if (moment === 'pit') {
    requestPit(world, target, 'hard');
    until(({ cars }) => cars.find(car => car.carId === target)?.pitService !== undefined);
  }
  else if (moment.endsWith('s')) for (let i = Math.round(value / SIM_DT); i > 0; i--) step();
  else {
    assert(value < track.length, `${id} is ${Math.round(track.length)} m long`);
    until(frame => {
      const car = frame.cars.find(c => c.carId === target)!;
      const beyond = projectToTrack(track, car.x, car.z, undefined, car.y).s - value;
      return (beyond + track.length) % track.length < 5;
    });
  }
  if (stunt) {
    const car = world.cars.find(c => c.id === target)!;
    car.playerIndex = 0;
    car.assists = { ...car.assists, steering: false, braking: 'off', abs: false, traction: 'off', gearbox: 'auto' };
    if (!crash) for (let i = Math.round(STUNT / SIM_DT); i > 0; i--) step();
  }
  const begun = steps;
  if (crash) {
    const hit = () => recorded.at(-1)!.cars.find(c => c.carId === target)!.impact > HIT;
    do {
      assert(steps < begun + 20 / SIM_DT, 'The car did not hit anything in 20 s');
      step();
      step();
    } while (!hit());
    Object.assign(input, { throttle: 0, steer: 0, brake: .3 });
  }
  most = Infinity;
  const before = crash ? BEFORE : 0;
  recorded.splice(0, recorded.length - PAST - before);
  const known = recorded.length - before, warm = known + (crash ? before + Math.round(Number(after) * 60) : WARM);
  const from = warm - known > PLAYED ? warm - WARM : known;
  while (recorded.length < warm + frames) {
    if (crash && recorded.length === known + before + GIVEN_BACK * 60) world.cars.find(c => c.id === target)!.playerIndex = -1;
    step();
    step();
  }
  const shown = recorded[warm - 1].cars.find(c => c.carId === target)!, spot = projectToTrack(track, shown.x, shown.z, undefined, shown.y);
  if (crash) console.log(`${id} ${when}: the car is ${Math.round(spot.s)} m into the lap, ${spot.lateral.toFixed(1)} m right of the middle, ${shown.visible ? '' : 'out of the race, '}race control ${world.session.control.mode}`);
  const others = world.cars.filter(c => c.id !== target).map(c => c.id);
  const options = { ...sceneOptionsFor(world), ...(flags.guests && { ghost: true }) };
  return { track, options, followed: [target, ...others].slice(0, views), recorded, warm, from };
}
const recordings = new Map<string, ReturnType<typeof record>>();

async function measure(job: typeof jobs[number]) {
  const key = [job.id, job.timeOfDay, job.weather, job.moment].join(':');
  const race = recordings.get(key) ?? record(job);
  recordings.set(key, race);
  const started = performance.now();
  const display = screen();
  const scene = await createRaceScene(device, display.canvas, race.track, { ...race.options, settings: { ...settings } },
    { dynamicResolution: false, hour: job.hour });
  await device.queue.onSubmittedWorkDone();
  const loadMs = performance.now() - started;
  const list: ViewSpec[] = race.followed.map((carId, i) => ({
    carId, camera: job.camera as CameraMode, lookBack: false, viewport: views === 4 ? { x: i % 2 / 2, y: (i >> 1) / 2, w: .5, h: .5 } : { x: i / views, y: 0, w: 1 / views, h: 1 },
  }));
  const cpu: number[] = [], samples: PassSample[][] = [];
  let image!: PNG;
  const { from } = race, began = race.recorded[0].time;
  scene.remember(time => time < began ? null : race.recorded[Math.min(race.recorded.length - 1, Math.round((time - began) * 60))]);
  for (const [n, frame] of race.recorded.entries()) {
    if (n < from) continue;
    gpu.begin();
    const before = performance.now();
    scene.render(frame, list, 1 / 60);
    const after = performance.now();
    const sample = await gpu.end();
    if (n === race.warm - 1) image = await display.read();
    const place = n - race.warm + 1;
    if (place >= 0 && place < strip) writeFileSync(join(dir, `${job.name.replaceAll(':', '-')}.f${String(place).padStart(2, '0')}.png`), PNG.sync.write(await display.read()));
    if (n < race.warm) continue;
    cpu.push(after - before);
    samples.push(sample);
  }
  const memory = gpu.memory();
  scene.dispose();
  const labels = [...new Set(samples.flat().map(pass => pass.label))];
  const sum = (sample: PassSample[], label: string, key: 'ms' | 'draws' | 'triangles' | 'indirect') =>
    sample.reduce((total, pass) => total + (pass.label === label ? pass[key] : 0), 0);
  return {
    image: PNG.sync.write(image), pixels: `${image.width}x${image.height}`, digest: createHash('sha1').update(image.data).digest('hex'), memory, loadMs, cpuMs: median(cpu), leakedMB: gpu.memory().megabytes.total,
    gpuMs: new Map([['frame', samples.map(s => Math.max(...s.map(p => p.end)))],
      ...labels.map((label): [string, number[]] => [label, samples.map(s => sum(s, label, 'ms'))])]),
    passes: Object.fromEntries(labels.map(label => {
      const last = samples.at(-1)!, indirect = sum(last, label, 'indirect');
      return [label, { draws: sum(last, label, 'draws'), triangles: Math.round(sum(last, label, 'triangles')), ...(indirect && { indirect }) }];
    })),
  };
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const report = {
  commit: git('rev-parse', '--short', 'HEAD'), modified: git('status', '--porcelain') !== '', date: new Date().toISOString(),
  gpu: `${adapter.info.vendor} ${adapter.info.architecture} ${adapter.info.description}`.trim(), size: flags.size, cars, follow: flags.follow, views, settings: flags.settings, guests: flags.guests, wetness: flags.wetness, control: flags.control, damage: flags.damage, runs, frames,
  machineLoad: [loadavg()[0]] as number[], jobs: [] as unknown[],
};
const results = jobs.map(() => [] as Omit<Awaited<ReturnType<typeof measure>>, 'image'>[]);
let failed = false;
// Every run repeats the whole list, so that a busy minute on the machine is spread over the jobs and shows as spread.
for (let run = 0; run < runs; run++) {
  for (const [i, job] of jobs.entries()) {
    const { image, ...result } = await measure(job);
    const name = job.name.replaceAll(':', '-');
    results[i].push(result);
    const changed = result.digest !== results[i][0].digest;
    if (run === 0 || changed) writeFileSync(join(dir, `${name}${changed ? `.run${run + 1}` : ''}.png`), image);
    const notes = [changed && `picture differs from run 1, see ${name}.run${run + 1}.png`, result.leakedMB && `${result.leakedMB} MB not freed`,
      ...new Set(errors.splice(0))].filter(Boolean);
    if (notes.length) failed = true;
    console.log(`${run + 1}/${runs} ${job.name}`, ...Array.from(result.gpuMs, ([label, ms]) => `${label} ${Math.min(...ms).toFixed(2)}`), ...notes);
  }
}
report.machineLoad.push(loadavg()[0]);
report.jobs = jobs.map(({ name }, i) => {
  const list = results[i], [first] = list;
  return {
    job: name, image: `${name.replaceAll(':', '-')}.png`, pixels: first.pixels,
    gpuMs: Object.fromEntries(Array.from(first.gpuMs.keys(), label => {
      const perRun = list.map(r => r.gpuMs.get(label)!);
      return [label, { fastest: perRun.map(ms => round(Math.min(...ms))), median: perRun.map(ms => round(median(ms))) }];
    })),
    cpuMs: list.map(r => round(r.cpuMs)), loadMs: list.map(r => Math.round(r.loadMs)),
    passes: first.passes, memoryMB: first.memory.megabytes, largestMB: first.memory.largest,
  };
});
writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 1));
console.log(`${jobs.length} jobs, ${runs} runs of ${frames} frames -> ${join(dir, 'result.json')}`);
device.destroy();
if (failed) { console.error('FAIL: see the notes above'); process.exitCode = 1; }
