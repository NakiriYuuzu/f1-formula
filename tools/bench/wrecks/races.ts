/**
 * Wrecks per race. Whole headless races of the film grid under the game's own default rules (random incidents on), one
 * after another on the nine circuits of the season.
 *   bun run tools/bench/wrecks/races.ts <races> <laps> [firstSeed] [damage: full|reduced] [difficulty] [weather]
 * BENCH_ROOT=<checkout> measures another revision. Prints one line per race and the rates over all of them.
 */
const root = process.env.BENCH_ROOT ?? new URL('../../..', import.meta.url).pathname.replace(/\/$/, '');
const R = (p: string) => import(`${root}/src/${p}`);
const { createWorld, isSessionOver, stepWorld } = await R('race/index');
const { DEFAULT_RULES, SIM_DT } = await R('core/defaults');
const { FILM_GRID } = await R('data/filmGrid');
const { FILM_ROUNDS } = await R('data/filmSeason');
const { getLayout } = await R('data/tracks/index');
(await R('supernova/seasonTracks')).installSeasonTracks();

const [racesS = '30', lapsS = '12', firstS = '1', damage = 'reduced', diffS = '90', weather = 'clear'] = process.argv.slice(2);
const laps = Number(lapsS);
const racers = FILM_GRID.drivers.filter((d: any) => d.teamId !== '');
const hash = (text: string): number => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
};
const strength = (id: string, seed: number): number => {
  const d = racers.find((x: any) => x.id === id), t = FILM_GRID.teams.find((x: any) => x.id === d.teamId);
  return (t.rating.aero + t.rating.power + t.rating.chassis) / 3 + d.skill.pace * 0.35 + (hash(`${id}${seed}`) - 0.5) * 0.04;
};

/** Off its wheels for a moment and driven on: a hop. A wreck breaks, rolls over or is out of the race. */
const total = { wrecks: 0, hops: 0, over: 0, terminal: 0, retired: 0, races: 0, withWreck: 0, laps: 0, causes: {} as Record<string, number>, heavy: 0, contacts: 0 };
const heights: number[] = [], rests: number[] = [];
for (let n = 0; n < Number(racesS); n++) {
  const seed = Number(firstS) + n;
  const layoutId = FILM_ROUNDS[n % FILM_ROUNDS.length].id;
  const track = getLayout(layoutId);
  const order = racers.map((d: any) => d.id).sort((a: string, b: string) => strength(b, seed) - strength(a, seed));
  const world = createWorld({
    mode: 'grandPrix', kind: 'race', layoutId, laps, timeLimit: null, qualifyingLaps: 0, weather, dynamicWeather: false, timeOfDay: 'day',
    aiDifficulty: Number(diffS), players: [],
    grid: order.map((id: string) => ({ driverId: id, teamId: racers.find((d: any) => d.id === id).teamId, playerIndex: -1,
      startCompound: weather === 'heavyRain' ? 'wet' : weather === 'lightRain' ? 'inter' : hash(`${id}tyre${seed}`) < 0.55 ? 'medium' : 'soft' })),
    teams: FILM_GRID.teams, drivers: racers, rules: { ...DEFAULT_RULES, damage }, seed, ghost: null, objective: null,
  }, track);
  const started = Date.now();
  const wrecks: any[] = [];
  const open = new Map<number, any>();
  let terminal = 0, contacts = 0, heavy = 0;
  while (!isSessionOver(world) && world.time < 60 + laps * track.referenceLapTime * 2.5) {
    stepWorld(world, track, [], SIM_DT);
    for (const e of world.events) {
      if (e.type === 'terminalDamage') terminal++;
      if (e.type === 'collision') { contacts++; if (e.impulse > 8000) heavy++; }
    }
    world.events.length = 0;
    for (const c of world.cars) {
      const w = c.phys.internal.wreck;
      let o = open.get(c.id);
      if (w && !o) {
        o = { car: c.id, cause: w.cause, t: world.time, v: c.phys.speed, up: 1, lift: 0, lap: c.timing.lap };
        open.set(c.id, o);
        wrecks.push(o);
      }
      if (!o || o.rest !== undefined) { if (!w) open.delete(c.id); continue; }
      o.up = Math.min(o.up, Math.cos(c.phys.pitch) * Math.cos(c.phys.roll));
      o.lift = Math.max(o.lift, w?.lift ?? 0);
      if (!w || w.still >= 0.5) { o.rest = world.time - o.t; o.broken = c.phys.damage.suspension >= 1; if (!w) open.delete(c.id); }
    }
  }
  const retired = world.cars.filter((c: any) => c.status === 'retired').length;
  const over = wrecks.filter((w) => w.up < 0).length;
  const hops = wrecks.filter((w) => w.up >= 0 && !w.broken).length;
  total.races++; total.laps += laps; total.wrecks += wrecks.length - hops; total.hops += hops; total.over += over; total.terminal += terminal; total.retired += retired;
  total.contacts += contacts; total.heavy += heavy; if (wrecks.length > hops) total.withWreck++;
  for (const w of wrecks) { total.causes[w.cause] = (total.causes[w.cause] ?? 0) + 1; heights.push(w.lift); if (w.rest !== undefined) rests.push(w.rest); }
  const c = world.session.control.counts;
  console.log(`${layoutId.padEnd(12)} seed ${String(seed).padEnd(3)} wrecks ${wrecks.length - hops} (over ${over}) hops ${hops} terminal ${terminal} retired ${retired} contacts ${contacts} heavy ${heavy} vsc/sc/red ${c.vsc}/${c.sc}/${c.red} finished ${world.cars.filter((x: any) => x.status === 'finished').length} ${((Date.now() - started) / 1000).toFixed(0)} s`
    + wrecks.map((w) => `\n    ${w.cause} car ${w.car} lap ${w.lap} at ${(w.v * 3.6).toFixed(0)} km/h, up ${w.up.toFixed(2)}, lift ${w.lift.toFixed(2)} m, rest after ${w.rest?.toFixed(1) ?? '-'} s${w.broken ? ', broken' : ''}`).join(''));
}
const per = (x: number): string => (x / total.races).toFixed(2);
const top = (list: number[]): string => list.length ? `${(list.reduce((a, b) => a + b, 0) / list.length).toFixed(2)} (max ${Math.max(...list).toFixed(2)})` : '-';
console.log(`${total.races} races of ${laps} laps, damage ${damage}: per race ${per(total.wrecks)} wrecks (${per(total.over)} upside down at some moment), ${per(total.hops)} hops off the wheels, ${per(total.terminal)} terminal damage, ${per(total.retired)} retired, ${per(total.contacts)} contacts, ${per(total.heavy)} heavy; ${total.withWreck} races had a wreck; ${(100 * total.wrecks / total.laps).toFixed(1)} wrecks per 100 laps of racing; causes ${JSON.stringify(total.causes)}; lift ${top(heights)} m; rest ${top(rests)} s`);
