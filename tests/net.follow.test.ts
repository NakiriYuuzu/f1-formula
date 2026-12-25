/**
 * Followers (src/net/follow.ts): a fix carried along its arc, and what is drawn when a newer fix moves that arc.
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { angleDiff } from '../src/core/math';
import { TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { touching } from '../src/physics/hull';
import { createCarSpec } from '../src/physics/index';
import { poseAt, projectToTrack, sampleAt } from '../src/track/track';
import { Follower, MAX_CARRY, carry, keepApart, reach, roadOf, type Fix, type Ground, type Pose, type Road } from '../src/net/follow';

const fix = (o: Partial<Fix> = {}): Fix => ({ time: 10, x: 100, y: 5, z: -40, yaw: 0.4, speed: 60, course: 0.42, accel: 0, turn: 0, spin: 0, ...o });
/** flat ground at the fix's height */
const flat: Ground = (p) => p;

/** The same motion taken in small steps: speed changing at `accel`, the course turning at `turn`. */
function stepped(f: Fix, t: number): { x: number; z: number; speed: number } {
  const n = 4000;
  const h = t / n;
  let x = f.x;
  let z = f.z;
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) * h;
    const v = f.speed + f.accel * u;
    x += Math.sin(f.course + f.turn * u) * v * h;
    z += Math.cos(f.course + f.turn * u) * v * h;
  }
  return { x, z, speed: f.speed + f.accel * t };
}

const dist = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);

describe('carrying a fix', () => {
  test('a turning, braking car is where its speed and course take it, pointing where its yaw rate turns it; so is one going back in time', () => {
    for (const f of [fix({ accel: -30, turn: 0.9, spin: 0.9 }), fix({ accel: 12, turn: -0.6, spin: 1.4 }), fix({ turn: 1e-6, accel: 8 }), fix({ turn: 2e-4, accel: -8, spin: -2 })]) {
      for (const t of [0.05, 0.2, 0.4, -0.1]) {
        const p = carry(f, t);
        const want = stepped(f, t);
        expect(dist(p, want)).toBeLessThan(1e-4);
        expect(p.speed).toBeCloseTo(want.speed, 9);
        expect(p.yaw).toBeCloseTo(f.yaw + f.spin * t, 9);
      }
    }
  });

  test('a car sliding to a halt stops turning on the spot once it is slow enough to grip', () => {
    // 1.2 rad off its course at 4 m/s, braking at 10 m/s² and spinning at 2 rad/s: it grips at 3 m/s, 0.1 s on
    const f = fix({ yaw: 0.42 - 1.2, speed: 4, accel: -10, spin: 2 });
    expect(carry(f, 0.05).yaw).toBeCloseTo(f.yaw + 0.1, 9);
    expect(carry(f, 0.3).yaw).toBeCloseTo(f.yaw + 0.2, 9);
    // one going where it points keeps turning as it slows (a car parking, the pit lane)
    expect(carry(fix({ speed: 4, accel: -10, spin: 0.5 }), 0.3).yaw).toBeCloseTo(0.4 + 0.15, 9);
  });

  test('a braking car stops where its speed runs out and stays there', () => {
    const f = fix({ speed: 6, accel: -30, turn: 0.5 });
    const stop = carry(f, 0.2);
    const later = carry(f, 0.5);
    expect(stop.speed).toBe(0);
    expect(dist(stop, f)).toBeCloseTo(0.6, 2);
    expect(later).toEqual(stop);
  });
});

