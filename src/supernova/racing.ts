import { Mesh as ThreeMesh, Vector3, WebGPUCoordinateSystem } from 'three';
import type { BuiltTrack, RacingLineMode, TeamDef, ViewSpec } from '../core/types';
import { isSupernova2025 } from '../data/championship2025';
import { REAL_GRID } from '../data/realGrid';
import { axleGeometry } from '../physics/spec';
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
import { PitCrew } from '../render/track/pitCrew';
import { crewInstances } from './crew';
import { computeTvSpots } from '../render/track/trackside';
import { poseAt } from '../track/project';
import { buildCar, type Lod } from './car';
import { rearNumber } from './car/aero';
import { noseNumber } from './car/body';
import { buildHelmet } from './car/cockpit';
import { DETAILS } from './car/geometry';
import { livery } from './car/livery';
import { Batch, frame as localFrame } from './circuit/geometry';
import { sites } from './circuit/sites';
import { loadCity, type City } from './circuit/city';
import { buildWorld } from './circuit/world';
import type { Part } from './contract';
import { pack, type Mesh, type Models, type RaceMeshes } from './mesh';
import { SAFETY_CAR, RACE_CAPACITY, type DrawCar } from './pose';
import { createRenderer } from './renderer';
import race from './race.wgsl?raw';
import spray from './spray.wgsl?raw';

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
  const parts = buildCar(team, false, lod).filter(({ name }) => lod === 'far' || !name.startsWith('helmet'));
  for (const part of parts) {
    const { name } = part;
    if (name.includes('-compound-')) part.finish = 'compound';
    else if (/^rear-(swept-flap|flap-tip)/.test(name)) part.finish = 'flap';
    else if (/^front-(mainplane|swept|slot|cascade|tracing|fence|tip|diveplane|footplate)/.test(name)) part.finish = 'frontWing';
    else if (/^rear-(cranked|scroll)/.test(name)) part.finish = 'rearWing';
  }
  return pack(parts);
}

// Keep each driver's helmet and both numbers separate from the shared team bodywork.
export function raceCars(opts: Pick<RaceSceneOptions, 'cars' | 'ghost'>): RaceMeshes['cars'] {
  const cars: RaceMeshes['cars'] = new Map();
  const bodies = new Map<string, { car: Mesh; mid: Mesh; far: Mesh }>();
  for (const entry of opts.cars) {
    const team: TeamDef = { ...REAL_GRID.teams[0], id: entry.teamId ?? entry.teamShort, livery: entry.livery };
    const key = JSON.stringify([team.id, team.livery]);
    let body = bodies.get(key);
    if (!body) {
      body = { car: bodywork(team, 'full'), mid: bodywork(team, 'mid'), far: bodywork(team, 'far') };
      bodies.set(key, body);
    }
    const paint = livery(team);
    const number = rearNumber(entry.number, paint);
    number.finish = 'flap';
    const decals = pack([noseNumber(entry.number, paint), number, ...buildHelmet(entry.helmet, DETAILS.full)]);
    cars.set(entry.carId, { ...body, decals });
  }
  if (opts.ghost) {
    const ghost = { ...REAL_GRID.teams[0], id: opts.cars[0]?.teamId ?? REAL_GRID.teams[0].id,
      livery: { primary: '#bfeaff', secondary: '#5fb8ff', accent: '#ffffff' } };
    cars.set(-1, { car: pack(buildCar(ghost, false)) });
  }
  cars.set(SAFETY_CAR, { car: safetyCar() });
  return cars;
}

function trackMesh(track: BuiltTrack, lamps: number[], city?: City, teamColors?: string[]): Mesh {
  const parts = buildWorld(track, lamps, city, teamColors).filter(p => !(p.assembly === 'Timing-gantry' && p.finish === 'lamp'));
  const home = poseAt(track, 0, 0);
  const at = localFrame(home.x, home.z, home.yaw);
  for (let i = 0; i < 5; i++) {
    const lens = new Batch('起跑燈', 0x440507, .25, 'start');
    lens.box(...at((2 - i) * .8, home.y + 5.6, -.25), .4, .34, .08, home.yaw);
    lens.flush();
    parts.push({ ...lens.parts[0], startLight: i + 1 });
  }
  return pack(parts, true);
}

