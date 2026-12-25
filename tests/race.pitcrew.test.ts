/**
 * Pit crew (RULEBOOK.pitStop): a clean tyre change near 2.4 s, a jammed gun (about 7 s) or a failed jack (about 9 s) now
 * and then, less often for a strong team, drawn as the car stops and shown to the driver only when it happens.
 */
import { describe, expect, test } from 'bun:test';
import type { PitFault, SessionConfig, WorldState } from '../src/core/types';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { RULEBOOK } from '../src/data/rulebook';
import { enduranceFormat, FULL_FILL, fuelTank } from '../src/race/endurance';
import { buildRenderFrame, createWorld } from '../src/race/index';
import { engagePit, stepPitLane } from '../src/race/pitlane';
import { CALLED, pitNext, pitWork } from '../src/race/pitWork';
import { TrackFrame } from '../src/render/track/trackFrame';
import { THING_FLOATS } from '../src/supernova/people/motion/body';
import { AXLES, onward, PitCrew, RADIUS, SPENT } from '../src/supernova/people/motion/stop';
import { AHEAD, PitLane } from '../src/supernova/people/motion/pitLane';
import { createFigure, JOINT_FLOATS, JOINTS } from '../src/supernova/people/skeleton';
import { poseAt } from '../src/track/project';
import { pitGuide, pitGuideLabel, type PitGuideInput } from '../src/ui/hud/pitGuide';

const track = getLayout('monza');
const { clean, slips } = RULEBOOK.pitStop;
const BEST = TEAMS[0]!;
const WORST = TEAMS.toSorted((a, b) => a.rating.aero - b.rating.aero)[0]!;

/** A car of `team` driven by player 0, alone. */
function world(team = BEST, more: Partial<SessionConfig> = {}): WorldState {
  const driver = DRIVERS.find((d) => d.teamId === team.id)!;
  const config: SessionConfig = {
    mode: 'grandPrix', kind: 'race', layoutId: 'monza', laps: 10, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false,
    timeOfDay: 'day', aiDifficulty: 90,
    players: [{ playerIndex: 0, driverId: driver.id, teamId: team.id, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS } }],
    grid: [{ driverId: driver.id, teamId: team.id, playerIndex: 0, startCompound: 'medium' }],
    teams: TEAMS, drivers: DRIVERS, rules: { ...DEFAULT_RULES }, seed: 5, ghost: null, objective: null, ...more,
  };
  const w = createWorld(config, track);
  w.session.phase = 'running';
  return w;
}

/** The car comes to rest in its box: the stop starts. */
function stop(w: WorldState, seed: number): { seconds: number; fault: PitFault | undefined } {
  const c = w.cars[0]!;
  w.rng.s = Math.imul(seed, 0x9e3779b1) >>> 0;
  c.phys.s = c.pit.boxS;
  c.phys.speed = 0;
  c.pit.phase = 'none';
  engagePit(w, track, c);
  c.pit.phase = 'lane';
  stepPitLane(w, track, c, SIM_DT);
  expect(c.pit.phase).toBe('stopped');
  return { seconds: c.race.pitStopTotal, fault: c.race.pitJobs.at(-1)!.fault };
}

/** The first seed whose stop has this fault. */
function seedOf(w: WorldState, fault: PitFault | undefined): number {
  for (let seed = 1; ; seed++) if (stop(w, seed).fault === fault) return seed;
}

/** The car is in the pit lane, 60 m before its box. */
function comes(w: WorldState): WorldState['cars'][number] {
  const c = w.cars[0]!;
  Object.assign(c.phys, { s: c.pit.boxS - 60, lateral: track.pit.laneOffset, speed: track.pit.speedLimit }, poseAt(track, c.pit.boxS - 60, track.pit.laneOffset));
  engagePit(w, track, c);
  c.pit.phase = 'lane';
  return c;
}

