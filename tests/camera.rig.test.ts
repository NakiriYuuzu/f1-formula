/**
 * Camera rig driving feel: critically damped springs (no ringing, frame-rate independent), chase distance spring
 * bounded to a few % and only lengthened inside the barrier, a chase view that swings round behind the car after it has
 * turned, looks into the corner and rolls ≤ 2°, in-car head movement fore and aft only (≤ 3 cm / ≤ 1.5°), and a clean snap
 * on teleports.
 */
import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { ONLINE_MAX_BACKLOG, ONLINE_MAX_FRAME_DT, ONLINE_MAX_SUBSTEPS, FixedStepClock, clampFrameDt } from '../src/app/clock';
import { DEFAULT_SETTINGS, SIM_DT } from '../src/core/defaults';
import { G, angleDiff, clamp, smoothstep, yawFromDir } from '../src/core/math';
import type { CameraMode, CarRenderState } from '../src/core/types';
import { getLayout } from '../src/data/tracks/index';
import { carDims } from '../src/render/car/dims';
import {
  CHASE_LOOK_AHEAD_MAX_DEG,
  CHASE_LOOK_AHEAD_STEER_MIX,
  CHASE_ROLL_MAX_DEG,
  CHASE_SPRING_MAX,
  CameraRig,
  HEAD_MAX_ANGLE_DEG,
  HEAD_MAX_OFFSET,
  lookAheadSignal,
  saturate,
  springStep,
  type RigContext,
  type Spring,
} from '../src/render/cameras';
import { TrackFrame } from '../src/render/track/trackFrame';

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

  test('look-ahead signal: + when turning right (yaw rate < 0), bounded, silent when stopped', () => {
    expect(lookAheadSignal(-0.5, 0, 40)).toBeGreaterThan(0);
    expect(lookAheadSignal(0.5, 0, 40)).toBeLessThan(0);
    expect(lookAheadSignal(0, 0.1, 40)).toBeGreaterThan(0);
    expect(Math.abs(lookAheadSignal(-50, 5, 90))).toBeLessThanOrEqual(1);
    expect(lookAheadSignal(-0.5, 0.3, 0)).toBe(0);
    expect(lookAheadSignal(Number.NaN, Number.NaN, 40)).toBe(0);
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

  test('look-ahead turns the view toward the steered side', () => {
    const heading = (steer: number): number => {
      const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
      drive(run, 'chase', 3, 60, (t) => ({ z: 40 * t, speed: 40, steerAngle: steer }));
      const dir = run.rig.camera.getWorldDirection(new THREE.Vector3());
      return Math.atan2(dir.x, dir.z) * DEG;
    };
    const straight = heading(0);
    const right = heading(0.3);
    const left = heading(-0.3);
    // turning right = yaw decreasing; only the steer share of the look-ahead acts on a straight path
    const expected = CHASE_LOOK_AHEAD_MAX_DEG * CHASE_LOOK_AHEAD_STEER_MIX;
    expect(straight - right).toBeGreaterThan(expected * 0.8);
    expect(straight - right).toBeLessThan(expected * 1.3);
    expect(left - straight).toBeCloseTo(straight - right, 6);
  });

  test('roll from lateral g leans outward and stays within 2°', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
    // violent right-hand rotation at speed (spin-like): the g estimate saturates
    let maxRoll = 0;
    drive(run, 'chase', 2, 60, (t) => ({ x: 0, z: 80 * t, yaw: -1.5 * t, speed: 80 }), 0, () => {
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(run.rig.camera.quaternion);
      maxRoll = Math.max(maxRoll, Math.abs(Math.asin(right.y) * DEG));
    });
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(run.rig.camera.quaternion);
    expect(right.y).toBeGreaterThan(0); // right turn: camera's right side up, left side down (outward lean)
    expect(maxRoll).toBeGreaterThan(1);
    expect(maxRoll).toBeLessThanOrEqual(CHASE_ROLL_MAX_DEG + 1e-6);
  });

  /**
   * A car at 50 m/s that goes where its nose points, turned by `turn(t)` (rad), every seventh picture late: how far the view
   * has turned in every picture.
   */
  function turned(mode: CameraMode, duration: number, turn: (t: number) => number, each: (t: number, nose: number, view: number, dt: number) => void): void {
    const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
    for (let k = 0, t = 0, x = 0, z = 0; t < duration; k++) {
      const dt = k % 7 === 6 ? 1 / 30 : 1 / 60;
      for (let i = 0; i < 20; i++) {
        t += dt / 20;
        x += (Math.sin(turn(t)) * 50 * dt) / 20;
        z += (Math.cos(turn(t)) * 50 * dt) / 20;
      }
      run.c.time = t;
      run.rig.update(mode, false, 0, car({ x, z, yaw: turn(t), speed: 50 }), 16 / 9, dt, run.c);
      each(t, turn(t), heading(run.rig), dt);
    }
  }

  for (const [mode, behind] of [['chase', 0.5], ['chaseFar', 0.7]] as const) {
    test(`${mode}: a key shows at once as the car turning in the picture, and the view comes round behind it`, () => {
      // 6 degrees in a fifth of a second
      turned(mode, 2, (t) => 0.5 * clamp(t - 0.5, 0, 0.2), (t, nose, view) => {
        if (t > 0.5 && t < 0.6) expect(view).toBeLessThan(0.6 * nose);
        if (t > 0.5 + behind) expect(view).toBeGreaterThan(0.95 * nose);
        expect(view).toBeLessThan(nose + 0.005);
      });
    });
  }

  test('in a steady bend the camera is as far behind the turning as in the original game', () => {
    for (const [mode, rate] of [['chase', 6.5], ['chaseFar', 5]] as const) {
      const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
      // (a circle of 100 m)
      drive(run, mode, 3, 60, (t) => ({ x: 100 - 100 * Math.cos(0.5 * t), z: 100 * Math.sin(0.5 * t), yaw: 0.5 * t, speed: 50 }));
      const { x, z } = run.rig.camera.position;
      expect(angleDiff(yawFromDir(run.state.x - x, run.state.z - z), run.state.yaw)).toBeCloseTo(0.5 / rate, 3);
    }
  });

  test('the car stands in the picture where it stood in the original game', () => {
    // measured in the original game, 120 pictures a second: m behind the car, to its right and above it, then degrees that the
    // view is turned from the nose, that it looks up and that the horizon leans
    const original = {
      chase: { 1.5: [7.12, -0.36, 2.2, 1.4, -7.3, 0.74], 2.5: [7.29, -0.35, 1.83, 1, -6.7, 1.06], 3: [7.38, 0.25, 1.81, -1.4, -6.8, -0.53], 4.5: [7.53, 0.28, 2.2, -1, -8.6, -1.05] },
      chaseFar: { 1.5: [11.11, -0.7, 3.6, 2, -9.5, 0.73], 2.5: [11.28, -0.72, 3.23, 1.7, -9.2, 1.06], 3: [11.38, 0.45, 3.21, -1.7, -9.3, -0.52], 4.5: [11.52, 0.56, 3.6, -1.5, -10.5, -1.05] },
    };
    for (const mode of ['chase', 'chaseFar'] as const) {
      const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
      let x = 0, y = 0, z = 0, yaw = 0.5;
      // faster and faster through a left-hand and a right-hand bend, up a slope of 6 % from 2 to 3 s
      const pose = (t: number): Partial<CarRenderState> => {
        const speed = 30 + 12 * Math.min(t, 4), rate = t <= 1 ? 0 : t < 2.5 ? -0.35 : 0.25;
        yaw += rate / 120;
        x += (Math.sin(yaw) * speed) / 120;
        z += (Math.cos(yaw) * speed) / 120;
        if (t > 2 && t < 3) y += (0.06 * speed) / 120;
        return { x, y, z, yaw, speed, steerAngle: (-rate * 3.4) / speed };
      };
      run.rig.update(mode, false, 0, car({ yaw, speed: 30 }), 16 / 9, 0, run.c);
      drive(run, mode, 4.6, 120, pose, 0, (t) => {
        const known = Object.entries(original[mode]).find(([at]) => Math.abs(Number(at) - t) < 0.004)?.[1];
        if (!known) return;
        const { camera } = run.rig, dx = camera.position.x - x, dz = camera.position.z - z;
        const seen = [
          -(dx * Math.sin(yaw) + dz * Math.cos(yaw)), dx * Math.cos(yaw) - dz * Math.sin(yaw), camera.position.y - y, angleDiff(yaw, heading(run.rig)) * DEG,
          Math.asin(camera.getWorldDirection(new THREE.Vector3()).y) * DEG, Math.asin(new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).y) * DEG,
        ];
        seen.forEach((value, i) => expect({ mode, t, i, off: Math.abs(value - known[i]!) < (i < 3 ? 0.03 : 0.4) }).toEqual({ mode, t, i, off: true }));
      });
    }
  });

  test('an online session that makes up for a stall takes the car far in one picture: the view stands still behind it', () => {
    for (const hz of [60, 120]) {
      for (const stall of [0.1, 0.2, 0.35]) {
        for (const mode of ['chase', 'chaseFar', 'tv'] as const) {
          const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
          const clock = new FixedStepClock(SIM_DT, ONLINE_MAX_SUBSTEPS, { maxFrameDt: ONLINE_MAX_FRAME_DT, maxBacklog: ONLINE_MAX_BACKLOG });
          const dir = new THREE.Vector3(), rest = new THREE.Vector3();
          for (let k = 0, steps = 0; k < 3 * hz; k++) {
            const raw = k === 2 * hz ? stall : 1 / hz;
            steps += clock.advance(raw);
            run.c.time = steps * SIM_DT + clock.pending;
            run.rig.update(mode, false, 0, car({ z: 80 * run.c.time, y: 8 * run.c.time, speed: 80 }), 16 / 9, clampFrameDt(raw), run.c);
            run.rig.camera.getWorldDirection(dir);
            if (k < 2 * hz) rest.copy(dir);
            else expect(dir.angleTo(rest) * DEG, `${mode} ${hz} Hz ${stall} s`).toBeLessThan(0.05);
          }
        }
      }
    }
  });

  test('a replay shows what the race did, in slow motion and at four times the speed', () => {
    const seen = (times: number): THREE.Vector3 => {
      const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
      const pose = (t: number): Partial<CarRenderState> => ({ x: 100 - 100 * Math.cos(0.5 * t), z: 100 * Math.sin(0.5 * t), yaw: 0.5 * t, speed: 50 });
      for (let t = 0; t < 3; ) {
        t += times / 60;
        run.c.time = t;
        run.state = car(pose(t));
        run.rig.update('chase', false, 0, run.state, 16 / 9, 1 / 60, run.c);
      }
      // where the camera hangs, seen from the car
      return run.rig.camera.position.clone().sub(new THREE.Vector3(run.state.x, 0, run.state.z)).applyAxisAngle(new THREE.Vector3(0, 1, 0), -run.state.yaw);
    };
    const race = seen(1);
    for (const times of [0.25, 4]) expect(seen(times).distanceTo(race)).toBeLessThan(0.02);
  });

  test('the own car of a guest goes at its own time while that of the picture runs now slower, now faster: the view goes with the car', () => {
    const seen = (rate: (t: number) => number): THREE.Vector3[] => {
      const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) }, out: THREE.Vector3[] = [];
      for (let k = 0; k < 360; k++) {
        const t = k / 120;
        run.c.time += rate(t) / 120;
        run.rig.update('chase', false, 0, car({ z: 60 * t, y: 5 * t, speed: 60 }), 16 / 9, 1 / 120, run.c);
        out.push(run.rig.camera.getWorldDirection(new THREE.Vector3()));
      }
      return out;
    };
    const even = seen(() => 1), other = seen((t) => (t > 1 ? 1 + 0.4 * Math.sin(3 * t) : 1));
    for (let k = 0; k < even.length; k++) expect(even[k]!.angleTo(other[k]!) * DEG).toBeLessThan(0.01);
  });

  test('a car that a wall takes the speed of in a bend does not pull the view round in one picture', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
    for (let k = 0, x = 0, z = 0, yaw = 0, before = 0; k < 360; k++) {
      const speed = k < 240 ? 60 : 6;
      // (what it went since the last picture it went before it was hit)
      const went = (k <= 240 ? 60 : 6) / 120;
      if (k > 0 && k <= 240) yaw += 0.8 / 120;
      x += went * Math.sin(yaw);
      z += went * Math.cos(yaw);
      run.c.time = k / 120;
      run.rig.update('chase', false, 0, car({ x, z, yaw, speed }), 16 / 9, 1 / 120, run.c);
      const view = heading(run.rig);
      if (k > 0) expect(angleDiff(before, view)).toBeLessThan(0.02);
      before = view;
    }
  });

  test('late pictures do not jolt a view that turns: in a bend it goes round as evenly as the car', () => {
    let before = 0;
    turned('chase', 4, (t) => 0.5 * t, (t, _, view, dt) => {
      if (t > 3) expect(angleDiff(before, view) / dt).toBeWithin(0.495, 0.505);
      before = view;
    });
  });

  test('in a spin the view goes round after the car, a tenth of a turn behind it and never faster', () => {
    let before = 0;
    turned('chase', 2, (t) => -5 * t, (t, nose, view, dt) => {
      const behind = angleDiff(nose, view);
      expect(behind).toBeWithin(-0.001, 0.65);
      if (t > 1) expect(behind).toBeGreaterThan(0.5);
      expect(angleDiff(view, before)).toBeLessThan(5.05 * dt);
      before = view;
    });
  });

  test('a car off its wheels is watched from where the view was; back on them the view comes round behind it, and never past', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    drive(run, 'chase', 0.5, 60, (t) => along(30 * t, 30));
    const kept = heading(run.rig);
    drive(run, 'chase', 1, 60, (t) => ({ ...along(30 * t, 30), y: track.py[0] + 1, yaw: straightYaw + 3 * (t - 0.5), lift: 1 }), 0.5);
    expect(Math.abs(angleDiff(kept, heading(run.rig)))).toBeLessThan(0.03);
    let left = 3, fastest = 0;
    drive(run, 'chase', 1.5, 60, () => ({ ...along(45, 0), yaw: straightYaw + 3 }), 1.5, () => {
      const now = angleDiff(heading(run.rig), straightYaw + 3);
      expect(now).toBeGreaterThan(-0.001);
      expect(now).toBeLessThan(left + 0.001);
      fastest = Math.max(fastest, (left - now) * 60);
      left = now;
    });
    // it comes down turned right round: the view takes that up by degrees, as fast as it goes round after a spin (rad/s)
    expect(fastest).toBeLessThan(7);
    expect(left).toBeLessThan(0.02);
  });

  test('taken back to before a flight, the view is that of a race without one', () => {
    const [flown, fresh] = [0, 1].map((): Run => ({ rig: new CameraRig(), c: ctx(true), state: car({}) }));
    drive(flown, 'chase', 0.5, 60, (t) => ({ ...along(30 * t, 30), y: track.py[0] + 1, yaw: straightYaw + 3 * t, lift: 1 }));
    flown.rig.reset();
    for (const run of [flown, fresh]) drive(run, 'chase', 0.3, 60, (t) => ({ ...along(30 * t, 30), yaw: straightYaw + 0.5 * (t - 0.5) }), 0.5);
    expect(flown.rig.camera.position.distanceTo(fresh.rig.camera.position)).toBeLessThan(1e-6);
    expect(flown.rig.camera.quaternion.angleTo(fresh.rig.camera.quaternion)).toBeLessThan(1e-6);
  });

  test('a car that lifts off at speed stays in the middle of the picture', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
    drive(run, 'chase', 1, 60, (t) => ({ z: 80 * t, speed: 80 }));
    drive(run, 'chase', 2, 60, (t) => ({ z: 80 + kin(80, -8, t - 1).s, speed: kin(80, -8, t - 1).v, yaw: 6 * (t - 1), y: 1, lift: 1 }), 1, () => {
      const { x, y } = new THREE.Vector3(run.state.x, 1.5, run.state.z).project(run.rig.camera);
      expect(Math.hypot(x, y)).toBeLessThan(0.15);
    });
  });

  test('a car that stands is seen straight from behind, however it stands to the road', () => {
    const run: Run = { rig: new CameraRig(), c: ctx(true), state: car({}) };
    drive(run, 'chase', 0.5, 60, () => ({ ...along(0, 0), yaw: straightYaw + 0.6 }));
    expect(Math.abs(angleDiff(heading(run.rig), straightYaw + 0.6))).toBeLessThan(1e-6);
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

test('with less motion the view neither leans nor looks into a bend', () => {
  const bend = (reduceMotion: boolean) => {
    const run: Run = { rig: new CameraRig(), c: ctx(false), state: car({}) };
    run.c.settings = { ...DEFAULT_SETTINGS, cameraShake: false, reduceMotion };
    drive(run, 'chase', 3, 60, (t) => ({ x: 100 - 100 * Math.cos(0.5 * t), z: 100 * Math.sin(0.5 * t), yaw: 0.5 * t, speed: 50, steerAngle: -0.05 }));
    return { lean: lean(run.rig), into: heading(run.rig) };
  };
  const full = bend(false), calm = bend(true);
  expect(full.lean).toBeGreaterThan(0.5);
  expect(calm.lean).toBeLessThan(1e-6);
  expect(angleDiff(calm.into, full.into) * DEG).toBeGreaterThan(1);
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
