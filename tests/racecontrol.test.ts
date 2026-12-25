/**
 * Race control: safety car, VSC, formation lap, blue flags, illegal overtakes, random incident budget,
 * sprint points and determinism (headless 20-car races driven by the AI; the player car is on autopilot).
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { SIM_DT, SPRINT_POINTS } from '../src/core/defaults';
import { angleDiff, forwardX, forwardZ, rightX, rightZ } from '../src/core/math';
import type { BuiltTrack, CarEntry, ControlInput, DamageLevel, SafetyCarSetting, WorldState } from '../src/core/types';
import { computeAIInput } from '../src/ai/index';
import { getLayout } from '../src/data/tracks/index';
import { buildQuickStart, buildSessionConfig } from '../src/meta/sessionBuilder';
import { isBroken } from '../src/physics/index';
import {
  buildRenderFrame,
  buildSessionResult,
  createWorld,
  forceIncident,
  isSessionOver,
  retireCar,
  snapshotWorld,
  stepWorld,
} from '../src/race/index';
import { HEAVY_IMPACT } from '../src/race/control';
import { BROKEN_REASON } from '../src/race/damageRules';
import { GIVE_BACK_SEC, notePass, stepGiveBack } from '../src/race/legality';
import type { Incident } from '../src/race/types';
import { barrierLimits, forwardDistance, poseAt, projectToTrack, sampleAt, signedDeltaS, wrapS } from '../src/track/track';
import { useFictionalRoster } from './rosterFixture';

interface RaceOptions {
  layout?: string;
  laps?: number;
  safetyCar?: SafetyCarSetting;
  formation?: boolean;
  sprint?: boolean;
  seed?: number;
  /** player grid position */
  start?: number;
  /** player's safety-car limiter assist */
  scLimiter?: boolean;
  damage?: DamageLevel;
}

function race(o: RaceOptions = {}): { world: WorldState; track: BuiltTrack } {
  const { ctx } = buildQuickStart({
    kind: 'race',
    layoutId: o.layout ?? 'isola-verde',
    laps: o.laps ?? 5,
    safetyCar: o.safetyCar ?? 'off',
    redFlags: true,
    formationLap: o.formation ?? false,
    sprint: o.sprint ?? false,
    seed: o.seed ?? 7,
  });
  const req = ctx.plan.request;
  // the crash cases are tuned to this seat (the quick start's own is on the film grid)
  let config = buildSessionConfig({
    ...req,
    playerStartPosition: o.start ?? req.playerStartPosition,
    players: req.players.map((p) => ({ ...p, teamId: 'nordlys', driverId: 'hsu', assists: { ...p.assists, scLimiter: o.scLimiter ?? p.assists.scLimiter } })),
  });
  if (o.damage) config = { ...config, rules: { ...config.rules, damage: o.damage } };
  const track = getLayout(config.layoutId);
  return { world: createWorld(config, track), track };
}

/** Step with the player on autopilot until `until` returns true or `maxSec` of sim time passed. */
function run(world: WorldState, track: BuiltTrack, maxSec: number, until?: (w: WorldState) => boolean): void {
  const steps = Math.round(maxSec / SIM_DT);
  for (let i = 0; i < steps && !isSessionOver(world); i++) {
    const player = world.cars.find((c) => c.playerIndex === 0);
    stepWorld(world, track, [player ? computeAIInput(world, player, track, SIM_DT) : null, null], SIM_DT);
    world.events.length = 0;
    if (until && until(world)) return;
  }
}

/** Put the last car one lap down, `ahead` m in front of the leader on the racing line, at 90 % of the leader's speed. */
function lapDown(world: WorldState, track: BuiltTrack, ahead: number): { leader: CarEntry; slow: CarEntry } {
  const leader = world.cars[world.race.order[0]];
  const slow = world.cars[world.race.order[world.race.order.length - 1]];
  const s = wrapS(track, leader.phys.s + ahead);
  const lat = sampleAt(track, track.racingLine, s);
  const pose = poseAt(track, s, lat);
  const p = slow.phys;
  p.x = pose.x;
  p.z = pose.z;
  p.yaw = pose.yaw;
  p.vx = Math.sin(pose.yaw) * leader.phys.speed * 0.9;
  p.vz = Math.cos(pose.yaw) * leader.phys.speed * 0.9;
  p.speed = leader.phys.speed * 0.9;
  p.trackIndex = Math.round(s / track.spacing) % track.count;
  slow.race.lastS = s;
  slow.race.ctlS = s;
  slow.timing.progress = leader.timing.progress - track.length + ahead;
  slow.race.stuckProgress = slow.timing.progress;
  return { leader, slow };
}

const finite = (w: WorldState): boolean => w.cars.every((c) => Number.isFinite(c.phys.x) && Number.isFinite(c.phys.z) && Number.isFinite(c.phys.speed));

// written against the fictional field (data/teams.ts); the game's default is the real grid
beforeEach(useFictionalRoster);