describe('a follower', () => {
  /** A follower shown for `seconds` of steps from `view`; the drawn places in order. */
  function run(f: Follower, view: number, seconds: number): { x: number; z: number; speed: number }[] {
    const drawn = [];
    for (let k = 1; k <= Math.round(seconds / SIM_DT); k++) {
      f.step(view + k * SIM_DT);
      drawn.push(f.drawn);
    }
    return drawn;
  }

  test('a newer fix off the old arc is faded in: no jump when it arrives, most of it shown half a second later', () => {
    const view = 10.15;
    const f = new Follower(fix(), view, flat);
    const before = f.drawn;
    // the car braked and turned since: 0.45 m short and 0.2 m aside of where the old fix was heading
    const off = { x: -0.45 * Math.sin(0.42) + 0.2 * Math.cos(0.42), z: -0.45 * Math.cos(0.42) - 0.2 * Math.sin(0.42) };
    const was = carry(fix(), 0.1);
    f.take(fix({ time: 10.1, x: was.x + off.x, z: was.z + off.z, speed: 55, accel: -30 }), view);
    expect(dist(f.drawn, before)).toBeLessThan(1e-9);
    const left = dist(f.drawn, f.at);
    expect(left).toBeGreaterThan(0.45);
    // each 60 Hz frame is the car's own motion plus a share of what is left to correct: never more than 4 cm
    let last = { ...before, speed: f.at.speed };
    let worst = 0;
    run(f, view, 0.5).forEach((p, i) => {
      if (i % 2 === 0) return;
      worst = Math.max(worst, Math.abs(dist(p, last) - ((p.speed + last.speed) / 2) * 2 * SIM_DT));
      last = p;
    });
    expect(worst).toBeLessThan(0.04);
    expect(dist(f.drawn, f.at)).toBeLessThan(left / 4);
  });

  test('a car the host put somewhere else is shown there at once; so is everything when the view time is set', () => {
    const view = 10.15;
    const f = new Follower(fix(), view, flat);
    const was = carry(fix(), 0.1);
    f.take(fix({ time: 10.1, x: was.x + 20, z: was.z }), view);
    expect(dist(f.drawn, f.at)).toBe(0);
    // a correction on its way in, then the view time set: nothing left of it
    f.take(fix({ time: 10.2, x: was.x + 20.5, z: was.z + 6 }), view);
    expect(dist(f.drawn, f.at)).toBeGreaterThan(0.3);
    f.jump(view + 0.3);
    expect(dist(f.drawn, f.at)).toBe(0);
  });

  test('a fix no newer than the one held is dropped', () => {
    const f = new Follower(fix(), 10.1, flat);
    const at = f.at;
    f.take(fix({ x: 0, z: 0 }), 10.1);
    f.take(fix({ time: 9.9, x: 0, z: 0 }), 10.1);
    expect(f.at).toEqual(at);
  });

  test('it is drawn on its ground: a grade under it lifts what is drawn, wherever the offset puts it', () => {
    const grade: Ground = (p) => ({ ...p, y: 0.1 * p.x });
    const f = new Follower(fix(), 10.1, grade);
    f.resume({ x: f.at.x + 2, z: f.at.z });
    expect(f.at.y).toBeCloseTo(0.1 * f.at.x, 9);
    expect(f.drawn.y).toBeCloseTo(0.1 * (f.at.x + 2), 9);
  });

  test('it goes on from where something else was drawn in its place', () => {
    const f = new Follower(fix(), 10.1, flat);
    const drawn = { x: f.at.x + 1.2, y: f.at.y, z: f.at.z - 0.5 };
    f.resume(drawn);
    expect(dist(f.drawn, drawn)).toBeLessThan(1e-9);
    run(f, 10.1, 2);
    expect(dist(f.drawn, f.at)).toBeLessThan(0.01);
    expect(f.at.speed).toBe(60);
  });

  test('a host silent for longer than MAX_CARRY leaves its cars standing where the last fix was heading', () => {
    const f = new Follower(fix(), 10, flat);
    f.step(10 + MAX_CARRY + 1);
    expect(dist(f.at, carry(fix(), MAX_CARRY))).toBeLessThan(1e-9);
  });

  /** Straight on at the speed it has. */
  const straight: Road = (p, t) => ({ ...p, x: p.x + Math.sin(p.course) * p.speed * t, z: p.z + Math.cos(p.course) * p.speed * t });

  test('silent for a second, the host then has a car 12 m short of where it was drawn: it never goes back, it goes slower', () => {
    const f = new Follower(fix({ yaw: 0, course: 0 }), 10, flat, straight);
    const before = run(f, 10, 1.1).at(-1)!;
    const moved = f.at.z - fix().z;
    expect(moved).toBeCloseTo(66, 6);
    f.take(fix({ time: 11, z: fix().z + 48, yaw: 0, course: 0 }), 11.1);
    expect(dist(f.drawn, before)).toBeLessThan(1e-9);
    let last = before;
    for (const p of run(f, 11.1, 1.2)) {
      expect(p.z - last.z).toBeGreaterThan(0.6 * 60 * SIM_DT);
      last = p;
    }
    expect(dist(f.drawn, f.at)).toBeLessThan(1);
  });

  test("the guest's own screen stood for a second: what the host sent meanwhile is shown at once, not drifted to", () => {
    const f = new Follower(fix({ yaw: 0, course: 0 }), 10, flat, straight);
    f.take(fix({ time: 11, z: fix().z + 30, yaw: 0, course: 0, speed: 30 }), 10);
    expect(dist(f.drawn, f.at)).toBe(0);
  });

  test('one that cannot make it up in a second is shown where the host has it, at once: a car that stopped meanwhile', () => {
    const f = new Follower(fix({ yaw: 0, course: 0 }), 10, flat, straight);
    run(f, 10, 1.1);
    f.take(fix({ time: 11, z: fix().z + 48, yaw: 0, course: 0, speed: 0 }), 11.1);
    expect(dist(f.drawn, f.at)).toBe(0);
  });
});

