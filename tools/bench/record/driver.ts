/**
 * Somebody at the keyboard, for recordings made without one: follows the racing line by tapping the keys like
 * a person does, a key at a time and no faster than a finger can, a little below the pace of the circuit.
 */
import type { Play } from './game';

/** A small random number generator, so that a recording can be made again. */
export function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KEYS = { left: 'KeyA', right: 'KeyD', throttle: 'KeyW', brake: 'KeyS' } as const;
/** Shortest time (s) a key is down, and between two presses of it. */
const PRESS = 0.05, AGAIN = 0.12;

export class Driver {
  private readonly down = new Map<string, number>();
  private readonly pressed = new Map<string, number>();
  private steer = 0;

  /** `pace`: share of the circuit's reference speed; `weave`: he also throws the car left and right every so many seconds. */
  constructor(private readonly play: Play, private readonly pace = 0.9, private readonly weave = 0) {}

  /** What his fingers do at `t` s, before a picture that comes `dt` s after the last. */
  drive(t: number, dt: number): void {
    const { physics, track: tracks, math } = this.play.game.modules, { track } = this.play.session, car = this.play.car, p = car.phys;
    const at = (row: Float64Array, s: number): number => row[Math.floor((((s % track.length) + track.length) % track.length) / track.spacing) % track.count]!;
    const s = p.s + 8 + 0.42 * p.speed, aim = tracks.poseAt(track, s, at(track.racingLine, s));
    const sin = Math.sin(p.yaw), cos = Math.cos(p.yaw), ahead = (aim.x - p.x) * sin + (aim.z - p.z) * cos, right = (aim.z - p.z) * sin - (aim.x - p.x) * cos;
    const bend = (2 * right) / Math.max(1, ahead * ahead + right * right);
    let want = math.clamp((bend * p.speed) / physics.turnLimit(car.spec, p.speed), -1, 1);
    if (this.weave > 0) want = Math.floor(t / this.weave) % 2 ? 1 : -1;
    // the ramp of the keys as he feels it
    this.steer += math.clamp((this.held('right') ? 1 : this.held('left') ? -1 : 0) - this.steer, -5 * dt, 5 * dt);
    const push = Math.abs(want) > 0.05 && (want * this.steer < 0 || Math.abs(want) > Math.abs(this.steer) + (this.held(want > 0 ? 'right' : 'left') ? -0.04 : 0.12)) ? Math.sign(want) : 0;
    if (push <= 0) this.set('right', false, t);
    if (push >= 0) this.set('left', false, t);
    if (push > 0 && !this.held('left')) this.set('right', true, t);
    if (push < 0 && !this.held('right')) this.set('left', true, t);
    const over = p.speed - this.pace * Math.min(...[0, 0.06, 0.12, 0.18].map((a) => at(track.speedProfile, p.s + p.speed * a)));
    this.set('brake', over > 1, t);
    this.set('throttle', over < 0, t);
  }

  private held(key: keyof typeof KEYS): boolean {
    return this.down.has(key);
  }

  private set(key: keyof typeof KEYS, down: boolean, t: number): void {
    if (down === this.held(key)) return;
    if (down ? t - (this.pressed.get(key) ?? -1) < AGAIN : t - this.down.get(key)! < PRESS) return;
    if (down) {
      this.down.set(key, t);
      this.pressed.set(key, t);
    } else this.down.delete(key);
    this.play.key(down ? 'keydown' : 'keyup', KEYS[key]);
  }
}