function prepare(track: BuiltTrack, opts: RaceSceneOptions, city?: City) {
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
  const tvSpots = computeTvSpots(ctx, (x, z) => track.py[frame.nearest(x, z).index], Math.ceil(track.length / 90));
  // The WebGL tower sites can sit inside Supernova's grandstands. Mount over the track edge instead.
  for (const { index, s, position } of tvSpots) {
    const side = (position.x - track.px[index]) * track.rx[index] + (position.z - track.pz[index]) * track.rz[index];
    const edge = poseAt(track, s, Math.sign(side) * track.halfWidth[index]);
    position.set(edge.x, edge.y + 10, edge.z);
  }
  // Supernova's helmet ends at +0.25 m, ahead of the original model's camera mount.
  const axles = axleGeometry(opts.regulation);
  const offset = (axles.cgToFront - axles.cgToRear) / 2;
  const dims = { ...carDims(), eyeY: .735, eyeZ: offset + .29 * axles.wheelbase / 3.6, frontAxleZ: axles.cgToFront };
  const rig: RigContext = { track, frame, time: 0, tvSpots, tunnels, settings: opts.settings, dims };
  const lamps: number[] = [];
  const models: Models = {
    layout: track, track: trackMesh(track, lamps, city, opts.teamColors), lamps: new Float32Array(lamps), teams: [], circuits: [],
    race: { full, corners, cars: raceCars(opts) },
  };
  const disposer = new Disposer();
  const carBox = new Map<number, number>();
  for (const car of opts.cars) if (car.pitBox !== undefined) carBox.set(car.carId, car.pitBox);
  const crew = new PitCrew({ ...ctx, disposer, quality: { ...ctx.quality, crewRig: true, crewDrawDistance: 95 } },
    { ...dims, rearAxleZ: -axles.cgToRear }, carBox, true);
  return { models, rig, axles, crew, disposer };
}

export function viewportRect(v: ViewSpec['viewport'], width: number, height: number) {
  const x = Math.round(v.x * width), y = Math.round(v.y * height);
  return { x, y, w: Math.round((v.x + v.w) * width) - x, h: Math.round((v.y + v.h) * height) - y };
}

