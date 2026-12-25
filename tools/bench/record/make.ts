/**
 * Makes recordings without a player, to try the readers on:
 *
 *   bun tools/bench/record/make.ts drive <file.f1rec> [--seconds 60] [--layout suzuka] [--seed 1] [--cars 1] [--weave 0.5] [--fps 60]
 *   bun tools/bench/record/make.ts pair <directory> [--seconds 60] [--seed 1] [--cars 22] [--fps 60,60] [--plant "host stall@20x300"]... [--uneven 0]
 *
 * The drive has what a real one has: uneven pictures, some too long and some without a step, a pause, a flashback, a
 * restart, another steering sensitivity on the way, marks. With --twice all is done a second time without the recorder: the
 * world must end up the same.
 */
import { Tape, type Keeper } from '../../../src/app/record/tape';
import { Driver, dice } from './driver';
import { Shelf } from './file';
import { loadGame, Play, type Game } from './game';
import { simulatePair, type Plant } from './pair';

export interface DriveOptions {
  seconds?: number;
  layout?: string;
  seed?: number;
  /** 1: alone against the clock, else a race */
  cars?: number;
  /** left and right every so many seconds, instead of along the road */
  weave?: number;
  fps?: number;
  recorded?: boolean;
  /** where the recording goes instead of into the file that is returned */
  keeper?: Keeper;
  /** changes the session before it starts */
  change?: (config: any) => void;
}

export function drive(game: Game, { seconds = 60, layout = 'suzuka', seed = 1, cars = 1, weave = 0, fps = 60, recorded = true, keeper, change }: DriveOptions = {}): { file: Uint8Array; name: string; world: string } {
  const { config } = game.modules.builder.buildQuickStart({ kind: cars > 1 ? 'race' : 'tt', layoutId: layout, seed, laps: 20 });
  if (cars > 1) config.grid = [...config.grid.filter((g: any) => g.playerIndex >= 0), ...config.grid.filter((g: any) => g.playerIndex < 0)].slice(0, cars);
  change?.(config);
  const settings = structuredClone(game.modules.defaults.DEFAULT_SETTINGS), clock = { now: 1234.5 }, shelf = new Shelf();
  const tape = recorded ? new Tape(keeper ?? shelf, { browser: 'none' }) : undefined, random = dice(seed);
  const play = new Play(game, config, settings, { clock, tape, camera: true, work: () => 2 + 3 * random() });
  const driver = new Driver(play, 0.9, weave);
  const press = (code: string): void => { play.key('keydown', code); play.key('keyup', code); };
  // at these shares of the drive
  const plan: [share: number, what: () => void][] = [
    [0.2, () => press('Escape')], [0.22, () => press('Escape')],
    [0.3, () => tape?.mark()],
    [0.4, () => press(settings.keyBindings.flashback[0])],
    [0.6, () => { settings.steeringSensitivity *= 0.8; tape?.settings(settings); play.input.applySettings(settings); play.session.applySettings(settings); }],
    [0.7, () => tape?.mark()],
    [0.8, () => { if (cars === 1) play.session.restart(); }],
  ];
  for (let t = 0; t < seconds;) {
    const r = random(), dt = (1 / fps) * (r < 0.03 ? 2 : r < 0.032 ? 9 : r < 0.05 ? 0.3 : 0.95 + 0.1 * random());
    t += dt;
    clock.now = 1234.5 + t * 1000;
    while (plan.length > 0 && t > plan[0]![0] * seconds) plan.shift()![1]();
    driver.drive(t, dt);
    play.frame(dt);
  }
  const world = JSON.stringify(play.session.world);
  play.session.dispose();
  return { file: shelf.file, name: shelf.name, world };
}

if (import.meta.main) {
  const args = Bun.argv.slice(2), [what, out] = args;
  const text = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined), number = (name: string): number | undefined => (text(name) === undefined ? undefined : Number(text(name)));
  if (!out || (what !== 'drive' && what !== 'pair')) {
    console.error('usage: bun tools/bench/record/make.ts drive <file.f1rec> | pair <directory>  (options: see the top of the file)');
    process.exit(2);
  }
  const game = await loadGame(`${import.meta.dir}/../../..`);
  if (what === 'drive') {
    const options = { seconds: number('--seconds'), layout: text('--layout'), seed: number('--seed'), cars: number('--cars'), weave: number('--weave'), fps: number('--fps') };
    const { file, world } = drive(game, options);
    await Bun.write(out, file);
    console.log(`${out}: ${file.length} bytes`);
    if (args.includes('--twice')) console.log(`without the recorder: ${drive(game, { ...options, recorded: false }).world === world ? 'the same world' : 'ANOTHER WORLD'}`);
  } else {
    const plants = args.flatMap((a, i): Plant[] => {
      if (a !== '--plant') return [];
      const [, name, at, ms] = /^(.*)@([\d.]+)x([\d.]+)$/.exec(args[i + 1] ?? '') ?? [];
      return [{ what: name as Plant['what'], at: Number(at), ms: Number(ms) }];
    });
    const fps = text('--fps')?.split(',').map(Number) as [number, number] | undefined;
    const options = { seconds: number('--seconds') ?? 60, seed: number('--seed'), cars: number('--cars'), uneven: number('--uneven'), fps, plants }, pair = simulatePair(game, options);
    for (const side of ['host', 'guest'] as const) {
      await Bun.write(`${out}/${side}.f1rec`, pair[side]);
      console.log(`${out}/${side}.f1rec: ${pair[side].length} bytes`);
    }
    if (args.includes('--twice')) console.log(`without the recorder: ${simulatePair(game, { ...options, recorded: false }).worlds.join() === pair.worlds.join() ? 'the same worlds' : 'OTHER WORLDS'}`);
  }
}
