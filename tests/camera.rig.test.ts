/**
 * Camera rig driving feel: critically damped springs (no ringing, frame-rate independent), chase distance spring
 * bounded to a few % and only lengthened inside the barrier, a chase view along the road that turns less than a third as
 * far as the car, never leans and takes a blow to the nose without a jerk, in-car head movement fore and aft only
 * (≤ 3 cm / ≤ 1.5°), and a clean snap on teleports.
 */
import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { DEFAULT_SETTINGS } from '../src/core/defaults';
import { G, angleDiff, smoothstep, yawFromDir } from '../src/core/math';
import type { CameraMode, CarRenderState } from '../src/core/types';
import { getLayout } from '../src/data/tracks/index';
import { carDims } from '../src/render/car/dims';
import {
  CHASE_SPRING_MAX,
  CameraRig,
  HEAD_MAX_ANGLE_DEG,
  HEAD_MAX_OFFSET,
  saturate,
  springStep,
  type RigContext,
  type Spring,
} from '../src/render/cameras';
import { TrackFrame } from '../src/render/track/trackFrame';
import { sampleAt } from '../src/track/loop';
import { poseAt } from '../src/track/project';

const DEG = 180 / Math.PI;
const dims = carDims();
const track = getLayout('mirage-sands');
const trackFrame = new TrackFrame(track);

function ctx(withTrack: boolean): RigContext {
  return {
    settings: { ...DEFAULT_SETTINGS, cameraShake: false },
    time: 0,
    dims,
    track: withTrack ? track : null,
    frame: withTrack ? trackFrame : null,
    tvSpots: [],
  };
}

function car(p: Partial<CarRenderState>): CarRenderState {
  return {
    carId: 0,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    pitch: 0,
    roll: 0,
    speed: 0,
    steerAngle: 0,
    wheelSpin: 0,
    throttle: 0,
    brake: 0,
    rpm: 0,
    gear: 1,
    drsOpen: false,
    compound: 'soft',
    rainLight: false,
    limiter: false,
    damage: { frontWing: 0, rearWing: 0 },
    slip: 0,
    lockup: 0,
    impact: 0,
    surface: 'asphalt',
    boost: false,
    visible: true,
    ghost: false,
    ...p,
  };
}

/** Straight-line motion from (x0, z0) along `yaw` with speed v(t); returns per-frame samples. */
interface Run {
  rig: CameraRig;
  c: RigContext;
  state: CarRenderState;
}

function drive(
  run: Run,
  mode: CameraMode,
  duration: number,
  fps: number,
  pose: (t: number) => Partial<CarRenderState>,
  t0 = 0,
  each?: (t: number) => void,
): void {
  const dt = 1 / fps;
  const n = Math.round(duration * fps);
  for (let k = 1; k <= n; k++) {
    const t = t0 + k * dt;
    run.c.time = t;
    run.state = car(pose(t));
    run.rig.update(mode, false, 0, run.state, 16 / 9, dt, run.c);
    each?.(t);
  }
}

/** Horizontal camera → car distance. */
const flatDist = (rig: CameraRig, s: CarRenderState): number => Math.hypot(rig.camera.position.x - s.x, rig.camera.position.z - s.z);
const chaseBase = (speed: number): number => 7 + 0.6 * smoothstep(30, 90, speed);
/** Which way the camera looks (rad, like the yaw of a car). */
const heading = (rig: CameraRig): number => {
  const dir = rig.camera.getWorldDirection(new THREE.Vector3());
  return yawFromDir(dir.x, dir.z);
};
/** How far the horizon leans (degrees). */
const lean = (rig: CameraRig): number => Math.abs(Math.asin(new THREE.Vector3(1, 0, 0).applyQuaternion(rig.camera.quaternion).y)) * DEG;

/** Main straight of mirage-sands: start at sample 0 heading along the track. */
const sx = track.px[0];
const sz = track.pz[0];
const fx = track.tx[0];
const fz = track.tz[0];
const straightYaw = yawFromDir(fx, fz);
/** pose along the straight at distance s(t), speed v(t) */
const along = (s: number, v: number): Partial<CarRenderState> => ({ x: sx + fx * s, z: sz + fz * s, y: track.py[0], yaw: straightYaw, speed: v });