describe('safety car', () => {
  test('leaves the pit lane at once, queues the field without position changes, comes in with a lap of notice, restarts green with DRS locked for two laps', () => {
    const { world, track } = race({ layout: 'highland-ridge', laps: 6 });
    run(world, track, 40);
    expect(world.session.phase).toBe('running');
    expect(forceIncident(world, track, 'sc')).toBe(true);
    const c = world.session.control;
    expect(c.mode).toBe('sc');
    // down the pit lane and out, wherever the leader is; then the leader catches up with it
    expect(c.safetyCar).toMatchObject({ onTrack: true, stage: 'joining' });
    expect(c.safetyCar.lateral * track.pit.side).toBeGreaterThan(sampleAt(track, track.halfWidth, c.safetyCar.s));
    expect(buildRenderFrame(world, track).safetyCar).toBeTruthy();
    run(world, track, 15, () => c.safetyCar.stage === 'out');
    expect(c.safetyCar.stage).toBe('out');
    run(world, track, track.referenceLapTime * 3, () => forwardDistance(track, world.cars[world.race.order[0]].phys.s, c.safetyCar.s) < 60);
    expect(forwardDistance(track, world.cars[world.race.order[0]].phys.s, c.safetyCar.s)).toBeLessThan(60);

    // "in this lap": how much of the lap is left then, and its lights
    let called: { left: number; lightsOn: boolean } | null = null;
    const listen = (): void => {
      if (c.mode === 'scEnding') called ??= { left: forwardDistance(track, c.safetyCar.s, track.pit.entry), lightsOn: c.safetyCar.lightsOn };
    };
    // let the queue form, then no running car may gain a place on track until the race is on again (pit stops / the stricken car aside)
    run(world, track, 25, () => (listen(), false));
    const orderAt = (w: WorldState): number[] =>
      w.race.order.filter((id) => w.cars[id].status === 'running' && w.cars[id].pit.phase === 'none' && !w.cars[id].ai.failing);
    let illegalGains = 0;
    let prev = orderAt(world);
    // and no car drives through the safety car (it passes slower cars / hazards on the other side)
    let minGap = Infinity;
    run(world, track, 800, (w) => {
      listen();
      if (c.mode === 'green') return true;
      for (const o of w.cars) {
        if (o.status === 'retired' || o.pit.phase !== 'none') continue;
        minGap = Math.min(minGap, Math.hypot(o.phys.x - c.safetyCar.x, o.phys.z - c.safetyCar.z));
      }
      const now = orderAt(w);
      for (let i = 0; i < now.length; i++) {
        const before = prev.indexOf(now[i]);
        if (before > i && prev.slice(i, before).every((id) => now.includes(id))) illegalGains++;
      }
      prev = now;
      return false;
    });
    expect(illegalGains).toBe(0);
    expect(minGap).toBeGreaterThan(3);
    // called in with most of the lap still to go
    expect(called!.left).toBeGreaterThan(track.length * 0.4);
    expect(called!.lightsOn).toBe(false);
    expect(world.session.control.mode).toBe('green');
    // the safety car is in the pit lane (or already gone) and leaves the scene shortly after
    expect(c.safetyCar.stage).toBe('in');
    expect(world.session.control.drsLockUntilLap).toBe(world.session.leaderLap + 2);
    expect(world.session.drsEnabled).toBe(false);
    run(world, track, 20);
    expect(world.session.control.safetyCar.onTrack).toBe(false);
    expect(buildRenderFrame(world, track).safetyCar).toBeNull();
    expect(finite(world)).toBe(true);
  }, 60000);
});

describe('virtual safety car', () => {
  test('AI keeps a positive delta; a human driving flat out is warned and penalised', () => {
    // the human leads: nobody in its way who keeps to the VSC
    const { world, track } = race({ layout: 'mirage-sands', laps: 5, start: 1 });
    run(world, track, 40);
    expect(forceIncident(world, track, 'vsc')).toBe(true);
    const c = world.session.control;
    expect(c.mode).toBe('vsc');
    const player = world.cars.find((c) => c.playerIndex === 0)!;
    let minAiDelta = Infinity;
    let warnings = 0;
    let penalties = 0;
    for (let i = 0; i < Math.round(15 / SIM_DT); i++) {
      // the human ignores the VSC: the AI's racing input as if the race were green
      c.mode = 'green';
      const input = computeAIInput(world, player, track, SIM_DT);
      c.mode = 'vsc';
      stepWorld(world, track, [input, null], SIM_DT);
      for (const e of world.events) {
        if (e.type === 'controlWarning' && e.carId === player.id) warnings++;
        // the speeding penalty (an illegal pass on the way may add its own)
        if (e.type === 'penalty' && e.carId === player.id && e.reason === '低於虛擬安全車最短時間') penalties++;
      }
      world.events.length = 0;
      for (const o of world.cars) {
        if (o.playerIndex === -1 && o.status === 'running' && o.pit.phase === 'none' && o.flags.delta !== null && i > 600) {
          minAiDelta = Math.min(minAiDelta, o.flags.delta);
        }
      }
      if (c.mode !== 'vsc') break;
    }
    expect(minAiDelta).toBeGreaterThan(-0.3);
    expect(warnings).toBeGreaterThan(0);
    expect(penalties).toBe(1);
    run(world, track, 120, (w) => w.session.control.mode === 'green');
    expect(world.session.control.mode).toBe('green');
    expect(world.cars.every((c) => c.flags.delta === null)).toBe(true);
  }, 60000);
});

