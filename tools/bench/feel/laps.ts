/**
 * People on circuits: one flying lap at a share of the reference pace, through the game's world step and input code, by a
 * driver with human hands (driver.ts, cockpit.ts). After a spin the car is put back 120 m on, so that one bad bend does
 * not hide the rest of the lap.
 */
import { Cockpit, HANDS, type Device } from './cockpit';
import { Driver, SPIN, type Course } from './driver';
import { dice, reversals, seedOf } from './signal';
import { learn, type Skill } from './skill';
import { CONDITIONS, type Condition, type Preset, type Tree } from './tree';

export interface Drive {
  id: string;
  device: Device;
  share: number;
  condition: Condition;
  preset: Preset;
  fps: number;
}

export interface Lap extends Drive {
  km: number;
  /** by himself: a car that a barrier has turned round within the last second counts as a hit alone */
  spins: number;
  /** hits on a barrier hard enough for the game to report */
  walls: number;
  /** seconds beyond the kerbs */
  off: number;
  /** in a bend, beyond what it takes: how often the driver turns the wheel back by a fifth of the lock, and how often the
   * nose swings back by 0.1 rad/s, whoever did it (the hand, the road, the springs) */
  corrections: number;
  wobbles: number;
  /** seconds spent catching the rear, and presses of the steering keys a second */
  catching: number;
  /** lap time over the reference one; null when he was put back or did not finish */
  time: number | null;
  /** 99 % of the time the turning is less rough than this (rad/s³) */
  jerk: number;
  where: number[];
  /** how long (s) each spin took from the car being 4 degrees out of line */
  falls: number[];
}

const MARGIN = 1.3; // m he keeps from the edge of the road
const skills = new Map<string, Skill>();
const skillOf = (tree: Tree, preset: Preset, condition: Condition): Skill => {
  const key = `${tree.root}|${preset}|${condition}`;
  let s = skills.get(key);
  if (!s) skills.set(key, (s = learn(tree, preset, condition)));
  return s;
};

