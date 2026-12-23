/**
 * Is the car good to drive? One table and one JSON file for the source tree at <root>:
 *
 *   bun tools/bench/feel/run.ts <root> [--quick] [--out file.json] [--parts moves,laps]
 *   bun tools/bench/feel/run.ts --compare a.json b.json ...
 *
 * The JSON goes to /tmp/f1-feel/<commit>.json when --out does not say otherwise. <root> is any checkout or `git archive` of the game with a node_modules beside its src (a link will do).
 */
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { DEVICES } from './cockpit';
import { drive, tally, type Drive, type Lap } from './laps';
import { SPEEDS, UPSETS, laneChange, pull, release, sine, step, straighten, swing, tap, tapped, upsets, weave, type Upset } from './moves';
import { compare, print, type Report, type Row } from './report';
import { LEARN_AT, learn } from './skill';
import { CONDITIONS, DEG, G, PRESETS, loadTree, type Condition, type Preset, type Tree } from './tree';
import { views } from './view';

const args = Bun.argv.slice(2);
const flag = (name: string): string | null => { const i = args.indexOf(`--${name}`); return i < 0 ? null : (args[i + 1] ?? ''); };
/** Processes at once: the machine is shared. */
const WORKERS = 3;

const SHARES = [0.85, 0.95, 1] as const;
const FPS = [30, 60, 120] as const;
const QUICK_CIRCUITS = ['silverstone', 'monaco', 'suzuka', 'hungaroring'];

const at = (kmh: readonly number[]): string[] => kmh.map(String);

