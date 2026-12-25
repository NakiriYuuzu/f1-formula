/**
 * What the wake is worth down a straight: a car follows its own clean lap, T seconds ahead of it, out of the corner. Both runs
 * have the same car, speed and place where the straight begins, so what differs at its end is the wake and nothing else.
 *   bun run tools/bench/wake/duel.ts <root> flat [gaps]                  a level road, 1100 m, from 120 km/h
 *   bun run tools/bench/wake/duel.ts <root> <layouts,> [gaps] [offset]   the longest straights of real circuits, on a flying lap
 * <root> is the checkout whose src/ is measured; offset (m) sets the follower that far off the leader's line. No DRS, no
 * attack: the leader is a recording, seen by the air and by nothing else. OUT=<file> keeps the rows as JSON.
 */
const [root, what, gapsS = '0.3,0.5,0.8,1,1.25,1.5,2,2.5,3', offS = '0'] = process.argv.slice(2);
const R = (p: string) => import(`${root}/src/${p}`);
const { SIM_DT, DEFAULT_SETUP, DEFAULT_RULES, AI_ASSISTS } = await R('core/defaults');
const { FILM_GRID } = await R('data/filmGrid');
const { createCarPhysics, createCarSpec, stepCarPhysics } = await R('physics/index');
const { aeroWake } = await R('race/wake');
const gaps = gapsS.split(',').map(Number), offset = Number(offS);
const FLAT = 1100, V0 = 120 / 3.6, FUEL = 50;
const f = (x: number, d = 1): string => (Number.isFinite(x) ? x.toFixed(d) : '-');

/** Where a car is on the straight at each step: along it (m), beside the leader's line (m), its speed (m/s). */
interface At { s: number; lateral: number; speed: number }
interface Row { road: string; from: number; length: number; gap: number; clean: number; speed: number; seconds: number; metres: number; closing: number; drag: number; passed: number | null }

/** The row of a follower `run` against its clean self `solo`, both from the same place and speed, over `length` m. */
function compare(road: string, from: number, length: number, gap: number, solo: At[], run: (At & { drag: number })[]): Row {
  const cross = (path: At[], d: number) => {
    const i = path.findIndex((p) => p.s >= d), a = path[i - 1], b = path[i], k = (d - a.s) / (b.s - a.s);
    return { t: (i - 1 + k) * SIM_DT, v: a.speed + (b.speed - a.speed) * k };
  };
  const clean = cross(solo, length), ends = cross(run, length), lead = Math.round(gap / SIM_DT);
  let passed: number | null = null, closing = 0;
  run.forEach((p, i) => {
    const ahead = solo[i + lead];
    if (!ahead || ahead.s > length || passed !== null) return;
    closing = Math.max(closing, p.speed - ahead.speed);
    if (p.s >= ahead.s - 5.6) passed = p.s;
  });
  // (metres: how much further on the car is than its clean self when that one is at the end)
  const at = run[Math.round(clean.t / SIM_DT)];
  return { road, from, length, gap, clean: clean.v * 3.6, speed: (ends.v - clean.v) * 3.6, seconds: clean.t - ends.t, metres: at.s - length, closing: closing * 3.6, drag: Math.min(...run.filter((p) => p.s <= length).map((p) => p.drag)), passed };
}

