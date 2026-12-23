import { expect, test } from 'bun:test';
import type { CarPhysicsState, GridEntry, SessionConfig, WeatherKind } from '../../src/core/types';

const { DEFAULT_RULES, DEFAULT_SETUP, DEFAULT_ASSISTS, SIM_DT } = await import('../../src/core/defaults');
const { buildRenderFrame, COAST_INPUT, createWorld, predictHumanStep, snapshotWorld, stepWorld } = await import('../../src/race');
const { DRIVERS, TEAMS } = await import('../../src/data/teams');
const { buildLayout } = await import('../../src/supernova/circuit/catalog');
const { poseAt } = await import('../../src/track/track');
const { FlashbackBuffer } = await import('../../src/app/flashback');
const { encodeFrame, decodeFrame, ReplayRecorder, sampleClip } = await import('../../src/app/replay');
const { encodeOwnState, decodeOwnState, ownStateExtras, stateLeaves, ONE_PACKET_BYTES } = await import('../../src/net/protocol');
const track = buildLayout('monza');

const gas = { ...COAST_INPUT, throttle: 1, brake: 0 };
const stop = { ...COAST_INPUT, brake: 1 };
function config(weather: WeatherKind = 'clear', ai = false): SessionConfig {
  const drivers = DRIVERS.filter(d => d.teamId).slice(0, ai ? 3 : 1);
  const grid: GridEntry[] = drivers.map(({ id, teamId }) => ({ driverId: id, teamId, playerIndex: ai ? -1 : 0, startCompound: 'soft' }));
  return {
    mode: 'grandPrix', kind: 'race', layoutId: track.id, laps: 1, timeLimit: null, qualifyingLaps: 0,
    weather, dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 90,
    players: ai ? [] : [{ ...grid[0], playerIndex: 0, setup: DEFAULT_SETUP, assists: DEFAULT_ASSISTS }],
    grid, teams: TEAMS, drivers, rules: { ...DEFAULT_RULES, safetyCar: 'off' }, seed: 42, ghost: null, objective: null,
  };
}

function launch(weather: WeatherKind = 'clear') {
  const world = createWorld(config(weather), track);
  while (world.session.startTime === null && world.time < 12) stepWorld(world, track, [gas], SIM_DT);
  expect(world.session.phase).toBe('running');
  return world;
}

test('wet grid stays held; a flying start rolls immediately and the time-trial ghost retains its fallback', () => {
  const grid = createWorld(config('heavyRain'), track);
  stepWorld(grid, track, [gas], SIM_DT);
  const held = buildRenderFrame(grid, track).cars[0];
  expect(held.speed).toBe(0);
  expect(held.wheels?.every(w => w.load > 0 && w.water > 0 && w.spin === 0 && w.spray === 0)).toBe(true);
  const trial = createWorld({ ...config(), kind: 'timeTrial', mode: 'timeTrial', ghost: {
    layoutId: track.id, driverId: 'ghost', teamId: 'ghost', lapTime: 90, dt: 1, samples: [0, 0, 0, 0, 0, 0, 50, 0],
  } }, track);
  stepWorld(trial, track, [gas], SIM_DT);
  const [player, ghost] = buildRenderFrame(trial, track).cars;
  expect(player.wheels?.every(w => w.spin > 0 && Math.abs(w.slip) < 0.15)).toBe(true);
  expect(ghost.ghost).toBe(true);
  expect(ghost.wheels).toBeUndefined();
});

test('a car is drawn at the road under it, its body riding on its springs above that', () => {
  // the frame's height is what a guest's cars are put on (net/client ground), so the springs may not move it: at speed
  // the aero load presses the body centimetres down
  const world = createWorld(config('clear', true), track);
  let lowest = 0;
  while (world.time < 30) {
    stepWorld(world, track, [], SIM_DT);
    if (world.tick % 60 !== 0) continue;
    for (const [i, car] of buildRenderFrame(world, track).cars.entries()) {
      const p = world.cars[i].phys;
      expect(car.y).toBeCloseTo(p.y, 6);
      // (they count from the plane through the axles, the frame from the road in the middle: up to 7 mm above that over a crest)
      expect(Math.abs(car.heave! - p.internal.suspension!.heave)).toBeLessThan(0.008);
      lowest = Math.min(lowest, car.heave!);
    }
  }
  expect(lowest).toBeLessThan(-0.01);
});

