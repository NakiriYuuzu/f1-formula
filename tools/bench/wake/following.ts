/**
 * How the cars of a race follow each other, from the trace race.ts writes (from lap 2, green, no car in the pits):
 *   lap       mean lap time (s), laps with a stop left out
 *   towed     of the flat-out time within 3 s of the car ahead, the share with a tow of 1 % or more
 *   trains    share of the time in a train: four cars or more, each within 1 s of the next
 *   stuck     the longest a car stays within 1 s of the same car (s), mean over the cars
 *   arrive    speed just before the braking zones (km/h), within 1 s of a car less alone (over 3 s), flap shut on all
 *   brake     where the braking begins (m), the same difference: below 0 is earlier
 */
export const FOLLOWING = ['lap', 'towed', 'trains', 'stuck', 'arrive', 'brake'] as const;
const NEAR = 1, ALONE = 3, TRAIN = 4;
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

export function following(o: any, trace: Float32Array): Record<(typeof FOLLOWING)[number], number> {
  const { cps, laps, fields, step } = o, cars: number = o.drivers.length, total = laps * cps;
  const at = (car: number, i: number, field: number): number => trace[(car * total + i) * fields + field];
  const gap = new Float32Array(cars * total).fill(NaN), ahead = new Int16Array(cars * total).fill(-1);
  let inTrain = 0, all = 0;
  for (let cp = 0; cp < cps; cp++) {
    // (every passage of this place, on whichever lap)
    const seen: { car: number; i: number; t: number }[] = [];
    for (let car = 0; car < cars; car++) for (let i = cp; i < total; i += cps) if (at(car, i, 0) >= 0 && !(at(car, i, 5) & 4)) seen.push({ car, i, t: at(car, i, 0) });
    seen.sort((a, b) => a.t - b.t);
    let size = 1;
    for (let n = 1; n <= seen.length; n++) {
      const near = n < seen.length && seen[n].t - seen[n - 1].t < NEAR;
      if (n < seen.length) { gap[seen[n].car * total + seen[n].i] = seen[n].t - seen[n - 1].t; ahead[seen[n].car * total + seen[n].i] = seen[n - 1].car; }
      if (near) { size++; continue; }
      if (seen[n - 1].i >= cps) { all += size; if (size >= TRAIN) inTrain += size; }
      size = 1;
    }
  }
  const times: number[] = [], spells: number[] = [], starts: { car: number; i: number; cp: number }[] = [];
  let flat = 0, towed = 0;
  for (let car = 0; car < cars; car++) {
    let longest = 0, since = -1, pits = false;
    for (let i = cps; i < total; i++) {
      const t = at(car, i, 0), flags = at(car, i, 5), k = car * total + i;
      if (i % cps === 0) pits = false;
      if (flags & 4) pits = true;
      if (i % cps === cps - 1 && !pits && i + 1 < total && at(car, i + 1, 0) > at(car, i + 1 - cps, 0) && !(at(car, i + 1, 5) & 4)) times.push(at(car, i + 1, 0) - at(car, i + 1 - cps, 0));
      if (flags & 8 && gap[k] < ALONE) { flat++; if (at(car, i, 3) < 0.99) towed++; }
      if (gap[k] < NEAR && since >= 0 && ahead[k] === ahead[k - 1]) longest = Math.max(longest, t - at(car, since, 0));
      else since = gap[k] < NEAR ? i : -1;
      let full = at(car, i, 4) > 0.2;
      for (let q = i - 30; full && q < i - 1; q++) full = (at(car, q, 5) & 9) === 8 && at(car, q, 4) < 0.2;
      if (full && at(car, i - 1, 4) <= 0.2) starts.push({ car, i, cp: i % cps });
    }
    spells.push(longest);
  }
  // the braking zones: places where the cars start to brake after 300 m flat out, taken together when 100 m or less apart
  starts.sort((a, b) => a.cp - b.cp);
  const zones: (typeof starts)[] = [];
  starts.forEach((s, n) => { if (n && s.cp - starts[n - 1].cp <= 100 / step) zones[zones.length - 1].push(s); else zones.push([s]); });
  const arrive: number[] = [], brake: number[] = [];
  for (const zone of zones) {
    const first = zone[Math.floor(zone.length * 0.05)].cp - 2;
    const rows = zone.filter((s) => s.cp > first).map((s) => ({ gap: gap[s.car * total + s.i], v: at(s.car, s.i - s.cp + first, 1), cp: s.cp }));
    const close = rows.filter((r) => r.gap < NEAR), alone = rows.filter((r) => !(r.gap < ALONE));
    if (close.length < 10 || alone.length < 10) continue;
    arrive.push((mean(close.map((r) => r.v)) - mean(alone.map((r) => r.v))) * 3.6);
    brake.push((mean(close.map((r) => r.cp)) - mean(alone.map((r) => r.cp))) * step);
  }
  return { lap: mean(times), towed: (100 * towed) / flat, trains: (100 * inTrain) / all, stuck: mean(spells), arrive: arrive.length ? mean(arrive) : NaN, brake: brake.length ? mean(brake) : NaN };
}
