import { Euler, Quaternion, Vector3, type PerspectiveCamera } from 'three';
import { clamp, smoothstep } from '../core/math';
import type { CameraMode, CarRenderState } from '../core/types';
import { harmOf, PUNCTURE } from './car/pieces';
import { WHEEL_RADIUS } from './contract';

/** How far a camera moves (m) and turns (rad): bolted to the car, and following behind it. */
interface Swing { move: number; turn: number }
interface Feel { speed: Swing; kerb: Swing; rough: Swing; flat: Swing; hit: Swing }
const ONBOARD: Feel = {
  speed: { move: .0025, turn: .0021 }, kerb: { move: .008, turn: .0052 }, rough: { move: .014, turn: .0095 }, flat: { move: .006, turn: .0035 }, hit: { move: .06, turn: .05 },
};
const BEHIND: Feel = {
  speed: { move: .006, turn: .0014 }, kerb: { move: .012, turn: .0026 }, rough: { move: .03, turn: .0055 }, flat: { move: .006, turn: .0014 }, hit: { move: .24, turn: .034 },
};
/** The hardest blow that still makes a difference (N s). */
const HARDEST = 7000;
/** A blow is one when the impulse, which fades out by itself, grows by so much (N s). */
const EDGE = 60;
/** After a blow the camera swings so often a second, and calms down at this rate (1/s). */
const SWINGS = 5.5, CALM = 7.5;
/** Distance between the ribs of a kerb (m), and the fastest rattle that 60 pictures a second can show (Hz). */
const RIBS = 2.1, FASTEST = 24;

const hash = (n: number) => { const v = Math.sin(n * 127.1) * 43758.5453; return v - Math.floor(v); };
/** Smooth noise from -1 to 1. */
function noise(t: number, seed: number) {
  const i = Math.floor(t), u = t - i, k = seed * 57;
  return 2 * (hash(i + k) + (hash(i + 1 + k) - hash(i + k)) * u * u * (3 - 2 * u)) - 1;
}

const step = new Vector3(), turn = new Quaternion(), angles = new Euler();

/** What the driver's head and a following camera feel of the road: the buzz of speed, kerbs, rough ground, a flat tyre and blows. */
export class CameraMotion {
  private last?: { id: number; time: number; at: Vector3; v: Vector3; impact: number };
  private rib = 0;
  private wheel = 0;
  private kerb = 0;
  private rough = 0;
  /** After a blow: how far off and how fast, to the left, up and ahead, in shares of the swings above. */
  private readonly off = new Vector3();
  private readonly speed = new Vector3();