export function drive(tree: Tree, d: Drive): Lap {
  const { DT } = tree, { world, track, car } = tree.world(d.id, d.preset, d.condition);
  const skill = skillOf(tree, d.preset, d.condition), dry = skillOf(tree, d.preset, 'dry');
  const { poseAt, sampleAt, projectToTrack } = tree.road, L: number = track.length;
  const wrap = (s: number) => ((s % L) + L) % L;
  let hint: number = car.phys.trackIndex;
  // less grip, the same line: speeds go with the root of it, by what is lost more of, braking or cornering
  // (and the downforce of a slower car is less: the speed at which the wet road holds the bend the dry one held at `v`)
  const wet = (v: number) => {
    let share = 1;
    for (let i = 0; i < 12; i++) share += (Math.sqrt(Math.min(1, skill.most(share * v) / dry.most(v), skill.stop(share * v) / dry.stop(v))) - share) / 2;
    return share;
  };
  const line = (s: number) => {
    const edge = sampleAt(track, track.halfWidth, s) - MARGIN;
    return Math.max(-edge, Math.min(edge, sampleAt(track, track.racingLine, s)));
  };
  const course: Course = {
    place: (x, z) => { const p = projectToTrack(track, x, z, hint); hint = p.index; return p.s; },
    aim: (s) => poseAt(track, wrap(s), line(wrap(s))),
    pace: (s) => { const v = sampleAt(track, track.speedProfile, wrap(s)); return d.share * v * wet(v); },
  };
  const rng = dice(seedOf(`${d.id}/${d.device}/${d.share}/${d.condition}/${d.preset}/${d.fps}`));
  const cockpit = new Cockpit(tree, d.device, rng);
  const driver = new Driver(tree, car.spec, skill, d.preset, cockpit, rng, HANDS[d.device].reaction);
  const putBack = (s: number) => {
    const at = wrap(s), lateral = line(at), pose = poseAt(track, at, lateral);
    car.phys = tree.rolling(pose, car.spec, Math.max(15, 0.9 * course.pace(at)), CONDITIONS[d.condition].tyre, 8);
    Object.assign(car.phys, { s: at, lateral, trackIndex: Math.round(at / track.spacing) % track.count });
    Object.assign(car.race, { lastS: at, prevX: pose.x, prevY: pose.y, prevZ: pose.z, prevYaw: pose.yaw });
    hint = car.phys.trackIndex;
    driver.blink();
  };

  const out: Lap = { ...d, km: 0, spins: 0, walls: 0, off: 0, corrections: 0, wobbles: 0, catching: 0, time: null, jerk: 0, where: [], falls: [] };
  const turns: number[][] = track.corners.map(() => []), hands: number[][] = track.corners.map(() => []), rough: number[] = [];
  let gone = -Infinity, last: number = car.phys.s, started = 0, whole = true, stray = 0, slow = 0, r1 = 0, a1 = 0, clear = 0, held = 0, hit = -Infinity;
  const limit = track.referenceLapTime * 2.5 + 40;
  while (gone < L && cockpit.t < limit) {
    const p = car.phys, dt = (1 + 0.08 * rng.normal()) / d.fps;
    const wish = driver.think(tree.pose(p, car.spec), dt, course);
    let lost = false;
    cockpit.frame(Math.max(0.002, dt), p.speed, wish, (input) => {
      if (lost) return;
      tree.race.stepWorld(world, track, [input, null, null, null], DT);
      const c = car.phys;
      for (const e of world.events) if (e.type === 'collision') { out.walls++; clear = 0; hit = cockpit.t; }
      world.events.length = 0;
      let ds = c.s - last;
      if (ds < -L / 2) ds += L; else if (ds > L / 2) ds -= L;
      last = c.s;
      out.km += (c.speed * DT) / 1000;
      if (gone === -Infinity) { if (c.s < L / 2) { gone = c.s; started = cockpit.t; } } else gone += ds;
      const k = track.corners.findIndex((x: any) => (x.startS <= x.endS ? c.s >= x.startS && c.s <= x.endS : c.s >= x.startS || c.s <= x.endS));
      if (k >= 0) { turns[k].push(c.yawRate); hands[k].push(input.steer); }
      const a = (c.yawRate - r1) / DT;
      if (clear++ > 2) rough.push(Math.abs(a - a1) / DT);
      r1 = c.yawRate; a1 = a;
      const on = c.surface === 'asphalt' || c.surface === 'kerb' || c.surface === 'pitlane';
      if (!on) out.off += DT;
      stray = on ? 0 : stray + DT;
      slow = c.speed < 6 ? slow + DT : 0;
      const spun = c.speed > 8 && Math.abs(c.vLat) > Math.tan(SPIN) * Math.abs(c.vLong);
      held = Math.abs(c.vLat) < 0.07 * c.vLong ? 0 : held + DT;
      if (spun && cockpit.t - hit > 1) { out.spins++; out.where.push(Math.round(c.s)); out.falls.push(held); }
      if (spun || stray > 4 || slow > 1.5) lost = true;
    });
    if (lost) {
      whole = false;
      const from: number = last;
      putBack(from + 120);
      last = car.phys.s;
      if (gone !== -Infinity) gone += 120;
      stray = slow = 0;
      clear = -30;
    }
  }
  if (whole && gone >= L) out.time = (cockpit.t - started) / track.referenceLapTime;
  const back = (xss: number[][], gap: number) => xss.reduce((n, xs) => n + Math.max(0, reversals(xs, gap) - 1), 0) / Math.max(1, xss.length);
  out.corrections = back(hands, 0.2);
  out.wobbles = back(turns, 0.1);
  out.catching = driver.catching;
  rough.sort((a, b) => a - b);
  out.jerk = rough[Math.floor(rough.length * 0.99)] ?? 0;
  return out;
}

export interface Tally {
  laps: number;
  clean: number;
  spins: number;
  walls: number;
  off: number;
  corrections: number;
  wobbles: number;
  catching: number;
  time: number | null;
  jerk: number;
  fall: number | null;
}

/** Sums over laps: spins and walls per 100 km, seconds off the road and seconds of catching per lap, means of the rest. */
export function tally(laps: readonly Lap[]): Tally {
  const sum = (f: (l: Lap) => number) => laps.reduce((n, l) => n + f(l), 0), n = Math.max(1, laps.length), km = Math.max(1, sum((l) => l.km));
  const timed = laps.filter((l) => l.time !== null), falls = laps.flatMap((l) => l.falls).sort((a, b) => a - b);
  return {
    laps: laps.length, clean: laps.filter((l) => l.time !== null && !l.walls && l.off < 0.5).length / n,
    spins: (100 * sum((l) => l.spins)) / km, walls: (100 * sum((l) => l.walls)) / km, off: sum((l) => l.off) / n,
    corrections: sum((l) => l.corrections) / n, wobbles: sum((l) => l.wobbles) / n, catching: sum((l) => l.catching) / n,
    time: timed.length ? timed.reduce((a, l) => a + l.time!, 0) / timed.length : null, jerk: sum((l) => l.jerk) / n, fall: falls[Math.floor(falls.length / 2)] ?? null,
  };
}