describe('formation lap', () => {
  test('cars drive a lap in order, park on their slots, then the lights start the race', () => {
    const { world, track } = race({ layout: 'porto-lumen', laps: 2, formation: true });
    run(world, track, 4);
    expect(world.session.phase).toBe('formation');
    expect(world.session.control.mode).toBe('formation');
    let maxSlotError = 0;
    let checked = false;
    run(world, track, 400, (w) => {
      if (w.session.phase === 'lights' && !checked) {
        checked = true;
        for (const c of w.cars) {
          const e = Math.hypot(c.phys.lateral - c.race.gridLat, ((c.phys.s - c.race.gridS + track.length * 1.5) % track.length) - track.length / 2);
          maxSlotError = Math.max(maxSlotError, e);
        }
      }
      return w.session.phase === 'running';
    });
    expect(world.session.phase).toBe('running');
    expect(checked).toBe(true);
    expect(maxSlotError).toBeLessThan(0.5);
    expect(world.cars.every((c) => c.timing.lap === 1 && c.timing.lapsCompleted === 0)).toBe(true);
    run(world, track, 400);
    expect(isSessionOver(world)).toBe(true);
    expect(buildSessionResult(world).rows[0].lapsCompleted).toBe(2);
  }, 60000);
});

describe('flags and give-backs', () => {
  test('an overtake under the safety car must be given back, else a 5 s penalty', () => {
    const { world, track } = race({ laps: 5 });
    run(world, track, 40);
    expect(forceIncident(world, track, 'sc')).toBe(true);
    const [a, b] = world.race.order.slice(2, 4).map((id) => world.cars[id]);
    // classification swap (notePass is called for it)
    const swap = (): void => {
      [a.timing.position, b.timing.position] = [b.timing.position, a.timing.position];
    };
    notePass(world, track, b, a);
    swap();
    expect(b.flags.giveBack?.carId).toBe(a.id);
    // stays ahead → penalty when the time runs out
    for (let t = 0; t < 11; t += 0.5) stepGiveBack(world, track, 0.5);
    expect(b.flags.giveBack).toBeNull();
    expect(b.penalties.timeSec).toBe(5);
    // dropping back (in the classification) clears it without a penalty
    notePass(world, track, a, b);
    swap();
    expect(a.flags.giveBack?.carId).toBe(b.id);
    swap();
    stepGiveBack(world, track, 0.5);
    expect(a.flags.giveBack).toBeNull();
    expect(a.penalties.timeSec).toBe(0);
  });

  test('taking back a place that is owed is legal', () => {
    const { world, track } = race({ laps: 5 });
    run(world, track, 40);
    expect(forceIncident(world, track, 'sc')).toBe(true);
    const [a, b] = world.race.order.slice(2, 4).map((id) => world.cars[id]);
    notePass(world, track, b, a);
    [a.timing.position, b.timing.position] = [b.timing.position, a.timing.position];
    expect(b.flags.giveBack?.carId).toBe(a.id);
    // a passes b back: no give-back for a, and b's is settled once it is classified behind again
    notePass(world, track, a, b);
    expect(a.flags.giveBack).toBeNull();
    [a.timing.position, b.timing.position] = [b.timing.position, a.timing.position];
    stepGiveBack(world, track, 0.5);
    expect(b.flags.giveBack).toBeNull();
    expect(a.penalties.timeSec + b.penalties.timeSec).toBe(0);
  });

  for (const kind of ['sc', 'vsc'] as const) {
    test(`an AI car gives a place back under the ${kind === 'sc' ? 'safety car' : 'VSC'}`, () => {
      const { world, track } = race({ layout: 'highland-ridge', laps: 12 });
      run(world, track, 60);
      expect(forceIncident(world, track, kind)).toBe(true);
      run(world, track, kind === 'sc' ? 40 : 10);
      // the closest pair of running AI cars (as right after an illegal pass)
      const cars = world.race.order
        .map((id) => world.cars[id])
        .filter((c) => c.playerIndex === -1 && c.status === 'running' && c.pit.phase === 'none' && !c.ai.failing);
      let a = cars[0];
      let b = cars[1];
      for (let i = 0; i + 1 < cars.length; i++) {
        if (forwardDistance(track, cars[i + 1].phys.s, cars[i].phys.s) < forwardDistance(track, b.phys.s, a.phys.s)) {
          a = cars[i];
          b = cars[i + 1];
        }
      }
      a.flags.giveBack = { carId: b.id, timeLeft: GIVE_BACK_SEC };
      run(world, track, GIVE_BACK_SEC + 2);
      expect(a.timing.position).toBeGreaterThan(b.timing.position);
      expect(a.penalties.timeSec).toBe(0);
      expect(finite(world)).toBe(true);
    }, 60000);
  }

  test('safety-car limiter: a human racing flat out stays in the queue; without it a leader that passes the safety car is penalised and the safety car still comes in', () => {
    interface Drive {
      passes: number;
      penalties: number;
      scPenalties: number;
      aheadOfSc: number;
      green: boolean;
    }
    const drive = (start: number, scLimiter: boolean): Drive => {
      const { world, track } = race({ layout: 'highland-ridge', laps: 12, start, scLimiter });
      run(world, track, 60);
      expect(forceIncident(world, track, 'sc')).toBe(true);
      const me = world.cars.find((c) => c.playerIndex === 0)!;
      const c = world.session.control;
      const d: Drive = { passes: 0, penalties: 0, scPenalties: 0, aheadOfSc: 0, green: false };
      for (let i = 0; i < Math.round(600 / SIM_DT) && (c.mode === 'sc' || c.mode === 'scEnding'); i++) {
        // the human ignores the safety car: the AI's racing input as if the race were green
        const { mode } = c;
        const { duty, delta } = me.flags;
        c.mode = 'green';
        Object.assign(me.flags, { duty: null, delta: null });
        const input = computeAIInput(world, me, track, SIM_DT);
        c.mode = mode;
        Object.assign(me.flags, { duty, delta });
        stepWorld(world, track, [input, null], SIM_DT);
        for (const e of world.events) {
          if (e.type === 'overtake' && e.carId === me.id) d.passes++;
          if (e.type === 'penalty' && e.carId === me.id) {
            d.penalties++;
            if (e.reason === '超越安全車') d.scPenalties++;
          }
        }
        world.events.length = 0;
        if (c.safetyCar.stage === 'out' || c.safetyCar.stage === 'inThisLap') {
          const ahead = forwardDistance(track, c.safetyCar.s, me.phys.s);
          if (ahead > 0 && ahead < 100) d.aheadOfSc++;
        }
      }
      d.green = c.mode === 'green';
      expect(finite(world)).toBe(true);
      return d;
    };
    const clean: Drive = { passes: 0, penalties: 0, scPenalties: 0, aheadOfSc: 0, green: true };
    expect(drive(6, true)).toEqual(clean);
    expect(drive(1, true)).toEqual(clean);
    // without the assist the same driver passes cars ...
    const off6 = drive(6, false);
    expect(off6.passes).toBeGreaterThan(0);
    expect(off6.green).toBe(true);
    // ... and, leading, the safety car: penalised, yet the safety car does not stay out for it
    const off1 = drive(1, false);
    expect(off1.aheadOfSc).toBeGreaterThan(0);
    expect(off1.scPenalties).toBeGreaterThan(0);
    expect(off1.green).toBe(true);
  }, 300000);

  test('a car stranded on the racing surface brings out the VSC until it drives on', () => {
    const { world, track } = race({ layout: 'highland-ridge', laps: 8, safetyCar: 'reduced', seed: 5 });
    const me = world.cars.find((c) => c.playerIndex === 0)!;
    const modes: string[] = [];
    let vscWhileStopped = false;
    for (let i = 0; i < Math.round(130 / SIM_DT) && !isSessionOver(world); i++) {
      const input = computeAIInput(world, me, track, SIM_DT);
      // the human stops on the road from 50 s to 75 s
      if (world.time > 50 && world.time < 75) {
        input.throttle = 0;
        input.brake = 1;
      }
      stepWorld(world, track, [input, null], SIM_DT);
      for (const e of world.events) if (e.type === 'raceControl') modes.push(e.mode);
      world.events.length = 0;
      if (world.session.control.mode === 'vsc' && me.phys.speed < 1) vscWhileStopped = true;
    }
    expect(vscWhileStopped).toBe(true);
    expect(modes.slice(0, 3)).toEqual(['vsc', 'vscEnding', 'green']);
    expect(world.session.control.mode).toBe('green');
  }, 60000);

  test('a car stranded on the racing surface that retires where it stands takes its VSC with it', () => {
    const { world, track } = race({ layout: 'highland-ridge', laps: 8, safetyCar: 'reduced', seed: 5 });
    const me = world.cars.find((c) => c.playerIndex === 0)!;
    // the human never leaves the grid: the VSC, then (from the pause menu) it retires
    const coast = (maxSec: number, mode: string): void => {
      for (let i = 0; i < Math.round(maxSec / SIM_DT) && world.session.control.mode !== mode; i++) {
        stepWorld(world, track, [null, null], SIM_DT);
        world.events.length = 0;
      }
    };
    coast(60, 'vsc');
    expect(world.session.control.mode).toBe('vsc');
    retireCar(world, me.id, '');
    coast(60, 'green');
    expect(world.session.control.mode).toBe('green');
    expect(world.race.incidents.filter((i) => !i.resolved && i.carId === me.id)).toHaveLength(0);
  }, 60000);

  for (const layout of ['monaco', 'spa']) test(`the field drives past a car that never leaves the grid: ${layout}`, () => {
    const { world, track } = race({ layout, laps: 1, safetyCar: 'reduced', seed: 3, start: 20 });
    const stands = world.cars.find((c) => c.playerIndex === 0)!.phys;
    let jumps = 0;
    for (let i = 0; i < Math.round(400 / SIM_DT) && !isSessionOver(world); i++) {
      const at = world.cars.map(({ phys }) => [phys.x, phys.z]);
      stepWorld(world, track, [null, null], SIM_DT);
      world.events.length = 0;
      // a car that finds no way past it is put back on the road (stuckWatchdog), as is one that spun into a wall somewhere else
      jumps += world.cars.filter(({ phys }, c) => Math.hypot(phys.x - at[c][0], phys.z - at[c][1]) > 2 && Math.hypot(stands.x - at[c][0], stands.z - at[c][1]) < 200).length;
    }
    const laps = world.cars.filter((c) => c.playerIndex !== 0).map((c) => c.timing.bestLap ?? Infinity);
    expect(laps).toHaveLength(19);
    expect(Math.max(...laps) - Math.min(...laps)).toBeLessThan(30);
    expect(jumps).toBe(0);
  }, 90000);

  test('a car about to be lapped sees the blue flag', () => {
    const { world, track } = race({ layout: 'porto-lumen', laps: 8 });
    run(world, track, 60);
    const { leader, slow } = lapDown(world, track, 30);
    let blueEvent = false;
    for (let i = 0; i < Math.round(0.5 / SIM_DT); i++) {
      stepWorld(world, track, [computeAIInput(world, world.cars.find((c) => c.playerIndex === 0)!, track, SIM_DT), null], SIM_DT);
      if (world.events.some((e) => e.type === 'blueFlag' && e.carId === slow.id && e.forCarId === leader.id)) blueEvent = true;
      world.events.length = 0;
    }
    expect(blueEvent).toBe(true);
    expect(slow.flags.shown).toBe('blue');
  });

  test.each(['silverstone', 'monaco'])('a car being lapped lets the leader by within a lap, and neither slows to a crawl: %s', (layout) => {
    const { world, track } = race({ layout, laps: 8 });
    run(world, track, 60);
    const { leader, slow } = lapDown(world, track, 60);
    slow.ai.latFactor *= 0.96;
    slow.ai.brakeFactor *= 0.96;
    const from = leader.timing.progress;
    let share = 1;
    run(world, track, 200, () => {
      for (const c of [leader, slow]) share = Math.min(share, c.phys.speed / sampleAt(track, track.speedProfile, c.phys.s));
      return signedDeltaS(track, slow.phys.s, leader.phys.s) > 10;
    });
    expect(leader.timing.progress - from).toBeLessThan(track.length);
    expect(share).toBeGreaterThan(0.6);
  });
});

