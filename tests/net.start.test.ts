/**
 * The start on a guest's screen: the lights go out for it when they do for the host, but for the way the message takes, and
 * the grid it sees drives on when the host's page stands still a second later.
 */
import { describe, expect, test } from 'bun:test';
import type { ControlInput, SessionConfig } from '../src/core/types';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { computeAIInput } from '../src/ai/index';
import { createWorld, getPlayerCarId, stepWorld } from '../src/race/index';
import { FixedStepClock, ONLINE_MAX_BACKLOG, ONLINE_MAX_FRAME_DT, ONLINE_MAX_SUBSTEPS } from '../src/app/clock';
import { HostSession } from '../src/net/host';
import { ClientSession } from '../src/net/client';
import { LoopbackNetwork } from '../src/net/loopback';

const RACERS = DRIVERS.filter((d) => d.teamId !== '');

function config(cars: number, seed: number): SessionConfig {
  const ids = RACERS.slice(0, cars);
  return {
    mode: 'splitScreen', kind: 'race', layoutId: 'monza', laps: 50, timeLimit: null, qualifyingLaps: 0,
    weather: 'clear', dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 80,
    players: ([0, 1] as const).map((pi) => ({ playerIndex: pi, driverId: ids[pi]!.id, teamId: ids[pi]!.teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS } })),
    grid: ids.map((d, i) => ({ driverId: d.id, teamId: d.teamId, playerIndex: i === 0 ? 0 : i === 1 ? 1 : -1, startCompound: 'medium' })),
    teams: TEAMS, drivers: RACERS, rules: { ...DEFAULT_RULES, safetyCar: 'off', redFlags: false }, seed, ghost: null, objective: null,
  };
}

/** A start, the host's page 60 pictures a second and standing for `stands` ms a second after the lights. */
function start(cars: number, seed: number, stands: number, until: number) {
  const track = getLayout('monza');
  const cfg = config(cars, seed);
  const net = new LoopbackNetwork({ delayMs: 50, jitterMs: 30, loss: 0.03, retransmitMs: 260, seed });
  const [h, c] = net.pair();
  const world = createWorld(cfg, track);
  const clock = new FixedStepClock(SIM_DT, ONLINE_MAX_SUBSTEPS, { maxFrameDt: ONLINE_MAX_FRAME_DT, maxBacklog: ONLINE_MAX_BACKLOG });
  let last = 0;
  let left = 0;
  const host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }], { now: () => net.now, owed: () => clock.owed((net.now - last) / 1000) + left * SIM_DT });
  const guest = new ClientSession(cfg, track, 1, 1, c);
  /** ms: the lights go out on either side */
  let out = -1;
  let seen = -1;
  let free = 0;
  /** the least of its speed one of the others was shown to move at in a picture while the host stood */
  let slowest = Infinity;
  const was = new Map<number, { x: number; z: number }>();
  for (let frame = 1; world.time < until; frame++) {
    net.advance((frame * 1000) / 60 - net.now);
    if (net.now >= free) {
      const steps = clock.advance((net.now - last) / 1000);
      last = net.now;
      for (left = steps - 1; left >= 0; left--) {
        const inputs: (ControlInput | null)[] = [computeAIInput(world, world.cars[getPlayerCarId(world, 0)]!, track, SIM_DT), null, null, null];
        host.fillInputs(inputs);
        stepWorld(world, track, inputs, SIM_DT);
        world.events.length = 0;
        host.afterStep();
        if (out < 0 && world.session.phase === 'running') out = net.now;
      }
      left = 0;
      if (stands > 0 && free === 0 && out > 0 && net.now > out + 1000) free = net.now + stands;
    }
    for (let k = 0; k < 2; k++) guest.step(computeAIInput(guest.world, guest.car!, track, SIM_DT));
    if (seen < 0 && guest.world.session.phase === 'running' && guest.car!.status === 'running') seen = net.now;
    for (const car of guest.renderFrame(2 * SIM_DT).cars) {
      const before = was.get(car.carId);
      if (before && free > 0 && net.now < free && car.speed > 1.5 && car.carId !== guest.carId) slowest = Math.min(slowest, Math.hypot(car.x - before.x, car.z - before.z) / (car.speed / 60));
      was.set(car.carId, { x: car.x, z: car.z });
    }
  }
  return { late: seen - out, slowest };
}

describe("the start on a guest's screen", () => {
  test('it may go when the lights go out on the host, plus the way of the message', () => {
    const late = Array.from({ length: 12 }, (_, i) => start(4, 100 + i, 0, 9).late).sort((a, b) => a - b);
    // (with the HUD mirror: 72 to 440 ms, half of them after 172)
    expect(late[6]).toBeLessThan(100);
    expect(late[11]).toBeLessThan(150);
  }, 240_000);

  test.each([600, 800, 1000])('the host stands for %d ms a second after the lights: the grid drives on', (ms) => {
    // (left standing where MAX_CARRY ends: 0)
    expect(start(20, 9, ms, 10).slowest).toBeGreaterThan(0.5);
  }, 240_000);
});