/** Speed profile with constant acceleration `a` from v0 (clamped ≥ 0) and its distance. */
const kin = (v0: number, a: number, t: number): { v: number; s: number } => ({ v: Math.max(0, v0 + a * t), s: v0 * t + 0.5 * a * t * t });

describe('springs and shaping', () => {
  test('critically damped step response rises monotonically and never overshoots', () => {
    const s: Spring = { x: 0, v: 0 };
    let prev = 0;
    for (let i = 0; i < 240; i++) {
      springStep(s, 1, 6, 1 / 60);
      expect(s.x).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(s.x).toBeLessThanOrEqual(1 + 1e-12);
      prev = s.x;
    }
    expect(s.x).toBeGreaterThan(0.999);
  });

  test('spring steps are frame-rate independent for a held target', () => {
    const a: Spring = { x: 0, v: 0 };
    const b: Spring = { x: 0, v: 0 };
    for (let i = 0; i < 15; i++) springStep(a, 1, 6, 1 / 30);
    for (let i = 0; i < 72; i++) springStep(b, 1, 6, 1 / 144);
    expect(Math.abs(a.x - b.x)).toBeLessThan(1e-9);
    expect(Math.abs(a.v - b.v)).toBeLessThan(1e-9);
  });

  test('bad inputs leave the spring untouched; saturation never exceeds its max', () => {
    const s: Spring = { x: 0.3, v: 0.1 };
    springStep(s, Number.NaN, 6, 1 / 60);
    springStep(s, 1, 6, 0);
    springStep(s, 1, 6, -1);
    expect(s).toEqual({ x: 0.3, v: 0.1 });
    expect(Math.abs(saturate(1e9, 1, 0.05))).toBeLessThanOrEqual(0.05);
    expect(saturate(-1e9, 1, 0.05)).toBeGreaterThanOrEqual(-0.05);
    expect(saturate(0.001, 0.02, 0.05)).toBeCloseTo(0.00002, 8);
    expect(saturate(Number.NaN, 1, 1)).toBe(0);
  });
});