const rows: Row[] = [];
if (what === 'flat') {
  const patch = { surface: 'asphalt', height: 0, water: 0 };
  const wheelRoad = { grade: 0, crossGrade: 0, patches: [patch, patch, patch, patch], bend: [0, 0], skids: [0, 0] };
  const spec = createCarSpec(FILM_GRID.teams.find((t: any) => t.id !== 'apxgp'), DEFAULT_SETUP);
  const track = { length: 1e6, racingLine: [0] };
  const drive = (leader: At[] | null, gap: number): (At & { drag: number })[] => {
    const p = createCarPhysics({ x: 0, y: 0, z: 0, yaw: 0 }, 'medium', FUEL, spec);
    const start = { vz: V0, speed: V0, vLong: V0, gear: 4 };
    Object.assign(p, start);
    const me = { spec, status: 'running', pit: { phase: 'none' }, phys: p } as any;
    const out: (At & { drag: number })[] = [];
    let z = p.z;
    for (let i = 0; i < 40 / SIM_DT && p.z - z < FLAT + 60; i++) {
      const at = leader?.[i + Math.round(gap / SIM_DT)];
      const other = at && { spec, status: 'running', pit: { phase: 'none' }, phys: { s: 1000 + at.s, lateral: offset, speed: at.speed } };
      p.s = 1000 + p.z - z;
      p.lateral = 0;
      const wake = aeroWake({ config: { kind: 'race', rules: {} }, weather: { wetness: 0 }, cars: other ? [me, other] : [me] }, track, me);
      out.push({ s: p.z - z, lateral: 0, speed: p.speed, drag: wake.drag });
      stepCarPhysics(p, spec, { throttle: 1, brake: 0, steer: 0, shiftUp: false, shiftDown: false, drsPressed: false, ersCycle: false, limiterToggle: false, overtakeHeld: false },
        { wheelRoad, rubber: 0, trackTemp: 35, airTemp: 25, assists: AI_ASSISTS, assistTargetSpeed: null, wearMultiplier: 0, fuelMultiplier: 0, damageMultiplier: 0, performanceScale: 1, wake }, SIM_DT);
    }
    return out;
  };
  // (the leader runs on for as long as the longest gap needs)
  const solo = drive(null, 0);
  while (solo.length < 60 / SIM_DT) { const a = solo[solo.length - 1]; solo.push({ ...a, s: a.s + a.speed * SIM_DT }); }
  for (const gap of gaps) rows.push(compare('flat', 0, FLAT, gap, solo, drive(solo, gap)));
} else {
  const { createWorld, stepWorld, predictHumanStep } = await R('race/index');
  const { computeAIInput } = await R('ai/index');
  const { getLayout } = await R('data/tracks/index');
  const { signedDeltaS } = await R('track/track');
  (await R('supernova/seasonTracks')).installSeasonTracks();
  const driver = FILM_GRID.drivers.find((d: any) => d.teamId && d.teamId !== 'apxgp');
  for (const layoutId of what.split(',')) {
    const track = getLayout(layoutId);
    const world = createWorld({
      mode: 'grandPrix', kind: 'race', layoutId, laps: 4, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 90, players: [],
      grid: [{ driverId: driver.id, teamId: driver.teamId, playerIndex: -1, startCompound: 'medium' }],
      teams: FILM_GRID.teams, drivers: FILM_GRID.drivers, rules: { ...DEFAULT_RULES, safetyCar: 'off', tyreWear: false }, seed: 3, ghost: null, objective: null,
    }, track);
    const car = world.cars[0];
    while (car.timing.lapsCompleted < 1) stepWorld(world, track, [], SIM_DT);
    // the flying lap: where the throttle stays down the longest, from the step it is first flat
    const lap: { at: At; full: boolean; world?: any }[] = [];
    const start = car.timing.progress;
    let was = false;
    while (car.timing.progress < start + track.length * 1.5) {
      const full = car.phys.throttle > 0.95 && car.phys.brake === 0;
      lap.push({ at: { s: car.timing.progress, lateral: car.phys.lateral, speed: car.phys.speed }, full, ...(full && !was ? { world: structuredClone(world) } : {}) });
      was = full;
      stepWorld(world, track, [], SIM_DT);
      world.events.length = 0;
    }
    const straights: { i: number; length: number }[] = [];
    lap.forEach((p, i) => {
      if (!p.world || p.at.s > start + track.length) return;
      let j = i;
      while (lap[j + 1] && lap[j + 1].full) j++;
      straights.push({ i, length: lap[j].at.s - p.at.s });
    });
    straights.sort((a, b) => b.length - a.length);
    for (const { i, length } of straights.slice(0, Number(process.env.STRAIGHTS ?? 1))) {
      const from = lap[i].at.s, clean = lap.slice(i).map((p) => ({ ...p.at, s: p.at.s - from }));
      for (const gap of gaps) {
        const w = structuredClone(lap[i].world), me = w.cars[0], ghost = structuredClone(me), run: (At & { drag: number })[] = [];
        ghost.id = 1;
        const seen = { ...w, cars: [me, ghost] };
        let s = 0, before = me.phys.s;
        // (on until its clean self is at the end too)
        const until = clean.findIndex((p) => p.s >= length) + 2;
        for (let k = 0; s < length + 5 || k < until; k++) {
          const at = clean[k + Math.round(gap / SIM_DT)];
          ghost.phys.s = (at.s + from) % track.length;
          ghost.phys.lateral = at.lateral + offset;
          ghost.phys.speed = at.speed;
          const drag = aeroWake(seen, track, me).drag;
          run.push({ s, lateral: me.phys.lateral, speed: me.phys.speed, drag });
          // (its driver sees an empty road; the air it drives through has the leader in it)
          const input = computeAIInput(w, me, track, SIM_DT);
          predictHumanStep(seen, track, me, { ...input, throttle: 1, brake: 0 }, SIM_DT);
          s += signedDeltaS(track, before, me.phys.s);
          before = me.phys.s;
        }
        rows.push(compare(layoutId, from % track.length, length, gap, clean, run));
      }
    }
  }
}
console.log('road          from   long   clean     gap |   km/h      s      m  closing  least drag  past at');
for (const r of rows) {
  console.log(`${r.road.padEnd(12)} ${f(r.from, 0).padStart(5)}  ${f(r.length, 0).padStart(5)}  ${f(r.clean).padStart(6)}  ${f(r.gap, 2).padStart(6)} | ${f(r.speed).padStart(6)} ${f(r.seconds, 3).padStart(6)} ${f(r.metres).padStart(6)}  ${f(r.closing).padStart(7)}  ${f(r.drag, 3).padStart(10)}  ${r.passed === null ? '-' : f(r.passed, 0)}`);
}
if (process.env.OUT) await Bun.write(process.env.OUT, JSON.stringify(rows));
