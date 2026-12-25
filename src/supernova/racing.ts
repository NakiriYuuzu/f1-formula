import { Color, Mesh as ThreeMesh, Vector3, WebGPUCoordinateSystem } from 'three';
import type { BuiltTrack, CameraMode, RacingLineMode, RenderFrame, TeamDef, ViewSpec } from '../core/types';
import { FILM_GRID } from '../data/filmGrid';
import { axleGeometry } from '../physics/spec';
import type { RaceView } from '../app/sceneCars';
import type { RaceScene, RaceSceneOptions } from '../render/RaceScene';
import { CameraRig, type RigContext } from '../render/cameras';
import { carDims } from '../render/car/dims';
import { buildSafetyCarGeometry } from '../render/car/safetyCarGeometry';
import { Disposer } from '../render/core/disposer';
import { qualityProfile } from '../render/core/quality';
import type { SceneryContext } from '../render/track/context';
import { layoutFeatures } from '../render/track/features';
import { RacingLineOverlay } from '../render/track/racingLine';
import { TrackFrame } from '../render/track/trackFrame';
import { crewInstances, type Stack } from './crew';
import { COVER, getsDark, siteOf, skyAt, startHour } from './daylight';
import { poseAt } from '../track/project';
import { Director, onboard } from './broadcast';
import { buildCar, type Lod } from './car';
import { rearNumber } from './car/aero';
import { cameraBar, noseNumber } from './car/body';
import { buildHelmet } from './car/cockpit';
import { DETAILS } from './car/geometry';
import { breakable, Breakage, harmOf, PIECE } from './car/pieces';
import { livery } from './car/livery';
import { furnish, type Place, type Site } from './circuit/furniture';
import { startLights } from './circuit/propMeshes';
import { shelterRoad } from './circuit/shelter';
import { sheetOf, signsOf } from './circuit/signs';
import { siteOf as placeOf, standAt } from './circuit/site';
import { sites } from './circuit/sites';
import { groundOf } from './circuit/ground';
import { loadLand, type Land } from './circuit/loadGround';
import { buildWorld } from './circuit/world';
import { CameraMotion } from './cameraMotion';
import type { Part } from './contract';
import { Shutter } from './shutter';
import type { Glass } from './effects/glass';
import { Jumps } from './effects/recall';
import { Recovery } from './effects/recovery';
import { garageRow } from './lamps';
import { pack, type Mesh, type Models, type RaceMeshes } from './mesh';
import type { Seat } from './people/crowd';
import { WALL_WORDS } from './city';
import { seatsOf } from './city/stands';
import { clearWoods } from './flora/planting';
import { engineers } from './people/garage';
import { PitLane } from './people/motion/pitLane';
import { Stands } from './people/motion/stands';
import { kitOf, type Gather, type Person } from './people/person';
import { SAFETY_CAR, RACE_CAPACITY, type DrawCar } from './pose';
import { createRenderer } from './renderer';
import { Pace } from './render/pace';
import { LIVE, renderTier, type RenderTier } from './render/quality';

function safetyCar(): Mesh {
  const g = buildSafetyCarGeometry();
  g.lamps.computeVertexNormals();
  const parts: Part[] = [
    { name: 'body', geometry: g.body, color: 0xffffff, roughness: .38, metalness: .55, finish: 'paint' },
    { name: 'glass', geometry: g.glass, color: 0x0a0d12, roughness: .09, metalness: .9, finish: 'glass' },
    { name: 'lamps', geometry: g.lamps, color: 0xffffff, roughness: .2, finish: 'headlight' },
    { name: 'bar', geometry: g.bar, color: 0xffffff, roughness: .5 },
  ];
  for (const finish of ['podLeft', 'podRight', 'centre'] as const) {
    parts.push({ name: finish, geometry: g[finish], color: finish === 'centre' ? 0xffffff : 0xffa012, roughness: .25, finish });
  }
  const right = g.wheel.clone().rotateY(Math.PI);
  for (const corner of [0, 1, 2, 3] as const) {
    parts.push({ name: 'wheel', group: 'wheel', corner, geometry: corner % 2 ? right : g.wheel, color: 0xffffff, roughness: .6 });
  }
  const packed = pack(parts);
  for (const geometry of Object.values(g)) geometry.dispose();
  right.dispose();
  return packed;
}