  /** Moves `camera`, which already stands where it belongs. Everything runs on race time: it holds while the game is paused. */
  apply(camera: PerspectiveCamera, car: CarRenderState, mode: CameraMode, time: number) {
    const { last } = this, at = new Vector3(car.x, car.y, car.z), dt = last ? time - last.time : 0;
    const known = last !== undefined && last.id === car.carId && dt >= 0 && dt < .5 && at.distanceTo(last.at) < 30;
    if (!known) { this.off.set(0, 0, 0); this.speed.set(0, 0, 0); this.kerb = this.rough = 0; }
    const v = known && dt > 0 ? at.clone().sub(last.at).divideScalar(dt) : last?.v ?? new Vector3();
    if (known && dt > 0) {
      const blow = car.impact - last.impact * Math.exp(-5 * dt);
      if (blow > EDGE) this.strike(Math.min(1, car.impact / HARDEST), step.copy(v).sub(last.v), car.yaw);
      this.swing(dt);
      const near = 1 - Math.exp(-14 * dt), rolling = car.lift === undefined ? smoothstep(3, 22, car.speed) : 0;
      this.kerb += ((car.surface === 'kerb' ? rolling : 0) - this.kerb) * near;
      this.rough += ((car.surface === 'gravel' ? 1.35 : car.surface === 'grass' ? 1 : car.surface === 'runoff' ? .12 : 0) * rolling - this.rough) * near;
      this.rib = (this.rib + dt * Math.min(FASTEST, car.speed / RIBS)) % 1000;
      this.wheel = (this.wheel + dt * Math.min(FASTEST / 2, car.speed / (2 * Math.PI * WHEEL_RADIUS))) % 1000;
    }
    this.last = { id: car.carId, time, at, v: v.clone(), impact: Math.max(0, car.impact) };
    if (mode === 'tv') return;

    const feel = mode === 'chase' || mode === 'chaseFar' ? BEHIND : ONBOARD;
    const buzz = smoothstep(42, 96, car.speed) ** 1.4 * (.75 + .25 * noise(time * .9, 9)), flat = harmOf(car).suspension >= PUNCTURE ? smoothstep(2, 14, car.speed) : 0;
    const rib = Math.sin(2 * Math.PI * this.rib), knock = Math.max(0, Math.sin(2 * Math.PI * this.wheel)) ** 3 - .3;
    const slow = 4 + 5 * smoothstep(5, 45, car.speed);
    const shaken = (seed: number, of: 'move' | 'turn', kerb: number, thump: number) =>
      feel.speed[of] * buzz * (.65 * noise(time * 21, seed) + .5 * noise(time * 9, seed + .4)) + feel.kerb[of] * this.kerb * (kerb * rib + .45 * noise(time * 17, seed + .7))
      + feel.rough[of] * this.rough * (.8 * noise(time * slow, seed + .2) + .3 * noise(time * 3.1 * slow, seed + .9)) + feel.flat[of] * flat * thump * knock;
    // Left, up and ahead of the car, and about those axes.
    step.set(shaken(1, 'move', .2, 0) + feel.hit.move * this.off.x, shaken(2, 'move', 1, 1) + feel.hit.move * this.off.y, .3 * shaken(3, 'move', 0, 0) + feel.hit.move * this.off.z);
    const sin = Math.sin(car.yaw), cos = Math.cos(car.yaw);
    camera.position.x += step.x * cos + step.z * sin;
    camera.position.y += step.y;
    camera.position.z += -step.x * sin + step.z * cos;
    camera.quaternion.multiply(turn.setFromEuler(angles.set(
      shaken(4, 'turn', .8, 1) + feel.hit.turn * (.7 * this.off.y - this.off.z), .6 * shaken(5, 'turn', .15, 0) + .4 * feel.hit.turn * this.off.x, shaken(6, 'turn', .7, .4) + feel.hit.turn * this.off.x)));
    camera.updateMatrixWorld();
  }

  /** The car is stopped, what sits in it goes on. `change` is that of its velocity. */
  private strike(hard: number, change: Vector3, yaw: number) {
    const sin = Math.sin(yaw), cos = Math.cos(yaw), size = Math.max(change.length(), 1e-3);
    const left = clamp((change.x * cos - change.z * sin) / size, -1, 1), ahead = clamp((change.x * sin + change.z * cos) / size, -1, 1);
    // The peak of the first swing is about .72 of speed / frequency.
    const start = hard ** .7 * 2 * Math.PI * SWINGS / .72;
    this.speed.add(new Vector3(-left, .45, -ahead).multiplyScalar(start));
    this.speed.clampLength(0, 1.2 * start);
  }
  private swing(dt: number) {
    const w = 2 * Math.PI * SWINGS, e = Math.exp(-CALM * dt), c = Math.cos(w * dt), s = Math.sin(w * dt);
    for (const axis of ['x', 'y', 'z'] as const) {
      const x = this.off[axis], u = (this.speed[axis] + CALM * x) / w;
      this.off[axis] = e * (x * c + u * s);
      this.speed[axis] = e * (w * (u * c - x * s)) - CALM * this.off[axis];
    }
  }
  reset() { this.last = undefined; }
}
