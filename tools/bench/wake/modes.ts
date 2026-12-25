/**
 * Does the player's own car run in the wake of the car ahead, in every mode that has one? Each session is made by the game's
 * own builder and stepped as the app steps it. The player's car is put GAP s behind another car where the longest straight
 * begins, then there alone, and drives down it flat out on its line: the drag share it had and what it was worth.
 *   bun run tools/bench/wake/modes.ts [root]
 * Online there are two lines for the guest: the car as the host decides it and as the guest predicts it, read at the same
 * places of the road, on a link of 125 ms there and back.
 */
const root = process.argv[2] ?? new URL('../../..', import.meta.url).pathname.replace(/\/$/, '');
const R = (p: string) => import(`${root}/src/${p}`);
const { SIM_DT, DEFAULT_RULES, DEFAULT_SETUP, DEFAULT_ASSISTS } = await R('core/defaults');
const { forwardX, forwardZ } = await R('core/math');
const { createWorld, getPlayerCarId, stepWorld } = await R('race/index');
const { gearForSpeed } = await R('race/pitlane');
const { computeAIInput } = await R('ai/index');
const { getLayout } = await R('data/tracks/index');
const { indexAtS, poseAt, sampleAt, signedDeltaS, wrapS } = await R('track/track');
const { buildSessionConfig, requestForKind, standardRoster } = await R('meta/sessionBuilder').then(async (m: any) => ({ ...m, standardRoster: m.standardRoster ?? (await R('meta/roster')).standardRoster }));
const { quickRacePlan } = await R('meta/quickRace');
const { defaultProfile } = await R('meta/prefs');
const { championshipSession, loadChampionship } = await R('meta/championship');
const { HostSession } = await R('net/host');
const { ClientSession } = await R('net/client');
const { LoopbackNetwork } = await R('net/loopback');
(await R('supernova/seasonTracks')).installSeasonTracks();

const GAP = 0.5, V = 60, RUN = 750;
/** Where the longest straight of these circuits begins (duel.ts). */
const FROM: Record<string, number> = { monza: 5061, silverstone: 3924 };

function put(track: any, car: any, s: number, v: number): void {
  const at = wrapS(track, s), lateral = sampleAt(track, track.racingLine, at), pose = poseAt(track, at, lateral), p = car.phys;
  Object.assign(p, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw, vx: forwardX(pose.yaw) * v, vz: forwardZ(pose.yaw) * v, speed: v, vLong: v, vLat: 0, yawRate: 0, steerAngle: 0, throttle: 1, brake: 0, s: at, lateral, trackIndex: indexAtS(track, at), ...gearForSpeed(car.spec, v) });
  p.internal.accelLong = p.internal.accelLat = 0;
  delete p.internal.suspension;
  Object.assign(car.ai, { mode: 'race', offset: 0, attackTimer: 0, attackPhase: 'none' });
  // (all on their first lap; a car whose distance does not go with its place counts as stuck and is put back on the road)
  car.timing.progress = car.race.lastS = car.race.stuckProgress = at;
}

type Seen = { s: number; gap: number; drag: number; v: number };
const reading = (track: any, me: any, other: any, from: number): Seen => ({ s: signedDeltaS(track, from, me.phys.s), gap: signedDeltaS(track, me.phys.s, other.phys.s), drag: me.race.wake.drag, v: me.phys.speed });
const at = (path: Seen[], s: number): Seen => path.reduce((a, b) => (Math.abs(b.s - s) < Math.abs(a.s - s) ? b : a));

interface Sim { world: any; track: any; id: number; step: () => void; guest?: any }

/** One run down the straight: with a car ahead, or with none near. */
function run(sim: Sim, ahead: boolean): { host: Seen[]; guest: Seen[] } {
  const { world, track, id } = sim, from = FROM[world.config.layoutId], me = world.cars[id], other = world.cars.find((c: any) => c !== me && c.playerIndex < 0);
  world.cars.forEach((c: any, i: number) => { if (c !== me && c !== other) put(track, c, from + track.length / 2 + i * 40, 50); });
  put(track, me, from, V);
  put(track, other, from + (ahead ? GAP * V : track.length / 2 - 60), V);
  const host: Seen[] = [], guest: Seen[] = [];
  while (signedDeltaS(track, from, me.phys.s) < RUN && host.length < 3000) {
    sim.step();
    host.push(reading(track, me, other, from));
    if (sim.guest) guest.push(reading(track, sim.guest.world.cars[id], sim.guest.world.cars[other.id], from));
  }
  return { host, guest };
}

