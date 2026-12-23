// How far the drawn tyres stand off the drawn ground. The poses are those the WebGPU view hands to its shader, the tyre is the car's own
// mesh, pressed flat as mesh.wgsl does it, and the ground is the pavement mesh of the circuit: nothing here asks the physics or
// the lap's profile how high the road is. Per layout and mode the 1st, 50th and 99th percentile of the lowest point (mm), of the
// wheels that carry load; the wheels without any are counted apart, with how deep the worst of them is in the ground.
// Usage: bun run tools/bench/ground/gaps.ts [layouts|all|season] [seconds] [race,grid,jacks,replay,guest]
// BENCH_ROOT measures another checkout.
import type { BufferGeometry } from 'three';

const ROOT = (process.env.BENCH_ROOT ?? new URL('../../..', import.meta.url).pathname.replace(/\/$/, '')) + '/src';
const use = (path: string) => import(`${ROOT}/${path}`);
const { PerspectiveCamera } = await import('three');
const { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } = await use('core/defaults');
const { FILM_GRID } = await use('data/filmGrid');
const { LAYOUTS, getLayout } = await use('data/tracks/index');
const race = await use('race/index');
const { computeAIInput } = await use('ai/index');
const { ReplayRecorder, sampleClip, clipStart, clipDuration } = await use('app/replay');
const { corners } = await use('supernova/car/corners');
const { DETAILS } = await use('supernova/car/geometry');
const { buildWorld } = await use('supernova/circuit/world');
const { plainSky } = await use('supernova/daylight');
const { JOINTS } = await use('supernova/mesh');
const { smoothFrame } = await use('supernova/motion');
const { POSE_FLOATS, SceneData } = await use('supernova/pose');
const { axleGeometry } = await use('physics/spec');
const { crewLift, serviceClock } = await use('render/track/pitCrewMath');
const { HostSession } = await use('net/host');
const { ClientSession } = await use('net/client');
const { LoopbackNetwork } = await use('net/loopback');
(await use('supernova/seasonTracks')).installSeasonTracks();

const FLAT: Record<string, string> = {
  Asphalt: 'road', 'Red kerbs': 'kerb', 'White kerbs': 'kerb', Verges: 'grass', 'Gravel traps': 'gravel', 'Paved runoff': 'road', 'Painted runoff': 'road', 'Pit-lane - Asphalt': 'pit',
};

/** The pavement's triangles, by the 4 m square they lie in. */
function groundOf(track: any) {
  const cells = new Map<number, number[]>(), at: number[] = [], kinds: string[] = [], key = (i: number, j: number) => (i + 5e3) * 1e4 + j + 5e3;
  for (const { name, geometry } of buildWorld(track, 'race') as { name: string; geometry: BufferGeometry }[]) {
    const kind = FLAT[name], p = geometry.getAttribute('position').array, index = geometry.getIndex()?.array;
    if (kind && index) for (let i = 0; i < index.length; i += 3) {
      const t = [0, 1, 2].flatMap(k => [p[3 * index[i + k]], p[3 * index[i + k] + 1], p[3 * index[i + k] + 2]]), id = kinds.push(kind) - 1;
      at.push(...t);
      const [x0, x1] = [Math.min(t[0], t[3], t[6]), Math.max(t[0], t[3], t[6])], [z0, z1] = [Math.min(t[2], t[5], t[8]), Math.max(t[2], t[5], t[8])];
      for (let u = Math.floor(x0 / 4); u <= Math.floor(x1 / 4); u++) for (let v = Math.floor(z0 / 4); v <= Math.floor(z1 / 4); v++) {
        const cell = cells.get(key(u, v));
        if (cell) cell.push(id); else cells.set(key(u, v), [id]);
      }
    }
    geometry.dispose();
  }
  const tri = new Float64Array(at);
  /** Height of the ground nearest to (x, y, z), and what it is. */
  return (x: number, y: number, z: number) => {
    let height = NaN, kind = '';
    for (const id of cells.get(key(Math.floor(x / 4), Math.floor(z / 4))) ?? []) {
      const o = 9 * id, ax = tri[o], az = tri[o + 2], ux = tri[o + 3] - ax, uz = tri[o + 5] - az, vx = tri[o + 6] - ax, vz = tri[o + 8] - az;
      const area = ux * vz - uz * vx, px = x - ax, pz = z - az;
      if (Math.abs(area) < 1e-9) continue;
      const u = (px * vz - pz * vx) / area, v = (ux * pz - uz * px) / area;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
      const h = tri[o + 1] + u * (tri[o + 4] - tri[o + 1]) + v * (tri[o + 7] - tri[o + 1]);
      if (!(Math.abs(h - y) >= Math.abs(height - y))) { height = h; kind = kinds[id]; }
    }
    return { height, kind };
  };
}

