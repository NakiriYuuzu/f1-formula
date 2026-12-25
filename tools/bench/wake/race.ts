/**
 * One race of the film grid, for what the wake does to it: passes, places swapped back, contacts, losses of control,
 * retirements, and a trace of every car over every lap that curve.ts reads like the telemetry of a real race.
 *   bun run tools/bench/wake/race.ts <root> <layout> <laps> <seed> <normal|reverse> <difficulty> <out>
 * <root> is the checkout whose src/ is measured. Writes <out>.json and <out>.f32: per car, lap and STEP m of the road
 * FIELDS numbers (time, speed, lateral, drag share of the wake, brake pedal, flags).
 * normal: the grid by strength, as a qualifying gives it. reverse: the five fastest cars start last, on equal tyres.
 * No random incidents and no safety car: what goes wrong is the racing's own doing.
 */
const [root, layoutId, lapsS, seedS, mode, diffS, out] = process.argv.slice(2);
const R = (p: string) => import(`${root}/src/${p}`);
const { createWorld, isSessionOver, stepWorld } = await R('race/index');
const { DEFAULT_RULES, SIM_DT } = await R('core/defaults');
const { FILM_GRID } = await R('data/filmGrid');
const { getLayout } = await R('data/tracks/index');
const { signedDeltaS } = await R('track/track');
(await R('supernova/seasonTracks')).installSeasonTracks();

export const STEP = 10;
export const FIELDS = 6;
const laps = Number(lapsS), seed = Number(seedS);
const track = getLayout(layoutId);
const racers = FILM_GRID.drivers.filter((d: any) => d.teamId !== '');
const hash = (text: string): number => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
};
const strength = (id: string): number => {
  const d = racers.find((x: any) => x.id === id), t = FILM_GRID.teams.find((x: any) => x.id === d.teamId);
  return (t.rating.aero + t.rating.power + t.rating.chassis) / 3 + d.skill.pace * 0.35 + (hash(`${id}${seed}`) - 0.5) * 0.04;
};
let order = racers.map((d: any) => d.id).sort((a: string, b: string) => strength(b) - strength(a));
if (mode === 'reverse') order = [...order.slice(5), ...order.slice(0, 5).reverse()];
const world = createWorld({
  mode: 'grandPrix', kind: 'race', layoutId, laps, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false, timeOfDay: 'day',
  aiDifficulty: Number(diffS), players: [],
  grid: order.map((id: string) => ({ driverId: id, teamId: racers.find((d: any) => d.id === id).teamId, playerIndex: -1,
    startCompound: mode === 'reverse' || hash(`${id}tyre${seed}`) < 0.55 ? 'medium' : 'soft' })),
  teams: FILM_GRID.teams, drivers: racers, rules: { ...DEFAULT_RULES, safetyCar: 'off' }, seed, ghost: null, objective: null,
}, track);

const n = world.cars.length, cps = Math.floor(track.length / STEP);
const trace = new Float32Array(n * laps * cps * FIELDS).fill(NaN);
const passes: any[] = [], contacts: any[] = [], slides: any[] = [], walls: any[] = [];
const sliding = new Array(n).fill(false), before = world.cars.map((c: any) => ({ progress: c.timing.progress, t: world.time }));
/** Neither boxing nor just back from it: a place gained on the road. */
const pits = (c: any): boolean => c.pit.requested || c.pit.phase !== 'none' || c.pit.stops > 0;
/** Steps under braking (pedal over .3, over 30 m/s), those with a front disc over 950 °C, where it fades, and the hottest disc. */
const discs = { braking: 0, hot: 0, most: 0 };
const started = Date.now();
while (!isSessionOver(world) && world.time < 60 + laps * track.referenceLapTime * 2.5) {
  stepWorld(world, track, [], SIM_DT);
  for (const e of world.events) {
    if (e.type === 'overtake') {
      const a = world.cars[e.carId], b = world.cars[e.passedCarId];
      passes.push({ t: world.time, a: a.id, b: b.id, lap: Math.min(a.timing.lapsCompleted, b.timing.lapsCompleted), pit: pits(a) || pits(b), s: a.phys.s, drs: a.phys.drs.open });
    } else if (e.type === 'collision') {
      const a = world.cars[e.carId], b = e.otherCarId === null ? null : world.cars[e.otherCarId];
      const at = { t: world.time, a: a.id, lap: a.timing.lapsCompleted, s: a.phys.s, impulse: e.impulse, v: a.phys.speed };
      if (b) contacts.push({ ...at, b: b.id, vb: b.phys.speed, ds: signedDeltaS(track, a.phys.s, b.phys.s), dLat: b.phys.lateral - a.phys.lateral, brakeA: a.phys.brake, brakeB: b.phys.brake });
      else walls.push(at);
    }
  }
  world.events.length = 0;
  for (const c of world.cars) {
    const p = c.phys, sideways = p.speed > 8 && Math.abs(p.vLat) > 0.55 * Math.abs(p.vLong);
    if (sideways && !sliding[c.id]) slides.push({ t: world.time, car: c.id, lap: c.timing.lapsCompleted, s: p.s, v: p.speed });
    sliding[c.id] = sideways;
    if (p.brake > 0.3 && p.speed > 30 && c.status === 'running') {
      const front = Math.max(p.discs[0], p.discs[1]);
      discs.braking++;
      if (front > 950) discs.hot++;
      discs.most = Math.max(discs.most, front);
    }
    const was = before[c.id], { progress } = c.timing, moved = progress - was.progress;
    if (moved > 0 && moved < 5) {
      for (let k = Math.floor(was.progress / STEP) + 1; k * STEP <= progress; k++) {
        const lap = Math.floor((k * STEP) / track.length), cp = Math.floor((k * STEP - lap * track.length) / STEP);
        if (lap < 0 || lap >= laps || cp >= cps) continue;
        // (the laps are not a whole number of steps long: the place is the road's, the time that of the car there)
        const at = lap * track.length + cp * STEP, share = (at - was.progress) / moved;
        const flags = (p.drs.open ? 1 : 0) + (p.ers.overtakeActive ? 2 : 0) + (c.pit.phase !== 'none' ? 4 : 0) + (p.throttle > 0.95 ? 8 : 0) + (world.session.control.mode === 'green' ? 16 : 0);
        trace.set([was.t + share * (world.time - was.t), p.speed, p.lateral, c.race.wake.drag, p.brake, flags], ((c.id * laps + lap) * cps + cp) * FIELDS);
      }
    }
    was.progress = progress;
    was.t = world.time;
  }
}
await Bun.write(`${out}.json`, JSON.stringify({
  root, layoutId, laps, seed, mode, difficulty: Number(diffS), length: track.length, cps, step: STEP, fields: FIELDS, over: isSessionOver(world), wall: (Date.now() - started) / 1000,
  drivers: world.cars.map((c: any) => c.driverId), teams: world.cars.map((c: any) => c.teamId), grid: world.cars.map((c: any) => c.timing.gridPosition), final: world.race.order,
  passes, contacts, walls, slides, retired: world.cars.filter((c: any) => c.status === 'retired').map((c: any) => ({ car: c.id, lap: c.timing.lapsCompleted })), stops: world.cars.map((c: any) => c.pit.stops), discs,
}));
await Bun.write(`${out}.f32`, trace);