test('race launch uses one displacement, the shared gears, ERS, fuel and wear, with independently rolling wheels', () => {
  const world = launch();
  const p = world.cars[0].phys;
  const initial = snapshotWorld(world).cars[0].phys;
  let distance = 0;
  // (over half a second: at any one moment a bump loads a wheel more or less)
  const load = { front: 0, rear: 0 };
  for (let i = 0; i < 6 / SIM_DT; i++) {
    stepWorld(world, track, [gas], SIM_DT);
    distance += p.speed * SIM_DT;
    if (i < 5.5 / SIM_DT) continue;
    load.front += p.internal.suspension!.wheels[0].load;
    load.rear += p.internal.suspension!.wheels[2].load;
  }
  expect(Math.hypot(p.x - initial.x, p.z - initial.z)).toBeCloseTo(distance, 2);
  expect(p.speed * 3.6).toBeGreaterThan(180);
  expect(p.gear).toBeGreaterThan(3);
  expect(p.fuelKg).toBeLessThan(initial.fuelKg);
  expect(p.ers.deployedLap).toBeGreaterThan(0);
  expect(p.tire.wear).toBeGreaterThan(0);
  const frame = buildRenderFrame(world, track);
  const wheels = frame.cars[0].wheels!;
  expect(wheels).toHaveLength(4);
  expect(wheels[2].spin).toBeGreaterThan(wheels[0].spin);
  expect(load.rear).toBeGreaterThan(load.front);
  expect(wheels.every(w => w.spray === 0 && w.water === 0 && w.load > 0)).toBe(true);
  // Free-rolling fronts lag slightly while accelerating due to wheel inertia and longitudinal slip.
  expect(Math.abs(wheels[0].spin * world.cars[0].spec.wheelRadius / distance - 1)).toBeLessThan(0.01);
  const saved = structuredClone(wheels);
  stepWorld(world, track, [stop], SIM_DT);
  expect(wheels).toEqual(saved);
  const replay = decodeFrame(frame.time, encodeFrame(frame), null, 0);
  expect(replay.cars[0].wheelSpin).toBeCloseTo(frame.cars[0].wheelSpin);
  expect(replay.cars[0].wheels).toBeUndefined(); // the encoded frame carries no wheels
  const recorder = new ReplayRecorder(10, 2);
  const sc = { x: 0, y: 1, z: 2, yaw: 0, pitch: .1, speed: 33, wheelSpin: 12, lightsOn: true };
  recorder.maybeRecord(1, () => ({ ...frame, safetyCar: sc }));
  wheels[0].spin += 2;
  recorder.maybeRecord(1.1, () => ({ ...frame, safetyCar: { ...sc, x: 4 } }));
  const mid = sampleClip(recorder.toClip(), 1.05)!;
  expect(mid.cars[0].wheels![0].spin).toBeCloseTo(saved[0].spin + 1);
  expect(mid.cars[0].wheels![2].load).toBeCloseTo(saved[2].load);
  expect(mid.safetyCar?.x).toBeCloseTo(2);
  recorder.truncateAfter(1);
  expect(sampleClip(recorder.toClip(), 2)?.safetyCar?.x).toBe(0);
});

test('AI finishes a Monza race at racing speed with the same four contacts', () => {
  const world = createWorld(config('clear', true), track);
  let peak = 0;
  while (world.session.phase !== 'finished' && world.time < 140) {
    stepWorld(world, track, [], SIM_DT);
    peak = Math.max(peak, world.cars[0].phys.speed);
  }
  expect(peak * 3.6).toBeGreaterThan(300);
  expect(peak * 3.6).toBeLessThan(370);
  expect(world.cars.every(c => c.status === 'finished' && c.timing.lapsCompleted === 1)).toBe(true);
  expect(buildRenderFrame(world, track).cars.every(c => c.wheels?.every(w => Object.values(w).every(Number.isFinite)))).toBe(true);
});

test('wet slicks brake less effectively, emit spray and load the front axle', () => {
  const dry = launch();
  for (let i = 0; i < 5 / SIM_DT; i++) stepWorld(dry, track, [gas], SIM_DT);
  const rain = snapshotWorld(dry);
  rain.weather = launch('heavyRain').weather;
  let front = 0, rear = 0;
  for (const w of [dry, rain]) for (let i = 0; i < 0.6 / SIM_DT; i++) {
    stepWorld(w, track, [stop], SIM_DT);
    if (w === dry) continue;
    const [fl, , rl] = w.cars[0].phys.internal.suspension!.wheels;
    front += fl.load;
    rear += rl.load;
  }
  expect(rain.cars[0].phys.speed - dry.cars[0].phys.speed).toBeGreaterThan(3);
  const wheels = buildRenderFrame(rain, track).cars[0].wheels!;
  expect(wheels.every(w => w.spray > 0 && w.water > 0)).toBe(true);
  // (over the whole stop: at any one moment a bump loads a wheel more or less)
  expect(front).toBeGreaterThan(rear);
  expect(wheels[0].slip).toBeLessThan(0);
});

test('a kerb under the right tyres changes contact and handling before the car centre leaves asphalt', () => {
  const w = launch('heavyRain');
  const p = w.cars[0].phys;
  const i = track.kerbRight.findIndex((k, j) => k > 1 && track.kerbRight[j - 2] > 1 && track.kerbRight[j + 2] > 1);
  const pose = poseAt(track, track.s[i], track.halfWidth[i] - 0.5);
  Object.assign(p, pose, { trackIndex: i, vx: 25 * Math.sin(pose.yaw), vz: 25 * Math.cos(pose.yaw), speed: 25, vLong: 25, gear: 2 });
  delete p.internal.suspension;
  const flat = { ...track, kerbRight: new Float64Array(track.count), halfWidth: track.halfWidth.map(x => x + 1) };
  const ref = snapshotWorld(w);
  predictHumanStep(w, track, w.cars[0], stop, SIM_DT);
  predictHumanStep(ref, flat, ref.cars[0], stop, SIM_DT);
  const [fl, fr, rl, rr] = buildRenderFrame(w, track).cars[0].wheels!;
  expect(p.surface).toBe('asphalt');
  expect(fr.compression - fl.compression).toBeGreaterThan(0.01);
  expect(fr.load).toBeGreaterThan(fl.load);
  expect(rr.water).toBeLessThan(rl.water);
  expect(fr.water).toBeLessThan(fl.water);
  expect(Math.abs(p.yawRate - ref.cars[0].phys.yawRate)).toBeGreaterThan(0.0001);
  expect(p.speed).not.toBeCloseTo(ref.cars[0].phys.speed, 4);
});

