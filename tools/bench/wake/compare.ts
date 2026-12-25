/**
 * Races with one wake against races with another, over the same circuits, grids and seeds (race.ts writes them).
 *   bun run tools/bench/wake/compare.ts <dir> <base> [variant...]        files <dir>/<name>_<circuit>_<grid>_s<seed>.json
 * Per race: passes on the road after the first lap (nobody boxing), those undone within 20 s, contacts between cars, heavy
 * ones (over 5000 N s), barrier contacts, losses of control, excursions off the road, retirements, and the share (%) of the
 * braking done with a front disc over 950 °C. Then the difference to the base, paired race by race, with its 90 % bootstrap
 * interval. The last six are how the cars follow (following.ts).
 */
import { readdirSync } from 'node:fs';
import { getLayout } from '../../../src/data/tracks/index';
import { installSeasonTracks } from '../../../src/supernova/seasonTracks';
import { sampleAt } from '../../../src/track/track';
import { FOLLOWING, following } from './following';

installSeasonTracks();
const [dir, ...names] = process.argv.slice(2);
const MEASURES = ['passes', 'undone', 'contacts', 'heavy', 'walls', 'slides', 'offs', 'retired', 'hot', ...FOLLOWING] as const;
type Race = Record<(typeof MEASURES)[number], number>;
const HEAVY = 5000, UNDONE = 20;

/** Times a car had its middle over the edge of the road (not in the pits), at 10 m a step. */
function offs(o: any, trace: Float32Array): number {
  const track = getLayout(o.layoutId);
  const edge = Array.from({ length: o.cps }, (_, i) => sampleAt(track, track.halfWidth, i * o.step));
  let count = 0;
  for (let car = 0; car < o.drivers.length; car++) {
    let off = false;
    for (let i = 0; i < o.laps * o.cps; i++) {
      const at = (car * o.laps * o.cps + i) * o.fields;
      const now = Math.abs(trace[at + 2]) > edge[i % o.cps] && !(trace[at + 5] & 4);
      if (now && !off) count++;
      off = now;
    }
  }
  return count;
}

async function read(file: string): Promise<Race> {
  const o = await Bun.file(`${file}.json`).json(), trace = new Float32Array(await Bun.file(`${file}.f32`).arrayBuffer());
  const clean = o.passes.filter((p: any) => !p.pit && p.lap >= 1);
  // (a contact is reported by both cars)
  const contacts = o.contacts.filter((c: any) => c.a < c.b);
  return {
    passes: clean.length, undone: clean.filter((p: any) => clean.some((q: any) => q.a === p.b && q.b === p.a && q.t > p.t && q.t - p.t < UNDONE)).length,
    contacts: contacts.length, heavy: contacts.filter((c: any) => c.impulse > HEAVY).length, walls: o.walls.length, slides: o.slides.length,
    offs: offs(o, trace), retired: o.retired.length, hot: (100 * o.discs.hot) / o.discs.braking, ...following(o, trace),
  };
}
const races = new Map<string, Map<string, Race>>();
for (const file of readdirSync(dir)) {
  const [, name, race] = file.match(/^([^_]+)_(.+)\.json$/) ?? [];
  if (!names.includes(name)) continue;
  if (!races.has(name)) races.set(name, new Map());
  races.get(name)!.set(race, await read(`${dir}/${file.slice(0, -5)}`));
}
/** (a race may have no braking zone with enough cars both alone and following) */
const mean = (xs: number[]): number => { const there = xs.filter(Number.isFinite); return there.reduce((a, b) => a + b, 0) / there.length; };
let s = 1;
const random = (): number => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
function interval(xs: number[]): [number, number] {
  const means = Array.from({ length: 4000 }, () => mean(xs.map(() => xs[Math.floor(random() * xs.length)]))).sort((a, b) => a - b);
  return [means[200], means[3799]];
}
const f = (x: number, w = 8): string => x.toFixed(2).padStart(w);
const base = races.get(names[0])!;
const groups = [...new Set([...base.keys()].map((k) => k.replace(/_s\d+$/, '')))].sort();
console.log(`${''.padEnd(26)}races ${MEASURES.map((m) => m.padStart(8)).join('')}`);
for (const name of names) {
  const mine = races.get(name) ?? new Map<string, Race>();
  for (const group of [...groups, '']) {
    const rows = [...mine].filter(([k]) => k.startsWith(group)).map(([, r]) => r);
    if (rows.length) console.log(`${name.padEnd(8)}${(group || 'all').padEnd(18)}${String(rows.length).padStart(5)} ${MEASURES.map((m) => f(mean(rows.map((r) => r[m])))).join('')}`);
  }
}
for (const name of names.slice(1)) {
  const pairs = [...races.get(name) ?? []].filter(([k]) => base.has(k)).map(([k, r]) => [base.get(k)!, r] as const);
  if (!pairs.length) continue;
  console.log(`\n${name} less ${names[0]}, ${pairs.length} pairs`);
  for (const m of MEASURES) {
    const d = pairs.map(([a, b]) => b[m] - a[m]), [lo, hi] = interval(d), was = mean(pairs.map(([a]) => a[m]));
    console.log(`  ${m.padEnd(9)}${f(mean(d))}  [${f(lo, 6)}, ${f(hi, 6)}]  ${was ? `${((mean(d) / was) * 100).toFixed(0)} %` : ''}${lo > 0 ? '  above' : hi < 0 ? '  below' : ''}`);
  }
}