const flat = (world: any, car: any, track: any) => ({ ...computeAIInput(world, car, track, SIM_DT), throttle: 1, brake: 0, overtakeHeld: false });
/** On to 5 s after the lights (past a formation lap, driven by its autopilot). */
const underWay = (sim: Sim): void => { while (sim.world.session.phase !== 'running' || sim.world.time < sim.world.session.startTime + 5) sim.step(); };

function offline(config: any, player = 0): Sim {
  const track = getLayout(config.layoutId), world = createWorld(config, track), id = getPlayerCarId(world, player);
  return { world, track, id, step: () => {
    const inputs: any[] = [null, null, null, null];
    for (const c of world.cars) if (c.playerIndex >= 0) inputs[c.playerIndex] = world.session.phase === 'running' ? flat(world, c, track) : computeAIInput(world, c, track, SIM_DT);
    stepWorld(world, track, inputs, SIM_DT);
    world.events.length = 0;
  } };
}

function online(config: any, player: number): Sim {
  const track = getLayout(config.layoutId), world = createWorld(config, track);
  const net = new LoopbackNetwork({ delayMs: 62, jitterMs: 10, loss: 0.01, seed: 4 }), [h, c] = net.pair();
  const host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'guest', transport: h }], { now: () => net.now });
  const guest = new ClientSession(config, track, 1, 1, c), hostId = getPlayerCarId(world, 0);
  const drive = (w: any, car: any) => (w.session.phase === 'running' ? flat(w, car, track) : computeAIInput(w, car, track, SIM_DT));
  return { world, track, id: player === 0 ? hostId : guest.carId, ...(player ? { guest } : {}), step: () => {
    const inputs: any[] = [drive(world, world.cars[hostId]), null, null, null];
    host.fillInputs(inputs);
    stepWorld(world, track, inputs, SIM_DT);
    host.forwardEvents(world.events.splice(0));
    host.afterStep();
    guest.step(drive(guest.world, guest.car));
    guest.takeEvents();
    net.advance(SIM_DT * 1000);
  } };
}

const plan = quickRacePlan(defaultProfile(), standardRoster(), () => ({ ...DEFAULT_SETUP }), 42);
const base = { ...plan.ctx.plan.request, layoutId: 'monza', raceLaps: 5 };
// (no random incidents: a safety car would end the run)
const quiet = (config: any) => ({ ...config, rules: { ...config.rules, safetyCar: 'off' } });
const cup = championshipSession({ ...loadChampionship(), step: 'race' });
const ids = base.roster.drivers.filter((d: any) => d.teamId).map((d: any) => d.id);
const lobby = { ...base, mode: 'splitScreen', rules: { ...DEFAULT_RULES }, aiCount: 10, players: [0, 1].map((playerIndex) => ({ playerIndex, driverId: ids[playerIndex * 2], teamId: base.roster.drivers.find((d: any) => d.id === ids[playerIndex * 2]).teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS }, startCompound: null })) };
const modes: [string, () => Sim][] = [
  ['quick race', () => offline(quiet(buildSessionConfig({ ...plan.request, layoutId: 'monza', raceLaps: 5 })))],
  ['grand prix', () => offline(quiet(buildSessionConfig(requestForKind(base, 'race', [...ids].reverse()))))],
  ['sprint', () => offline(quiet(buildSessionConfig(requestForKind(base, 'sprint', null))))],
  ['championship', () => offline(quiet(buildSessionConfig(requestForKind(cup.plan.request, 'race', cup.plan.qualifyingOrder))))],
  ['split screen, 2nd', () => offline(quiet(buildSessionConfig(lobby)), 1)],
  ['online, host', () => online(quiet(buildSessionConfig(lobby)), 0)],
  ['online, guest', () => online(quiet(buildSessionConfig(lobby)), 1)],
  ['qualifying', () => offline(quiet(buildSessionConfig(requestForKind(base, 'qualifying', null))))],
];
const f = (x: number, d = 1, w = 6): string => x.toFixed(d).padStart(w);
const MARKS = [150, 300, 450, 600, 745];
console.log(`mode                 rule  | drag share and km/h over the car alone, at ${MARKS.join(' / ')} m; gap (m) there`);
for (const [name, make] of modes) {
  const sim = make();
  underWay(sim);
  const behind = run(sim, true), alone = run(sim, false);
  const show = (who: string, a: Seen[], b: Seen[]): void => console.log(`${who.padEnd(20)} ${String(sim.world.config.rules.aeroWake).padEnd(5)} | `
    + MARKS.map((s) => { const x = at(a, s), y = at(b, s); return `${f(x.drag, 3, 5)} ${f((x.v - y.v) * 3.6, 1, 5)} (${f(x.gap, 0, 2)})`; }).join('  '));
  show(name, behind.host, alone.host);
  if (sim.guest) show('  as it predicts', behind.guest, alone.guest);
}
