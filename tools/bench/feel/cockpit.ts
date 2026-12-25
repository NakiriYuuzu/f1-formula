/**
 * The game's own way from a hand to the car: browser events into InputCore and TouchDriver, one reading a frame, the
 * fixed-step clock behind it (App.tick and SessionRuntime.frame, without a browser), and the hands of a person on them.
 */
import type { Control, Tree } from './tree';
import { dice, seedOf } from './signal';

export type Device = 'keys' | 'pad' | 'drag' | 'tilt' | 'buttons';
export const DEVICES: readonly Device[] = ['keys', 'pad', 'drag', 'tilt', 'buttons'];

/**
 * What hands can do. `reaction`: from seeing to acting (s). `presses`: of one key a second. `press`: shortest one (s).
 * `lag`: time constant (s) of a thumb or a pair of arms. `shake`: noise of the steering, in shares of the full travel.
 * `miss`: he presses a key when the wheels are this much short of what he wants, in shares of the lock.
 */
export interface Hand { reaction: number; presses: number; press: number; lag: number; shake: number; miss: number }
export const HANDS: Record<Device, Hand> = {
  keys: { reaction: 0.2, presses: 8, press: 0.05, lag: 0, shake: 0, miss: 0.12 },
  pad: { reaction: 0.15, presses: 8, press: 0.05, lag: 0.05, shake: 0.02, miss: 0.12 },
  drag: { reaction: 0.2, presses: 6, press: 0.06, lag: 0.06, shake: 0.025, miss: 0.12 },
  tilt: { reaction: 0.2, presses: 6, press: 0.06, lag: 0.12, shake: 0.025, miss: 0.12 },
  buttons: { reaction: 0.2, presses: 6, press: 0.06, lag: 0, shake: 0, miss: 0.12 },
};

/** One of many people on keys: slower or quicker fingers, a longer or shorter tap, a narrower or wider eye for the steering. */
export function person(seed: number): Hand {
  const { next } = dice(seedOf(`person ${seed}`));
  return { ...HANDS.keys, reaction: 0.16 + 0.1 * next(), presses: 5 + 3 * next(), press: 0.05 + 0.03 * next(), miss: 0.08 + 0.1 * next() };
}

/** What the driver would like: steering -1..1, pedals 0..1. */
export interface Wish {
  steer: number;
  throttle: number;
  brake: number;
}

const TRAVEL = 80; // px of the drag surface to full lock, on a phone held sideways
const PEDALS = { brake: { left: 600, right: 690 }, throttle: { left: 700, right: 790 } } as const;

/** A finger that goes down and comes up, no faster than a finger can. */
class Finger {
  down = false;
  private since = -1;
  constructor(private readonly hand: { presses: number; press: number }, private readonly set: (down: boolean) => void) {}
  want(down: boolean, t: number): void {
    if (down === this.down) return;
    if (down ? t - this.since < 1 / this.hand.presses - 1e-6 : t - this.since < this.hand.press - 1e-6) return;
    if (down) this.since = t;
    this.down = down;
    this.set(down);
  }
}

