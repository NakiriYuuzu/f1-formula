/**
 * The numbers that decide whether a car is good to steer on keys, for the source tree at <root>, beside the builds the
 * player has judged, with a verdict a line:
 *
 *   bun tools/bench/feel/score.ts <root>
 *   bun tools/bench/feel/score.ts <root> --judge <name>      # keeps its numbers in judged.json, to stand beside others
 *
 * No limit asks for more than the original game (b0c1758) gives. Where people or beats are drawn, it is the highest that any
 * of five sets of them scores there; elsewhere it is what it scores and a little more. tests/feel holds the same limits.
 */
import { resolve } from 'node:path';
import { leftRight, play, seen } from './chain';
import { person, type Hand } from './cockpit';
import { drive, tally } from './laps';
import { HELD_FROM, flip, held, laneChange, pull, release, shake, sine, step, straighten, wander, weave } from './moves';
import { maxAbs, mean } from './signal';
import { learn, type Skill } from './skill';
import { loadTree, type Tree } from './tree';
import { cameras, frameTimes, slideShows, views, type State } from './view';

const FAST = [90, 150, 220, 290] as const, LANES = [80, 150, 220] as const, BRAKED = [120, 160, 200, 250] as const;
/** The same people and as many beats for every tree. */
const PEOPLE: readonly Hand[] = Array.from({ length: 24 }, (_, i) => person(i)), BEATS = 12;

interface Line {
  title: string;
  unit: string;
  digits: number;
  columns: readonly (number | string)[];
  /** most that is good, a column each; none: only shown */
  limit: readonly number[];
}
const line = (title: string, unit: string, digits: number, limit: readonly number[], columns: Line['columns'] = FAST): Line => ({ title, unit, digits, limit, columns });

/** In the order of what weighs most for the player's complaint; the lines from `answer` on are what may not be lost for it. */
export const LINES = {
  straight: line('Other key after a held one: car straight after', 's', 3, [0.18, 0.15, 0.13, 0.13]),
  other: line('Other key after a held one: half of the turning the other way after', 's', 3, [0.25, 0.2, 0.2, 0.2]),
  wander3: line('Left-right by hand, 3 changes a second: the car strays by', 'deg', 1, [1.9, 1.9, 1.9, 1.9]),
  wander4: line('Left-right by hand, 4 changes a second: the car strays by', 'deg', 1, [2.3, 2.3, 2.3, 2.3]),
  held: line('Bend at .8 of the grip held by tapping: turns to and fro', 'deg/s', 1, [4.8, 5.2, 4.4, 3.9]),
  heldTip: line('The same: the horizon of the chase camera tips', 'deg/s', 2, [0.2, 0.33, 0.3, 0.24]),
  weaveTip: line('Left-right 2 to 4 times a second: the horizon of the chase camera tips', 'deg/s', 1, [2.8, 5, 5.6, 5.2]),
  weavePan: line('Left-right 2 to 4 times a second: the chase picture turns to and fro', 'deg/s', 1, [27.5, 34, 26.5, 18.2]),
  weaveCar: line('Left-right 2 to 4 times a second: his rear wing goes to and fro in the chase picture', 'px of 1440', 0, [150, 173, 130, 89]),
  slide: line('The nose turns in too far, 30 deg/s: the chase picture shows it after', 's', 3, [0.142, 0.125, 0.117, 0.117]),
  level: line('Full lock let go: horizon of the chase camera level after', 's', 2, [1.05, 1.05, 1.05, 1.05]),
  // (no limit: it counts how often he presses, 1.1 to 1.4 times a press in every build, and tells the people apart, not the cars)
  laneTurns: line('Lane change ISO 3888-1: turning back and forth', '', 1, [], LANES),
  laneFast: line('Lane change ISO 3888-1: turns to and fro', 'deg/s', 1, [6.4, 4.8, 2.9], LANES),
  laneOff: line('Lane change ISO 3888-1: from his line', 'm', 2, [0.33, 0.23, 0.26], LANES),
  answer: line('Key held: 90 % of the turning after', 's', 2, [0.25, 0.22, 0.25, 0.32]),
  over: line('Key held: turns past where it settles by', '%', 0, [25, 25, 25, 25]),
  half: line('Half a stick: 90 % of the turning after', 's', 2, [0.16, 0.16, 0.16, 0.16]),
  behind: line('Stick to and fro once a second: car behind the hand', 'ms', 0, [50, 50, 50, 50]),
  settled: line('Full lock let go: straight after', 's', 2, [0.45, 0.45, 0.45, 0.45]),
  back: line('Full lock let go: swings back by', '% of it', 0, [5, 5, 5, 5]),
  tapped: line('Full lock, tapped straight by a player: after', 's', 2, [1.1, 1.1, 1.1, 1.1]),
  blow: line('Left-right every .5 s: hardest blow to the nose', 'rad/s2', 1, [16, 16, 16, 16]),
  jerk: line('Left-right every .5 s: yaw jerk p99', 'rad/s3', 0, [490, 490, 490, 490]),
  gears: line('Foot down out of a bend: blow of a gear change', 'rad/s2', 1, [4, 4, 4], [90, 120, 150]),
  shake: line('Braking in a bend, after a tap: the front wheels go on to and fro', 'deg', 2, [0.05, 0.05, 0.05, 0.05], BRAKED),
  laps: line('Laps on keys at .95 (Silverstone, Monaco, Hungaroring)', 'per 100 km', 1, [0, 1], ['spins', 'walls']),
} satisfies Record<string, Line>;
export type Id = keyof typeof LINES;
export type Scores = Record<Id, number[]>;
/** What of a line is over its limit, both as the table shows them, so that the verdict is the one a reader would give. */
export function over(id: Id, xs: readonly number[]) {
  const { columns, limit, digits }: Line = LINES[id];
  return columns.map((at, i) => ({ at, is: +xs[i].toFixed(digits), most: limit[i] })).filter((x) => x.is > x.most);
}

