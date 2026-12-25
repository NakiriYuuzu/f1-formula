/**
 * The game's tow by the measure taken from real telemetry (.audit/seven/wake-data/estimator.md): over 100 m pieces of flat-out
 * road, DRS shut on both cars, the share of its drag a car loses by the gap in metres to the car ahead. There it is worked out
 * from the balance of forces; here the car's own wake is in the trace. Side offsets count as they come, in both.
 * "real" puts the real values, one car alone and what a 2nd to 4th adds, on the gaps the game's cars have: its fields run closer
 * together than a real race ("raced"), so more cars add their part. The interval is the real one of that bin around it.
 * "over" is what counts between the two cars: the follower's tow less the one the car ahead has from a car of its own.
 *   bun run tools/bench/wake/curve.ts <curve.json> <dir> <name...>      files <dir>/<name>_*.json and .f32 (race.ts)
 */
import { readdirSync } from 'node:fs';
const [real, dir, ...names] = process.argv.slice(2);
interface Bin { gap: number[]; estimate: number; band: number[] }
const { as_raced_m: raced, one_car_8s: alone, further_cars: further }: { as_raced_m: Bin[]; one_car_8s: Bin[]; further_cars: { gap: number[]; adds: number }[] } = (await Bun.file(real).json()).drag;
const within = <T extends { gap: number[] }>(bins: T[], gap: number): T | undefined => bins.find((b) => gap >= b.gap[0] && gap < b.gap[1]);
export const METRES = [6, 12, 16, 20, 25, 30, 36, 43, 52, 62, 75, 90, 110, 135, 165, 200, 250, 320, 420, 550];
const PIECE = 10;
/** A car this far behind the next one (s) counts as alone, as in the real curve. */
const ALONE = 8;
interface Piece { gap: number; side: number; tow: number; real: number; over: number; speed: number; race: string }

/** The pieces of one race: every car's gap to the next car over the line at the piece's middle, and its tow there; gap 0 for a car alone. */
async function pieces(file: string): Promise<Piece[]> {
  const o = await Bun.file(`${file}.json`).json(), trace = new Float32Array(await Bun.file(`${file}.f32`).arrayBuffer());
  const { cps, laps, fields } = o, cars = o.drivers.length, total = laps * cps, out: Piece[] = [];
  const at = (car: number, cp: number, field: number): number => trace[(car * total + cp) * fields + field];
  for (let cp = cps + PIECE; cp + PIECE < total; cp += PIECE) {
    const middle = cp + PIECE / 2, seen: { car: number; t: number }[] = [];
    // (the car ahead is ahead on the road, on whichever lap it is)
    for (let car = 0; car < cars; car++) for (let lap = -1; lap <= 1; lap++) {
      const i = middle + lap * cps;
      if (i >= 0 && i < total && Number.isFinite(at(car, i, 0))) seen.push({ car: lap === 0 ? car : car + cars * (lap + 2), t: at(car, i, 0) });
    }
    seen.sort((a, b) => a.t - b.t);
    seen.forEach(({ car, t }, n) => {
      if (car >= cars || n === 0) return;
      for (let k = cp; k <= cp + PIECE; k++) { const flags = at(car, k, 5); if (!(flags & 8) || flags & 5 || !(flags & 16) || at(car, k, 4) > 0) return; }
      // where the i-th car ahead is at that moment: on from the place by the time it was there first
      const ahead = (i: number): { other: number; q: number; gap: number } | null => {
        const lead = seen[n - i];
        if (!lead) return null;
        const other = lead.car % cars, shift = lead.car < cars ? 0 : (Math.floor(lead.car / cars) - 2) * cps;
        let q = middle + shift;
        while (q + 1 < total && at(other, q + 1, 0) <= t) q++;
        const u = (t - at(other, q, 0)) / (at(other, q + 1, 0) - at(other, q, 0));
        return Number.isFinite(u) ? { other, q, gap: (q + u - middle - shift) * o.step } : null;
      };
      const next = ahead(1), v = at(car, middle, 1);
      if (!next || at(next.other, next.q, 5) & 5) return;
      const { other, q, gap } = next;
      if (t - seen[n - 1].t > ALONE) { out.push({ gap: 0, side: 0, tow: 1 - at(car, middle, 3), real: 0, over: 0, speed: v, race: file }); return; }
      if (gap < METRES[0] || gap > METRES[METRES.length - 1] || at(other, q, 1) < 0.85 * v) return;
      const others = [2, 3, 4].reduce((sum, i) => sum + (within(further, ahead(i)?.gap ?? 0)?.adds ?? 0), 0);
      out.push({ gap, real: within(alone, gap)!.estimate + others, side: Math.abs(at(other, q, 2) - at(car, middle, 2)), tow: 1 - at(car, middle, 3), over: at(other, q, 3) - at(car, middle, 3), speed: v, race: file });
    });
  }
  return out;
}
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
for (const name of names) {
  const all: Piece[] = [];
  for (const f of readdirSync(dir)) if (f.startsWith(`${name}_`) && f.endsWith('.json')) all.push(...await pieces(`${dir}/${f.slice(0, -5)}`));
  const zero = mean(all.filter((p) => p.gap === 0).map((p) => p.tow)), pc = (x: number, n = 6): string => (100 * x).toFixed(1).padStart(n);
  let outside = 0;
  console.log(`${name}: ${all.length} pieces, a car alone ${pc(zero, 0)} %\n   metres      pieces    tow %     real (interval)        raced   in line (< 1 m)   over   side m   km/h`);
  for (let i = 0; i + 1 < METRES.length; i++) {
    const bin = all.filter((p) => p.gap >= METRES[i] && p.gap < METRES[i + 1]), line = bin.filter((p) => p.side < 1);
    if (bin.length < 5) continue;
    const tow = mean(bin.map((p) => p.tow)) - zero, r = within(raced, METRES[i])!, want = mean(bin.map((p) => p.real)), low = want + r.band[0] - r.estimate, high = want + r.band[1] - r.estimate;
    const verdict = tow < low ? 'under' : tow > high ? 'over' : '';
    if (verdict) outside++;
    console.log(`  ${`${METRES[i]}-${METRES[i + 1]}`.padEnd(10)} ${String(bin.length).padStart(6)}   ${pc(tow)}   ${pc(want, 5)} (${pc(low, 0)}-${pc(high, 0)}) ${verdict.padEnd(5)}  ${pc(r.estimate, 5)}   ${line.length ? pc(mean(line.map((p) => p.tow)) - zero) : '     -'}           ${pc(mean(bin.map((p) => p.over)))}   ${mean(bin.map((p) => p.side)).toFixed(2).padStart(6)}   ${(3.6 * mean(bin.map((p) => p.speed))).toFixed(0)}`);
  }
  console.log(`   ${outside} bins outside the real interval`);
}