/** The team's bodywork at one level, with the parts that damage and the DRS move marked for the shader. */
function bodywork(team: TeamDef, lod: Lod): Mesh {
  // The far mesh keeps a helmet in team colours: the driver's own is not drawn there.
  // The shader draws the coloured bands of the tyres.
  const parts = buildCar(team, false, lod).filter(({ name }) => (lod === 'far' || !name.startsWith('helmet')) && !name.includes('-compound-'));
  for (const part of parts) {
    const { name } = part;
    if (name.startsWith('rear-swept-flap')) part.finish = 'flap';
    else if (/^front-(mainplane|slot|cascade|fence|tip|diveplane|footplate)/.test(name)) part.finish = 'frontWing';
    else if (/^rear-(cranked|scroll)/.test(name)) part.finish = 'rearWing';
  }
  return pack(breakable(parts));
}

// Keep each driver's helmet and both numbers separate from the shared team bodywork.
export function raceCars(opts: Pick<RaceSceneOptions, 'cars' | 'ghost'>): RaceMeshes['cars'] {
  const cars: RaceMeshes['cars'] = new Map();
  const bodies = new Map<string, { car: Mesh; mid: Mesh; far: Mesh }>();
  for (const entry of opts.cars) {
    const team: TeamDef = { ...FILM_GRID.teams[0], id: entry.teamId ?? entry.teamShort, livery: entry.livery };
    const key = JSON.stringify([team.id, team.livery]);
    let body = bodies.get(key);
    if (!body) {
      body = { car: bodywork(team, 'full'), mid: bodywork(team, 'mid'), far: bodywork(team, 'far') };
      bodies.set(key, body);
    }
    const paint = livery(team);
    const number = rearNumber(entry.number, paint);
    number.finish = 'flap';
    number.piece = PIECE.rearWing;
    const second = opts.cars.find(car => car.teamShort === entry.teamShort && car.teamId === entry.teamId) !== entry;
    const decals = pack([noseNumber(entry.number, paint), number, ...cameraBar(second), ...buildHelmet(entry.helmet, DETAILS.full)]);
    cars.set(entry.carId, { ...body, decals });
  }
  if (opts.ghost) {
    const ghost = { ...FILM_GRID.teams[0], id: opts.cars[0]?.teamId ?? FILM_GRID.teams[0].id,
      livery: { primary: '#bfeaff', secondary: '#5fb8ff', accent: '#ffffff' } };
    cars.set(-1, { car: pack(buildCar(ghost, false)) });
  }
  cars.set(SAFETY_CAR, { car: safetyCar() });
  return cars;
}

/** Who has which garage: the cars, whose team it is, and what its mechanics and engineers wear. One crew serves both cars, so it has the number of neither. */
export function garages({ cars: all, teamColors = [] }: Pick<RaceSceneOptions, 'cars' | 'teamColors'>) {
  return teamColors.map((colour, i) => {
    const cars = all.filter(({ pitBox }) => pitBox === i), [first] = cars;
    return { cars: cars.map(({ carId }) => carId), team: first?.teamId, name: first?.teamShort ?? '', numbers: cars.map(({ number }) => number),
      kit: first ? kitOf(first.livery, first.teamShort) : kitOf({ primary: colour, secondary: '#20242c', accent: '#d8dade' }) };
  });
}

function trackMesh(track: BuiltTrack, land: Land, lamps: number[], seats: Seat[], opts: RaceSceneOptions, floodlit: boolean, bays: readonly Place[]): Mesh {
  const parts = buildWorld(track, 'race', groundOf(land.data), lamps, seats, opts.teamColors, floodlit, { crews: garages(opts), bays }).filter(p => !(p.assembly === 'Timing-gantry' && p.finish === 'lamp'));
  const home = poseAt(track, 0, 0);
  for (const light of startLights()) {
    light.geometry.rotateY(home.yaw).translate(home.x, home.y, home.z);
    parts.push(light);
  }
  const mesh = pack(parts, true);
  shelterRoad(mesh);
  return mesh;
}