test('rewind and own-state prediction resume the same wheel motion; missing state seeds from rolling speed', () => {
  const w = launch();
  for (let i = 0; i < 360; i++) stepWorld(w, track, [gas], SIM_DT);
  const buffer = new FlashbackBuffer();
  buffer.record(w);
  const pred = snapshotWorld(w);
  const packet = encodeOwnState({ carId: 0, time: w.time, seq: 1, ack: null, phys: w.cars[0].phys });
  expect(ownStateExtras(w.cars[0].phys)).toEqual([]);
  expect(packet.byteLength).toBeLessThanOrEqual(ONE_PACKET_BYTES);
  expect(decodeOwnState(packet.slice(0, -12))).toBeNull();
  pred.cars[0].phys = decodeOwnState(packet)!.phys;
  stepWorld(w, track, [gas], SIM_DT);
  pred.weather = structuredClone(w.weather);
  predictHumanStep(pred, track, pred.cars[0], gas, SIM_DT);
  // the wheels travel rounded (net/protocol SUSPENSION_BYTES): the predicted step is the host's to a millionth (of a
  // kilonewton for the two tyre forces)
  const leaves = (phys: CarPhysicsState) => stateLeaves({ ...phys, wheels: { ...phys.internal.suspension!.wheels } });
  const guest = leaves(pred.cars[0].phys);
  for (const [path, value] of leaves(w.cars[0].phys)) {
    if (path === 'internal.suspension.wheels') continue;
    const near = (got: unknown, want: number) => expect(Math.abs((got as number) - want)).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(want)));
    if (typeof value === 'number') near(guest.get(path), value);
    else if (Array.isArray(value)) value.forEach((x: number, i: number) => near((guest.get(path) as number[])[i], x)); // tyre and disc heat, per wheel
    else expect(guest.get(path)).toEqual(value);
  }
  const restored = buffer.rewind(w.time)!;
  stepWorld(restored, track, [gas], SIM_DT);
  for (const world of [w, restored]) for (let i = 0; i < 32; i++) stepWorld(world, track, [{ ...gas, steer: 0.24 }], SIM_DT);
  expect(restored.cars[0].phys).toEqual(w.cars[0].phys);
  const [fl, fr] = buildRenderFrame(w, track).cars[0].wheels!;
  expect(fl.load).toBeGreaterThan(fr.load);
  expect(fl.spin).toBeGreaterThan(fr.spin);
  delete w.cars[0].phys.internal.suspension;
  expect(buildRenderFrame(w, track).cars[0].wheels).toBeUndefined();
  stepWorld(w, track, [gas], SIM_DT);
  expect(Math.abs(buildRenderFrame(w, track).cars[0].wheels![0].slip)).toBeLessThan(0.1);
});

test('grade opposes climbing and a broken suspension cannot launch', () => {
  const up = launch();
  const down = snapshotWorld(up);
  const hill = track.py.map((_, i) => Math.sin(2 * Math.PI * i / track.count) * 45);
  for (const [w, py] of [[up, hill], [down, hill.map(y => -y)]] as const) {
    const slope = { ...track, py };
    for (let i = 0; i < 240; i++) predictHumanStep(w, slope, w.cars[0], gas, SIM_DT);
  }
  expect(down.cars[0].phys.speed - up.cars[0].phys.speed).toBeGreaterThan(1);
  const broken = launch();
  broken.cars[0].phys.damage.suspension = 1;
  for (let i = 0; i < 120; i++) predictHumanStep(broken, track, broken.cars[0], gas, SIM_DT);
  expect(broken.cars[0].phys.throttle).toBe(0);
  expect(broken.cars[0].phys.speed).toBeLessThan(0.2);
});

test('ABS releases the front wheels while unaided braking locks them', () => {
  const w = launch();
  for (let i = 0; i < 360; i++) stepWorld(w, track, [gas], SIM_DT);
  const locked = snapshotWorld(w);
  locked.cars[0].assists.abs = false;
  for (const world of [w, locked]) for (let i = 0; i < 36; i++) stepWorld(world, track, [stop], SIM_DT);
  expect(buildRenderFrame(w, track).cars[0].wheels![0].slip).toBeGreaterThan(-0.15);
  expect(buildRenderFrame(locked, track).cars[0].wheels![0].slip).toBeCloseTo(-1);
  expect(locked.cars[0].phys.lockup).toBeGreaterThan(0.8);
});