/** Tread of each tyre: the points of the mesh that can touch the ground. */
const treads: Float32Array[] = [0, 1, 2, 3].map(corner => {
  const { geometry } = corners(undefined, undefined, DETAILS.full).find((p: any) => p.corner === corner && p.group === 'wheel' && p.finish === 'rubber');
  const p = geometry.getAttribute('position').array as Float32Array, out: number[] = [];
  for (let i = 0; i < p.length; i += 3) if (Math.hypot(p[i + 1], p[i + 2]) > .349) out.push(p[i], p[i + 1], p[i + 2]);
  // Its middle is flat over 20 cm and more, and the ridge of a kerb fits under that: points between the two edges of it as well.
  const rows = out.filter((_, i) => i % 3 === 0 && Math.hypot(out[i + 1], out[i + 2]) > .3595), left = Math.max(...rows), right = Math.min(...rows);
  for (let i = 0, n = out.length; i < n; i += 3) if (out[i] === left && Math.hypot(out[i + 1], out[i + 2]) > .3595) for (let k = 1; k < 8; k++) out.push(left + (right - left) * k / 8, out[i + 1], out[i + 2]);
  return new Float32Array(out);
});

interface Gap { gap: number; kind: string; load?: number; car: any; wheel: number }
function scene(track: any) {
  const ground = groundOf(track), data = new SceneData(new Float32Array(), track, 26), camera = new PerspectiveCamera(), axles = axleGeometry(), sky = plainSky(false, false);
  return (cars: any[], visit: (gap: Gap) => void) => {
    data.update(cars, { target: cars[0], axles, camera, sky, time: 0, dt: 0, wet: 0, rain: 0, lit: 0, line: 'off', first: true }, 100, 100);
    const { poses } = data;
    cars.forEach((car, i) => {
      if (!car.visible || car.ghost || car.lift !== undefined) return;
      const start = (1 + i * JOINTS) * POSE_FLOATS, ahead = [poses[start + 8], poses[start + 10]], n = Math.hypot(ahead[0], ahead[1]);
      for (let wheel = 0; wheel < 4; wheel++) {
        const m = start + (1 + wheel) * POSE_FLOATS, tread = treads[wheel];
        if (Math.hypot(poses[m], poses[m + 1], poses[m + 2]) < .5) continue; // off for the change of tyres
        const sink = poses[m + 17], [along, across] = slopes(poses[m + 18]);
        let gap = Infinity, kind = '';
        for (let k = 0; k < tread.length; k += 3) {
          const x = tread[k], y = tread[k + 1], z = tread[k + 2], dy = poses[m + 1] * x + poses[m + 5] * y + poses[m + 9] * z;
          if (dy > -.3) continue;
          const dx = poses[m] * x + poses[m + 4] * y + poses[m + 8] * z, dz = poses[m + 2] * x + poses[m + 6] * y + poses[m + 10] * z;
          const forward = (dx * ahead[0] + dz * ahead[1]) / n, left = (dx * ahead[1] - dz * ahead[0]) / n;
          // placed() in mesh.wgsl
          const below = sink > 0 ? Math.max(0, forward * along + left * across - (.36 - sink) - dy) : 0;
          const px = poses[m + 12] + dx, py = poses[m + 13] + dy + below, pz = poses[m + 14] + dz, hit = ground(px, py, pz);
          if (py - hit.height < gap) { gap = py - hit.height; kind = hit.kind; }
        }
        if (kind) visit({ gap, kind, load: car.wheels?.[wheel].load, car, wheel });
      }
    });
  };
}
/** Slopes of the ground that the shader presses a tyre against, along and across the car. */
const slopes: (packed: number) => [number, number] = (await use('supernova/pose')).unpackSlopes ?? ((packed: number) => [Math.tan(packed), 0]);