async function moves(tree: Tree): Promise<Row[]> {
  const rows: Row[] = [], preset: Preset = 'intermediate', skill = learn(tree, preset, 'dry', 'medium');
  const row = (id: string, title: string, unit: string, digits: number, columns: string[], values: Row['values'], good?: Row['good']) =>
    rows.push({ id, title, unit, digits, columns, values, good });
  const fast = at(SPEEDS);

  const learned = at(LEARN_AT);
  row('circle.g', 'ISO 4138 circle: most it corners', 'g', 2, learned, skill.rows.map((r) => r.most / G), 'high');
  row('circle.k', 'ISO 4138 circle: understeer', 'deg/g', 3, learned, skill.rows.map((r) => r.understeer));
  row('circle.rear', 'ISO 4138 circle: rear slip at the most', 'deg', 1, learned, skill.rows.map((r) => -r.rear * DEG));
  row('circle.spun', 'ISO 4138 circle: wheel to the stop turns it round', '', 0, learned, skill.rows.map((r) => (r.spun ? 'SPIN' : 'no')));

  for (const [by, name] of [['half', 'stick to half the grip'], ['keys', 'key held']] as const) {
    const s = SPEEDS.map((v) => step(tree, preset, skill, v, by));
    row(`step.${by}.t90`, `ISO 7401 step, ${name}: 90 % of the turning after`, 's', 2, fast, s.map((x) => x.yaw.t90), 'low');
    row(`step.${by}.over`, `ISO 7401 step, ${name}: overshoot of the turning`, '%', 0, fast, s.map((x) => 100 * x.yaw.over), 'low');
    row(`step.${by}.settled`, `ISO 7401 step, ${name}: within 5 % for good after`, 's', 2, fast, s.map((x) => x.yaw.settled), 'low');
    row(`step.${by}.jerk`, `ISO 7401 step, ${name}: yaw jerk p99`, 'rad/s3', 0, fast, s.map((x) => x.yawJerk), 'low');
    row(`step.${by}.jerkMax`, `ISO 7401 step, ${name}: yaw jerk, worst`, 'rad/s3', 0, fast, s.map((x) => x.yawJerkMax), 'low');
  }
  for (const hz of [0.5, 1, 2]) {
    const s = SPEEDS.map((v) => sine(tree, preset, skill, v, hz));
    row(`sine.${hz}.lag`, `ISO 7401 sine ${hz} Hz: turning behind the hand`, 'ms', 0, fast, s.map((x) => x.yaw.ms), 'low');
    row(`sine.${hz}.gain`, `ISO 7401 sine ${hz} Hz: turning per full steering`, 'rad/s', 2, fast, s.map((x) => x.yaw.gain));
  }
  for (const share of [0, 0.7]) {
    const s = SPEEDS.map((v) => swing(tree, preset, skill, v, share));
    const where = share ? 'at 0.7 of the grip' : 'straight on';
    row(`swing.${share}.t10`, `Free swing ${where}: a push is gone to 10 % after`, 's', 2, fast, s.map((x) => x.gone), 'low');
    row(`swing.${share}.damping`, `Free swing ${where}: damping ratio`, '', 2, fast, s.map((x) => x.damping));
    row(`swing.${share}.hz`, `Free swing ${where}: natural frequency`, 'Hz', 1, fast, s.map((x) => x.hz));
  }
  for (const [device, fps] of [['keys', 30], ['keys', 60], ['keys', 120], ['pad', 60]] as const) {
    const s = SPEEDS.map((v) => weave(tree, preset, v, device, fps)), name = `Weave L/R every 0.5 s, ${device} at ${fps} fps`, id = `weave.${device}.${fps}`;
    row(`${id}.acc`, `${name}: yaw acceleration, worst`, 'rad/s2', 1, fast, s.map((x) => x.yawAcc), 'low');
    row(`${id}.jerk`, `${name}: yaw jerk p99`, 'rad/s3', 0, fast, s.map((x) => x.yawJerk), 'low');
    row(`${id}.side`, `${name}: sideways jerk p99`, 'm/s3', 0, fast, s.map((x) => x.sideJerk), 'low');
    if (fps === 60) row(`${id}.slip`, `${name}: body slip, worst`, 'deg', 1, fast, s.map((x) => (x.spin === null ? x.slip : `${x.slip.toFixed(0)} SPIN`)), 'low');
    if (fps === 60 && device === 'keys') row(`${id}.jump`, `${name}: steering in one step`, 'of the lock', 2, fast, s.map((x) => x.jump), 'low');
  }
  const taps = SPEEDS.map((v) => tapped(tree, preset, skill, v));
  row('tapped.ripple', 'Bend held by tapping a key: turning up and down', '% of it', 0, fast, taps.map((x) => 100 * x.ripple), 'low');
  row('tapped.jerk', 'Bend held by tapping a key: yaw jerk p99', 'rad/s3', 0, fast, taps.map((x) => x.yawJerk), 'low');

  const RELEASED = [60, 90, 150, 220, 290], gone = at(RELEASED), pedals = ['hold', 'full'] as const;
  const t = RELEASED.map((v) => tap(tree, preset, v));
  row('tap.half', 'One tap of 0.1 s: half of what it does is there after', 's', 3, gone, t.map((x) => x.half), 'low');
  row('tap.peak', 'One tap of 0.1 s: turning, most', 'deg/s', 1, gone, t.map((x) => x.peak));
  row('tap.gone', 'One tap of 0.1 s: over after', 's', 2, gone, t.map((x) => x.gone), 'low');
  const let_go = RELEASED.map((v) => [0.5, 1, 2].flatMap((hold) => pedals.map((p) => release(tree, preset, v, hold, p))));
  row('release.swings', 'Full lock, let go: swings to the other side, worst (1 at most)', '', 0, gone, let_go.map((xs) => Math.max(...xs.map((x) => x.swings))), 'low');
  row('release.back', 'Full lock, let go: turning back the other way, worst', '% of it', 0, gone, let_go.map((xs) => 100 * Math.max(...xs.map((x) => x.back))), 'low');
  row('release.settled', 'Full lock, let go: straight after', 's', 2, gone, let_go.map((xs) => xs.reduce((a, x) => a + x.settled, 0) / xs.length), 'low');
  const mend = RELEASED.map((v) => [0.5, 1, 2].flatMap((hold) => pedals.flatMap((p) => [-0.08, -0.04, 0.04, 0.08].map((miss) => straighten(tree, preset, skill, v, hold, p, miss)))));
  const avg = (f: (x: ReturnType<typeof straighten>) => number) => mend.map((xs) => xs.reduce((a, x) => a + f(x), 0) / xs.length);
  row('straight.swings', 'Full lock, tapped straight by a player: swings', '', 1, gone, avg((x) => x.swings), 'low');
  row('straight.back', 'Full lock, tapped straight by a player: turning back the other way', '% of it', 0, gone, avg((x) => 100 * x.back), 'low');
  row('straight.time', 'Full lock, tapped straight by a player: straight after', 's', 2, gone, avg((x) => x.straight), 'low');
  row('straight.taps', 'Full lock, tapped straight by a player: taps', '', 1, gone, avg((x) => x.taps), 'low');
  row('straight.spins', 'Full lock, tapped straight by a player: spins', '%', 0, gone, avg((x) => (x.spin ? 100 : 0)), 'low');

  const OUT = [90, 120, 150, 185], pulls = OUT.map((v) => pull(tree, preset, skill, v));
  row('pull.yaw', 'Foot down out of a bend, through the gears: largest blow to the nose in a step', 'rad/s2', 1, at(OUT), pulls.map((x) => x.yaw), 'low');
  row('pull.along', 'Foot down out of a bend, through the gears: largest blow along in a step', 'm/s2', 1, at(OUT), pulls.map((x) => x.along), 'low');

  const run = await upsets(tree), kinds = Object.keys(UPSETS) as Upset[];
  const names: Record<Upset, string> = { lift: 'lift 9816', brake: 'brake 7975', trail: 'trail brake', power: 'power on', kerb: 'kerb', patch: 'wet patch' };
  for (const p of PRESETS) {
    const own = learn(tree, p, 'dry', 'medium'), s = kinds.map((k) => run(p, own, k)), columns = kinds.map((k) => names[k]);
    row(`upset.${p}.slip`, `Upset in a bend, ${p}: body slip, worst`, 'deg', 1, columns, s.map((x) => (x.spin === null ? x.slip : `SPIN ${x.spin.toFixed(1)}s`)), 'low');
    row(`upset.${p}.tuck`, `Upset in a bend, ${p}: turns in (+) or runs wide (-)`, '%', 0, columns, s.map((x) => 100 * x.tuck));
    row(`upset.${p}.warning`, `Upset in a bend, ${p}: first slide to no return`, 's', 2, columns, s.map((x) => x.warning), 'high');
    row(`upset.${p}.caught`, `Upset in a bend, ${p}: caught by keys / pad`, '', 0, columns, s.map((x) => (x.spin === null ? 'no spin' : `${x.keys ? 'yes' : 'NO'} / ${x.pad ? 'yes' : 'NO'}`)));
    if (p === 'intermediate') row(`upset.${p}.jerk`, `Upset in a bend, ${p}: yaw jerk p99`, 'rad/s3', 0, columns, s.map((x) => x.yawJerk), 'low');
  }
  for (const kmh of [80, 150, 220]) {
    const all = DEVICES.map((d) => ['a', 'b', 'c', 'd', 'e'].map((seed) => laneChange(tree, preset, skill, kmh, d, seed)));
    const avg = (f: (x: ReturnType<typeof laneChange>) => number) => all.map((xs) => xs.reduce((a, x) => a + f(x), 0) / xs.length);
    const name = `ISO 3888-1 lane change, ${kmh} km/h`;
    row(`lane.${kmh}.hit`, `${name}: outside the cones by`, 'm', 2, [...DEVICES], avg((x) => x.hit), 'low');
    row(`lane.${kmh}.turns`, `${name}: turning back and forth (2 needed)`, '', 1, [...DEVICES], avg((x) => x.wobbles), 'low');
    row(`lane.${kmh}.jerk`, `${name}: yaw jerk p99`, 'rad/s3', 0, [...DEVICES], avg((x) => x.yawJerk), 'low');
    row(`lane.${kmh}.spins`, `${name}: spins`, '%', 0, [...DEVICES], avg((x) => (x.spin ? 100 : 0)), 'low');
  }
  const film = await views(tree), seen = SPEEDS.map((v) => film(preset, skill, v));
  row('view.lag', 'Chase camera, weave at 1 Hz: the picture turns behind the car by', 'ms', 0, fast, seen.map((x) => x.follow[1].ms), 'low');
  row('view.gain', 'Chase camera, weave at 1 Hz: the picture turns, of what the car turns', '', 2, fast, seen.map((x) => x.follow[1].gain));
  row('view.roll', 'Chase camera, weave at 1 Hz: its lean behind the car by', 'ms', 0, fast, seen.map((x) => x.follow[1].rollMs), 'low');
  row('view.against', 'Chase camera, keys L/R: turns against the car', '% of the time', 0, fast, seen.map((x) => 100 * x.against), 'low');
  row('view.rest', 'Chase camera, full lock let go: turns on after the car is straight', 's', 2, fast, seen.map((x) => x.rest.view - x.rest.car), 'low');
  row('view.lean', 'Chase camera, full lock let go: leans on after the car is straight', 's', 2, fast, seen.map((x) => x.rest.roll - x.rest.car), 'low');
  for (const [i, fps] of [60, 120].entries()) {
    row(`view.${fps}.judder`, `Chase camera, keys L/R at ${fps} uneven fps: jolt a picture, p99`, 'px of 1440', 1, fast, seen.map((x) => x.judder[i]), 'low');
    row(`view.${fps}.shiver`, `Chase camera, straight on at ${fps} uneven fps: jolt a picture, p99`, 'px of 1440', 1, fast, seen.map((x) => x.shiver[i].p99), 'low');
  }
  return rows;
}

