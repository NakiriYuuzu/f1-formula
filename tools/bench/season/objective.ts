/**
 * The championship's objective, raced headless: a strong AI driver in the player's APXGP car, the team-mate and the field
 * at the difficulty asked for. Every round of the season is qualified (simulated laps) and raced as the menus build it:
 * grid, weather, the car of that round, sanctions from the rounds before. How often does APXGP win one of the nine?
 *   bun run tools/bench/season/objective.ts [difficulties=50,80,95,110] [seeds=1,2,3] [share of the distance=0.25] [rounds=1-9]
 * DRIVER=95 is the level of the driver in the player's car (AI scale), STOCK=1 leaves the season's upgrades off, SETUP=guide
 * races the guide's all-round setup instead of the default one (qualifying is simulated on the default either way), FIRST=1
 * ends a season at its first win (rounds after it are raced otherwise), OUT=file appends a JSON line per race.
 */
const R = (process.env.BENCH_ROOT ?? new URL('../../..', import.meta.url).pathname.replace(/\/$/, '')) + '/src';
const { installSeasonTracks } = await import(`${R}/supernova/seasonTracks`);
installSeasonTracks();
const { getLayout } = await import(`${R}/data/tracks/index`);
const { FILM_ROUNDS } = await import(`${R}/data/filmSeason`);
const { AI_ASSISTS, SIM_DT } = await import(`${R}/core/defaults`);
const { MemoryStore, setStore } = await import(`${R}/meta/storage`);
const { championshipSession, loadChampionship, objectiveState } = await import(`${R}/meta/championship`);
const { recordRace } = await import(`${R}/meta/season`);
const { buildSessionConfig, weekendRequest } = await import(`${R}/meta/sessionBuilder`);
const { applyRaceForm, createAIState } = await import(`${R}/ai/index`);
const { buildSessionResult, createWorld, isSessionOver, stepWorld } = await import(`${R}/race/index`);
const { predictLapTime, qualiCalibration, simulateQualifying } = await import(`${R}/race/qualiSim`);

const [difficulties = '50,80,95,110', seeds = '1,2,3', shareArg = '0.25', roundsArg = '1-9'] = process.argv.slice(2);
const share = Number(shareArg);
const [first, last = first] = roundsArg.split('-').map(Number);
const level = Number(process.env.DRIVER ?? 95);
/** Good play: as quick as the best of the field, a better racer, and few mistakes. */
const SKILL = { pace: 0.98, racecraft: 0.98, awareness: 0.97, wet: 0.97, consistency: 0.97 };
const SETUP = process.env.SETUP === 'guide' ? { frontWing: 50, rearWing: 30, diffOnThrottle: 90, brakeBias: 63, suspension: 11, rideHeight: 1, tyrePressure: 1 } : {};
const { appendFileSync } = await import('node:fs');

setStore(new MemoryStore());
const table: string[] = [];
for (const difficulty of difficulties.split(',').map(Number)) {
  let met = 0;
  const wins = FILM_ROUNDS.map(() => 0);
  const finishes: number[] = [];
  let races = 0;
  const all = seeds.split(',').map(Number);
  for (const seed of all) {
    const save = loadChampionship();
    save.aiDifficulty = difficulty;
    save.step = 'race';
    const line: string[] = [];
    for (let i = 0; i < last; i++) {
      const event = FILM_ROUNDS[i];
      const track = getLayout(event.id);
      const build = () => {
        const ctx = championshipSession(save);
        const { request } = ctx.plan;
        request.seed = (request.seed + seed * 1_000_003) >>> 0;
        request.raceLaps = Math.max(5, Math.round(event.laps * share));
        const mine = request.roster.teams.find((t: any) => t.id === 'apxgp');
        if (process.env.STOCK) {
          request.development = {};
          delete mine.drag;
          mine.dirtyAir = 1.25;
        }
        const driver = request.roster.drivers.find((d: any) => d.id === save.driverId);
        driver.skill = { ...SKILL };
        return { config: buildSessionConfig(weekendRequest(ctx.plan, 'race')), driver, mine, parts: request.development.apxgp ?? {} };
      };
      save.qualifyingOrder = null;
      const { config: quali, driver, mine, parts } = build();
      const times = simulateQualifying(quali, track);
      const noise = 1 + (((seed * 7919 + i * 104729) % 1000) / 1000 - 0.5) * 0.003;
      times[driver.id] = predictLapTime(track, mine, driver, level, 0, parts) * qualiCalibration(level) * noise;
      save.qualifyingOrder = Object.keys(times).sort((a, b) => times[a] - times[b]);
      const { config } = build();
      if (i + 1 < first) {
        save.results.push({ layoutId: event.id, weather: event.weather, classification: [], fastestLapDriverId: null });
        continue;
      }
      Object.assign(config.players[0].setup, SETUP);
      const started = performance.now();
      const world = createWorld(config, track);
      const car = world.cars.find((c: any) => c.playerIndex === 0);
      const { paceTime, plannedCompound, stintStartProgress, stintWear } = car.ai;
      car.ai = { ...createAIState(driver, level, config.seed * 31 + 17), paceTime, plannedCompound, stintStartProgress, stintWear };
      applyRaceForm(car.ai);
      car.playerIndex = -1;
      car.assists = { ...AI_ASSISTS };
      while (!isSessionOver(world) && world.time < 3 * 3600) {
        stepWorld(world, track, [], SIM_DT);
        world.events.length = 0;
      }
      const result = buildSessionResult(world);
      save.results.push(recordRace(result));
      const row = (id: string) => result.rows.find((r: any) => r.driverId === id);
      const place = (r: any) => (r.status === 'retired' ? 'out' : r.disqualified ? 'dsq' : `P${r.position}`);
      const own = row(save.driverId);
      const mate = result.rows.find((r: any) => r.teamId === 'apxgp' && r !== own);
      const won = [own, mate].some((r) => r.position === 1 && r.status !== 'retired' && !r.disqualified);
      races++;
      if (won) wins[i]++;
      if (place(own).startsWith('P')) finishes.push(own.position);
      line.push(`${own.gridPosition}>${place(own)}`);
      if (process.env.OUT) {
        appendFileSync(process.env.OUT, `${JSON.stringify({
          difficulty, seed, round: i + 1, laps: config.laps, grid: own.gridPosition, finish: place(own), mate: `${mate.gridPosition}>${place(mate)}`,
          winner: result.rows[0].driverId, control: { ...result.control, stewards: result.control.stewards.length },
          retired: result.rows.filter((r: any) => r.status === 'retired').length, seconds: Math.round((performance.now() - started) / 1000),
        })}\n`);
      }
      if (won && process.env.FIRST) break;
    }
    const { status } = objectiveState(save);
    if (status === 'met') met++;
    console.log(`difficulty ${difficulty} seed ${seed}: ${line.join(' ')} -> ${status}`);
  }
  const mean = finishes.reduce((a, b) => a + b, 0) / Math.max(1, finishes.length);
  table.push(`difficulty ${difficulty}: objective met in ${met} of ${all.length} seasons; wins by round ${wins.join(' ')} (${wins.reduce((a, b) => a + b, 0)} of ${races} races); mean finish P${mean.toFixed(1)}`);
}
console.log(table.join('\n'));