/** What the town leaves free behind the barriers. */
function behind(track: BuiltTrack, frame: TrackFrame, { data, town }: Land): Site {
  const { ctx } = placeOf(track), walls = town && new Float32Array(town.walls.buffer, town.walls.byteOffset, town.walls.length);
  const planned = (x: number, z: number) => { const { index, lateral } = frame.nearest(x, z); return standAt(ctx, index, Math.sign(lateral)) || ctx.exclusions.some(e => Math.hypot(e.x - x, e.z - z) < e.r + 4); };
  return { heightAt: groundOf(data).heightAt, taken: (x, z) => planned(x, z) || !!walls && town!.cells.some(cell => {
    if (Math.hypot(cell.x - x, cell.z - z) > cell.radius + 5) return false;
    for (let w = cell.walls[0] * WALL_WORDS, end = w + cell.walls[1] * WALL_WORDS; w < end; w += WALL_WORDS) {
      const [ax, az, bx, bz] = walls.subarray(w, w + 4), dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(ax + t * dx - x, az + t * dz - z) < 5) return true;
    }
    return false;
  }) };
}

/** `floodlit`: masts of floodlights stand along the lap. */
function prepare(track: BuiltTrack, opts: RaceSceneOptions, land: Land, floodlit: boolean) {
  const frame = new TrackFrame(track);
  const tunnels = layoutFeatures(track, sites[track.def.id]).filter(feature => feature.kind === 'tunnel');
  const ctx: SceneryContext = {
    track, frame, biome: track.def.biome, street: track.def.street, timeOfDay: opts.timeOfDay, geometryOnly: true,
    quality: qualityProfile(opts.settings.quality), disposer: new Disposer(), anisotropy: 1, seed: Math.round(track.length),
    tunnels, exclusions: [], lampMaterials: [], lampBase: [], lampSites: [], terrainEdits: [], featureStands: [],
    pitWing: false, teamColors: opts.teamColors ?? [],
  };
  const overlay = new RacingLineOverlay(ctx, 'full');
  function line(mode: RacingLineMode) {
    overlay.setMode(mode);
    const mesh = overlay.group.children.find(node => node.visible);
    if (mesh instanceof ThreeMesh) return pack([{ name: mode, geometry: mesh.geometry, color: 0xffffff, roughness: .8, finish: 'line' }], true);
  }
  const full = line('full'), corners = line('corners');
  ctx.disposer.dispose();
  if (!full) throw Error('無法建立賽車線。');
  const axles = axleGeometry(), dims = { ...carDims(), frontAxleZ: axles.cgToFront };
  const rig: RigContext = { track, frame, time: 0, tvSpots: [], tunnels, settings: opts.settings, dims, steady: true, mounts: onboard(axles) };
  const lamps: number[] = [], seats = land.town ? seatsOf(land.town) : [], furniture = furnish(track, frame, tunnels, behind(track, frame, land));
  clearWoods(land.woods, (x, z) => furniture.bays.some(bay => Math.hypot(x - bay.x - 6 * Math.sin(bay.yaw), z - bay.z - 6 * Math.cos(bay.yaw)) < 13 && Math.abs(frame.nearest(x, z).lateral) < Math.abs(frame.nearest(bay.x, bay.z).lateral) + 4));
  const models: Models = {
    layout: track, land, track: trackMesh(track, land, lamps, seats, opts, floodlit, furniture.bays), seats, lamps: new Float32Array(lamps), garages: garageRow(track, frame), teams: [], circuits: [],
    race: { full, corners, cars: raceCars(opts) }, furniture, signs: sheetOf(signsOf(track.def.id, track.spacing)),
  };
  // Who belongs to which team: drivers by car, mechanics and engineers by bay.
  const liveries = new Map(opts.cars.map(({ carId, livery, teamShort, number }) => [carId, kitOf(livery, teamShort, number)])), bays = garages(opts);
  const lane = new PitLane(track, frame, bays), gather: Gather[] = [() => lane.people, engineers(track, bays.map(({ kit }) => kit), bays.findIndex(({ team }) => team === 'apxgp'))], people = { kits: liveries, teams: bays.map(({ kit }) => kit), gather, stands: new Stands(track, seats) };
  return { models, rig, axles, lane, people, tools: crewInstances(lane, blankets(lane, opts.teamColors ?? [])) };
}

