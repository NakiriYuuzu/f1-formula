/**
 * The game without a screen: the input and the session of one source tree, run frame by frame as App runs them, on a clock
 * set by hand. Only the HUD is a stand-in (its numbers are read from the tree); picture and sound are left out.
 */
import { realpathSync } from 'node:fs';

/** What a tree has to offer, and where. */
const MODULES = {
  runtime: 'app/SessionRuntime', clock: 'app/clock', input: 'input/index', race: 'race/index', tracks: 'data/tracks/index', season: 'supernova/seasonTracks',
  defaults: 'core/defaults', builder: 'meta/sessionBuilder', client: 'net/client', loopback: 'net/loopback', physics: 'physics/index', track: 'track/track', math: 'core/math',
  cameras: 'render/cameras', dims: 'render/car/dims',
} as const;
export type Modules = Record<keyof typeof MODULES, any>;

/** The HUD does nothing here but keep what it can tell the session (`root.orders`); every other call goes nowhere. */
export function hudStandIn(source: string): string {
  return `${[...source.matchAll(/^export const \w+ = [\d.]+;$/gm)].map((m) => m[0]).join('\n')}
export class HudLayer {
  constructor(root, track, views, settings, orders) {
    root.orders = orders;
    return new Proxy(this, { get: (hud, key) => (key in hud ? hud[key] : () => undefined) });
  }
  onPauseKey(paused) { return paused ? 'resume' : 'pause'; }
}`;
}

export async function loadGame(root: string): Promise<Game> {
  const at = realpathSync(root), hud = `${at}/src/ui/hud/index.ts`;
  Bun.plugin({
    name: 'no-hud',
    setup(build) {
      build.onLoad({ filter: /\/src\/ui\/hud\/index\.ts$/ }, async ({ path }) => {
        const source = await Bun.file(path).text();
        return { loader: 'ts', contents: path === hud ? hudStandIn(source) : source };
      });
    },
  });
  const loaded = await Promise.all(Object.entries(MODULES).map(async ([name, path]) => [name, await import(`${at}/src/${path}`)]));
  return new Game(Object.fromEntries(loaded), at);
}

/** The clock of one computer (ms), as performance.now() gives it there. */
export interface Clock {
  now: number;
}

/** The machine's own clock, for measuring. */
export const realNow: () => number = performance.now.bind(performance);

export class Game {
  constructor(readonly modules: Modules, readonly root = '') {
    modules.season.installSeasonTracks();
  }

  get step(): number {
    return this.modules.defaults.SIM_DT;
  }

  /** From here on the game reads this clock. */
  on(clock: Clock): void {
    performance.now = () => clock.now;
  }
}

const silent = new Proxy({}, { get: () => () => undefined });

export interface PlayOptions {
  clock: Clock;
  /** the recorder (src/app/record/tape.ts of the same tree) */
  tape?: any;
  net?: any;
  /** ms the machine takes to draw a picture, asked once a frame: the clock moves on by it in the middle of the frame */
  work?: () => number;
  /** the game's own chase camera behind the car */
  camera?: boolean;
}

/** One computer with the game on it. */
export class Play {
  readonly input: any;
  readonly session: any;
  /** what the HUD can tell the session: pit calls, retiring, ... */
  readonly orders: Record<string, (...args: any[]) => void>;
  private readonly heard = new Map<string, ((e: any) => void)[]>();

  constructor(readonly game: Game, config: any, readonly settings: any, private readonly options: PlayOptions) {
    const { modules } = game, { clock, tape, net, work, camera } = options;
    game.on(clock);
    const listen = { addEventListener: (type: string, fn: any) => { this.heard.set(type, [...(this.heard.get(type) ?? []), fn]); }, removeEventListener() {} };
    this.input = new modules.input.InputManager(settings);
    if (tape) this.input.watchKeys(tape.keys);
    this.input.attach({ ...listen, document: { ...listen, hidden: false, documentElement: { setAttribute() {} } } });
    const track = modules.tracks.getLayout(config.layoutId), root: any = {};
    const rig = camera ? new modules.cameras.CameraRig() : null;
    const seen = { settings, time: 0, dims: modules.dims.carDims(), track, frame: null, tvSpots: [], steady: true };
    const scene = {
      render(frame: any, views: any[], dt: number) {
        if (rig) {
          const car = frame.cars.find((c: any) => c.carId === views[0].carId);
          rig.update(views[0].camera, views[0].lookBack, car.carId, car, 16 / 9, dt, { ...seen, time: frame.time });
        }
        clock.now += work?.() ?? 0;
      },
      getCameraPosition: () => ({ x: 0, y: 0, z: 0 }), getCamera: () => rig?.camera ?? null, setRacingLine() {}, dispose() {},
    };
    const deps = { uiRoot: root, audio: silent, input: this.input, settings: () => settings, quit() {}, openSettings() {}, toggleFullscreen() {}, fastForwardStarted() {}, tape };
    const world = net?.role === 'client' ? net.client.world : modules.race.createWorld(config, track);
    this.session = new modules.runtime.SessionRuntime(deps, world, { returnTo: 'main', weekendQueue: [], round: null, storyId: null }, track, scene, net ?? null);
    this.orders = new Proxy({}, { get: (_, name) => root.orders[name] });
  }

  get car(): any {
    return this.session.client?.car ?? this.session.world.cars[this.session.ownCarId];
  }

  /** A key goes down or up. `made`: when, if not now. */
  key(type: 'keydown' | 'keyup', code: string, repeat = false, made = this.options.clock.now): void {
    this.game.on(this.options.clock);
    this.options.tape?.keyed(made);
    const event = { type, code, repeat, timeStamp: made, isComposing: false, metaKey: false, target: null, cancelable: false, preventDefault() {} };
    for (const fn of this.heard.get(type) ?? []) fn(event);
  }

  /** A picture, `sim` s after the last one. `actions`: in place of what the keys ask for (pause, flashback, ...). `background`: a hidden host's, without a picture. */
  frame(sim: number, actions?: readonly any[], background = false): void {
    this.game.on(this.options.clock);
    const dt = this.game.modules.clock.clampFrameDt(sim);
    this.input.update(dt);
    const asked = this.input.consumeActions();
    this.input.consumeMenuInputs();
    this.session.frame(dt, 60, actions ?? asked, [], { simDt: sim, background });
  }
}
