/**
 * The recovery vehicles. When a car stands beside the road under a caution, the nearest vehicle behind it on the same side comes
 * along the barrier, and marshals run there from the posts nearby. When race control takes the car out of the race, it is lifted and carried back to where the vehicle waits.
 * A log of jobs on the race clock, like the wreckage: a flashback undoes them. Only pictures: the race knows nothing of it.
 */
import type { BuiltTrack, CarRenderState, RenderFrame } from '../../core/types';
import { blendAttitude, turnBetween } from '../../core/attitude';
import { angleDiff, smoothstep } from '../../core/math';
import { forwardDistance, indexAtS, signedDeltaS, wrapS } from '../../track/loop';
import { barrierLimits, poseAt, projectToTrack } from '../../track/project';
import { BEHIND, LANE, marshalsOf, type Place, type Post } from '../circuit/furniture';
import { ASIDE, Runner, STEP, WAY_FLOATS as FLOATS, type Fate } from '../people/motion/runner';
import type { Person } from '../people/person';
import { undo } from './log';

export interface Truck {
  x: number; y: number; z: number; yaw: number;
  /** nose up (rad) */
  pitch: number;
  /** lights on */
  busy: boolean;
  /** boom: raised by so much (rad), and drawn out to so many metres */
  raise: number; reach: number;
  /** metres of strap below the hook, 0: none */
  strap: number;
  /** the opening in the barrier: 0 closed with blocks, 1 free */
  gate: number;
}
interface Job {
  bay: number; born: number; until: number;
  /** the car as it stood there last */
  car: CarRenderState;
  /** place, height and heading every half metre from the bay to the car */
  way: Float32Array;
  /** when the car is lifted, once it is out of the race */
  taken: number;
  runners: Runner[];
}

/** Metres per second and per second squared, on the way there and back with the load. */
const THERE = { fast: 17, push: 3 }, BACK = { fast: 8, push: 1.5 };
/** A car stands for so long before anybody comes (s), and one farther along than this is left to others (m). */
const STILL = 1.5, FARTHEST = 640;
/** Metres from the middle of the vehicle to the car in front of it. */
export const LOAD = 5.7;
/** Seconds to lower the hook, and to lift. A car out of the race waits for a vehicle that is this near. */
const HOOK = 1.6, LIFT = 1.8, WAIT = 12;
/** Seconds to draw the blocks out of the opening before the vehicle, and to put them back behind it. */
const OPEN = 1.3, CLOSE = 3;
/** So far marshals run to a car, how many of them, and how far from the barrier they keep (m). */
const RUNNERS = { far: 190, most: 2, rail: .6 };

/** What a car turned over from its roof needs more under it when it stands on its edge (m). */
const ROOM = .7;

/** Seconds for a way of `length` metres from standstill to standstill, and how far it is after `t` of them. */
function run(length: number, { fast, push }: typeof THERE) {
  const top = Math.min(fast, Math.sqrt(length * push)), speeding = top / push, total = 2 * speeding + (length - top * speeding) / top;
  const at = (t: number): number => t <= 0 ? 0 : t >= total ? length : t < speeding ? push * t * t / 2 : t > total - speeding ? length - push * (total - t) ** 2 / 2 : top * (t - speeding / 2);
  return { total, at };
}

export class Recovery {
  private jobs: Job[] = [];
  private readonly standing = new Map<number, number>();
  private time = NaN;

  constructor(private readonly track: BuiltTrack, private readonly bays: readonly Place[], private readonly posts: readonly Post[] = []) {}

  /** Follows the race. Steps of a few seconds will do. */
  update(time: number, { cars, raceControl: control }: Pick<RenderFrame, 'cars' | 'raceControl'>) {
    if (!(time > this.time)) { undo(this.jobs, time); for (const job of this.jobs) if (job.taken >= time) job.taken = Infinity; this.standing.clear(); }
    this.time = time;
    if (!this.bays.length || !control) return;
    for (const car of cars) {
      if (car.ghost) continue;
      const { carId } = car, job = this.jobs.find(j => j.car.carId === carId && j.until === Infinity && j.taken === Infinity);
      if (!car.visible) {
        // Race control has taken it out. The vehicle takes it if it is there or nearly so.
        if (job) { if (time > job.born + run(this.length(job), THERE).total - WAIT) job.taken = time; else job.until = time; }
        this.standing.delete(carId);
        continue;
      }
      // Somebody may still bump into it.
      if (car.speed > (job ? 3 : .6) || car.surface === 'pitlane' || car.pitService !== undefined) {
        this.standing.delete(carId);
        if (job) job.until = time;
        continue;
      }
      const since = this.standing.get(carId) ?? time;
      this.standing.set(carId, since);
      if (!job && time - since >= STILL) this.call(time, car, control);
    }
  }

