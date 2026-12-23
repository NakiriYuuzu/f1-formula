/**
 * One source tree under test: its physics, its input code and its circuits behind one face, so that the same bench
 * drives the original game (b0c1758), any film/* branch and whatever film/engine becomes. Everything that differs
 * between trees is in this file.
 */
export const DEG = 180 / Math.PI;
export const G = 9.81;

export type Preset = 'beginner' | 'intermediate' | 'expert';
export const PRESETS: readonly Preset[] = ['beginner', 'intermediate', 'expert'];
export type Condition = 'dry' | 'damp' | 'rain';
/** The game's own light and heavy rain, on the tyre for it. */
export const CONDITIONS: Record<Condition, { kind: string; rain: number; wetness: number; tyre: string }> = {
  dry: { kind: 'clear', rain: 0, wetness: 0, tyre: 'soft' },
  damp: { kind: 'lightRain', rain: 0.42, wetness: 0.45, tyre: 'inter' },
  rain: { kind: 'heavyRain', rain: 0.92, wetness: 0.9, tyre: 'wet' },
};

export interface Control {
  throttle: number;
  brake: number;
  steer: number;
  shiftUp: boolean;
  shiftDown: boolean;
  drsPressed: boolean;
  ersCycle: boolean;
  limiterToggle: boolean;
  overtakeHeld: boolean;
}
export const control = (throttle: number, brake: number, steer: number): Control =>
  ({ throttle, brake, steer, shiftUp: false, shiftDown: false, drsPressed: false, ersCycle: false, limiterToggle: false, overtakeHeld: false });

/** What lies under a wheel: height (m) and the share of a fully wet road's water. */
export interface Ground {
  surface: string;
  height: number;
  wet: number;
}
export type Road = (x: number, z: number) => Ground;

/** The car as a tester's instruments see it. Everything is right-positive. */
export interface Reading {
  t: number;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  /** yaw rate (rad/s), lateral acceleration of the path (m/s²), body slip (rad, + = it slides to the right of its nose) */
  r: number;
  ay: number;
  beta: number;
  /** slip angle at the rear axle (rad), and the angle of the front wheels */
  rear: number;
  wheel: number;
  roll: number;
}

export type Tree = Awaited<ReturnType<typeof loadTree>>;