describe('chase camera', () => {
  test('hard braking pulls the camera in by a few %, and it settles back without oscillating', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    // 1 s cruise at 80 m/s, 1.2 s of 4 g braking, then 2 s cruise
    drive(run, 'chase', 1, 60, (t) => along(80 * t, 80));
    expect(flatDist(run.rig, run.state)).toBeCloseTo(chaseBase(80), 6);
    let minRatio = 1;
    drive(run, 'chase', 1.2, 60, (t) => {
      const k = kin(80, -4 * G, t - 1);
      return along(80 + k.s, k.v);
    }, 1, () => {
      minRatio = Math.min(minRatio, flatDist(run.rig, run.state) / chaseBase(run.state.speed));
    });
    expect(minRatio).toBeLessThan(1 - 0.02);
    expect(minRatio).toBeGreaterThanOrEqual(1 - CHASE_SPRING_MAX - 1e-9);
    const end = kin(80, -4 * G, 1.2);
    let prevOffset = -Infinity;
    drive(run, 'chase', 2, 60, (t) => along(80 + end.s + end.v * (t - 2.2), end.v), 2.2, () => {
      const offset = flatDist(run.rig, run.state) - chaseBase(run.state.speed);
      expect(offset).toBeLessThanOrEqual(1e-9); // never swings past the rest distance
      expect(offset).toBeGreaterThanOrEqual(prevOffset - 1e-9); // monotonic return
      prevOffset = offset;
    });
    expect(Math.abs(prevOffset)).toBeLessThan(0.01);
  });

  test('hard acceleration lets the car pull away a little (inside the barrier)', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    let maxRatio = 0;
    drive(run, 'chase', 1.5, 60, (t) => {
      const k = kin(20, 1.4 * G, t);
      return along(k.s, k.v);
    }, 0, () => {
      maxRatio = Math.max(maxRatio, flatDist(run.rig, run.state) / chaseBase(run.state.speed));
    });
    expect(maxRatio).toBeGreaterThan(1.01);
    expect(maxRatio).toBeLessThanOrEqual(1 + CHASE_SPRING_MAX + 1e-9);
  });

  test('the distance never grows when the camera would end up beyond the barrier', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    // car parked 1 m inside the right barrier, nose pointing across the track to the left: the camera sits outside the
    // wall. Only the reported speed rises (the g estimate uses speed, not position), so the geometry stays put.
    const lat = trackFrame.barrierR[0] - 1;
    const x0 = sx + track.rx[0] * lat;
    const z0 = sz + track.rz[0] * lat;
    const yaw = yawFromDir(-track.rx[0], -track.rz[0]);
    let maxRatio = 0;
    drive(run, 'chase', 1.2, 60, (t) => ({ x: x0, z: z0, yaw, speed: kin(5, 1.4 * G, t).v }), 0, () => {
      maxRatio = Math.max(maxRatio, flatDist(run.rig, run.state) / chaseBase(run.state.speed));
    });
    expect(maxRatio).toBeLessThanOrEqual(1 + 1e-9);
  });

  test('near the barrier the extension is limited to the room left (continuous, no pop)', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    // straight behind the car the camera would rest 0.1 m inside the barrier + 0.4 m margin; speed stays < 30 m/s so the rest distance is 7 m
    const lat = trackFrame.barrierR[0] - 0.4 - 0.1 - 7;
    const x0 = sx + track.rx[0] * lat;
    const z0 = sz + track.rz[0] * lat;
    const yaw = yawFromDir(-track.rx[0], -track.rz[0]);
    let maxExt = 0;
    let maxStep = 0;
    let prev = 7;
    drive(run, 'chase', 1.2, 60, (t) => ({ x: x0, z: z0, yaw, speed: kin(5, 1.4 * G, t).v }), 0, () => {
      const d = flatDist(run.rig, run.state);
      maxExt = Math.max(maxExt, d - 7);
      maxStep = Math.max(maxStep, Math.abs(d - prev));
      prev = d;
      const { index, lateral } = trackFrame.nearest(run.rig.camera.position.x, run.rig.camera.position.z);
      expect(trackFrame.barrierAt(index, lateral) - lateral).toBeGreaterThanOrEqual(0.4 - 1e-6);
    });
    expect(maxExt).toBeGreaterThan(0.05);
    expect(maxStep).toBeLessThan(0.02);
  });

  test('without a track frame the distance is never lengthened', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
    let maxRatio = 0;
    drive(run, 'chase', 1.5, 60, (t) => {
      const k = kin(20, 1.4 * G, t);
      return { z: k.s, speed: k.v };
    }, 0, () => {
      maxRatio = Math.max(maxRatio, flatDist(run.rig, run.state) / chaseBase(run.state.speed));
    });
    expect(maxRatio).toBeLessThanOrEqual(1 + 1e-9);
  });

  test('frame-rate independent: 30 fps and 144 fps give the same distance', () => {
    const at = (fps: number): number => {
      const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
      drive(run, 'chase', 1, fps, (t) => {
        const k = kin(80, -4 * G, t);
        return { z: k.s, speed: k.v };
      });
      return flatDist(run.rig, run.state);
    };
    expect(Math.abs(at(30) - at(144))).toBeLessThan(0.002);
  });

  test('the view turns into a bend before the car does', () => {
    const line = (s: number) => poseAt(track, s, sampleAt(track, track.racingLine, s));
    let bends = 0;
    for (let s = 0; s < track.length; s += 10) {
      const bend = sampleAt(track, track.curvature, s + 30);
      if (Math.abs(bend) < 0.005) continue;
      const { x, y, z } = line(s), from = line(s - 1), to = line(s + 1), yaw = yawFromDir(to.x - from.x, to.z - from.z);
      const rig = new CameraRig();
      rig.update('chase', false, 0, car({ x, y, z, yaw, speed: 50 }), 16 / 9, 1 / 60, ctx(true));
      // turning right = yaw decreasing
      expect(angleDiff(heading(rig), yaw) * Math.sign(bend)).toBeGreaterThan(0);
      bends++;
    }
    expect(bends).toBeGreaterThan(50);
  });

  /** A car that goes down the main straight with its nose turned by `turn(t)` (rad), some pictures late: how far that turns the world, against a car that goes straight on. */
  function turned(mode: CameraMode, duration: number, turn: (t: number) => number, each: (t: number, world: number) => void): void {
    const [there, straightOn] = [0, 1].map((): Run => ({ rig: new CameraRig(), c: ctx(true), state: car({}) }));
    for (let k = 0, t = 0; t < duration; k++) {
      const dt = k % 7 === 6 ? 1 / 30 : 1 / 60;
      t += dt;
      for (const run of [there, straightOn]) {
        run.c.time = t;
        run.rig.update(mode, false, 0, car({ ...along(50 * t, 50), yaw: straightYaw + (run === there ? turn(t) : 0) }), 16 / 9, dt, run.c);
        expect(lean(run.rig)).toBeLessThan(1e-6);
      }
      each(t, angleDiff(heading(straightOn.rig), heading(there.rig)));
    }
  }

  for (const mode of ['chase', 'chaseFar'] as const) {
    test(`${mode}: left, right, left, right turns the world less than a third as far as the car, in the same picture, and stops with it`, () => {
      turned(mode, 3, (t) => (t < 2 ? 0.05 * Math.sin(3 * Math.PI * t) : 0), (t, world) => {
        const nose = t < 2 ? 0.05 * Math.sin(3 * Math.PI * t) : 0;
        expect(Math.abs(world - 0.3 * nose)).toBeLessThan(0.0005);
      });
    });
  }

  test('a slide shows at once: the car turns in the picture with its first degree', () => {
    turned('chase', 0.3, (t) => 0.5 * t, (t, world) => {
      expect(0.5 * t - world).toBeGreaterThan(0.65 * 0.5 * t);
    });
  });

  test('in a spin the view goes round with the car: never far behind it, never much faster', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    let before: number | undefined;
    drive(run, 'chase', 2, 60, (t) => ({ ...along(30 * t, 30), yaw: straightYaw - 5 * t }), 0, () => {
      expect(Math.abs(angleDiff(heading(run.rig), run.state.yaw)) * DEG).toBeLessThan(15);
      if (before !== undefined) expect(Math.abs(angleDiff(before, heading(run.rig))) * 60).toBeLessThan(1.25 * 5);
      before = heading(run.rig);
    });
  });

  /** Evenly 30, 60 and 120 pictures a second, and 60 with every seventh late. */
  const rhythms = [() => 1 / 30, () => 1 / 60, () => 1 / 120, (k: number) => (k % 7 === 6 ? 1 / 30 : 1 / 60)];
  /**
   * A car goes down the main straight at `speed`, and at 1 s something turns its nose by `turn(t)` (rad, `t` seconds after it), in every rhythm.
   * The picture never changes how fast it turns by more than 45 degrees a second from one picture to the next; the car
   * is seen turned at once; and the view comes round to where a camera that cuts there has it, is there after `quiet` seconds, and never past it.
   */
  function knocked(speed: number, turn: (t: number) => number, quiet: number): void {
    for (const rhythm of rhythms) {
      const c = ctx(true), rig = new CameraRig(), seen: { t: number; nose: number; view: number; there: number }[] = [];
      let before = straightYaw, rate = 0, jerk = 0;
      for (let k = 0, t = 0; t < 2.5; k++) {
        const dt = rhythm(k), cut = new CameraRig();
        c.time = t += dt;
        const nose = t < 1 ? 0 : turn(t - 1);
        for (const r of [rig, cut]) r.update('chase', false, 0, car({ ...along(speed * t, speed), yaw: straightYaw + nose }), 16 / 9, dt, c);
        const now = angleDiff(before, heading(rig)) / dt;
        if (k > 1) jerk = Math.max(jerk, Math.abs(now - rate) * DEG);
        rate = now;
        before = heading(rig);
        seen.push({ t: t - 1, nose, view: angleDiff(straightYaw, before), there: angleDiff(straightYaw, heading(cut)) });
      }
      expect(jerk).toBeLessThan(45);
      for (const { t, nose, view, there } of seen) {
        if (t > 0.001 && t < 0.05) expect(nose - view).toBeGreaterThan(0.6 * nose);
        expect(there - view).toBeGreaterThan(-0.0005);
        if (t > quiet) expect(there - view).toBeLessThan(0.002);
      }
    }
  }

  for (const [pace, speed] of [['at speed', 40], ['at walking pace', 2]] as const) {
    test(`a blow to the nose ${pace}: the car turns in the picture, the view after it without a jerk and never past`, () => {
      knocked(speed, (t) => 0.5 * (1 - Math.exp(-8 * t)), 0.5);
    });
  }

  test('a correction from the host stands the car round in one picture: the view comes after it without a jerk and never past', () => {
    knocked(40, () => 0.3, 0.3);
  });

  test('while time stands the view goes with a car that is put somewhere else', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    drive(run, 'chase', 0.5, 60, (t) => along(30 * t, 30));
    const cut = new CameraRig();
    for (const rig of [run.rig, cut]) rig.update('chase', false, 0, car({ ...along(20, 30), yaw: straightYaw + 0.3 }), 16 / 9, 0, run.c);
    expect(Math.abs(angleDiff(heading(cut), heading(run.rig)))).toBeLessThan(1e-9);
  });

  test('across the infield of a hairpin the nearest road is suddenly the other leg: the view turns to it and does not jump', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    const from = poseAt(track, 580, 0), to = poseAt(track, 670, 0), way = yawFromDir(to.x - from.x, to.z - from.z), far = Math.hypot(to.x - from.x, to.z - from.z);
    let before: number | undefined, most = 0;
    drive(run, 'chase', far / 20, 60, (t) => ({ x: from.x + Math.sin(way) * 20 * t, y: from.y, z: from.z + Math.cos(way) * 20 * t, yaw: way, speed: 20 }), 0, () => {
      if (before !== undefined) most = Math.max(most, Math.abs(angleDiff(before, heading(run.rig))) * 60);
      before = heading(run.rig);
    });
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThan(2.001);
  });

  test('a car off its wheels is watched from where the view was; back on them the view turns behind it without a jump', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    drive(run, 'chase', 0.5, 60, (t) => along(30 * t, 30));
    const kept = heading(run.rig);
    drive(run, 'chase', 1, 60, (t) => ({ ...along(30 * t, 30), y: track.py[0] + 1, yaw: straightYaw + 3 * (t - 0.5), lift: 1 }), 0.5);
    expect(Math.abs(angleDiff(kept, heading(run.rig)))).toBeLessThan(1e-6);
    let before = kept;
    drive(run, 'chase', 2, 60, () => ({ ...along(45, 0), yaw: straightYaw + 3 }), 1.5, () => {
      expect(Math.abs(angleDiff(before, heading(run.rig)))).toBeLessThan(2 / 60 + 1e-6);
      before = heading(run.rig);
    });
    expect(Math.abs(angleDiff(before, straightYaw + 3))).toBeLessThan(1e-6);
  });

  test('a car that stands is seen straight from behind, however it stands to the road', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    drive(run, 'chase', 0.5, 60, () => ({ ...along(0, 0), yaw: straightYaw + 0.6 }));
    expect(Math.abs(angleDiff(heading(run.rig), straightYaw + 0.6))).toBeLessThan(1e-6);
  });

  test('the horizon stays level however hard the car turns', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    drive(run, 'chase', 2, 60, (t) => ({ ...along(80 * t, 80), yaw: straightYaw - 1.5 * t, roll: 0.03 }), 0, () => {
      expect(lean(run.rig)).toBeLessThan(1e-6);
    });
  });

  test('a late picture does not jolt the view: straight on at a steady speed it stands still', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
    const dir = new THREE.Vector3(), before = new THREE.Vector3();
    let t = 0, worst = 0;
    for (let k = 0; k < 240; k++) {
      const dt = k % 7 === 0 ? 1 / 30 : 1 / 60;
      t += dt;
      run.c.time = t;
      run.rig.update('chase', false, 0, car({ z: 80 * t, y: 4 * t, speed: 80 }), 16 / 9, dt, run.c);
      run.rig.camera.getWorldDirection(dir);
      if (t > 2) worst = Math.max(worst, dir.angleTo(before) * DEG);
      before.copy(dir);
    }
    expect(worst).toBeLessThan(0.005);
  });

  test('teleports snap cleanly: rest distance, no roll', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
    drive(run, 'chase', 1, 60, (t) => {
      const k = kin(80, -4 * G, t);
      return { z: k.s, yaw: -0.6 * t, speed: k.v };
    });
    expect(flatDist(run.rig, run.state)).toBeLessThan(chaseBase(run.state.speed) - 0.05);
    run.c.time += 1 / 60;
    run.state = car({ x: 500, z: 500, yaw: 1, speed: 30 });
    run.rig.update('chase', false, 0, run.state, 16 / 9, 1 / 60, run.c);
    expect(flatDist(run.rig, run.state)).toBeCloseTo(chaseBase(30), 9);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(run.rig.camera.quaternion);
    expect(Math.abs(right.y)).toBeLessThan(1e-9);
  });
});