describe('cars carried on into one another', () => {
  const north: Road = (p, t) => ({ ...p, z: p.z + p.speed * t });
  const at = (x: number, z: number, speed: number): Follower => new Follower(fix({ x, z, yaw: 0, course: 0, speed }), 10, flat, north);
  /** Both a second on, the host silent. */
  const carried = (a: Follower, b: Follower, own = false): void => {
    for (let k = 1; k <= 120; k++) {
      a.step(10 + k * SIM_DT);
      b.step(10 + k * SIM_DT);
      keepApart(own ? [b] : [a, b], own ? a : null, 10 + k * SIM_DT);
    }
  };

  test('the quicker one stays behind the slower one ahead of it', () => {
    const ahead = at(0, 9, 50);
    const behind = at(0.5, 0, 60);
    carried(ahead, behind);
    // (10 m further on by itself: 1 m past it)
    expect(behind.at.z).toBeGreaterThan(ahead.at.z);
    expect(ahead.drawn.z - behind.drawn.z).toBeGreaterThan(5.4);
    expect(ahead.drawn.z).toBeCloseTo(ahead.at.z, 9);
  });

  test("so does one behind the player's own car, and one ahead of it that it comes up to is not driven through", () => {
    const own = at(0, 9, 50);
    const behind = at(0.5, 0, 60);
    carried(own, behind, true);
    expect(own.drawn.z - behind.drawn.z).toBeGreaterThan(5.4);
    const fast = at(0, 0, 60);
    const ahead = at(0.5, 9, 50);
    carried(fast, ahead, true);
    expect(ahead.drawn.z - fast.drawn.z).toBeGreaterThan(5.4);
    expect(fast.drawn.z).toBeCloseTo(fast.at.z, 9);
  });

  test('one beside another goes by; one the host has in contact with it comes no deeper; one it has past it is left there', () => {
    const slow = at(0, 9, 50);
    const beside = at(2.4, 0, 60);
    carried(slow, beside);
    expect(dist(beside.drawn, beside.at)).toBeLessThan(1e-9);
    const hit = at(0, 5, 50);
    const hits = at(0.5, 0, 60);
    carried(hit, hits);
    expect(hit.drawn.z - hits.drawn.z).toBeCloseTo(5, 3);
    // drawn behind, the host's next word has it 6 m past
    const passed = at(0, 9, 50);
    const passes = at(0, 0, 50);
    passes.take(fix({ time: 10.1, x: 0, z: 20, yaw: 0, course: 0, speed: 60 }), 10);
    passes.resume({ x: 0, z: 0 });
    carried(passed, passes);
    expect(passes.drawn.z).toBeGreaterThan(passed.drawn.z);
  });

  test('with news of them they are only eased apart; they are held as near as the race itself lets them come', () => {
    // the last fix has one 5.6 m behind the other and 10 m/s quicker, a tenth of a second ago
    const ahead = at(0, 5.6, 50);
    const behind = at(0, 0, 60);
    let eased = 0;
    for (let k = 1; k <= 12; k++) {
      for (const f of [ahead, behind]) f.step(10 + k * SIM_DT);
      const { z } = behind.drawn;
      keepApart([ahead, behind], null, 10 + k * SIM_DT);
      eased = Math.max(eased, z - behind.drawn.z);
    }
    expect(eased).toBeGreaterThan(0.03);
    expect(eased).toBeLessThan(0.04);
    // (what they are held at is what the race's own contact lets them have, nose to tail and with the nose at a rear tyre)
    const spec = createCarSpec(TEAMS[0]!, DEFAULT_SETUP);
    const plan = (x: number, z: number) => ({ x, z, yaw: 0, vx: 0, vz: 50, yawRate: 0 });
    for (const across of [0, 1.45, 1.6, 1.95]) {
      const front = at(0, 9, 50);
      const rear = at(across, 0, 60);
      carried(front, rear);
      const apart = front.drawn.z - rear.drawn.z;
      expect(touching(plan(0, apart + 0.01), spec, plan(across, 0), spec)).toBeNull();
      expect(touching(plan(0, apart - 0.05), spec, plan(across, 0), spec)).not.toBeNull();
    }
  });
});