  private length({ way }: Pick<Job, 'way'>) { return (way.length / FLOATS - 1) * STEP; }

  private call(time: number, car: CarRenderState, control: NonNullable<RenderFrame['raceControl']>) {
    const { track } = this, { s, lateral, halfWidth } = projectToTrack(track, car.x, car.z, undefined, car.y), side = Math.sign(lateral);
    const sector = track.sectorStarts.findLastIndex(start => s >= start);
    const slow = control.mode !== 'green' && control.mode !== 'formation';
    // The vehicle keeps off the road, its boom does not have to.
    if (Math.abs(lateral) < halfWidth - 2.5 || !(slow || control.sectorFlags[sector])) return;
    let best = -1, nearest = FARTHEST;
    this.bays.forEach((bay, i) => {
      const away = forwardDistance(track, bay.s, s);
      if (bay.side === side && away > 26 && away < nearest && !this.jobs.some(job => job.bay === i && time < this.end(job))) { best = i; nearest = away; }
    });
    const way = best >= 0 && this.wayTo(this.bays[best], car, s);
    if (way) this.jobs.push({ bay: best, born: time, until: Infinity, taken: Infinity, car: { ...car }, way, runners: this.runners(time, car, s, side) });
  }

  /** Out through the opening, along the barrier, and the last metres straight at the car. */
  private wayTo(bay: Place, car: CarRenderState, s: number): Float32Array | undefined {
    const { track } = this, corners: [number, number][] = [[bay.x, bay.z]];
    for (let d = 3, end = forwardDistance(track, bay.s, s) - 14; d < end; d += 4) {
      const at = wrapS(track, bay.s + d), limits = barrierLimits(track, at, bay.side), wall = bay.side > 0 ? limits.max : -limits.min, edge = track.halfWidth[indexAtS(track, at)];
      if (wall - edge < 3.4 && d > 6) return;
      const { x, z } = poseAt(track, at, bay.side * (wall + BEHIND - (BEHIND + LANE) * Math.min(1, (d - 3) / 12)));
      corners.push([x, z]);
    }
    const from = corners.at(-1)!, dx = car.x - from[0], dz = car.z - from[1], away = Math.hypot(dx, dz);
    if (away < LOAD + 1) return;
    corners.push([car.x - dx / away * LOAD, car.z - dz / away * LOAD]);
    return this.rounded(corners, 10);
  }
  /** From the posts nearest to a car, along the barrier and to the side of the car that is turned to it. */
  private runners(time: number, car: CarRenderState, s: number, side: number): Runner[] {
    const { track, posts } = this, x = Math.cos(car.yaw), z = -Math.sin(car.yaw), road = poseAt(track, s, 0), sin = Math.sin(road.yaw), cos = Math.cos(road.yaw), limits = barrierLimits(track, s, side), wall = side > 0 ? limits.max : -limits.min;
    // On the side of the barrier, or on the other one where there is no room between the two.
    const beside = (out: number, along: number): [number, number] => [car.x + out * ASIDE * x + along * Math.sin(car.yaw), car.z + out * ASIDE * z + along * Math.cos(car.yaw)];
    const outwards = (car.x - road.x) * x + (car.z - road.z) * z > 0 ? 1 : -1, fits = side * projectToTrack(track, ...beside(outwards, 0)).lateral < wall - .7, out = fits ? outwards : -outwards;
    return posts.map((post, n) => ({ post, n, ahead: signedDeltaS(track, post.s, s) })).filter(({ post, ahead }) => post.side === side && Math.abs(ahead) > 12 && Math.abs(ahead) < RUNNERS.far)
      .sort((a, b) => Math.abs(a.ahead) - Math.abs(b.ahead)).slice(0, RUNNERS.most).map(({ post, n, ahead }, i) => {
        // One stands behind the cockpit, the next before it.
        const along = i ? .75 : -.75, end = beside(out, along), at = marshalsOf(post, n)[1], from = Math.sign(ahead), corners: [number, number][] = [[at.x, at.z]];
        for (let d = 2, far = Math.abs(ahead) - 6; d < far; d += 4) {
          const here = wrapS(track, post.s + from * d), { min, max } = barrierLimits(track, here, side), p = poseAt(track, here, side > 0 ? max - RUNNERS.rail : min + RUNNERS.rail);
          corners.push([p.x, p.z]);
        }
        // Round the end of the car.
        if (!fits) corners.push([end[0] - from * 3.4 * sin, end[1] - from * 3.4 * cos]);
        corners.push(end);
        const way = this.rounded(corners, 3);
        return new Runner(time, way, angleDiff(way[way.length - 1], Math.atan2(-out * x, -out * z)), at.y - projectToTrack(track, at.x, at.z).height, at.yaw, n, at.seed);
      });
  }
  /** Points at even distances, then the corners rounded off over so many to either side. */
  private rounded(corners: readonly [number, number][], wide: number): Float32Array {
    const { track } = this;
    const even: [number, number][] = [corners[0]];
    let left = STEP;
    for (let i = 1; i < corners.length; i++) {
      const [ax, az] = corners[i - 1], [bx, bz] = corners[i], long = Math.hypot(bx - ax, bz - az);
      let d = left;
      for (; d <= long; d += STEP) even.push([ax + (bx - ax) * d / long, az + (bz - az) * d / long]);
      left = d - long;
    }
    even.push(corners.at(-1)!);
    const n = even.length, round = (i: number, k: 0 | 1) => {
      const w = Math.min(wide, i, n - 1 - i);
      let sum = 0;
      for (let j = i - w; j <= i + w; j++) sum += even[j][k];
      return sum / (2 * w + 1);
    };
    const way = new Float32Array(n * FLOATS);
    let hint: number | undefined;
    for (let i = 0; i < n; i++) {
      const x = round(i, 0), z = round(i, 1), hit = projectToTrack(track, x, z, hint);
      hint = hit.index;
      way.set([x, hit.height, z], i * FLOATS);
    }
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, Math.min(n - 1, i + 1) - 2) * FLOATS, b = Math.min(n - 1, Math.max(0, i - 1) + 2) * FLOATS;
      way[i * FLOATS + 3] = Math.atan2(way[b] - way[a], way[b + 2] - way[a + 2]);
    }
    return way;
  }

  /** When the way back begins, how far the vehicle has come by then, and when it is home. */
  private back(job: Job) {
    const length = this.length(job), there = run(length, THERE), loaded = job.taken < Infinity;
    const turn = loaded ? Math.max(job.taken, job.born + there.total) + HOOK + LIFT : job.until + 1, from = loaded ? length : there.at(turn - 1 - job.born);
    return { loaded, there, turn, from, home: from > .1 ? run(from, BACK) : undefined };
  }
  private end(job: Job) {
    const { turn, home, loaded } = this.back(job);
    // The car stays in the pocket: that vehicle has done its work.
    return loaded ? Infinity : turn + (home?.total ?? 0) + CLOSE;
  }

  private pose(job: Job, time: number): Truck & { lift: number; hooked: number } {
    const { there, turn, from, home, loaded } = this.back(job), returning = time > turn;
    const d = returning ? from - (home?.at(time - turn) ?? from) : there.at(Math.min(time, turn) - job.born);
    const last = job.way.length / FLOATS - 1, u = Math.min(last, d / STEP), i = Math.min(last - 1, Math.floor(u)), t = u - i, a = i * FLOATS, b = a + FLOATS, { way } = job;
    const mix = (k: number) => way[a + k] + (way[b + k] - way[a + k]) * t;
    const arrived = job.born + there.total, hookAt = Math.max(job.taken, arrived);
    const lowered = loaded && home ? smoothstep(turn + home.total + 1, turn + home.total + 3, time) : 0;
    const hooked = smoothstep(hookAt, hookAt + HOOK, time) * (1 - smoothstep(.9, 1, lowered)), lift = smoothstep(hookAt + HOOK, hookAt + HOOK + LIFT, time) * (1 - lowered);
    // The boom comes up on the way there.
    const up = smoothstep(arrived - 5, arrived - 1, time) * (loaded ? 1 : 1 - smoothstep(turn, turn + 4, time));
    const done = loaded && lowered === 1;
    // It waits on ground that lies a little higher or lower than the road.
    const level = (this.bays[job.bay].y - way[1]) * (1 - smoothstep(4, 13, d)), closing = turn + (home?.total ?? 0);
    return { x: mix(0), y: mix(1) + level, z: mix(2), yaw: way[a + 3] + angleDiff(way[a + 3], way[b + 3]) * t, pitch: Math.atan2(way[b + 1] - way[a + 1], STEP),
      busy: !done, raise: -.05 + .37 * up, reach: 5.2 + 2.9 * up, strap: hooked, lift, hooked, gate: smoothstep(job.born, job.born + OPEN, time) * (1 - smoothstep(closing, closing + CLOSE, time)) };
  }

  private fate(job: Job): Fate {
    const { turn, there } = this.back(job);
    return job.taken < Infinity ? { known: job.taken, hooked: Math.max(job.taken, job.born + there.total), over: turn } : { known: job.until, hooked: Infinity, over: job.until };
  }
  /** The marshals who are with a car or on their way, and into `away` the posts they come from. */
  helpers(time: number, away: Set<number>): Person[] {
    away.clear();
    return this.jobs.flatMap(job => {
      const fate = this.fate(job);
      return job.runners.filter(runner => !away.has(runner.post) && runner.away(time, fate)).map(runner => { away.add(runner.post); return runner.pose(time, fate); });
    });
  }

  /** Every vehicle at `time`. */
  trucks(time: number): Truck[] {
    return this.bays.map((bay, i) => {
      const job = this.jobs.findLast(j => j.bay === i && j.born <= time && time < this.end(j));
      return job ? this.pose(job, time) : { x: bay.x, y: bay.y, z: bay.z, yaw: bay.yaw, pitch: 0, busy: false, raise: -.05, reach: 5.2, strap: 0, gate: 0 };
    });
  }

  /** Cars that hang from a vehicle or wait for one, or have been set down by it: they are out of the race, but still to be seen. */
  carried(time: number): CarRenderState[] {
    return this.jobs.filter(job => job.taken <= time).map(job => {
      const truck = this.pose(job, time), { car } = job, still = { ...car, visible: true, speed: 0, steerAngle: 0, impact: 0, throttle: 0, brake: 0, slip: 0, lockup: 0, rainLight: false };
      if (truck.hooked < 1 && truck.lift === 0 && time < this.back(job).turn) return still;
      // In front of the vehicle, and turned slowly to lie along it.
      const end = job.way.length - FLOATS, relative = angleDiff(job.way[end + 3], car.yaw), square = Math.round(relative / Math.PI) * Math.PI;
      const { turn } = this.back(job), yaw = truck.yaw + relative + (square - relative) * smoothstep(turn, turn + 6, time);
      const x = truck.x + Math.sin(truck.yaw) * LOAD, z = truck.z + Math.cos(truck.yaw) * LOAD, sway = Math.sin(time * 1.9) * .02 * truck.lift;
      // One that lies on its side or its roof is turned over on the way up. Its wheels hang.
      const up = time < turn ? truck.lift : 1, hung = { yaw: yaw + sway, pitch: sway, roll: 1.5 * sway }, pose = blendAttitude(car, hung, up);
      const lift = .55 * truck.lift + (1 - up) * (car.lift ?? 0) + ROOM * Math.sin(Math.PI * up) * turnBetween(car, hung) / Math.PI;
      // Set down beside the bay it stands on the same ground as the vehicle.
      const level = truck.y - projectToTrack(this.track, truck.x, truck.z).height;
      return { ...still, ...pose, x, y: projectToTrack(this.track, x, z).height + level + lift, z, lift, heave: 0, wheels: undefined, groundPitch: 0 };
    });
  }
}
