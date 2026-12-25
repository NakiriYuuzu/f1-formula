/**
 * The pit wall (src/race/pitWall.ts): changing plan, the reminders of its window, the dummy box call, and team orders both
 * ways — what the wall asks of a player (free to ignore it) and what a player asks of its team-mate.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { computeAIInput, decidePitStop } from '../src/ai/index';
import { estimatedPace } from '../src/ai/traffic';
import { SIM_DT } from '../src/core/defaults';
import type { BuiltTrack, CarEntry, WorldState } from '../src/core/types';
import { RULEBOOK } from '../src/data/rulebook';
import { getLayout } from '../src/data/tracks/index';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { bluffPit, createWorld, estimatePitLoss, mandatoryStopOpen, mateOrder, orderMate, requestPit, setPlan, stepWorld } from '../src/race/index';
import { giveOrder, stepPitWall, wallOrders } from '../src/race/pitWall';
import { stepRadio } from '../src/race/radio';
import { wrapS } from '../src/track/track';
import { useRealGrid } from './rosterFixture';

beforeEach(useRealGrid);

interface Wall {
  world: WorldState;
  track: BuiltTrack;
  me: CarEntry;
  mate: CarEntry;
  rivals: CarEntry[];
  loss: number;
  /** what the player has been told since the last call */
  told(): string[];
}

/** A race frozen on a lap, `order` first to last with these gaps (s): the player, its team-mate and rivals of other teams. */
function wall(order: ('me' | 'mate' | 'rival')[], gaps: number[], o: { lap?: number; laps?: number; toEntry?: number } = {}): Wall {
  const track = getLayout('monza');
  const { config } = buildQuickStart({ kind: 'race', layoutId: 'monza', laps: o.laps ?? 30, seed: 5 });
  const world = createWorld(config, track);
  const me = world.cars.find((c) => c.playerIndex === 0)!;
  const mate = world.cars.find((c) => c !== me && c.teamId === me.teamId)!;
  const rivals = world.cars.filter((c) => c.teamId !== me.teamId && c.phys.tire.compound === 'medium');
  world.session.phase = 'running';
  world.session.control.mode = 'green';
  for (const c of world.cars) {
    c.status = 'retired';
    c.timing.position = 99;
    c.race.radioCooldown = 0;
  }
  const lap = o.lap ?? 8;
  const free = [...rivals];
  let gap = 0;
  const cars = order.map((who, i) => {
    const car = who === 'me' ? me : who === 'mate' ? mate : free.shift()!;
    gap += gaps[i] ?? 0;
    car.status = 'running';
    car.phys.s = wrapS(track, track.pit.entry - (o.toEntry ?? 1500));
    Object.assign(car.timing, { lap, lapsCompleted: lap - 1, position: i + 1, interval: gaps[i] ?? 0, gapToLeader: gap, lapsDown: 0, progress: (lap - 1) * track.length + car.phys.s });
    return car;
  });
  world.race.order = cars.map((c) => c.id);
  world.events.length = 0;
  const told = (): string[] => world.events.splice(0).flatMap((e) => (e.type === 'radio' && e.carId === me.id ? [e.text] : []));
  return { world, track, me, mate, rivals: cars.filter((c) => c !== me && c !== mate), loss: estimatePitLoss(track), told };
}

describe('plans', () => {
  test('the player changes to another plan and is told what it is; a plan it has not got or already runs changes nothing', () => {
    const { world, me, told } = wall(['me'], [0]);
    expect(me.race.plan).toBe('A');
    setPlan(world, me.id, 'A');
    expect(told()).toEqual([]);
    setPlan(world, me.id, 'C');
    expect(me.race.plan).toBe('C');
    expect(told()).toEqual([expect.stringContaining('改走 C 計畫')]);
    me.race.plans = [];
    setPlan(world, me.id, 'B');
    expect(me.race.plan).toBe('C');
  });

  test('reminders: the window opens, its last lap, a safety car with a stop to make — each once, none once the stop is called', () => {
    const { world, me, told } = wall(['me'], [0]);
    me.race.plans = [{ id: 'A', stops: [{ from: 8, to: 10, compound: 'hard' }], loss: 0, chance: null, without: null }];
    const listen = (lap: number): string[] => {
      me.timing.lap = lap;
      for (let i = 0; i < 20 / SIM_DT; i++) stepRadio(world, SIM_DT, () => false);
      return told();
    };
    expect(listen(7)).toEqual([]);
    expect(listen(8)).toEqual([expect.stringContaining('進站時段開了')]);
    expect(listen(9)).toEqual([]);
    expect(listen(10)).toEqual([expect.stringContaining('這圈為止')]);
    me.race.planTold = '';
    world.session.control.mode = 'sc';
    expect(listen(6)).toEqual([expect.stringContaining('現在進站損失的時間比較少')]);
    world.session.control.mode = 'green';
    me.pit.requested = true;
    expect(listen(8)).toEqual([]);
  });
});

