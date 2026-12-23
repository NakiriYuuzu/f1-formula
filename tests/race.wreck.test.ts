/**
 * Wrecks in a race (race/wreck.ts): a hard hit on a barrier and a tyre running up another one let the car go; it comes
 * to rest, sound cars drive on, a broken or overturned one is terminal damage in both damage settings, its wheels hang
 * on their tethers, race control retires it as a hazard where it lies; no damage and time trial: no wrecks; a
 * flashback replays the same tumble; what the renderers are given.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { uprightness } from '../src/core/attitude';
import { angleDiff, forwardX, forwardZ, rightX, rightZ } from '../src/core/math';
import type { BuiltTrack, CarEntry, GameEvent, SessionConfig, SessionKind, SessionRules, WorldState } from '../src/core/types';
import { computeAIInput } from '../src/ai/index';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { isBroken } from '../src/physics/index';
import { REST } from '../src/physics/wreck';
import { buildRenderFrame, createWorld, forceIncident, stepWorld } from '../src/race/index';
import { BROKEN_REASON } from '../src/race/damageRules';
import { climbed } from '../src/race/wreck';
import { barrierLimits, poseAt, projectToTrack, sampleAt } from '../src/track/track';
import { ReplayRecorder, sampleClip } from '../src/app/replay';
import { useFictionalRoster } from './rosterFixture';

beforeEach(useFictionalRoster);

const RACERS = DRIVERS.filter((d) => d.teamId !== '');
const team = (id: string): string => RACERS.find((d) => d.id === id)?.teamId ?? '';
const track = getLayout('isola-verde');

function config(rules: Partial<SessionRules> = {}, kind: SessionKind = 'race', cars = 4): SessionConfig {
  const ids = RACERS.slice(0, cars).map((d) => d.id);
  return {
    mode: 'grandPrix', kind, layoutId: 'isola-verde', laps: 5, timeLimit: kind === 'race' ? null : 600, qualifyingLaps: 0,
    weather: 'clear', dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 90,
    players: [{ playerIndex: 0, driverId: ids[0]!, teamId: team(ids[0]!), setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS } }],
    grid: ids.map((id, i) => ({ driverId: id, teamId: team(id), playerIndex: i === 0 ? 0 : -1, startCompound: 'medium' })),
    teams: TEAMS, drivers: RACERS, rules: { ...DEFAULT_RULES, safetyCar: 'standard', damage: 'full', ...rules }, seed: 5, ghost: null, objective: null,
  };
}

function step(world: WorldState, seconds: number, each: () => boolean | void = () => {}, on: BuiltTrack = track): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < seconds / SIM_DT; i++) {
    const me = world.cars[0]!;
    stepWorld(world, on, [computeAIInput(world, me, on, SIM_DT)], SIM_DT);
    events.push(...world.events.filter((e) => e.type !== 'shift'));
    world.events.length = 0;
    if (each() === true) break;
  }
  return events;
}

/** Going along a straight at speed, with nobody near. */
function onOpenRoad(world: WorldState, { phys: p, id }: CarEntry): boolean {
  const straight = [0, 50, 100].every((ahead) => Math.abs(sampleAt(track, track.curvature, p.s + ahead)) < 0.002);
  return straight && p.speed > 40 && world.cars.every((c) => c.id === id || Math.hypot(c.phys.x - p.x, c.phys.z - p.z) > 30);
}

/** A race with every car on the move, and the first one on open road. */
function racing(rules?: Partial<SessionRules>, kind?: SessionKind, cars?: number): { world: WorldState; me: CarEntry } {
  const world = createWorld(config(rules, kind, cars), track);
  const me = world.cars[0]!;
  step(world, 120, () => world.time > 20 && onOpenRoad(world, me));
  expect(onOpenRoad(world, me)).toBe(true);
  return { world, me };
}

/** Put a car `away` m from the barrier, going `speed` m/s at `angle` (rad) to it. */
function atTheWall(car: CarEntry, speed: number, angle: number, away = 4): void {
  const p = car.phys;
  const at = projectToTrack(track, p.x, p.z, p.trackIndex);
  const wall = barrierLimits(track, at.s, at.lateral).max;
  const aside = wall - away - at.lateral;
  p.x += rightX(at.heading) * aside;
  p.z += rightZ(at.heading) * aside;
  p.yaw = at.heading - angle;
  p.vx = Math.sin(p.yaw) * speed;
  p.vz = Math.cos(p.yaw) * speed;
  p.vLong = p.speed = speed;
  p.vLat = p.yawRate = 0;
}