const racers = FILM_GRID.drivers.filter((d: any) => d.teamId !== '');
function config(layoutId: string, humans = 0): any {
  return {
    mode: humans ? 'splitScreen' : 'grandPrix', kind: 'race', layoutId, laps: 5, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 90,
    players: Array.from({ length: humans }, (_, i) => ({ playerIndex: i, driverId: racers[i].id, teamId: racers[i].teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS, pitAssist: true } })),
    grid: racers.map((d: any, i: number) => ({ driverId: d.id, teamId: d.teamId, playerIndex: i < humans ? i : -1, startCompound: 'medium' })),
    seed: 7, rules: { ...DEFAULT_RULES, safetyCar: 'off' }, drivers: FILM_GRID.drivers, teams: FILM_GRID.teams, ghost: null, objective: null,
  };
}

type Frames = Generator<{ mode: string; cars: any[] }>;
/** The race as it is drawn: between two steps. Cars on the grid count as a mode of their own; what the replay shows of the same race follows. */
function* racing(track: any, id: string, seconds: number, modes: Set<string>): Frames {
  const world = race.createWorld(config(id), track), recorder = new ReplayRecorder();
  let previous: any;
  for (let i = 0; i < seconds / SIM_DT; i++) {
    race.stepWorld(world, track, [], SIM_DT);
    world.events.length = 0;
    const sampled = i % 12 === 0, frame = race.buildRenderFrame(world, track);
    recorder.maybeRecord(world.time, () => frame);
    if (sampled && previous) {
      const drawn = race.buildRenderFrame(world, track);
      smoothFrame(previous, drawn, .5);
      const started = drawn.startLights.out && world.time > 12;
      const running = drawn.cars.filter((c: any) => c.pitService === undefined && started && c.speed > 3);
      yield { mode: 'race', cars: running };
      if (!started) yield { mode: 'grid', cars: drawn.cars.filter((c: any) => c.speed < .5) };
    }
    previous = frame;
  }
  if (!modes.has('replay')) return;
  const clip = recorder.toClip(), from = clipStart(clip), length = clipDuration(clip);
  for (let t = 12; t < length; t += .1037) yield { mode: 'replay', cars: sampleClip(clip, from + t).cars.filter((c: any) => c.speed > 3 && c.pitService === undefined) };
}

/** Four cars that stop on their first lap, up on the jacks and down again. */
function* stops(track: any, id: string): Frames {
  const cfg = config(id), world = race.createWorld({ ...cfg, grid: cfg.grid.slice(0, 4) }, track);
  let last = 0;
  for (const car of world.cars) race.requestPit(world, car.id, 'hard');
  for (let i = 0; world.time < 200 && !(last && world.time > last + 8); i++) {
    race.stepWorld(world, track, [], SIM_DT);
    world.events.length = 0;
    if (i % 6) continue;
    const cars = race.buildRenderFrame(world, track).cars.filter((c: any) => c.pitService !== undefined);
    if (cars.length) last = world.time;
    yield { mode: 'jacks', cars: cars.map((c: any) => ({ ...c, y: c.y + crewLift('service', serviceClock(c.pitService)), jacked: true })) };
  }
}

