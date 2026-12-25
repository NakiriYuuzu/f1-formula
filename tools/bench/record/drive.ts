/**
 * Drives a recording again without a screen and says how far the car ends up from the recorded one:
 *
 *   bun tools/bench/record/drive.ts <file.f1rec> [--root <source tree>] [--window 2] [--csv <file>] [--json]
 *
 * First from the start to the end: in the tree it was recorded in, the car takes the recorded path. On another car the
 * same keys lead somewhere else within seconds, so it is driven once more in short windows (s), each from the state the
 * recorded car was in. To compare two trees, run it once for each.
 *
 * Browsers compute sin, exp and the like differently in the last bit. bun does as Safari does: a recording of Chrome or
 * Firefox stays on its path for 20 to 60 s here and then leaves it for that reason alone. In windows of up to 5 s that
 * is less than a tenth of a millimetre (alone on the track).
 */
import { resolve } from 'node:path';
import { load } from './file';
import { loadGame } from './game';
import { replay } from './replay';

const args = Bun.argv.slice(2), VALUED = ['--root', '--window', '--csv'];
const text = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const path = args.find((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1]!));
if (!path) {
  console.error('usage: bun tools/bench/record/drive.ts <file.f1rec> [--root <source tree>] [--window s] [--csv <file>] [--json]');
  process.exit(2);
}
const root = resolve(text('--root') ?? `${import.meta.dir}/../../..`), size = Number(text('--window') ?? 2);
const game = await loadGame(root), recording = await load(path), { header, tables: { step, frame }, notes, cut } = recording;
const whole = replay(game, recording), windows = replay(game, recording, size);

const DEG = 180 / Math.PI, max = (xs: ArrayLike<number>): number => Array.from(xs).reduce((m, x) => Math.max(m, Math.abs(x)), 0);
const at = (xs: number[], q: number): number => xs.toSorted((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))] ?? 0;
/** how far apart the two are over the first so many seconds */
const over = [1, 2, 5, 10, 30, 60].filter((t) => t / header.step < step.n).map((t) => ({ seconds: t, far: max(whole.far.subarray(0, Math.round(t / header.step))), turned: max(whole.turned.subarray(0, Math.round(t / header.step))) }));
const first = whole.far.findIndex((d) => d > 0.01);
// where a mark was made: the second before it, and the windows around it
const marks = whole.marks.map((m) => {
  const i = Math.min(step.n - 1, m.s), near = windows.stretches.find((w) => i >= w.from && i < w.to);
  let turns = 0;
  for (let k = Math.max(1, i - 3 / header.step), was = 0; k <= i; k++) {
    const now = Math.abs(step.steer[k]!) > 0.05 ? Math.sign(step.steer[k]!) : was;
    if (was !== 0 && now !== was) turns++;
    was = now;
  }
  return { n: m.n, seconds: i * header.step, x: step.x[i], z: step.z[i], speed: step.speed[i]! * 3.6, slip: max(step.slip.subarray(Math.max(0, i - 3 / header.step), i + 1)) * DEG, turns, window: near };
});
const summary = {
  root, side: header.side, layout: header.config.layoutId, build: header.build, seconds: step.n * header.step, pictures: frame.n, keys: notes.filter((n) => n.e === 'down').length, cut,
  whole: { largest: max(whole.far), turned: max(whole.turned) * DEG, apartFrom: first < 0 ? null : first * header.step, steer: whole.steer, otherSteps: whole.otherSteps, states: whole.states, same: whole.same, over },
  windows: { size, count: windows.stretches.length, median: at(windows.stretches.map((w) => w.endFar), 0.5), most: at(windows.stretches.map((w) => w.endFar), 0.95), largest: max(windows.stretches.map((w) => w.far)), turned: max(windows.stretches.map((w) => w.turned)) * DEG },
  unknown: windows.unknown, marks,
};

const csv = text('--csv');
if (csv) {
  const names = ['steer', 'wheel', 'yawRate', 'slip', 'speed', 'x', 'z', 'yaw'] as const;
  const rows = [['time', ...names, ...names.map((n) => `${n} again`)].join(',')];
  for (let i = 0; i < step.n; i++) rows.push([(i * header.step).toFixed(4), ...names.map((n) => step[n][i]), ...names.map((n) => windows.here[n][i])].join(','));
  await Bun.write(csv, rows.join('\n'));
}
if (args.includes('--json')) console.log(JSON.stringify(summary, null, 1));
else {
  const { whole: w, windows: v } = summary, m = (x: number): string => (x === 0 ? '0 m' : x < 0.01 ? `${(x * 1000).toPrecision(2)} mm` : `${x.toFixed(2)} m`);
  console.log(`${path}: ${summary.layout}, ${summary.seconds.toFixed(1)} s, ${frame.n} pictures, ${summary.keys} keys pressed${cut ? ', the end is cut off' : ''}`);
  console.log(`driven again in ${root}`);
  console.log(`from start to end: at most ${m(w.largest)} and ${w.turned.toPrecision(3)}° off; ${w.apartFrom === null ? 'never 1 cm apart' : `1 cm apart after ${w.apartFrom.toFixed(2)} s`}; ${w.same} of ${w.states} full states the same to the last bit`);
  if (header.browser && !/^(none|Version)/.test(header.browser)) console.log(`  (recorded in ${header.browser}, which rounds differently from bun: from start to end the two part after 20 to 60 s for that alone; go by the windows)`);
  if (over.length > 0) console.log(`  ${over.map((o) => `${o.seconds} s: ${m(o.far)}`).join('   ')}`);
  if (w.steer > 1e-6) console.log(`  the keys ask for another steering than was recorded (by up to ${w.steer.toFixed(3)}): the key ramp differs, or it was not steered with keys`);
  if (w.otherSteps > 0) console.log(`  ${w.otherSteps} pictures ran another number of steps`);
  console.log(`in ${v.count} windows of ${size} s: off by ${m(v.median)} at the end (half of them), ${m(v.most)} (95 %), at most ${m(v.largest)} and ${v.turned.toPrecision(3)}°`);
  for (const u of summary.unknown) console.log(`  only one of the two cars has ${u}`);
  for (const k of marks) console.log(`mark ${k.n} at ${k.seconds.toFixed(1)} s: ${k.speed.toFixed(0)} km/h at x ${k.x!.toFixed(0)}, z ${k.z!.toFixed(0)}; in the 3 s before it ${k.turns} changes of side, slip up to ${k.slip.toFixed(1)}°`);
}