/** What he notices of the chase camera's picture of a drive, on the road that was meant (view.ts). */
async function watching(tree: Tree) {
  const { film } = await cameras(tree);
  return (states: readonly State[], from: number, turn?: (t: number) => number) => seen(film(states, frameTimes(1 / tree.DT, false, states.length * tree.DT), 'chase', turn), tree.DT, from);
}

/** Each line by itself, worked out when it is asked for. */
export async function measures(tree: Tree): Promise<Record<Id, () => number[]>> {
  const skill: Skill = learn(tree, 'intermediate', 'dry', 'medium'), watch = await watching(tree), view = await views(tree), slides = await Promise.all(FAST.map((v) => slideShows(tree, v)));
  const once = <T>(f: () => T): (() => T) => { let x: { y: T } | undefined; return () => (x ??= { y: f() }).y; };
  const flips = once(() => FAST.map((v) => flip(tree, v, 1)));
  const strays = (changes: number) => () => FAST.map((v) => mean(Array.from({ length: BEATS }, (_, k) => wander(tree, v, changes, k))));
  const shots = once(() => FAST.map((v) => [2, 3, 4].map((c) => watch(play(tree, v, 6, leftRight(c)).states, 2))));
  const bends = once(() => FAST.map((v) => PEOPLE.map((hand) => held(tree, skill, v, 0.8, hand))));
  const lanes = once(() => LANES.map((v) => PEOPLE.map((hand, k) => laneChange(tree, 'intermediate', skill, v, 'keys', `s${k}`, hand))));
  const keys = once(() => FAST.map((v) => step(tree, 'intermediate', skill, v, 'keys'))), weaves = once(() => FAST.map((v) => weave(tree, 'intermediate', v, 'keys', 60)));
  const holds = [0.5, 1, 2], pedals = ['hold', 'full'] as const, gone = once(() => FAST.map((v) => holds.flatMap((hold) => pedals.map((p) => release(tree, 'intermediate', v, hold, p)))));
  return {
    straight: () => flips().map((f) => f.straight), other: () => flips().map((f) => f.other), wander3: strays(3), wander4: strays(4),
    held: () => bends().map((b) => mean(b.map((x) => x.fast))), heldTip: () => bends().map((b) => mean(b.map((x) => watch(x.take.states, HELD_FROM, () => x.want).tip))),
    weaveTip: () => shots().map((s) => mean(s.map((x) => x.tip))), weavePan: () => shots().map((s) => mean(s.map((x) => x.pan))), weaveCar: () => shots().map((s) => mean(s.map((x) => x.part))),
    slide: () => slides,
    level: () => FAST.map((v) => view('intermediate', skill, v).rest.roll),
    laneTurns: () => lanes().map((l) => mean(l.map((x) => x.wobbles))), laneFast: () => lanes().map((l) => mean(l.map((x) => x.fast))), laneOff: () => lanes().map((l) => mean(l.map((x) => x.off))),
    answer: () => keys().map((x) => x.yaw.t90), over: () => keys().map((x) => 100 * x.yaw.over), half: () => FAST.map((v) => step(tree, 'intermediate', skill, v, 'half').yaw.t90),
    behind: () => FAST.map((v) => sine(tree, 'intermediate', skill, v, 1).yaw.ms),
    settled: () => gone().map((xs) => mean(xs.map((x) => x.settled))), back: () => gone().map((xs) => 100 * maxAbs(xs.map((x) => x.back))),
    tapped: () => FAST.map((v) => mean(holds.flatMap((hold) => pedals.flatMap((p) => [-0.08, -0.04, 0.04, 0.08].map((miss) => straighten(tree, 'intermediate', skill, v, hold, p, miss).straight))))),
    blow: () => weaves().map((w) => w.yawAcc), jerk: () => weaves().map((w) => w.yawJerk), gears: () => [90, 120, 150].map((v) => pull(tree, 'intermediate', skill, v).yaw),
    shake: () => BRAKED.map((v) => maxAbs([0.4, 0.7, 1].flatMap((brake) => [0.7, 0.8, 0.9, 1].map((steer) => shake(tree, v, brake, steer))))),
    laps: () => { const t = tally(['silverstone', 'monaco', 'hungaroring'].map((id) => drive(tree, { id, device: 'keys', share: 0.95, condition: 'dry', preset: 'intermediate', fps: 60 }))); return [t.spins, t.walls]; },
  };
}