describe('the dummy box call', () => {
  /** A rival 1.5 s behind (or ahead) of the player's dummy call, at its own decision before the pit entry; its stop is due soon. */
  interface Scene { bluffs?: number; gap?: number; side?: 'behind' | 'ahead'; call?: boolean }
  const scene = (o: Scene): Wall => wall(o.side === 'ahead' ? ['rival', 'me'] : ['me', 'rival'], [0, o.gap ?? 1.5], { lap: 12 });
  function answer(o: Scene & { seed: number }, w = scene(o)): { rival: CarEntry; w: Wall } {
    const rival = w.rivals[0];
    if (o.call !== false && !w.me.race.bluff) bluffPit(w.world, w.track, w.me.id);
    w.me.race.bluffs = o.bluffs ?? w.me.race.bluffs;
    // the player on newer tyres than the rival: no undercut on it, nothing but the call to answer
    w.me.phys.tire.wear = 0.02;
    rival.phys.tire.wear = 0.42;
    rival.phys.s = wrapS(w.track, w.track.pit.entry - 400);
    rival.ai.stintStartProgress = 0;
    rival.ai.stintWear = 0;
    rival.ai.rng.s = o.seed;
    rival.ai.strategyLap = -1;
    rival.ai.pitCall = 'none';
    rival.race.plans = [];
    rival.race.plan = 'A';
    const compound = decidePitStop(w.world, rival, w.track, SIM_DT, {
      usedCompounds: rival.race.usedCompounds,
      mandatoryOpen: mandatoryStopOpen(w.world, rival),
      pitLoss: w.loss,
      lossFactor: 1,
      mandatoryFor: (c) => mandatoryStopOpen(w.world, c),
    });
    expect(rival.ai.pitCall).toBe(compound ? 'bluff' : 'none');
    return { rival, w };
  }
  const share = (o: Scene): number => {
    const w = scene(o);
    let fell = 0;
    for (let seed = 1; seed <= 200; seed++) if (answer({ ...o, seed: seed * 7919 }, w).rival.ai.pitCall === 'bluff') fell++;
    return fell / 200;
  };

  test('rivals within undercut range may go in with it, less often every time; without a call or out of range nobody does', () => {
    const { chance, reach } = RULEBOOK.plans.bluff.value;
    expect(share({ call: false })).toBe(0);
    expect(share({ gap: reach + 0.3 })).toBe(0);
    for (const side of ['behind', 'ahead'] as const) {
      expect(Math.abs(share({ side }) - chance)).toBeLessThan(0.1);
      expect(Math.abs(share({ side, bluffs: 3 }) - chance / 3)).toBeLessThan(0.1);
    }
  });

  test('the player stays out, hears who fell for it at the pit entry, and the call is over', () => {
    const seed = Array.from({ length: 40 }, (_, i) => (i + 1) * 7919).find((s) => answer({ seed: s }).rival.ai.pitCall === 'bluff')!;
    const { rival, w } = answer({ seed });
    expect(w.told()[0]).toContain('這圈留在賽道上');
    expect(w.me.pit.requested).toBe(false);
    stepPitWall(w.world, w.loss);
    expect(w.me.race.bluff).not.toBeNull();
    w.me.timing.progress += 1500;
    stepPitWall(w.world, w.loss);
    expect(w.me.race.bluff).toBeNull();
    expect(w.told()).toEqual([expect.stringContaining(rival.abbr)]);
  });

  test('called too late it is for the next lap; called again it is off; a real box call ends it; none while a stop is called', () => {
    const { world, track, me, told, loss } = wall(['me'], [0], { toEntry: 500 });
    bluffPit(world, track, me.id);
    expect(me.race.bluff!.until - me.timing.progress).toBeCloseTo(track.length + 500, 3);
    expect(told()[0]).toContain('下一圈');
    bluffPit(world, track, me.id);
    expect(me.race.bluff).toBeNull();
    bluffPit(world, track, me.id);
    expect(me.race.bluffs).toBe(2);
    requestPit(world, me.id, 'hard');
    stepPitWall(world, loss);
    expect(me.race.bluff).toBeNull();
    bluffPit(world, track, me.id);
    expect(me.race.bluff).toBeNull();
  });
});