/** What an online guest is shown on a link of 100 ms with jitter and loss. */
function* online(track: any, id: string, seconds: number): Frames {
  const cfg = config(id, 2), net = new LoopbackNetwork({ delayMs: 50, jitterMs: 30, loss: .03, retransmitMs: 260, seed: 9 }), [h, c] = net.pair();
  const world = race.createWorld(cfg, track), host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }], { now: () => net.now });
  const guest = new ClientSession(cfg, track, 1, 1, c);
  for (let i = 0; i < seconds / SIM_DT; i++) {
    const inputs: any[] = [computeAIInput(world, world.cars[race.getPlayerCarId(world, 0)], track, SIM_DT), null, null, null];
    host.fillInputs(inputs);
    race.stepWorld(world, track, inputs, SIM_DT);
    world.events.length = 0;
    host.afterStep();
    guest.step(computeAIInput(guest.world, guest.car!, track, SIM_DT));
    guest.takeEvents();
    net.advance(SIM_DT * 1000);
    if (i % 2) continue;
    const frame = guest.renderFrame(2 * SIM_DT);
    if (i % 12 === 0 && world.time > 12) yield { mode: 'guest', cars: frame.cars.filter((car: any) => car.speed > 3 && car.pitService === undefined) };
  }
}

if (import.meta.main) {
  const [which = 'spa,monza,suzuka,zandvoort,monaco', secs = '75', list = 'race,grid,jacks,replay,guest'] = process.argv.slice(2);
  const modes = new Set(list.split(',')), seconds = Number(secs);
  const { SEASON_CIRCUITS } = await use('data/filmSeason');
  const ids = which === 'all' ? LAYOUTS.filter((l: any) => !l.reverse && !l.id.endsWith('-rev')).map((l: any) => l.id) : which === 'season' ? SEASON_CIRCUITS.map((r: any) => r.id) : which.split(',');
  const pick = (a: number[], p: number) => a.length ? +(1000 * a[Math.min(a.length - 1, Math.floor(p * a.length))]).toFixed(1) : NaN;
  for (const id of ids) {
    const track = getLayout(id), measure = scene(track), found = new Map<string, number[]>(), worst = new Map<string, Gap>(), free = new Map<string, number[]>();
    const run = (frames: Frames) => {
      for (const { mode, cars } of frames) if (modes.has(mode) && cars.length) measure(cars, hit => {
        const name = `${mode} ${hit.kind}`, loose = hit.load !== undefined && hit.load <= 0 || hit.car.jacked && hit.gap > .005;
        const into = loose ? free : found, all = into.get(name);
        if (all) all.push(hit.gap); else into.set(name, [hit.gap]);
        if (!loose && Math.abs(hit.gap) > Math.abs(worst.get(name)?.gap ?? 0)) worst.set(name, hit);
      });
    };
    run(racing(track, id, seconds, modes));
    if (modes.has('jacks')) run(stops(track, id));
    if (modes.has('guest')) run(online(track, id, seconds));
    for (const [name, gaps] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
      gaps.sort((a, b) => a - b);
      const w = worst.get(name)!, loose = free.get(name)?.sort((a, b) => a - b) ?? [];
      console.log(`${id.padEnd(14)} ${name.padEnd(14)} n ${String(gaps.length).padStart(6)}  1% ${String(pick(gaps, .01)).padStart(6)}  50% ${String(pick(gaps, .5)).padStart(5)}  99% ${String(pick(gaps, .99)).padStart(6)}  worst ${(1000 * w.gap).toFixed(1).padStart(7)} at ${w.car.x.toFixed(0)},${w.car.z.toFixed(0)} ${(w.car.speed * 3.6).toFixed(0)} km/h`
        + (loose.length ? `  no load ${loose.length}, ${pick(loose, 0)} to ${pick(loose, 1)}` : ''));
    }
  }
}