describe('human crashes', () => {
  interface CrashLog {
    /**
     * peak contact impulse of the human (also of a contact too soon after another one for a collision event: its nose
     * and then its tail in the wall are one hit) and its s at that moment — up to another car first hitting it, like humanIncidents: what follows is that hit's doing (a
     * light touch then knocked into the wall by a car that could not miss it sliding across read as a heavy hit)
     */
    peak: number;
    peakS: number;
    /** how far (rad) its nose points into the wall on the left at that moment */
    noseIn: number;
    carHit: boolean;
    /** 'incident' events of the human car until another car runs into it (a separate incident, e.g. on rejoining) */
    humanIncidents: number;
    /** impact incidents (copied when their response is decided) */
    decided: Incident[];
    /** reason of the human's 'retired' event, null if it did not retire */
    retired: string | null;
  }

  interface Crash {
    /** the human goes straight on at full throttle until it hits something, for so long (s) at most */
    ahead?: number;
    /** then this edits the autopilot's input (t: seconds since the start) */
    after?: (input: ControlInput, t: number) => void;
    /** how long to go on (s), at most: until `done` */
    lasting: number;
    done?: (log: CrashLog, t: number) => boolean;
  }

  /** After the crash: stand on the brakes for 20 s, then the autopilot drives on. */
  const brakeFor20 = (input: ControlInput, t: number): void => {
    if (t < 20) {
      input.steer = 0;
      input.throttle = 0;
      input.brake = 1;
    }
  };

  const human = (world: WorldState): CarEntry => world.cars.find((c) => c.playerIndex === 0)!;

  function crash(world: WorldState, track: BuiltTrack, o: Crash): CrashLog {
    const me = human(world);
    const log: CrashLog = { peak: 0, peakS: 0, noseIn: 0, carHit: false, humanIncidents: 0, decided: [], retired: null };
    const start = world.time;
    while (world.time - start < o.lasting && !isSessionOver(world) && !o.done?.(log, world.time - start)) {
      const t = world.time - start;
      const input = computeAIInput(world, me, track, SIM_DT);
      if (t < (o.ahead ?? 1.5) && log.peak === 0 && !log.carHit) {
        input.steer = 0;
        input.throttle = 1;
        input.brake = 0;
      } else o.after?.(input, t);
      stepWorld(world, track, [input, null], SIM_DT);
      log.carHit ||= me.race.carContactAt !== null && me.race.carContactAt >= start;
      const hits = world.events.flatMap((e) => (e.type === 'collision' && e.carId === me.id ? [e.impulse] : []));
      const hit = Math.max(me.phys.impact, me.phys.internal.wreck?.dealt ?? 0, ...hits);
      if (!log.carHit && hit > log.peak) {
        log.peak = hit;
        log.peakS = me.phys.s;
        log.noseIn = angleDiff(poseAt(track, me.phys.s, 0).yaw, me.phys.yaw);
      }
      for (const e of world.events) {
        if (e.type === 'incident' && e.carId === me.id && !log.carHit) log.humanIncidents++;
        if (e.type === 'retired' && e.carId === me.id) log.retired = e.reason;
      }
      world.events.length = 0;
      for (const inc of world.race.incidents) {
        if (inc.impact > 0 && inc.response !== null && !log.decided.some((d) => d.id === inc.id)) log.decided.push({ ...inc });
      }
    }
    return log;
  }

  /** isola-verde: 300 m of a straight with the barrier running along it on the left. */
  const WALL_S = 3200;

  /** Races in which the human gets there, on green, with nothing else going on. */
  const races = new Map<string, { world: WorldState; track: BuiltTrack } | null>();
  function atTheWall(o: RaceOptions): { world: WorldState; track: BuiltTrack } | null {
    const key = JSON.stringify(o);
    if (!races.has(key)) {
      const { world, track } = race(o);
      const there = (): boolean => world.time > 30 && human(world).phys.s >= WALL_S && human(world).phys.s < WALL_S + 40;
      run(world, track, 150, there);
      const clear = there() && world.session.control.mode === 'green' && world.race.incidents.length === 0 && human(world).pit.phase === 'none';
      races.set(key, clear ? { world, track } : null);
    }
    const found = races.get(key)!;
    return found && { world: snapshotWorld(found.world), track: found.track };
  }

  /** The hit (N·s) that breaks the car's suspension in one go (physics/collision.ts). */
  const breaking = (me: CarEntry, damage: 'full' | 'reduced'): number => 5000 + 13_000 / (me.spec.damageScale * (damage === 'full' ? 1 : 0.5));

  /** The human's car 4 m from the wall, at 50 m/s and pointing `angle` rad into it. */
  function aim(world: WorldState, track: BuiltTrack, angle: number): void {
    const p = human(world).phys;
    const at = projectToTrack(track, p.x, p.z, p.trackIndex);
    const aside = barrierLimits(track, at.s, -1).min + 4 - at.lateral;
    p.x += rightX(at.heading) * aside;
    p.z += rightZ(at.heading) * aside;
    p.yaw = at.heading + angle;
    p.vLong = p.speed = 50;
    p.vLat = p.yawRate = 0;
    p.vx = forwardX(p.yaw) * p.speed;
    p.vz = forwardZ(p.yaw) * p.speed;
  }

  /**
   * A crash that goes as wanted: how hard a hit is and what the car does after it changes with the physics, so on copies of
   * a race the human goes into the wall at a larger and larger angle until its first `sight` seconds end as `want` says
   * and never go as `not` says. (Another car in it is never wanted.) The race returned is the moment before.
   */
  function find(
    o: RaceOptions,
    how: { sight: number; after?: Crash['after']; not?: (log: CrashLog, me: CarEntry, t: number) => boolean; want: (log: CrashLog, me: CarEntry) => boolean },
  ): { world: WorldState; track: BuiltTrack; me: CarEntry } {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const at = atTheWall({ laps: 8, safetyCar: 'standard', ...o, seed });
      if (!at) continue;
      for (let angle = 0.05; angle < 1.25; angle += 0.05) {
        aim(at.world, at.track, angle);
        const copy = snapshotWorld(at.world), me = human(copy);
        const bad = (log: CrashLog, t: number): boolean => log.carHit || how.not?.(log, me, t) === true;
        const log = crash(copy, at.track, { after: how.after, lasting: how.sight, done: bad });
        if (!bad(log, how.sight) && how.want(log, me)) return { ...at, me: human(at.world) };
      }
    }
    throw new Error('no such crash in any of the races');
  }

  test('a hard hit the human drives away from leaves debris where it hit; the harder the hit, the likelier the safety car', () => {
    /** Forty draws of race control's answer to one hit of `least` to `most` N·s that the car drives away from. */
    const answers = (least: number, most: number): string[] => {
      const { world, track, me } = find({}, { sight: 5.5, want: (log, me) => log.peak > least && log.peak < most && !isBroken(me.phys) && me.phys.speed > 10 });
      // up to just before race control judges it, 6 s after the hit
      const hit = (): Incident | undefined => world.race.incidents.find((i) => i.carId === me.id && i.impact > 0);
      const log = crash(world, track, { lasting: 12, done: () => (hit() ? world.time - hit()!.startedAt > 5.9 : false) });
      expect(log.humanIncidents).toBe(1);
      expect(hit()!.response).toBeNull();
      const { id } = hit()!;
      return Array.from({ length: 40 }, (_, n) => {
        const copy = snapshotWorld(world);
        copy.rng.s = n;
        const inc = crash(copy, track, { ahead: 0, lasting: 0.5 }).decided.find((d) => d.id === id)!;
        // the car drove on: the debris stays where it hit, not with the car
        expect(inc.carId).toBe(-1);
        expect(Math.abs(signedDeltaS(track, log.peakS, inc.flagS))).toBeLessThan(40);
        expect(inc.recoverAt).not.toBeNull();
        return inc.response!;
      });
    };
    const light = answers(HEAVY_IMPACT, 14_000), hard = answers(20_000, 30_000);
    expect([...light, ...hard].every((r) => r === 'yellow' || r === 'vsc' || r === 'sc')).toBe(true);
    const safetyCars = (list: string[]): number => list.filter((r) => r === 'sc').length;
    expect(safetyCars(hard)).toBeGreaterThan(safetyCars(light));
  }, 120000);

  test('a human who crashes hard and comes to rest is judged as an AI crash (never just a yellow), keeps racing, and the race goes green again', () => {
    const stood = (me: CarEntry): boolean => me.phys.speed < 1;
    const { world, track, me } = find({}, {
      sight: 25,
      after: brakeFor20,
      not: (_, me, t) => isBroken(me.phys) || (t > 5 && t < 20 && !stood(me)),
      want: (log) => log.peak > HEAVY_IMPACT,
    });
    expect(world.config.rules.damage).not.toBe('full');
    const { mode } = world.session.control;
    const log = crash(world, track, { after: brakeFor20, lasting: 400, done: (log) => log.decided.length > 0 && world.session.control.mode === mode && !world.race.incidents.some((i) => i.impact > 0) });
    const inc = log.decided[0];
    expect(inc).toBeDefined();
    expect(inc.carId).toBe(me.id);
    expect(['sc', 'vsc']).toContain(inc.response!);
    expect(me.status).toBe('running');
    expect(world.race.incidents.filter((i) => i.impact > 0)).toHaveLength(0);
    expect(world.session.control.mode).toBe('green');
  }, 120000);

  test('full damage: a single-car wreck red-flags the race, but the wreck is withdrawn and misses the restart (FIA B1.8.9)', () => {
    const { world, track, me } = find({ damage: 'full' }, { sight: 8, after: brakeFor20, want: (log, me) => log.peak > breaking(me, 'full') });
    const { control } = world.session;
    const log = crash(world, track, { after: brakeFor20, lasting: 600, done: () => control.counts.red > 0 && control.mode === 'green' && world.session.phase === 'running' });
    expect(me.phys.damage.suspension).toBe(1);
    const inc = log.decided[0];
    expect(inc).toBeDefined();
    expect(inc.carId).toBe(me.id);
    expect(inc.response).toBe('red');
    expect(control.counts.red).toBe(1);
    expect(log.retired).toBe(BROKEN_REASON);
    expect(me.status).toBe('retired');
    // the race restarted without it
    expect(world.session.phase).toBe('running');
    expect(control.mode).toBe('green');
    expect(me.phys.damage.suspension).toBe(1);
  }, 120000);

  test('reduced damage: a heavy enough hit also ends the race (no red flag: the AI crash rule)', () => {
    const { world, track, me } = find({}, { sight: 8, after: brakeFor20, want: (log, me) => log.peak > breaking(me, 'reduced') });
    expect(world.config.rules.damage).toBe('reduced');
    const log = crash(world, track, { after: brakeFor20, lasting: 40, done: (log) => log.decided.length > 0 });
    expect(me.phys.damage.suspension).toBe(1);
    expect(log.retired).toBe(BROKEN_REASON);
    expect(me.status).toBe('retired');
    expect(['sc', 'vsc']).toContain(log.decided[0]?.response ?? '');
    expect(world.session.control.counts.red).toBe(0);
  }, 120000);

  test('full damage: a wreck that involved another car ends the human race (retired, no red flag)', () => {
    const { world, track } = race({ laps: 8, safetyCar: 'standard', seed: 1, damage: 'full' });
    const me = human(world);
    // at racing speed on a green track
    const fast = (): boolean => world.time > 40 && me.phys.speed > 60 && world.session.control.mode === 'green' && world.race.incidents.length === 0;
    run(world, track, 150, fast);
    expect(fast()).toBe(true);
    // a stationary AI car on the human's way, 12 m ahead (it may be crossing the track there)
    const other = world.cars.find((c) => c.playerIndex === -1 && c.status === 'running' && c.pit.phase === 'none')!;
    const s = wrapS(track, me.phys.s + 12);
    const pose = poseAt(track, s, me.phys.lateral);
    const p = other.phys;
    p.x = me.phys.x + (12 * me.phys.vx) / me.phys.speed;
    p.z = me.phys.z + (12 * me.phys.vz) / me.phys.speed;
    p.yaw = pose.yaw;
    p.vx = 0;
    p.vz = 0;
    p.speed = 0;
    p.trackIndex = Math.round(s / track.spacing) % track.count;
    other.race.lastS = s;
    other.race.ctlS = s;
    other.timing.progress = me.timing.progress + 12;
    const log = crash(world, track, { ahead: 0.5, after: brakeFor20, lasting: 25, done: (log) => log.decided.some((i) => i.carId === me.id) });
    expect(me.phys.damage.suspension).toBe(1);
    const inc = log.decided[0];
    expect(inc).toBeDefined();
    expect(['sc', 'vsc']).toContain(inc.response!);
    expect(log.retired).toBe(BROKEN_REASON);
    expect(me.status).toBe('retired');
    expect(world.session.control.counts.red).toBe(0);
  }, 60000);

  test('light wall contact, or the safety car setting off: no incident', () => {
    // (it goes on its way after that: one that stands there is another matter)
    const light = find({}, { sight: 12, want: (log, me) => log.peak > 0 && log.peak < HEAVY_IMPACT && me.phys.speed > 10 });
    expect(crash(light.world, light.track, { lasting: 12 }).humanIncidents).toBe(0);

    const off = find({ safetyCar: 'off' }, { sight: 5, want: (log) => log.peak > HEAVY_IMPACT });
    expect(crash(off.world, off.track, { lasting: 12 }).humanIncidents).toBe(0);
    const k = off.world.session.control.counts;
    expect(k.sc + k.vsc + k.red).toBe(0);
  }, 60000);

  test('a wall on the left bends the suspension at the front-left corner, the one that hit it', () => {
    // nose first, and hard enough to bend it (5,000 N·s: physics/collision.ts)
    const { world, track, me } = find({}, { sight: 4, want: (log) => log.peak > 6_000 && log.noseIn > 0.1 && log.noseIn < 1.2 });
    crash(world, track, { lasting: 4, done: () => me.phys.damage.suspension > 0 });
    expect(me.phys.damage.suspension).toBeGreaterThan(0);
    expect(me.phys.damageCorner).toBe(0);
  }, 60000);
});