describe('what the wall asks of a player', () => {
  /** The player's measured laps are `slower` s off what its team-mate behind can do. */
  const slowPlayer = (w: Wall, slower: number): void => {
    w.me.ai.cleanLap = estimatedPace(w.mate, w.world.weather.wetness) + slower;
  };

  test('a quicker team-mate right behind: let it by, after two laps of it, and not again for five laps; ignoring it costs nothing', () => {
    const w = wall(['me', 'mate'], [0, 1]);
    const asks: number[] = [];
    for (let lap = 8; lap < 22; lap++) {
      w.me.timing.lap = w.mate.timing.lap = lap;
      slowPlayer(w, 1);
      wallOrders(w.world, w.me, w.loss);
      stepPitWall(w.world, w.loss);
      if (w.told().some((t) => t.includes('讓他過'))) asks.push(lap);
    }
    expect(asks[0]).toBe(9);
    expect(asks.length).toBeGreaterThan(1);
    for (let i = 1; i < asks.length; i++) expect(asks[i] - asks[i - 1]).toBeGreaterThanOrEqual(RULEBOOK.orders.ask.value.every);
    expect(w.me.penalties).toMatchObject({ timeSec: 0, log: [] });

    // no quicker, or no lap of the player's measured yet: nothing
    for (const slower of [0, -99]) {
      const calm = wall(['me', 'mate'], [0, 1]);
      for (let lap = 8; lap < 12; lap++) {
        calm.me.timing.lap = calm.mate.timing.lap = lap;
        if (slower === 0) slowPlayer(calm, 0);
        wallOrders(calm.world, calm.me, calm.loss);
      }
      expect(calm.told()).toEqual([]);
    }
  });

  test('a place lent that gained nothing is asked back three laps on, from either of them', () => {
    // the player let its team-mate by: the AI gives the place back
    const w = wall(['me', 'mate'], [0, 1]);
    giveOrder(w.world, w.me, 'letBy', w.mate, 'wall');
    w.told();
    [w.me.timing.position, w.mate.timing.position] = [2, 1];
    [w.me.timing.interval, w.mate.timing.interval] = [1, 0];
    stepPitWall(w.world, w.loss);
    expect(w.me.race.lent).toEqual({ to: w.mate.id, lap: 8, position: 1 });
    expect(w.told()).toEqual([expect.stringContaining('做得好')]);
    w.me.timing.lap = w.mate.timing.lap = 10;
    wallOrders(w.world, w.me, w.loss);
    expect(w.mate.race.teamOrder).toBeNull();
    w.me.timing.lap = w.mate.timing.lap = 11;
    wallOrders(w.world, w.me, w.loss);
    expect(w.mate.race.teamOrder).toMatchObject({ kind: 'swapBack', mate: w.me.id });
    expect(w.mate.ai.yieldFor).toBe(w.me.id);

    // the team-mate let the player by, who caught nobody: the player is asked
    const back = wall(['me', 'mate'], [0, 1]);
    back.mate.race.lent = { to: back.me.id, lap: 5, position: 1 };
    wallOrders(back.world, back.me, back.loss);
    expect(back.me.race.teamOrder).toMatchObject({ kind: 'swapBack', from: 'wall' });
    // ... unless it has gained a place since
    const gained = wall(['me', 'mate'], [0, 1]);
    gained.mate.race.lent = { to: gained.me.id, lap: 5, position: 2 };
    wallOrders(gained.world, gained.me, gained.loss);
    expect(gained.me.race.teamOrder).toBeNull();
  });

  test('the team-mate ahead is about to stop with a pack behind: hold it up, once a race, until it stops', () => {
    const w = wall(['mate', 'me', 'rival'], [0, 4, 1]);
    w.mate.race.plan = 'A';
    w.mate.race.plans = [{ id: 'A', stops: [{ from: 10, to: 12, compound: 'hard' }], loss: 0, chance: null, without: null }];
    wallOrders(w.world, w.me, w.loss);
    expect(w.me.race.teamOrder).toMatchObject({ kind: 'holdUp', mate: w.mate.id, from: 'wall' });
    expect(w.told()).toEqual([expect.stringContaining('壓住後面的車')]);
    w.mate.pit.phase = 'entry';
    stepPitWall(w.world, w.loss);
    expect(w.me.race.teamOrder).toBeNull();
    w.mate.pit.phase = 'none';
    w.me.race.askedLap = -99;
    wallOrders(w.world, w.me, w.loss);
    expect(w.me.race.teamOrder).toBeNull();
    // nobody behind to hold up
    const alone = wall(['mate', 'me', 'rival'], [0, 4, 9]);
    alone.mate.race.plan = 'A';
    alone.mate.race.plans = w.mate.race.plans;
    wallOrders(alone.world, alone.me, alone.loss);
    expect(alone.me.race.teamOrder).toBeNull();
  });
});