export class Cockpit {
  readonly core: any;
  private readonly touch: any;
  private readonly clock: any;
  private readonly pad = { index: 0, connected: true, buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })), axes: [0, 0, 0, 0] };
  private readonly fingers: Record<'left' | 'right' | 'throttle' | 'brake', Finger>;
  private stick = 0;
  private shake = 0;
  private motionAt = 0;
  private trigger = { throttle: 0, brake: 0 };
  t = 0;
  /** what the game made of the hands in the last frame */
  given: Control;

  constructor(private readonly tree: Tree, readonly device: Device, private readonly rng: ReturnType<typeof dice>, private readonly hand: Hand = HANDS[device]) {
    const settings = { ...tree.defaults.DEFAULT_SETTINGS, touchSteering: device === 'keys' || device === 'pad' ? 'drag' : device };
    this.core = new tree.core.InputCore(settings);
    this.clock = new tree.clock.FixedStepClock(tree.DT, tree.clock.MAX_SUBSTEPS);
    this.touch = new tree.touch.TouchDriver(() => undefined);
    this.touch.configure({ steering: settings.touchSteering, sensitivity: settings.steeringSensitivity });
    this.touch.setLive(device !== 'keys' && device !== 'pad');
    const key = (code: string) => (down: boolean) => (down ? this.core.keyDown(code) : this.core.keyUp(code));
    const spans = (['brake', 'throttle'] as const).map((action) => ({ control: action, action, ...PEDALS[action] }));
    const pedal = (id: number, action: 'brake' | 'throttle') => (down: boolean) =>
      down ? this.touch.down(id, { kind: 'pedal', x: (PEDALS[action].left + PEDALS[action].right) / 2, spans }) : this.touch.up(id);
    const arrow = (id: number, action: 'steerLeft' | 'steerRight') => (down: boolean) =>
      down ? this.touch.down(id, { kind: 'button', control: action, action, hold: true }) : this.touch.up(id);
    const on = device === 'keys';
    this.fingers = {
      left: new Finger(this.hand, on ? key('KeyA') : arrow(1, 'steerLeft')),
      right: new Finger(this.hand, on ? key('KeyD') : arrow(2, 'steerRight')),
      throttle: new Finger(this.hand, on ? key('KeyW') : pedal(3, 'throttle')),
      brake: new Finger(this.hand, on ? key('KeyS') : pedal(4, 'brake')),
    };
    if (device === 'drag') this.touch.down(9, { kind: 'steer', x: 200, travel: TRAVEL });
    this.given = this.core.getControl(0);
  }

  /** One frame of `dt` seconds: the hands move toward the wish, the game reads them, `step` runs for every tick that is due. */
  frame(dt: number, speed: number, wish: Wish, step: (input: Control) => void): number {
    this.t += dt;
    this.move(dt, wish);
    this.core.update(dt, this.device === 'pad' ? [this.pad] : [], this.touch.read(dt));
    this.core.setVehicleSpeed?.(0, speed);
    const steps: number = this.clock.advance(dt);
    this.given = this.core.getControl(0);
    const { first, rest } = this.tree.controls.substepInputs([this.given]);
    for (let k = 0; k < steps; k++) step((k === 0 ? first : rest)[0]);
    return steps;
  }

  /** share of a step waiting in the clock: where between two ticks the picture is drawn */
  get ahead(): number {
    return Math.min(1, this.clock.pending / this.tree.DT);
  }

  /** the steering key that is down: -1 left, 1 right */
  get key(): number {
    return (this.fingers.right.down ? 1 : 0) - (this.fingers.left.down ? 1 : 0);
  }

  private move(dt: number, wish: Wish): void {
    const { t, fingers, device, hand } = this;
    if (device === 'keys' || device === 'buttons') {
      // a key is down or up: he taps, watching where the wheels are
      const now = this.given.steer, w = wish.steer;
      const held = fingers.left.down ? -1 : fingers.right.down ? 1 : 0;
      const way = Math.sign(w);
      const press = Math.abs(w) > 0.04 && (now * w < 0 || Math.abs(w) > Math.abs(now) + (held === way ? -0.04 : hand.miss)) ? way : 0;
      if (press !== 1) fingers.right.want(false, t);
      if (press !== -1) fingers.left.want(false, t);
      if (press === 1 && !fingers.left.down) fingers.right.want(true, t);
      if (press === -1 && !fingers.right.down) fingers.left.want(true, t);
    } else {
      // held against a spring, a finger or two hands: they get there after a while and are never quite still
      const at = this.unbent(wish.steer);
      this.stick += (at - this.stick) * (1 - Math.exp(-dt / hand.lag));
      this.shake += (this.rng.normal(hand.shake) - this.shake) * (1 - Math.exp(-dt / 0.06)) * 1.4;
      const x = Math.max(-1, Math.min(1, this.stick + this.shake * (0.4 + Math.abs(this.stick))));
      if (device === 'pad') this.pad.axes[0] = x;
      else if (device === 'drag') this.touch.move(9, Math.round(200 + x * TRAVEL));
      else if (t >= this.motionAt) {
        // the phone reports its gravity sixty times a second
        this.motionAt = t + 1 / 60 - 1e-6;
        const roll = x * this.tree.tilt.TILT_LOCK_DEG * (Math.PI / 180), n = () => this.rng.normal(0.12);
        this.touch.motion({ x: -9.81 * 0.9 * Math.sin(roll) + n(), y: 9.81 * 0.9 * Math.cos(roll) + n(), z: 9.81 * 0.43 + n() }, 0, 1);
      }
    }
    if (device === 'pad') {
      for (const [name, button] of [['throttle', 7], ['brake', 6]] as const) {
        this.trigger[name] += (wish[name] - this.trigger[name]) * (1 - Math.exp(-dt / 0.06));
        const value = Math.max(0, Math.min(1, 0.05 + 0.95 * this.trigger[name] + (this.trigger[name] > 0.02 ? this.rng.normal(0.01) : -0.05)));
        this.pad.buttons[button] = { pressed: value > 0.5, value };
      }
    } else {
      for (const name of ['throttle', 'brake'] as const) {
        const now = this.given[name], w = wish[name];
        fingers[name].want(fingers[name].down ? w > 0.95 || now < w + 0.05 && w > 0.05 : w > 0.95 || w > now + 0.15, t);
      }
    }
  }

  /** Where the stick, the finger or the phone has to be for a steering: the game bends it (deadzone, curve). */
  private unbent(steer: number): number {
    const size = Math.min(1, Math.abs(steer));
    if (size < 0.01) return 0;
    if (this.device === 'tilt') {
      const { TILT_DEADZONE_DEG: dead, TILT_LOCK_DEG: lock, TILT_EXPONENT: e } = this.tree.tilt;
      return (Math.sign(steer) * (dead + (lock - dead) * size ** (1 / e))) / lock;
    }
    const dead = this.device === 'pad' ? this.tree.defaults.DEFAULT_SETTINGS.deadzone : this.tree.touch.TOUCH_STEER_DEADZONE;
    return Math.sign(steer) * (dead + (1 - dead) * size ** (1 / 1.4));
  }
}