describe('incident budget', () => {
  test("'off' (and legacy configs) never neutralise; 'increased' does in most short races", () => {
    const off = race({ laps: 4, safetyCar: 'off', seed: 3 });
    run(off.world, off.track, 1200);
    const k = off.world.session.control.counts;
    expect(k.sc + k.vsc + k.red).toBe(0);

    let neutralised = 0;
    for (const seed of [1, 2, 3, 4]) {
      const { world, track } = race({ laps: 5, safetyCar: 'increased', seed });
      run(world, track, 1500);
      expect(isSessionOver(world)).toBe(true);
      expect(finite(world)).toBe(true);
      const c = world.session.control.counts;
      if (c.sc + c.vsc + c.red > 0) neutralised++;
    }
    expect(neutralised).toBeGreaterThanOrEqual(3);
  }, 180000);
});

describe('sprint and determinism', () => {
  test('sprint results award SPRINT_POINTS', () => {
    const { world, track } = race({ laps: 2, sprint: true });
    run(world, track, 600);
    const result = buildSessionResult(world);
    expect(result.sprint).toBe(true);
    const finishers = result.rows.filter((r) => r.status === 'finished');
    for (let i = 0; i < Math.min(8, finishers.length); i++) expect(finishers[i].points).toBe(SPRINT_POINTS[i]);
    expect(finishers.slice(8).every((r) => r.points === 0)).toBe(true);
  }, 60000);

  test('same seed ⇒ identical race control; a snapshot advances identically', () => {
    const a = race({ laps: 4, safetyCar: 'increased', seed: 5 });
    const b = race({ laps: 4, safetyCar: 'increased', seed: 5 });
    run(a.world, a.track, 200);
    run(b.world, b.track, 200);
    expect(JSON.stringify(a.world.session.control)).toBe(JSON.stringify(b.world.session.control));
    expect(a.world.cars.map((c) => c.phys.x)).toEqual(b.world.cars.map((c) => c.phys.x));
    const snap = snapshotWorld(a.world);
    run(a.world, a.track, 60);
    run(snap, a.track, 60);
    expect(JSON.stringify(snap.session.control)).toBe(JSON.stringify(a.world.session.control));
    expect(snap.cars.map((c) => c.timing.progress)).toEqual(a.world.cars.map((c) => c.timing.progress));
  }, 90000);
});