describe('what a player asks of its team-mate', () => {
  test('what can be asked follows from where the two run', () => {
    const kind = (order: Parameters<typeof wall>[0], gaps: number[], lent = false): string | null => {
      const w = wall(order, gaps);
      if (lent) w.me.race.lent = { to: w.mate.id, lap: 5, position: 1 };
      return mateOrder(w.world, w.track, w.me.id);
    };
    expect(kind(['mate', 'me'], [0, 1])).toBe('letBy');
    expect(kind(['mate', 'me'], [0, 1], true)).toBe('swapBack');
    expect(kind(['mate', 'me'], [0, 9])).toBeNull();
    expect(kind(['mate', 'rival', 'me'], [0, 1, 1])).toBeNull();
    expect(kind(['me', 'rival', 'mate'], [0, 1, 1])).toBe('holdUp');
    // already further back than a stop costs
    expect(kind(['me', 'mate'], [0, 60])).toBeNull();
    expect(kind(['me'], [0])).toBeNull();
  });

  test('hold the pack up: the AI slows until the gap is a pit stop, or until it is taken back; what cannot be asked is refused', () => {
    const w = wall(['me', 'mate', 'rival'], [0, 3, 1]);
    orderMate(w.world, w.track, w.me.id, 'letBy');
    expect(w.mate.race.teamOrder).toBeNull();
    orderMate(w.world, w.track, w.me.id, 'holdUp');
    expect(w.mate.ai.paceMode).toBe('hold');
    expect(w.told()).toEqual([expect.stringContaining('收到')]);
    stepPitWall(w.world, w.loss);
    expect(w.mate.race.teamOrder).not.toBeNull();
    w.mate.timing.gapToLeader = w.loss + 1;
    stepPitWall(w.world, w.loss);
    expect(w.mate.race.teamOrder).toBeNull();
    expect(w.mate.ai.paceMode).toBe('standard');
    expect(w.told()).toEqual([expect.stringContaining('空檔')]);

    w.mate.timing.gapToLeader = 3;
    orderMate(w.world, w.track, w.me.id, 'holdUp');
    orderMate(w.world, w.track, w.me.id, 'holdUp');
    expect(w.mate.race.teamOrder).toBeNull();
    expect(w.mate.ai.paceMode).toBe('standard');
  });

  test('on the road: the AI team-mate ahead moves over and is passed; behind, holding up costs it seconds a lap', () => {
    const track = getLayout('monza');
    const run = (kind: 'letBy' | 'holdUp' | null, mateFirst: boolean): { passed: number; mateLap: number; ahead: boolean } => {
      const { config } = buildQuickStart({ kind: 'race', layoutId: 'monza', laps: 8, seed: 5 });
      // the two alone
      const own = config.players[0].teamId;
      const pair = config.grid.filter((g) => g.teamId === own).sort((a, b) => (mateFirst ? a.playerIndex - b.playerIndex : b.playerIndex - a.playerIndex));
      config.grid = pair.map((g) => ({ ...g, startCompound: 'medium' as const }));
      config.rules.safetyCar = 'off';
      const world = createWorld(config, track);
      const me = world.cars.find((c) => c.playerIndex === 0)!;
      const mate = world.cars.find((c) => c !== me)!;
      if (!kind) {
        me.status = 'retired';
        me.phys.x += 5000;
      }
      let asked = Infinity;
      let passed = Infinity;
      while (world.time < 420 && mate.timing.lapsCompleted < 3) {
        stepWorld(world, track, [computeAIInput(world, me, track, SIM_DT)], SIM_DT);
        world.events.length = 0;
        if (kind && asked === Infinity && me.timing.lap === 2 && mateOrder(world, track, me.id) === kind) {
          orderMate(world, track, me.id, kind);
          asked = world.time;
        }
        if (asked < Infinity && passed === Infinity && me.timing.position < mate.timing.position && kind === 'letBy') passed = world.time - asked;
      }
      expect(kind === null || asked < Infinity).toBe(true);
      return { passed, mateLap: mate.timing.lastLap!, ahead: mate.timing.position < me.timing.position };
    };
    expect(run('letBy', true).passed).toBeLessThan(RULEBOOK.orders.yieldSec.value);
    // it does not race the one it does it for; against its lap alone (with the player on the road the two race each other)
    const holds = run('holdUp', false);
    expect(holds.ahead).toBe(false);
    const slower = holds.mateLap - run(null, false).mateLap;
    expect(slower).toBeGreaterThan(2);
    expect(slower).toBeLessThan(8);
  }, 120_000);
});