describe('in-car cameras', () => {
  /** Eye position with no head movement for a car at the origin, yaw 0. */
  const restEye = (mode: CameraMode): THREE.Vector3 => (mode === 'cockpit' ? new THREE.Vector3(0, dims.eyeY, dims.eyeZ) : new THREE.Vector3(0, 1.2, -0.62));

  for (const mode of ['cockpit', 'tcam'] as const) {
    test(`${mode}: head moves ≤ 3 cm and nods ≤ 1.5° under extreme g, and neither moves nor tilts sideways`, () => {
      const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
      let maxOffset = 0;
      let maxPitch = 0;
      let maxSide = 0;
      let maxRoll = 0;
      // 6 g braking while rotating hard to the right; the car is re-centred so only the head offset remains
      drive(run, mode, 1.5, 60, (t) => ({ speed: Math.max(0, 90 - 6 * G * t), yaw: -1.2 * t }), 0, () => {
        const yaw = run.state.yaw;
        const local = run.rig.camera.position.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
        maxOffset = Math.max(maxOffset, local.distanceTo(restEye(mode)));
        maxSide = Math.max(maxSide, Math.abs(local.x));
        const q = run.rig.camera.quaternion.clone().premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw));
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
        const restPitch = mode === 'cockpit' ? Math.atan2(-0.12, 12 - dims.eyeZ) : Math.atan2(0.95 - 1.2, 14 + 0.62);
        maxPitch = Math.max(maxPitch, Math.abs(Math.asin(fwd.y) - restPitch) * DEG);
        maxRoll = Math.max(maxRoll, Math.abs(Math.asin(right.y)) * DEG);
      });
      expect(maxOffset).toBeGreaterThan(0.01);
      expect(maxOffset).toBeLessThanOrEqual(HEAD_MAX_OFFSET + 0.002);
      expect(maxPitch).toBeGreaterThan(0.5);
      expect(maxPitch).toBeLessThanOrEqual(HEAD_MAX_ANGLE_DEG + 0.05);
      expect(maxSide).toBeLessThan(1e-9);
      expect(maxRoll).toBeLessThan(1e-6);
    });
  }

  test('cockpit head goes forward under braking (along the nose)', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
    drive(run, 'cockpit', 1, 60, (t) => ({ speed: Math.max(0, 90 - 4 * G * t) }));
    expect(run.rig.camera.position.z).toBeGreaterThan(dims.eyeZ + 0.01);
  });

  test('nose camera has no head movement', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
    drive(run, 'nose', 0.5, 60, () => ({ speed: 50 }));
    const rest = run.rig.camera.position.clone();
    drive(run, 'nose', 1, 60, (t) => ({ speed: Math.max(0, 50 - 5 * G * (t - 0.5)) }), 0.5);
    expect(run.rig.camera.position.distanceTo(rest)).toBeLessThan(1e-9);
  });
});

test('with less motion the view neither shakes nor goes forward and back nor widens', () => {
  for (const mode of ['chase', 'cockpit'] as const) {
    const braking = (calm: boolean) => {
      const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
      // (the shake is on where it must do nothing)
      run.c.settings = { ...DEFAULT_SETTINGS, cameraShake: calm, reduceMotion: calm };
      drive(run, mode, 1, 60, (t) => ({ z: kin(90, -3 * G, t).s, speed: kin(90, -3 * G, t).v, surface: 'kerb' }));
      const rest = mode === 'chase' ? -chaseBase(run.state.speed) : dims.eyeZ;
      return [Math.abs(run.rig.camera.position.z - run.state.z - rest), run.rig.camera.fov];
    };
    const [moved, wide] = braking(false), [still, narrow] = braking(true);
    expect(moved).toBeGreaterThan(.01);
    expect(still).toBeLessThan(1e-9);
    expect(wide).toBeGreaterThan(narrow + 1);
  }
});