const JUDGED = `${import.meta.dir}/judged.json`;
/** Beside which builds a tree is shown: the one the player liked and the one he complained about last. */
const BESIDE = ['b0c1758', '42651c0'];

async function main(): Promise<void> {
  const [root, , name] = Bun.argv.slice(2), known: Record<string, Scores> = (await Bun.file(JUDGED).exists()) ? await Bun.file(JUDGED).json() : {};
  if (!root) throw new Error('usage: bun score.ts <root> [--judge <name>]');
  const measure = await measures(await loadTree(resolve(root))), now = Object.fromEntries(Object.entries(measure).map(([id, f]) => [id, f()])) as Scores;
  if (name) await Bun.write(JUDGED, `{\n${Object.entries({ ...known, [name]: now }).map(([n, s]) => `  "${n}": ${JSON.stringify(s, (_, x) => (typeof x === 'number' ? +x.toPrecision(4) : x))}`).join(',\n')}\n}\n`);
  const names = [...BESIDE.filter((n) => known[n]), root.split('/').at(-1)!], wide = Math.max(...names.map((n) => n.length));
  let bad = 0;
  for (const [id, l] of Object.entries(LINES) as [Id, Line][]) {
    const cells = (xs: readonly (number | string)[]) => xs.map((x) => (typeof x === 'number' ? x.toFixed(l.digits) : x).padStart(8)).join('');
    const wrong = over(id, now[id]);
    if (wrong.length) bad++;
    console.log(`\n${wrong.length ? 'FAIL' : l.limit.length ? 'ok  ' : '    '} ${l.title}${l.unit ? ` (${l.unit})` : ''}\n     ${''.padEnd(wide)}${l.columns.map((c) => String(c).padStart(8)).join('')}`);
    names.forEach((n, i) => console.log(`     ${n.padEnd(wide)}${cells(i === names.length - 1 ? now[id] : known[n][id])}`));
    if (l.limit.length) console.log(`     ${'at most'.padEnd(wide)}${cells(l.limit)}${wrong.length ? `   over at ${wrong.map((x) => x.at).join(', ')}` : ''}`);
  }
  console.log(`\n${bad ? `${bad} of ${Object.keys(LINES).length} lines fail` : 'every line holds'}`);
}

if (import.meta.main) await main();