function plan(tree: Tree, quick: boolean): Drive[] {
  const drives: Drive[] = [];
  if (quick) {
    for (const id of QUICK_CIRCUITS) for (const share of [0.95, 1]) {
      for (const device of DEVICES) drives.push({ id, device, share, condition: 'dry', preset: 'intermediate', fps: 60 });
      for (const condition of ['damp', 'rain'] as const) drives.push({ id, device: 'keys', share, condition, preset: 'intermediate', fps: 60 });
      for (const preset of ['beginner', 'expert'] as const) drives.push({ id, device: 'keys', share, condition: 'dry', preset, fps: 60 });
    }
    return drives;
  }
  // every circuit, device, share, weather and preset; the frame rates take turns, so that each meets each of the others
  tree.circuits.forEach((id, i) => DEVICES.forEach((device, j) => SHARES.forEach((share, k) =>
    (Object.keys(CONDITIONS) as Condition[]).forEach((condition, m) => PRESETS.forEach((preset, n) =>
      drives.push({ id, device, share, condition, preset, fps: FPS[(i + j + k + m + n) % 3] }))))));
  return drives;
}

function lapRows(laps: readonly Lap[]): Row[] {
  const rows: Row[] = [];
  const group = (id: string, title: string, some: readonly Lap[], by: (l: Lap) => string, columns: string[]) => {
    const t = columns.map((c) => tally(some.filter((l) => by(l) === c)));
    const row = (key: string, name: string, unit: string, digits: number, f: (x: (typeof t)[number]) => number | null, good?: Row['good']) =>
      rows.push({ id: `${id}.${key}`, title: `${title}: ${name}`, unit, digits, columns, values: t.map((x) => (x.laps ? f(x) : null)), good });
    row('spins', 'spins', 'per 100 km', 1, (x) => x.spins, 'low');
    row('walls', 'walls', 'per 100 km', 1, (x) => x.walls, 'low');
    row('off', 'off the road', 's a lap', 1, (x) => x.off, 'low');
    row('clean', 'clean laps', '%', 0, (x) => 100 * x.clean, 'high');
    row('corrections', 'corrections by the driver', 'a bend', 1, (x) => x.corrections, 'low');
    row('wobbles', 'nose swings back', 'a bend', 1, (x) => x.wobbles, 'low');
    row('time', 'lap time', 'of the reference', 3, (x) => x.time, 'low');
    row('jerk', 'yaw jerk p99', 'rad/s3', 0, (x) => x.jerk, 'low');
    row('fall', 'a spin takes from 4 degrees out of line, median', 's', 2, (x) => x.fall, 'high');
  };
  const some = (f: (l: Lap) => boolean) => laps.filter(f), shares = [...new Set(laps.map((l) => l.share))].sort();
  const byDevice = shares.flatMap((s) => DEVICES.map((d) => `${d} ${s}`));
  group('laps.device', 'Laps, intermediate, dry', some((l) => l.preset === 'intermediate' && l.condition === 'dry'), (l) => `${l.device} ${l.share}`, byDevice);
  group('laps.weather', 'Laps, intermediate, keys', some((l) => l.preset === 'intermediate' && l.device === 'keys'), (l) => `${l.condition} ${l.share}`, shares.flatMap((s) => Object.keys(CONDITIONS).map((c) => `${c} ${s}`)));
  group('laps.preset', 'Laps, keys, dry', some((l) => l.device === 'keys' && l.condition === 'dry'), (l) => `${l.preset} ${l.share}`, shares.flatMap((s) => PRESETS.map((p) => `${p} ${s}`)));
  const rates = [...new Set(laps.map((l) => l.fps))].sort((a, b) => a - b);
  if (rates.length > 1) {
    group('laps.fps', 'Laps, all, by frame rate', laps, (l) => `${l.fps} fps`, rates.map((f) => `${f} fps`));
    group('laps.all', 'Laps, all, by device', laps, (l) => l.device, [...DEVICES]);
    group('laps.allWeather', 'Laps, all, by weather', laps, (l) => l.condition, Object.keys(CONDITIONS));
    group('laps.allPreset', 'Laps, all, by assists', laps, (l) => l.preset, [...PRESETS]);
    const worst = [...new Set(laps.map((l) => l.id))].map((id) => ({ id, spins: tally(some((l) => l.id === id)).spins })).sort((a, b) => b.spins - a.spins).slice(0, 12);
    rows.push({ id: 'laps.worst', title: 'Laps, all: the circuits with the most spins', unit: 'per 100 km', digits: 1, columns: worst.map((w) => w.id), values: worst.map((w) => w.spins) });
  }
  return rows;
}