describe('a hard hit on a barrier', () => {
  test('60 m/s nearly head-on: a wreck, terminal damage, wheels off, and it lies as a hazard where it stopped', () => {
    const { world, me } = racing();
    atTheWall(me, 60, 1.2);
    let wreck = false, highest = 0;
    const events = step(world, 14, () => {
      const w = me.phys.internal.wreck;
      if (w) wreck = true;
      highest = Math.max(highest, w?.lift ?? 0);
    });
    expect(wreck).toBe(true);
    expect(highest).toBeGreaterThan(0.05);
    expect(isBroken(me.phys)).toBe(true);
    expect(me.phys.torn ?? 0).toBeGreaterThan(0);
    expect(events.filter((e) => e.type === 'terminalDamage')).toHaveLength(1);
    expect(events.some((e) => e.type === 'collision' && e.carId === me.id && e.impulse > 20_000)).toBe(true);
    expect(events.find((e) => e.type === 'retired' && e.carId === me.id)).toMatchObject({ reason: BROKEN_REASON });
    expect(me.phys.speed).toBe(0);
    // it is not moved, stood up or repaired while it waits to be recovered
    const drawn = buildRenderFrame(world, track).cars.find((c) => c.carId === me.id)!;
    expect(drawn.lift).toBeDefined();
    expect(drawn.damage.torn).toBe(me.phys.torn);
  }, 60_000);

  test('a shallow scrape is still the barrier contact it was, on its wheels', () => {
    const { world, me } = racing();
    atTheWall(me, 40, 0.2, 2);
    let wreck = false, hit = false;
    step(world, 1.5, () => {
      wreck ||= me.phys.internal.wreck !== null;
      hit ||= me.phys.impact > 0;
    });
    expect(hit).toBe(true);
    expect(wreck).toBe(false);
  }, 60_000);

  test('where the barrier closes in on the road the hit is on the face it has there: hard, but the car stays the right way up', () => {
    // the right-hand barrier comes inwards by 0.25-0.6 m a metre
    const edge = (i: number): number => barrierLimits(track, track.s[(i + track.count) % track.count]!, 1).max;
    const metres = track.length / track.count;
    const narrowing = Array.from({ length: track.count }, (_, i) => i).filter((i) => {
      const lean = (edge(i - 2) - edge(i + 2)) / (4 * metres);
      return lean > 0.25 && lean < 0.6;
    });
    expect(narrowing.length).toBeGreaterThan(3);
    const { world } = racing();
    for (const i of narrowing.filter((_, k) => k % 4 === 0)) {
      const copy = structuredClone(world), car = copy.cars[0]!;
      copy.cars.length = 1;
      Object.assign(car.phys, { x: track.px[i]!, z: track.pz[i]!, y: track.py[i]!, trackIndex: i });
      atTheWall(car, 40, 0.3, 3);
      let wreck = false, lowest = 1;
      step(copy, 2, () => {
        wreck ||= car.phys.internal.wreck !== null;
        lowest = Math.min(lowest, uprightness(car.phys));
      });
      expect(wreck).toBe(true);
      expect(lowest).toBeGreaterThan(0.9);
    }
  }, 60_000);

  test('no damage, or a time trial: no wrecks', () => {
    for (const [rules, kind, cars] of [[{ damage: 'off' }, 'race', 2], [{}, 'timeTrial', 1]] as const) {
      const { world, me } = racing(rules, kind, cars);
      atTheWall(me, 60, 1.2);
      let wreck = false;
      step(world, 2, () => { wreck ||= me.phys.internal.wreck !== null; });
      expect(wreck).toBe(false);
      if (kind === 'race') expect(isBroken(me.phys)).toBe(false);
    }
  }, 60_000);
});

/** Car 1 runs into the back of car 0 on a straight, `closing` m/s faster, `gap` m behind it and `aside` m to its left. */
function runInto(damage: SessionRules['damage'], closing: number, gap: number, aside: number, across: number): { world: WorldState; behind: CarEntry } {
  const { world, me } = racing({ damage, safetyCar: 'off' }, 'race', 2);
  const behind = world.cars[1]!;
  const s = me.phys.s;
  const put = (car: CarEntry, at: number, lateral: number, speed: number, yaw: number): void => {
    const p = car.phys;
    const pose = poseAt(track, at, lateral);
    Object.assign(p, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw + yaw, speed, vLong: speed, vLat: 0, yawRate: 0 });
    p.vx = Math.sin(p.yaw) * speed;
    p.vz = Math.cos(p.yaw) * speed;
    p.trackIndex = projectToTrack(track, p.x, p.z).index;
  };
  put(me, s, 0, 50, 0);
  put(behind, s - gap, aside, 50 + closing, Math.atan(across / (50 + closing)));
  return { world, behind };
}