export async function createRaceScene(device: GPUDevice, canvas: HTMLCanvasElement, track: BuiltTrack, opts: RaceSceneOptions):
Promise<Pick<RaceScene, 'render' | 'getCameraPosition' | 'setRacingLine' | 'dispose'>> {
  if (!isSupernova2025()) throw Error('請先啟用 Supernova 2025。');
  const context = canvas.getContext('webgpu');
  if (!context || !('configure' in context)) throw Error('無法取得 WebGPU 畫布。');
  const format = navigator.gpu.getPreferredCanvasFormat();
  const { models, rig, axles, crew, disposer } = prepare(track, opts, await loadCity(track.def.id));
  const draw = await createRenderer(device, format, models, race + '\n' + spray, crewInstances(crew))
    .catch(error => { disposer.dispose(); throw error; });
  try { context.configure({ device, format, alphaMode: 'opaque' }); }
  catch (error) { draw.dispose(); disposer.dispose(); throw error; }
  const rigs: CameraRig[] = [];
  const lines: RacingLineMode[] = [];
  let defaultLine = opts.racingLine;
  let disposed = false;
  let lastTime = NaN;
  return {
    render(frame, views, dt) {
      if (disposed || !frame.cars.length || !views.length) return;
      const cw = canvas.clientWidth, ch = canvas.clientHeight;
      if (cw && ch) {
        const scale = Math.min((globalThis.devicePixelRatio || 1) * opts.settings.resolutionScale, 1.5,
          Math.sqrt(3686400 / (cw * ch)), device.limits.maxTextureDimension2D / Math.max(cw, ch));
        const w = Math.max(1, Math.floor(cw * scale)), h = Math.max(1, Math.floor(ch * scale));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      }
      const target = context.getCurrentTexture();
      const list = views.slice(0, 4).map((view, index) => ({ view, index, rect: viewportRect(view.viewport, target.width, target.height) }))
        .filter(({ rect }) => rect.w > 0 && rect.h > 0);
      const cars: DrawCar[] = frame.cars.slice(0, RACE_CAPACITY - 1);
      const sc = frame.safetyCar;
      if (sc) cars.push({ ...sc, carId: SAFETY_CAR, pitch: sc.pitch ?? 0, roll: 0, steerAngle: 0 });
      const elapsed = frame.time - lastTime;
      const seek = elapsed < 0 || elapsed > .5 || (dt === 0 && elapsed > 0);
      if (seek) {
        for (const camera of rigs) camera.reset();
        crew.reset();
      }
      lastTime = rig.time = frame.time;
      const fallback = frame.cars.find(c => c.visible && !c.ghost) ?? frame.cars[0];
      crew.update(frame.cars, frame.time, list.map(({ view, index }) => {
        if (!seek && rigs[index]) return rigs[index].camera.position;
        const targetCar = frame.cars.find(c => c.carId === view.carId) ?? fallback;
        return new Vector3(targetCar.x, targetCar.y, targetCar.z);
      }));
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        if (!('pitService' in car) || car.pitService === undefined) continue;
        const lift = crew.liftFor(car.carId);
        if (lift) cars[i] = { ...car, y: car.y + lift };
      }
      list.forEach(({ view, index, rect }, i) => {
        const car = frame.cars.find(c => c.carId === view.carId) ?? fallback;
        const camera = rigs[index] ??= new CameraRig();
        if (camera.camera.coordinateSystem !== WebGPUCoordinateSystem) {
          camera.camera.coordinateSystem = WebGPUCoordinateSystem;
          camera.camera.updateProjectionMatrix();
        }
        camera.update(view.camera, view.lookBack, car.carId, car, rect.w / rect.h, dt, rig);
        if (car.pitService !== undefined && !view.lookBack && (view.camera === 'chase' || view.camera === 'chaseFar')) {
          const cam = camera.camera, side = track.pit.side;
          const sin = Math.sin(car.yaw), cos = Math.cos(car.yaw);
          const ahead = car.pitWork?.kind === 'rearWing' ? -4.5 : 4.5;
          cam.position.set(car.x + side * 6.1 * cos + ahead * sin, car.y + 3.45, car.z - side * 6.1 * sin + ahead * cos);
          cam.lookAt(car.x, car.y + .58, car.z);
          cam.fov = Math.min(110, Math.max(44, 360 / Math.PI * Math.atan(.84 * rect.h / rect.w)));
          cam.updateProjectionMatrix();
          cam.updateMatrixWorld();
        }
        draw(target, cars, {
          target: car, axles, camera: camera.camera, rect, first: i === 0, last: i === list.length - 1, seek,
          line: lines[index] ?? defaultLine, lit: frame.startLights.out ? 0 : frame.startLights.lit,
          night: opts.timeOfDay === 'night' ? 1 : opts.timeOfDay === 'dusk' ? .55 : 0,
          wet: frame.weather.wetness, rain: frame.weather.rain, time: frame.time,
          dt: !seek && elapsed > 0 && dt > 0 ? Math.min(.1, elapsed) : 0,
        });
      });
    },
    getCameraPosition(index) {
      const p = (rigs[index] ?? rigs[0])?.camera.position;
      return p ? { x: p.x, y: p.y, z: p.z } : { x: 0, y: 0, z: 0 };
    },
    setRacingLine(mode, index) {
      if (index === undefined) { defaultLine = mode; lines.length = 0; }
      else if (Number.isInteger(index) && index >= 0 && index < 4) lines[index] = mode;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      draw.dispose();
      disposer.dispose();
      context.unconfigure();
      rigs.length = 0;
    },
  };
}