/** Two stacks of four wheels in their blankets stand beside every garage door. */
function blankets(lane: PitLane, colours: readonly string[]): Stack[] {
  return lane.doors.flatMap(({ x, y, z, yaw, side }, i) => [-5.7, 5.7].flatMap(along => {
    const { r, g, b } = new Color(colours[i]).lerp(new Color('#2a2c31'), .55), sin = Math.sin(yaw), cos = Math.cos(yaw);
    // Put down by hand, one not quite over the other, and not all blankets are equally old.
    return [0, 1, 2, 3].map((level): Stack => {
      const askew = .018 * Math.sin(17 * i + 5 * level + along), worn = 1 + .16 * Math.sin(23 * i + 11 * level + 3 * along);
      return { x: x + (along + askew) * sin + side * (.75 - askew) * cos, y: y + .2 + level * .395, z: z + (along + askew) * cos - side * (.75 - askew) * sin, colour: [r * worn, g * worn, b * worn] };
    });
  }));
}

export function viewportRect(v: ViewSpec['viewport'], width: number, height: number) {
  const x = Math.round(v.x * width), y = Math.round(v.y * height);
  return { x, y, w: Math.round((v.x + v.w) * width) - x, h: Math.round((v.y + v.h) * height) - y };
}

/** Onboard cameras sit behind a cover, the driver's eyes behind a visor. */
const GLASS: Partial<Record<CameraMode, Glass>> = { cockpit: 'visor', nose: 'nose', tcam: 'tcam' };

type Past = (time: number) => RenderFrame | null;
/** Seconds in which most of a change in the clouds has arrived. */
const CLOUDING = 25;
/** After a jump in a replay the recovery of a car is followed from so many seconds before. */
const RECOVERED = 80;

/**
 * `dynamicResolution` false draws every frame at the size the settings ask for, whatever it costs: for measurements.
 * `hour` is the local time at race second 0 (17.5 is half past five), by default what the time of day means at this circuit.
 */
export async function createRaceScene(device: GPUDevice, canvas: HTMLCanvasElement, track: BuiltTrack, opts: RaceSceneOptions,
  { dynamicResolution = true, hour }: { dynamicResolution?: boolean; hour?: number } = {}):