test('a front wing broken off is reported as gone, not as bent by the last hit', () => {
  const { world, behind } = runInto('full', 30, 5.8, 1.6, 0);
  const told: number[] = [];
  const events = step(world, 2, () => behind.phys.damage.frontWing >= 1);
  for (const e of events) if (e.type === 'damage' && e.part === 'frontWing' && e.carId === behind.id) told.push(e.level);
  expect(behind.phys.damage.frontWing).toBe(1);
  expect(told.at(-1)).toBe(1);
}, 60_000);

test('no damage: wheel against wheel is a hop on the springs, at any speed', () => {
  for (const [closing, gap, aside, across] of [[30, 3.8, 1.6, 10], [30, 4.4, 0.5, 3], [20, 3.8, 1.6, 0], [8, 3.2, 2.2, 10]] as const) {
    const { world } = runInto('off', closing, gap, aside, across);
    let tilt = 0, lift = 0;
    step(world, 2.5, () => {
      for (const { phys: p } of world.cars) {
        tilt = Math.max(tilt, Math.abs(p.pitch), Math.abs(p.roll));
        lift = Math.max(lift, p.internal.suspension?.heave ?? 0);
      }
    });
    expect(tilt).toBeLessThan(0.25);
    expect(lift).toBeLessThan(0.25);
  }
}, 60_000);

describe('thrown up by another tyre', () => {
  test('a light touch hops on the springs, a hard one flies; landed on its wheels and sound it drives on', () => {
    const { world, me } = racing({ damage: 'reduced' });
    expect(climbed(world, me, 0, 200)).toBe(false);
    expect(me.phys.internal.wreck).toBeNull();
    expect(climbed(world, me, 0, 900)).toBe(true);
    expect(me.phys.internal.wreck?.cause).toBe('wheel');
    step(world, 8, () => me.phys.internal.wreck === null);
    expect(me.phys.internal.wreck).toBeNull();
    expect(uprightness(me.phys)).toBeGreaterThan(0.98);
    expect(isBroken(me.phys)).toBe(false);
    const at = me.timing.progress;
    step(world, 10);
    expect(me.timing.progress).toBeGreaterThan(at + 50);
  }, 60_000);

  for (const damage of ['full', 'reduced'] as const) {
    test(`on its roof is the end of the race, damage ${damage}`, () => {
      const { world, me } = racing({ damage });
      climbed(world, me, 1, 900);
      const w = me.phys.internal.wreck!;
      w.wz = 5; // rolls over
      w.vy = 6;
      const events = step(world, 25, () => me.status === 'retired');
      expect(w.over).toBe(true);
      expect(isBroken(me.phys)).toBe(true);
      expect(me.status).toBe('retired');
      expect(events.filter((e) => e.type === 'terminalDamage')).toHaveLength(1);
      expect(w.still).toBeGreaterThanOrEqual(REST);
    }, 60_000);
  }

  for (const flag of ['green', 'red'] as const) {
    test(`pushed along slowly on its roof it is not withdrawn before it lies still, under a ${flag} flag`, () => {
      const { world } = racing({ redFlags: true });
      // the last car: nobody comes upon it
      let car = world.cars[0]!;
      step(world, 120, () => onOpenRoad(world, (car = world.cars[world.race.order.at(-1)!]!)));
      if (flag === 'red') expect(forceIncident(world, track, 'red')).toBe(true);
      climbed(world, car, 1, 900);
      const w = car.phys.internal.wreck!;
      Object.assign(w, { lift: 1, vy: 0, wx: 0, wy: 0, wz: 0 });
      Object.assign(car.phys, { pitch: 0, roll: Math.PI });
      // slower than what race control takes for standing, longer than it waits for
      step(world, 3, () => {
        const { phys: p } = car, along = projectToTrack(track, p.x, p.z, p.trackIndex).heading;
        p.vx = forwardX(along);
        p.vz = forwardZ(along);
      });
      expect(w.over && uprightness(car.phys) < 0).toBe(true);
      expect(w.still).toBe(0);
      expect(car.status).not.toBe('retired');
      step(world, 5, () => car.status === 'retired');
      expect(car.status).toBe('retired');
      expect(w.still).toBeGreaterThanOrEqual(REST);
      // race control's doing: the others are warned of it
      expect(car.race.hazard).toBe(true);
    }, 60_000);
  }

  test('a copy of the world taken in mid-air goes on the same way (flashback)', () => {
    const { world, me } = racing();
    climbed(world, me, 0, 1500);
    step(world, 0.3);
    const copy = structuredClone(world);
    step(world, 4);
    step(copy, 4);
    expect(copy.cars[0]!.phys).toEqual(me.phys);
  }, 60_000);
});