/** The way of a car out of its box: `to` turns a place of the box (x towards the lane, z ahead, from the middle between its axles) into the axes of the car, `gone` seconds after it went. */
function leaves(then: (gone: number, to: (x: number, z: number) => readonly [number, number]) => void): void {
  const w = world(), c = comes(w), { side } = track.pit;
  while (c.pit.phase !== 'stopped') stepPitLane(w, track, c, SIM_DT);
  const box = { ...c.phys }, sin = Math.sin(box.yaw), cos = Math.cos(box.yaw);
  while (c.pit.phase === 'stopped') stepPitLane(w, track, c, SIM_DT);
  for (let gone = 0; gone < 2; gone += SIM_DT) {
    const yaw = (c.phys.yaw - box.yaw) * side, dx = c.phys.x - box.x, dz = c.phys.z - box.z, lx = side * (dx * cos - dz * sin) + AHEAD * Math.sin(yaw), lz = dx * sin + dz * cos - AHEAD + AHEAD * Math.cos(yaw);
    then(gone, (x, z) => [(x - lx) * Math.cos(yaw) - (z - lz) * Math.sin(yaw), (x - lx) * Math.sin(yaw) + (z - lz) * Math.cos(yaw)]);
    stepPitLane(w, track, c, SIM_DT);
  }
}