Promise<Pick<RaceScene, 'render' | 'getCameraPosition' | 'setRacingLine' | 'dispose'> & Required<Pick<RaceView, 'due' | 'remember' | 'dash' | 'stats' | 'getCamera'>>> {
  const context = canvas.getContext('webgpu');
  if (!context || !('configure' in context)) throw Error('無法取得 WebGPU 畫布。');
  const format = navigator.gpu.getPreferredCanvasFormat();
  const site = siteOf(track.def.id), start = hour ?? startHour(site, opts.timeOfDay);
  // A circuit that races by day only has them where the player races in the dark: something has to light the road.
  const { models, rig, axles, lane, people, tools } = prepare(track, opts, await loadLand(track), getsDark(site) || getsDark(site, start));
  let tier = renderTier(opts.settings);
  // Marshals who have left their posts.
  let running: Person[] = [];
  const away = new Set<number>();
  people.gather.push(() => running);
  let draw = await createRenderer(device, format, models, tier, tools, people);
  const pace = new Pace(tier);
  try { context.configure({ device, format, alphaMode: 'opaque' }); }
  catch (error) { draw.dispose(); throw error; }
  const rigs: CameraRig[] = [], motions: CameraMotion[] = [], shutters: Shutter[] = [], directors: Director[] = [];
  const lines: RacingLineMode[] = [];
  let defaultLine = opts.racingLine;
  let disposed = false;
  let lastTime = NaN;
  let past: Past | undefined;
  let readDash: Parameters<NonNullable<RaceView['dash']>>[0] | undefined;
  const breakage = new Breakage(), recovery = new Recovery(track, models.furniture!.bays, models.furniture!.posts), jumps = new Jumps();
  let cover = COVER[opts.weather];
  let lastDrawn = NaN;
  let building = false;
  /** Running mean of the GPU time of a frame. */
  let gpuMs: number | undefined;
  /** The graphics settings changed in the menu. For what is not read in every frame the old renderer draws on until a new one is ready. */
  async function followSettings() {
    if (building) return;
    const next = renderTier(opts.settings);
    const changed = (Object.keys(next) as (keyof RenderTier)[]).filter(knob => String(next[knob]) !== String(tier[knob]));
    if (!changed.length) return;
    pace.follow(next);
    if (changed.every(knob => LIVE.has(knob))) { Object.assign(tier, next); return; }
    building = true;
    tier = next;
    try {
      const replacement = await createRenderer(device, format, models, next, tools, people);
      if (disposed) { replacement.dispose(); return; }
      draw.dispose();
      draw = replacement;
      gpuMs = undefined;
    } finally { building = false; }
  }
  function carsOf({ cars, safetyCar: sc }: RenderFrame): DrawCar[] {
    const list: DrawCar[] = cars.slice(0, RACE_CAPACITY - 1);
    if (sc) list.push({ ...sc, carId: SAFETY_CAR, pitch: sc.pitch ?? 0, roll: 0, steerAngle: 0 });
    return list;
  }
  const history = (time: number) => {
    const frame = past?.(time);
    return frame ? { time: frame.time, cars: carsOf(frame), wet: frame.weather.wetness, control: frame.raceControl } : undefined;
  };
  return {
    /** A replay can tell what happened before the moment it jumps to: the spray in the air and the marks on the road. */
    remember(frames) { past = frames; },
    due: at => pace.due(at),
    dash(read) { readDash = read; },
    render(frame, views, dt) {
      if (disposed || !frame.cars.length || !views.length) return;
      void followSettings();
      const now = performance.now(), gpuTime = draw.gpuTime();
      if (draw.timed && gpuTime !== undefined) {
        pace.timed(gpuTime);
        gpuMs = gpuMs === undefined ? gpuTime : gpuMs + .1 * (gpuTime - gpuMs);
      }
      if (!draw.timed) pace.untimed((now - lastDrawn) / 1000);
      lastDrawn = now;
      const cw = canvas.clientWidth, ch = canvas.clientHeight;
      if (cw && ch) {
        const scale = Math.min(globalThis.devicePixelRatio || 1, tier.pixelRatio,
          Math.sqrt(tier.maxPixels / (cw * ch)), device.limits.maxTextureDimension2D / Math.max(cw, ch));
        const w = Math.max(1, Math.floor(cw * scale)), h = Math.max(1, Math.floor(ch * scale));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      }
      const target = context.getCurrentTexture();
      const list = views.slice(0, 4).map((view, index) => ({ view, index, rect: viewportRect(view.viewport, target.width, target.height) }))
        .filter(({ rect }) => rect.w > 0 && rect.h > 0);
      const cars = carsOf(frame);
      const elapsed = frame.time - lastTime;
      const seek = !(elapsed >= 0 && elapsed <= .5) || (dt === 0 && elapsed > 0);
      if (seek) {
        for (const camera of rigs) camera.reset();
        breakage.forget();
      }
      const recall = jumps.next(seek, now);
      if (recall === 'all') for (let t = frame.time - RECOVERED; past && t < frame.time; t += .5) {
        const then = past(t);
        if (then) recovery.update(then.time, then);
      }
      recovery.update(frame.time, frame);
      lastTime = rig.time = frame.time;
      const { kind, rain, wetness: wet } = frame.weather;
      // Rain never falls from a blue sky, whatever the weather is turning to.
      const clouding = Math.max(COVER[kind], rain > .02 ? .9 + .1 * rain : 0);
      cover = seek ? clouding : cover + (clouding - cover) * (1 - Math.exp(-(elapsed > 0 ? elapsed : 0) / CLOUDING));
      const sky = skyAt(site, start + frame.time / 3600, { cover, rain, wet });
      const fallback = frame.cars.find(c => c.visible && !c.ghost) ?? frame.cars[0];
      lane.update(frame.cars, frame.time, list.map(({ view, index }) => {
        if (!seek && rigs[index]) return rigs[index].camera.position;
        const targetCar = frame.cars.find(c => c.carId === view.carId) ?? fallback;
        return new Vector3(targetCar.x, targetCar.y, targetCar.z);
      }), seek && past ? past : undefined);
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        if (!('damage' in car) || car.ghost) continue;
        cars[i] = { ...car, gone: breakage.follow(car.carId, harmOf(car)), service: lane.service(car.carId) };
      }
      for (const car of recovery.carried(frame.time)) {
        const i = cars.findIndex(c => 'carId' in c && c.carId === car.carId), known = cars[i];
        if (known) cars[i] = { ...car, gone: 'gone' in known ? known.gone : undefined, carried: true };
      }
      const trucks = recovery.trucks(frame.time);
      running = recovery.helpers(frame.time, away);
      list.forEach(({ view, index, rect }, i) => {
        const car = frame.cars.find(c => c.carId === view.carId) ?? fallback;
        const camera = rigs[index] ??= new CameraRig(), shutter = shutters[index] ??= new Shutter(), jacked = lane.service(car.carId);
        const director = directors[index] ??= new Director(track, rig.frame!, rig.tunnels, models.furniture!.bays, models.furniture!.blocks);
        rig.shoot = (car, snap, dt) => director.shoot(car, snap, dt, rain < .4);
        if (camera.camera.coordinateSystem !== WebGPUCoordinateSystem) {
          camera.camera.coordinateSystem = WebGPUCoordinateSystem;
          camera.camera.updateProjectionMatrix();
        }
        camera.update(view.camera, view.lookBack, car.carId, { ...car, y: car.y + (car.heave ?? 0) + (jacked ? (jacked.front + jacked.rear) / 2 : 0) }, rect.w / rect.h, dt, rig);
        // Before it is shaken: the shake is there to be felt, not to blur the picture.
        shutter.follow(camera.camera, frame.time, seek);
        if (car.pitService !== undefined && !view.lookBack && (view.camera === 'chase' || view.camera === 'chaseFar')) {
          const cam = camera.camera, side = track.pit.side;
          const sin = Math.sin(car.yaw), cos = Math.cos(car.yaw);
          const ahead = car.pitWork?.kind === 'rearWing' ? -4.5 : 4.5;
          cam.position.set(car.x + side * 6.1 * cos + ahead * sin, car.y + 3.45, car.z - side * 6.1 * sin + ahead * cos);
          cam.lookAt(car.x, car.y + .58, car.z);
          cam.fov = Math.min(110, Math.max(44, 360 / Math.PI * Math.atan(.84 * rect.h / rect.w)));
          cam.updateProjectionMatrix();
          cam.updateMatrixWorld();
        } else if (opts.settings.cameraShake && !opts.settings.reduceMotion) (motions[index] ??= new CameraMotion()).apply(camera.camera, car, view.camera, frame.time);
        const onCar = view.lookBack ? undefined : view.camera, from = onCar === 'tcam' ? 'camera' : onCar === 'cockpit' ? 'head' : undefined, mounted = !!from || onCar === 'nose';
        draw(target, cars, {
          target: car, axles, camera: camera.camera, rides: view.camera !== 'tv', from, glass: view.lookBack ? 'lens' : GLASS[view.camera], rect, calm: opts.settings.reduceMotion,
          exposure: shutter.expose(camera.camera, sky, car, { mounted, long: view.camera === 'tv', strength: opts.settings.reduceMotion ? 0 : 2 * tier.motionBlur }),
          slot: index, first: i === 0,
          scale: tier.scale * (dynamicResolution ? pace.scale : 1), last: i === list.length - 1, seek,
          line: lines[index] ?? defaultLine, lit: frame.startLights.out ? 0 : frame.startLights.lit,
          sky, wet, rain, time: frame.time, control: frame.raceControl, trucks, away, sets: lane.sets, history, recall, dash: from === 'head' ? readDash?.(car.carId) : undefined,
          dt: !seek && elapsed > 0 && dt > 0 ? Math.min(.1, elapsed) : 0,
        });
      });
      pace.handed(performance.now());
    },
    getCameraPosition(index) {
      const p = (rigs[index] ?? rigs[0])?.camera.position;
      return p ? { x: p.x, y: p.y, z: p.z } : { x: 0, y: 0, z: 0 };
    },
    getCamera: (index) => rigs[index]?.camera ?? null,
    stats() {
      const scale = tier.scale * (dynamicResolution ? pace.scale : 1);
      return { gpuMs, width: Math.round(canvas.width * scale), height: Math.round(canvas.height * scale), building };
    },
    setRacingLine(mode, index) {
      if (index === undefined) { defaultLine = mode; lines.length = 0; }
      else if (Number.isInteger(index) && index >= 0 && index < 4) lines[index] = mode;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      draw.dispose();
      context.unconfigure();
      rigs.length = 0;
    },
  };
}