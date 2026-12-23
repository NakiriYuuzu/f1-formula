/**
 * The pit wall online: a guest's plan, dummy box call and request to its team-mate are commands the host carries out, and
 * the guest's own panel reads what came of them from the mirror; the others' plans and dummy calls stay with the host.
 */
import { expect, test } from 'bun:test';
import { computeAIInput } from '../src/ai/index';
import { SIM_DT } from '../src/core/defaults';
import type { ControlInput } from '../src/core/types';
import { getLayout } from '../src/data/tracks/index';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { ClientSession } from '../src/net/client';
import { HostSession } from '../src/net/host';
import { LoopbackNetwork } from '../src/net/loopback';
import { mirrorView } from '../src/net/mirror';
import { createWorld, getPlayerCarId, mateOrder, stepWorld } from '../src/race/index';

test('a guest runs its pit wall through the host', () => {
  const track = getLayout('monza');
  const { config } = buildQuickStart({ kind: 'race', layoutId: 'monza', laps: 20, seed: 5 });
  // the guest and its (AI) team-mate, the host in another team
  const [host0] = config.players;
  const seats = [...config.grid].filter((g) => g.teamId === host0.teamId);
  const guestSeat = config.grid.find((g) => g.teamId !== host0.teamId)!;
  config.players = [host0, { ...host0, playerIndex: 1, driverId: guestSeat.driverId, teamId: guestSeat.teamId }];
  const pair = config.grid.filter((g) => g.teamId === guestSeat.teamId).map((g) => ({ ...g, playerIndex: (g === guestSeat ? 1 : -1) as -1 | 1 }));
  config.grid = [...pair.sort((a, b) => b.playerIndex - a.playerIndex), ...seats];
  config.rules.safetyCar = 'off';

  const net = new LoopbackNetwork({ delayMs: 60, seed: 3 });
  const [h, c] = net.pair();
  const world = createWorld(config, track);
  const host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }], { now: () => net.now });
  const guest = new ClientSession(config, track, 1, 1, c);
  const id = guest.carId;
  expect(id).toBe(getPlayerCarId(world, 1));
  const run = (seconds: number): void => {
    for (let i = 0; i < seconds / SIM_DT; i++) {
      const inputs: (ControlInput | null)[] = [computeAIInput(world, world.cars[getPlayerCarId(world, 0)]!, track, SIM_DT), null, null, null];
      host.fillInputs(inputs);
      stepWorld(world, track, inputs, SIM_DT);
      host.forwardEvents(world.events.splice(0));
      host.afterStep();
      guest.step(computeAIInput(guest.world, guest.car!, track, SIM_DT));
      net.advance(SIM_DT * 1000);
    }
  };
  run(30);
  expect(world.session.phase).toBe('running');
  const own = world.cars[id]!;
  const shown = guest.world.cars[id]!;
  guest.takeEvents();

  guest.setPlan('C');
  guest.bluffPit();
  // whichever of the two runs ahead by now, both sides read the same request from it
  const ask = mateOrder(guest.world, track, id)!;
  expect(ask).not.toBeNull();
  expect(mateOrder(world, track, id)).toBe(ask);
  guest.orderMate(ask);
  run(0.5);
  const mate = world.cars.find((x) => x !== own && x.teamId === own.teamId)!;
  expect(own.race.plan).toBe('C');
  expect(own.race.bluff).not.toBeNull();
  expect(mate.race.teamOrder).toMatchObject({ kind: ask, mate: id, from: 'player' });
  // the guest's own panel: the plan it runs, the call that is on and the request that can be taken back
  expect(shown.race.plan).toBe('C');
  expect(shown.race.plans.map((p) => p.id)).toEqual(own.race.plans.map((p) => p.id));
  expect(shown.race.bluff).not.toBeNull();
  expect(guest.world.cars[mate.id]!.race.teamOrder).toMatchObject({ kind: ask, from: 'player' });
  // and the radio
  expect(guest.takeEvents().filter((e) => e.type === 'radio' && e.carId === id).length).toBeGreaterThan(0);
  guest.orderMate(ask);
  guest.bluffPit();
  run(0.5);
  expect(mate.race.teamOrder).toBeNull();
  expect(own.race.bluff).toBeNull();
  expect(shown.race.bluff).toBeNull();

  // another receiver is not told of the guest's plans or dummy calls
  const others = (mirrorView(world, getPlayerCarId(world, 0)) as unknown as { cars: { race: Record<string, unknown> }[] }).cars[id]!.race;
  for (const k of ['plans', 'plan', 'bluff', 'lent']) expect(others).not.toHaveProperty(k);
  guest.dispose();
}, 60_000);