describe('a car on the road, the host silent for longer than its arc is good for', () => {
  const track = getLayout('suzuka');
  const at = (arr: ArrayLike<number>, s: number): number => sampleAt(track, arr, s);
  /** On the racing line at the pace of the line, as it is changing there. */
  const onLine = (s: number): Fix => {
    const p = poseAt(track, s, at(track.racingLine, s));
    const speed = at(track.speedProfile, s);
    const next = poseAt(track, s + 1, at(track.racingLine, s + 1));
    const after = poseAt(track, s + 2, at(track.racingLine, s + 2));
    const course = Math.atan2(next.x - p.x, next.z - p.z);
    const turn = angleDiff(course, Math.atan2(after.x - next.x, after.z - next.z)) * speed;
    return fix({ x: p.x, y: p.y, z: p.z, yaw: course, course, speed, accel: (at(track.speedProfile, s + 1) - speed) * speed, turn, spin: turn });
  };

  test('it is taken on along its road at the pace of the line, braking for the corners: all round the lap', () => {
    let far = 0;
    let furthest = 0;
    for (let s = 0; s < track.length; s += 7) {
      const f = onLine(s);
      if (f.speed < 15) continue;
      const p = reach(f, 1.1, roadOf(track));
      let to = s;
      for (let t = 0; t < 1.1; t += 0.001) to += at(track.speedProfile, to) * 0.001;
      const e = dist(p, poseAt(track, to, at(track.racingLine, to)));
      furthest = Math.max(furthest, e);
      if (e > 5) far++;
    }
    // left standing after MAX_CARRY it is 7 to 45 m short
    expect(furthest).toBeLessThan(10);
    expect(far).toBeLessThan(20);
  });

  test('never on the other road where two cross or run side by side: at both edges, all round the lap, with nothing known before', () => {
    let worst = 0;
    for (const side of [-1, 1]) {
      for (let s = 0; s < track.length; s += 5) {
        const lateral = side * (at(track.halfWidth, s) - 1);
        const p: Pose = { ...poseAt(track, s, lateral), speed: at(track.speedProfile, s), course: poseAt(track, s, 0).yaw };
        const to = roadOf(track)(p, 1.25)!;
        const place = projectToTrack(track, to.x, to.z, undefined, to.y);
        const gone = (place.s - s + track.length) % track.length;
        worst = Math.max(worst, gone > 130 ? Infinity : Math.abs(place.lateral) - place.halfWidth);
      }
    }
    expect(worst).toBeLessThan(1.5);
  });

  test('one that starts from the grid goes on; the slower it is, the less it goes: no speed at which it jumps', () => {
    const slowly = (speed: number): number => dist(reach({ ...onLine(0.3 * track.length), speed, accel: 0, turn: 0, spin: 0 }, 1.2, roadOf(track)), onLine(0.3 * track.length));
    // (it stood after MAX_CARRY: 4.8 m)
    expect(slowly(8)).toBeGreaterThan(8);
    for (let v = 1; v < 20; v += 0.1) expect(Math.abs(slowly(v + 0.1) - slowly(v))).toBeLessThan(1);
  });

  test('not a car that is not driving along the road: it stands after MAX_CARRY, as it did', () => {
    const s = 0.3 * track.length;
    const f = onLine(s);
    const beside = poseAt(track, s, at(track.halfWidth, s) + 4);
    const box = poseAt(track, track.pit.entry + 0.6 * (((track.pit.exit - track.pit.entry + track.length) % track.length)), track.pit.laneOffset);
    const others: Fix[] = [
      { ...f, x: beside.x, z: beside.z },
      { ...f, ...box, course: box.yaw, turn: 0, spin: 0, accel: 0, speed: 22 },
      { ...f, yaw: f.yaw + 0.5 },
      { ...f, yaw: f.yaw + 0.6, course: f.course + 0.6 },
      { ...f, speed: 1, accel: 0 },
      { ...f, speed: 0, accel: 0 },
    ];
    expect(projectToTrack(track, box.x, box.z).surface).toBe('pitlane');
    for (const o of others) expect(reach(o, 1.2, roadOf(track))).toEqual(carry(o, MAX_CARRY));
    expect(dist(reach(f, 1.2, roadOf(track)), carry(f, MAX_CARRY))).toBeGreaterThan(10);
  });
});