const commitOf = async (root: string): Promise<string> => {
  const run = async (...cmd: string[]) => (await new Response(Bun.spawn(['git', '-C', root, ...cmd], { stderr: 'ignore' }).stdout).text()).trim();
  // (an archive is named by its folder)
  if ((await run('rev-parse', '--show-toplevel')) !== root) return root.split('/').at(-1)!;
  return (await run('rev-parse', '--short', 'HEAD')) + ((await run('status', '--porcelain', '--', 'src')) ? '+' : '');
};

async function main(): Promise<void> {
  if (args.includes('--compare')) {
    console.log(compare(await Promise.all(args.filter((a: string) => a !== '--compare').map((a: string) => Bun.file(a).json() as Promise<Report>))));
    return;
  }
  const t0 = performance.now(), root = resolve(args[0] ?? '.'), quick = args.includes('--quick');
  const share = flag('worker');
  if (share !== null) {
    // one of the processes of a run: its part of the work, as JSON on its own line
    const tree = await loadTree(root), [what, i, n] = share.split('/');
    const out = what === 'moves' ? await moves(tree) : plan(tree, quick).filter((_, k) => k % Number(n) === Number(i)).map((d) => drive(tree, d));
    console.log(`=${JSON.stringify(out)}`);
    return;
  }
  const parts = (flag('parts') ?? 'moves,laps').split(',');
  const jobs = [...(parts.includes('laps') ? Array.from({ length: WORKERS }, (_, i) => `laps/${i}/${WORKERS}`) : []), ...(parts.includes('moves') ? ['moves'] : [])];
  const results = new Map<string, any>();
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const p = Bun.spawn([process.execPath, import.meta.path, root, '--worker', job, ...(quick ? ['--quick'] : [])], { stderr: 'inherit' });
      const text = await new Response(p.stdout).text(), line = text.split('\n').findLast((l) => l.startsWith('='));
      if ((await p.exited) !== 0 || !line) throw new Error(`${job} ended without a result\n${text}`);
      results.set(job, JSON.parse(line.slice(1)));
    }
  }));
  const laps: Lap[] = [...results].filter(([k]) => k.startsWith('laps')).flatMap(([, v]) => v);
  const report: Report = { root, commit: await commitOf(root), quick, seconds: (performance.now() - t0) / 1000, rows: [...(results.get('moves') ?? []), ...(laps.length ? lapRows(laps) : [])] };
  const out = resolve(flag('out') ?? `/tmp/f1-feel/${report.commit}${quick ? '-quick' : ''}.json`);
  mkdirSync(resolve(out, '..'), { recursive: true });
  await Bun.write(out, JSON.stringify(report));
  if (args.includes('--raw')) await Bun.write(out.replace(/\.json$/, '.laps.json'), JSON.stringify(laps));
  console.log(`${print(report)}\n\n${out}`);
}

await main();