describe('the hand-over between driving and wrecked cannot be felt', () => {
  /** The worst of one step: way (m) and turn (rad) beyond what its speeds make, change of speed (m/s), up or down included. */
  interface Jump { way: number; turn: number; speed: number; up: number }
  /** Runs the world, and gives the jumps of the steps `which` picks. */
  function jumps(world: WorldState, me: CarEntry, seconds: number, which: (wrecked: boolean, before: boolean) => boolean): { worst: Jump; steps: number } {
    const p = me.phys, worst: Jump = { way: 0, turn: 0, speed: 0, up: 0 };
    const now = () => ({ x: p.x, z: p.z, yaw: p.yaw, vx: p.vx, vz: p.vz, w: p.yawRate, up: p.internal.wreck?.vy ?? p.internal.suspension!.heaveRate, wreck: p.internal.wreck !== null });
    let a = now(), steps = 0;
    step(world, seconds, () => {
      if (me.status === 'retired') return true; // (it broke in a barrier later on: nobody drives it any more)
      const b = now();
      if (which(b.wreck, a.wreck)) {
        steps++;
        worst.way = Math.max(worst.way, Math.hypot(b.x - a.x - (a.vx + b.vx) / 2 * SIM_DT, b.z - a.z - (a.vz + b.vz) / 2 * SIM_DT));
        worst.turn = Math.max(worst.turn, Math.abs(angleDiff(a.yaw, b.yaw) - (a.w + b.w) / 2 * SIM_DT));
        worst.speed = Math.max(worst.speed, Math.hypot(b.vx - a.vx, b.vz - a.vz));
        worst.up = Math.max(worst.up, Math.abs(b.up - a.up));
      }
      a = b;
    });
    return { worst, steps };
  }
  const change = (wrecked: boolean, before: boolean): boolean => wrecked !== before;

  test('thrown up and landed: place, heading and speed go on from what they were', () => {
    let landed = 0;
    for (const push of [900, 1500]) {
      const { world, me } = racing({ damage: 'reduced' });
      climbed(world, me, 0, push);
      const { worst, steps } = jumps(world, me, 8, change);
      landed += steps;
      expect(worst.way).toBeLessThan(0.003);
      expect(worst.turn).toBeLessThan(0.002);
      expect(worst.speed).toBeLessThan(0.8);
      expect(worst.up).toBeLessThan(0.6);
    }
    expect(landed).toBeGreaterThan(0);
  }, 60_000);

  test('a barrier turns the nose by a push: the car never stands at another angle a step later', () => {
    for (const [speed, angle] of [[40, 0.2], [20, 0.4], [12, 0.8]] as const) {
      const { world, me } = racing({ damage: 'reduced' });
      atTheWall(me, speed, angle, 2);
      let touched = false;
      const { worst } = jumps(world, me, 2, (wrecked, before) => { touched ||= me.phys.impact > 0; return !wrecked && !before; });
      expect(touched).toBe(true);
      expect(worst.turn).toBeLessThan(0.02);
    }
  }, 60_000);

  test('a wing or a corner lost on the straight: no jump, the springs take it', () => {
    for (const part of ['frontWing', 'rearWing', 'suspension'] as const) {
      const { world, me } = racing();
      me.phys.damage[part] = part === 'suspension' ? 0.9 : 1;
      const { worst } = jumps(world, me, 1, () => true);
      expect(worst.way).toBeLessThan(0.001);
      expect(worst.turn).toBeLessThan(0.001);
      expect(worst.speed).toBeLessThan(0.8);
      expect(worst.up).toBeLessThan(0.1);
    }
  }, 60_000);
});

test('replay: a car rolling over is drawn through ±180°, with its height over the road and its torn wheels', () => {
  const { world, me } = racing();
  climbed(world, me, 1, 900);
  Object.assign(me.phys.internal.wreck!, { wz: 6, vy: 7 });
  me.phys.torn = 2;
  const recorder = new ReplayRecorder();
  const seen: { t: number; roll: number; lift: number }[] = [];
  step(world, 1.2, () => {
    recorder.maybeRecord(world.time, () => buildRenderFrame(world, track));
    seen.push({ t: world.time, roll: me.phys.roll, lift: me.phys.internal.wreck?.lift ?? 0 });
  });
  const clip = recorder.toClip();
  let turned = false;
  for (const { t, roll, lift } of seen.slice(0, -8)) {
    const car = sampleClip(clip, t)!.cars.find((c) => c.carId === me.id)!;
    turned ||= Math.cos(roll) < 0;
    // between two frames the angle never swings the long way round (0.2 rad a frame at 6 rad/s)
    expect(Math.abs(Math.atan2(Math.sin(car.roll - roll), Math.cos(car.roll - roll)))).toBeLessThan(0.35);
    expect(Math.abs((car.lift ?? 0) - lift)).toBeLessThan(0.12);
    expect(car.damage.torn).toBe(2);
  }
  expect(turned).toBe(true);
}, 60_000);