describe('pit crew', () => {
  test('the crew comes out as early for a second stop as for the first', () => {
    const w = world();
    const c = w.cars[0]!;
    c.pit.requested = true;
    c.phys.s = track.pit.entry - CALLED + 50;
    expect(pitNext(w, track, c)).toBeDefined();
    c.race.pitStopTotal = 2.4; // what the first stop left behind
    expect(pitNext(w, track, c)).toBeDefined();
  });

  test('most stops are clean, near 2.4 s; a slip takes about 7 or 9 s and is rarer for a strong team', () => {
    const share = (w: WorldState): number => {
      const all = Array.from({ length: 4000 }, (_, i) => stop(w, i + 1));
      const good = all.filter((s) => !s.fault).map((s) => s.seconds);
      expect(Math.min(...good)).toBeGreaterThanOrEqual(clean.value[0]);
      expect(Math.max(...good)).toBeLessThanOrEqual(clean.value[1]);
      expect(good.reduce((a, b) => a + b, 0) / good.length).toBeCloseTo(2.4, 1);
      for (const fault of ['gun', 'jack'] as const) {
        const bad = all.filter((s) => s.fault === fault).map((s) => s.seconds);
        expect(bad.length).toBeGreaterThan(0);
        expect(Math.min(...bad)).toBeGreaterThanOrEqual(slips.value[fault].seconds[0]);
        expect(Math.max(...bad)).toBeLessThanOrEqual(slips.value[fault].seconds[1]);
      }
      expect(all.filter((s) => s.fault === 'gun').length).toBeGreaterThan(all.filter((s) => s.fault === 'jack').length);
      return 1 - good.length / all.length;
    };
    const strong = share(world(BEST));
    const weak = share(world(WORST));
    expect(strong).toBeLessThan(0.03);
    expect(weak).toBeGreaterThan(2 * strong);
    expect(weak).toBeLessThan(0.1);
  });

  test('the stop is settled as the car stops: what happens on the track afterwards does not change it', () => {
    const w = world();
    const seed = seedOf(w, 'gun');
    const { seconds } = stop(w, seed);
    const c = w.cars[0]!;
    c.timing.position = 1;
    w.session.control.mode = 'sc';
    let n = 0;
    for (; c.pit.phase === 'stopped'; n++) stepPitLane(w, track, c, SIM_DT);
    expect(n * SIM_DT).toBeCloseTo(seconds, 1);
    const done = w.events.find((e) => e.type === 'pitStop');
    expect(done?.type === 'pitStop' && done.duration).toBe(seconds);
  });

  test('the driver hears of a slip, and the pill shows it, when it happens and not before', () => {
    for (const [fault, text] of [['gun', '輪槍'], ['jack', '千斤頂']] as const) {
      const w = world();
      const { seconds } = stop(w, seedOf(w, fault));
      const c = w.cars[0]!;
      w.events = [];
      const guide = (): string => {
        const input = { phase: c.pit.phase, stopTotal: c.race.pitStopTotal, hold: c.race.pitHold, timer: c.pit.timer, work: pitWork(c) } as PitGuideInput;
        return pitGuideLabel(pitGuide(input), 'kmh')?.text ?? '';
      };
      expect(guide()).toBe(`換胎中 ${clean.value[0].toFixed(1)} 秒`);
      let shownAt = 0;
      for (let t = 0; c.pit.phase === 'stopped'; t += SIM_DT) {
        const said = w.events.some((e) => e.type === 'radio' && e.text.includes(text));
        if (said && shownAt === 0) shownAt = t;
        if (t < clean.value[0] - 2 * SIM_DT) expect(guide()).toStartWith('換胎中');
        if (t > clean.value[0] + 2 * SIM_DT) expect(guide()).toStartWith(text);
        stepPitLane(w, track, c, SIM_DT);
      }
      expect(shownAt).toBeCloseTo(clean.value[0], 1);
      expect(seconds).toBeGreaterThan(6);
      expect(w.events.filter((e) => e.type === 'radio' && e.text.includes(text))).toHaveLength(1);
    }
  });

  test('the crew knows of a slip from the first moment on: the picture shows it before anybody hears of it', () => {
    for (const fault of ['gun', 'jack'] as const) {
      const w = world();
      stop(w, seedOf(w, fault));
      const c = w.cars[0]!;
      for (let t = 0; c.pit.phase === 'stopped'; t += SIM_DT) {
        const work = pitWork(c)!;
        expect(work.trouble).toBe(fault);
        if (t < clean.value[0] - 2 * SIM_DT) expect(work.fault).toBeUndefined();
        if (t > clean.value[0] + 2 * SIM_DT) expect(work.fault).toBe(fault);
        stepPitLane(w, track, c, SIM_DT);
      }
      stop(w, seedOf(w, undefined));
      expect(pitWork(c)).not.toHaveProperty('trouble');
    }
  });

  test('a gun that has jammed lies where nothing touches it until a rear wheel hits it on the way out, and then it is out of the way', () => {
    const { side } = track.pit, crew = new PitCrew(.37, side, 7), seconds = 7;
    const things = crew.groups[side > 0 ? 0 : 1]!, o = SPENT * THING_FLOATS;
    let hit = Infinity, deepest = 0;
    leaves((gone, to) => {
      crew.set({ u: seconds + gone, length: seconds, live: gone, fault: 'gun' });
      const [x, y, z, qx, qy, qz, qw] = things.slice(o, o + THING_FLOATS) as unknown as [number, number, number, number, number, number, number];
      // From the socket back along its body, in the axes of the car: x towards the lane.
      const back = [-2 * (qx * qz + qw * qy), -2 * (qy * qz - qw * qx), -(1 - 2 * (qx * qx + qy * qy))] as const;
      for (let s = 0; s <= .33; s += .03) {
        const [ax, az] = to(x + back[0] * s, z + back[2] * s), py = y + back[1] * s;
        AXLES.forEach((axle, rear) => {
          const deep = Math.min(RADIUS + .05 - Math.hypot(py - RADIUS, az - axle.z), 1 + .05 - ax);
          if (deep <= .005) return;
          expect(rear, `a front wheel at ${gone.toFixed(2)}`).toBe(1);
          hit = Math.min(hit, gone); deepest = Math.max(deepest, deep);
        });
        // The floor and what hangs beside it.
        if (gone < hit) expect(Math.min(.81 + .05 - ax, py + .05 - .045, 1.4 - az, az + 1.8), `the floor at ${gone.toFixed(2)}`).toBeLessThan(.005);
      }
    });
    expect(hit).toBeWithin(1.07, 1.13);
    expect(deepest).toBeLessThan(.06);
  });

  test('a car that goes, at once or after it has stood on, touches nobody on its way out, whichever side the lane is on', () => {
    const f = createFigure(), at = new Float64Array(2);
    for (const lane of [1, -1] as const) for (const [fault, length] of [[undefined, 2.4], ['jack', 9], ['gun', 7]] as const) for (const stood of [0, 1.8, 8]) {
      const crew = new PitCrew(.37, lane, 7);
      let step = 0;
      leaves((gone, to) => {
        if (step++ % 4) return;
        crew.set({ u: length + onward(stood + gone, stood), length, live: gone, fault, stood, gone });
        crew.people.forEach((_, i) => {
          crew.pose(i, f, at);
          for (let j = 0; j < f.length; j += JOINT_FLOATS) {
            const y = f[j + 1]!, [x, z] = to((at[0]! + f[j]!) * lane, at[1]! + f[j + 2]!), who = `${i} ${JOINTS[j / JOINT_FLOATS]} ${lane} ${fault} ${stood} at ${gone.toFixed(2)}`;
            for (const axle of AXLES) expect(Math.min(RADIUS + .05 - Math.hypot(y - RADIUS, z - axle.z), 1.05 - Math.abs(x)), who).toBeLessThan(0);
            // The body between the axles, and the wing before them.
            for (const [wide, high, from, till] of [[.76, .4, -1.1, .6], [.97, .3, 2.45, 3]] as const) expect(Math.min(wide + .05 - Math.abs(x), high + .05 - y, z - from, till - z), who).toBeLessThan(0);
          }
        });
      });
    }
  });

  test('nothing jumps while a car is refuelled and gets its tyres, whatever goes wrong with them and however long the fill takes', () => {
    /** The longest ways in one frame (m) of people, wheels and tools, and of the nose of the car: from the pit lane until it has gone. */
    const jumps = (fault: PitFault | undefined, fill = 0) => {
      const format = fill ? { raceFormat: enduranceFormat(20) } : {}, seed = seedOf(world(BEST, format), fault), w = world(BEST, format), c = comes(w), tank = fuelTank(c.spec, track);
      const crews = new PitLane(track, new TrackFrame(track), [{ cars: [c.id] }]), most = { person: 0, wheel: 0, tool: 0, nose: 0 };
      if (fill) { c.phys.fuelKg = .1; c.pit.fuelTarget = .1 + fill / FULL_FILL * tank; }
      c.pit.requested = true;
      c.pit.nextCompound = 'hard';
      let last = new Map<string, number[]>(), time = 0;
      for (let left = 1; left > 0;) {
        for (let k = 0; k < 2; k++) {
          if (c.pit.phase !== 'stopped') w.rng.s = Math.imul(seed, 0x9e3779b1) >>> 0;
          else {
            // The crew knows; nobody is told of it while the fill is what they hear of.
            const work = pitWork(c);
            if (work) expect(work.trouble).toBe(fault);
            if (work?.kind === 'fuel') expect(work.fault).toBeUndefined();
            if (fill) expect(c.race.pitJobs[0]).toEqual({ kind: 'fuel', seconds: expect.closeTo(fill, 2) });
          }
          stepPitLane(w, track, c, SIM_DT);
        }
        if (c.pit.stops) left -= 1 / 60;
        crews.update(buildRenderFrame(w, track).cars, time += 1 / 60, [{ x: c.phys.x, y: c.phys.y + 2, z: c.phys.z + 5 }]);
        const now = new Map<string, number[]>([['nose', [crews.service(c.id)?.front ?? 0, 0, 0]]]);
        crews.people.forEach(({ figure: f, x, y, z, yaw, scale }, i) => {
          for (let j = 0; j < f.length; j += JOINT_FLOATS) now.set(`person ${i} ${j}`, [x + scale * (Math.cos(yaw) * f[j]! + Math.sin(yaw) * f[j + 2]!), y + scale * f[j + 1]!, z + scale * (Math.cos(yaw) * f[j + 2]! - Math.sin(yaw) * f[j]!)]);
        });
        for (const { compound, shown, matrices: m } of crews.sets) for (let k = 0; k < 4; k++) if (shown & 1 << k) now.set(`wheel ${compound} ${k}`, [m[16 * k + 12]!, m[16 * k + 13]!, m[16 * k + 14]!]);
        // An old one that has come off does not go back on.
        for (const what of last.keys()) if (what.startsWith('wheel medium') && !now.has(what)) most.wheel = Infinity;
        for (const [name, { count, matrices: m }] of Object.entries(crews.tools)) for (let o = 0; o < 16 * count; o += 16) now.set(`tool ${name} ${o}`, [m[o + 12]!, m[o + 13]!, m[o + 14]!]);
        for (const [what, [x, y, z]] of now as Map<string, [number, number, number]>) {
          const then = last.get(what), kind = what.split(' ')[0] as keyof typeof most;
          if (then) most[kind] = Math.max(most[kind], Math.hypot(x - then[0]!, y - then[1]!, z - then[2]!));
        }
        last = now;
      }
      return most;
    };
    const clean = jumps(undefined);
    for (const fault of [undefined, 'jack', 'gun'] as const) for (const fill of [0, 1.1, 3, 6, 7.6, 9.8]) {
      const most = jumps(fault, fill);
      for (const kind of ['person', 'wheel', 'tool', 'nose'] as const) expect(most[kind], `${kind}, ${fault}, ${fill} s of fuel`).toBeLessThan(clean[kind] + .002);
    }
  });
});