export async function loadTree(root: string) {
  const get = (path: string): Promise<any> => import(`${root}/src/${path}`);
  const maybe = async (path: string): Promise<any> => ((await Bun.file(`${root}/src/${path}.ts`).exists()) ? get(path) : null);
  // the original game: no road under each wheel, its own teams; the season's circuits come from the edition beside it
  const edition = await maybe('data/championship2025');
  edition?.setSupernova2025(true);
  (await get('supernova/seasonTracks')).installSeasonTracks();
  edition?.setSupernova2025(false);
  const original = edition !== null;

  const [defaults, physics, core, touch, tilt, smoothing, clock, controls, race, env, tracks, road, contract] = await Promise.all([
    get('core/defaults'), get('physics/index'), get('input/core'), get('input/touch'), get('input/tilt'), get('input/smoothing'), get('app/clock'),
    get('app/controls'), get('race/index'), get('race/env'), get('data/tracks/index'), get('track/track'), get('supernova/contract'),
  ]);
  const film = await maybe('data/filmGrid');
  const { teams, drivers } = film ? film.FILM_GRID : await get('data/teams').then((m) => ({ teams: m.TEAMS, drivers: m.DRIVERS }));
  const team = teams.find((t: any) => t.id === 'mclaren') ?? teams.find((t: any) => t.id === 'nordlys') ?? teams[0];
  const driver = drivers.find((d: any) => d.teamId === team.id);
  const DT: number = defaults.SIM_DT;
  /** the 40 real circuits (the five invented ones are left out) */
  const circuits: string[] = tracks.REAL_TRACK_DEFS.map((d: any) => d.id);

  /** A player alone on a circuit, as the game starts a time trial. */
  function world(layoutId: string, preset: Preset, condition: Condition, seed = 3, damage = 'off') {
    const track = tracks.getLayout(layoutId);
    const seat = { driverId: driver.id, teamId: team.id, playerIndex: 0 };
    const { kind, rain, wetness, tyre } = CONDITIONS[condition];
    // (the bench shifts gears for nobody: a manual box says nothing about the grip)
    const assists = { ...defaults.ASSIST_PRESETS[preset], gearbox: 'auto' };
    const w = race.createWorld({
      mode: 'timeTrial', kind: 'timeTrial', layoutId, laps: 1, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false,
      timeOfDay: 'day', aiDifficulty: 90, regulation: '2025', players: [{ ...seat, setup: { ...defaults.DEFAULT_SETUP }, assists }],
      grid: [{ ...seat, startCompound: tyre }], teams, drivers, rules: { ...defaults.DEFAULT_RULES, damage, trackLimits: false }, seed, ghost: null, objective: null,
    }, track);
    Object.assign(w.weather, { kind, rain, wetness, ...('offLine' in w.weather ? { offLine: wetness } : {}) });
    return { world: w, track, car: w.cars[0] };
  }

  const templates = new Map<string, { env: any; spec: any }>();
  /** What the game itself hands to the physics for a player with these assists (so that new fields come along), and his car. */
  function template(preset: Preset, condition: Condition) {
    const key = `${preset}/${condition}`;
    let t = templates.get(key);
    if (!t) {
      const { world: w, track, car } = world('silverstone', preset, condition);
      t = { env: { ...env.buildEnv(w, track, car), assistTargetSpeed: null, wearMultiplier: 0 }, spec: car.spec };
      delete t.env.wake;
      templates.set(key, t);
    }
    return t;
  }

  const forwardOf = (yaw: number) => [Math.sin(yaw), Math.cos(yaw)] as const;

  /** A car on an endless flat field, rolling at `kmh` with warm tyres. */
  class Pad {
    readonly env: any;
    readonly spec: any;
    phys: any;
    t = 0;
    ay = 0;
    constructor(readonly preset: Preset, readonly kmh: number, readonly condition: Condition = 'dry', public road: Road | null = null, readonly tyre?: string) {
      const { env: e, spec } = template(preset, condition);
      this.env = { ...e };
      this.spec = spec;
      this.phys = rolling({ x: 0, y: 0, z: 0, yaw: 0 }, spec, kmh / 3.6, tyre ?? CONDITIONS[condition].tyre, 20);
      this.level(CONDITIONS[condition].wetness);
    }
    private level(wet: number) {
      const patch = () => ({ surface: 'asphalt', height: 0, water: wet * contract.WATER.asphalt });
      this.env.surface = 'asphalt';
      this.env.wetness = wet;
      if (!original) this.env.wheelRoad = { grade: 0, crossGrade: 0, patches: [patch(), patch(), patch(), patch()] };
    }
    step(input: Control): Reading {
      const p = this.phys;
      if (this.road) {
        const { road } = this;
        const [sin, cos] = forwardOf(p.yaw);
        if (original) {
          const g = road(p.x, p.z);
          this.env.surface = g.surface;
          this.env.wetness = g.wet;
        } else {
          const half = this.spec.trackWidth / 2, a = this.spec.cgToFront, b = this.spec.cgToRear;
          const patches = [[half, a], [-half, a], [half, -b], [-half, -b]].map(([x, z]) => {
            const g = road(p.x + x * cos + z * sin, p.z - x * sin + z * cos);
            return { surface: g.surface, height: g.height, water: g.wet * (contract.WATER[g.surface === 'grass' || g.surface === 'gravel' ? 'grass' : g.surface === 'kerb' ? 'kerb' : 'asphalt']) };
          });
          this.env.wheelRoad = { grade: 0, crossGrade: 0, patches };
        }
      }
      const { vx, vz } = p;
      physics.stepCarPhysics(p, this.spec, input, this.env, DT);
      this.t += DT;
      const [sin, cos] = forwardOf(p.yaw);
      this.ay = ((p.vx - vx) * -cos + (p.vz - vz) * sin) / DT;
      return this.read();
    }
    read(): Reading {
      return { t: this.t, ay: this.ay, ...pose(this.phys, this.spec) };
    }
    /** The same car at this moment, to try something else with it. */
    fork(): Pad {
      const twin: Pad = Object.create(Pad.prototype);
      return Object.assign(twin, this, { env: { ...this.env }, phys: structuredClone(this.phys) });
    }
  }

  function pose(p: any, spec: any) {
    const u = Math.max(0.5, Math.abs(p.vLong));
    return {
      x: p.x as number, z: p.z as number, yaw: p.yaw as number, speed: p.speed as number, r: -p.yawRate as number, beta: Math.atan2(p.vLat, u),
      rear: Math.atan2(p.vLat + p.yawRate * spec.cgToRear, u), wheel: p.steerAngle as number, roll: p.roll as number,
    };
  }

  /** A car rolling at `v` m/s, as the game places one on a flying lap (race/world.ts). */
  function rolling(at: { x: number; y: number; z: number; yaw: number }, spec: any, v: number, tyre: string, fuel: number) {
    const p = physics.createCarPhysics(at, tyre, fuel, spec);
    const window = physics.COMPOUND_PARAMS[tyre];
    const temp = (window.windowLo + window.windowHi) / 2;
    if (physics.warmTyres) physics.warmTyres(p.tire, temp);
    else p.tire.temp = temp;
    const [sin, cos] = forwardOf(p.yaw);
    p.vx = sin * v;
    p.vz = cos * v;
    p.speed = p.vLong = v;
    let gear = 1;
    while (gear < spec.gearRatios.length && physics.rpmForSpeed(spec, gear, v) > spec.shiftRpm * 0.9) gear++;
    p.gear = gear;
    p.rpm = physics.rpmForSpeed(spec, gear, v);
    return p;
  }

  return {
    root, original, DT, defaults, physics, core, touch, tilt, smoothing, clock, controls, race, tracks, road, circuits, team,
    world, Pad, pose, rolling, maybe, get,
    /** slip angle (rad) at which the tyre gives most */
    peak: (spec: any): number => spec.peakSlipAngle ?? Math.tan(Math.PI / (2 * spec.tyreC)) / spec.tyreB,
  };
}

export type Pad = InstanceType<Tree['Pad']>;
