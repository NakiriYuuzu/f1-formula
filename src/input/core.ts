/**
 * DOM-free input brain: held keys, one-shot latches, non-driving action queue, keyboard smoothing and
 * gamepad merging for players 0 and 1. InputManager feeds it browser events; tests drive it directly.
 */
import { clamp } from '../core/math';
import type { ControlInput, KeyAction, Settings } from '../core/types';
import { buildBindingTable, resolveKey, type BindingTable, type InputAction } from './bindings';
import { PAD_MENU_BUTTONS, buttonPressed, padsForPlayer, readPad, readPadSteps, type GamepadLike, type PadMenuInput } from './gamepad';
import { digitalSteerTarget, stepDigitalSteer, stepPedal, steerRampRate } from './smoothing';
import type { TouchReading } from './touch';

/** The last deliberate input: picks glyphs and wording everywhere. Mouse use counts as keyboard. */
export type InputMode = 'keyboard' | 'gamepad' | 'touch';

/** What a player's hands do, not what the ramps have made of it yet: the wheel (-1 to 1) and the pedals (0 to 1). */
export type Hands = Pick<ControlInput, 'steer' | 'throttle' | 'brake'>;

/** Driving one-shots: key action → ControlInput flag. */
type LatchFlag = 'shiftUp' | 'shiftDown' | 'drsPressed' | 'ersCycle' | 'limiterToggle';
export const LATCH_FOR_ACTION: Partial<Record<KeyAction, LatchFlag>> = {
  shiftUp: 'shiftUp',
  shiftDown: 'shiftDown',
  drs: 'drsPressed',
  ersCycle: 'ersCycle',
  limiter: 'limiterToggle',
};

/** Non-driving actions reported by consumeActions() on press. */
export const QUEUED_ACTIONS: ReadonlySet<KeyAction> = new Set<KeyAction>([
  'pause',
  'camera',
  'flashback',
  'mfd',
  'pitRequest',
  'fullscreen',
  'hud',
  'lookBack',
]);

/**
 * Actions whose held state is read: the keyboard ramps (pedals, steer), getControl's overtake, and isHeld's callers
 * (look back, spectate car switching). A key or finger holding any other action does nothing while held.
 */
export const HELD_ACTIONS: ReadonlySet<KeyAction> = new Set<KeyAction>([
  'throttle',
  'brake',
  'steerLeft',
  'steerRight',
  'overtake',
  'lookBack',
]);

/** Upper bound for unconsumed actions (e.g. presses while a menu is shown and nobody drains the queue). */
export const MAX_QUEUED_ACTIONS = 32;
/** Longest frame step used for smoothing (s); larger gaps (tab switches) are clamped. */
const MAX_UPDATE_DT = 0.1;
/** Analog → "held" threshold for isHeld on throttle/brake/steer, and the crossing that marks a pad as the input. */
const ANALOG_HELD = 0.5;
const ANALOG_ACTIONS = ['throttle', 'brake', 'steerLeft', 'steerRight'] as const satisfies readonly KeyAction[];
const NO_FINGERS: ReadonlySet<KeyAction> = new Set();

interface PadState {
  throttle: number;
  brake: number;
  steer: number;
  held: Set<KeyAction>;
}

/** A trigger or the stick past ANALOG_HELD counts as holding the action it drives. */
function analogHeld(pad: { throttle: number; brake: number; steer: number }, action: KeyAction): boolean {
  switch (action) {
    case 'throttle':
      return pad.throttle > ANALOG_HELD;
    case 'brake':
      return pad.brake > ANALOG_HELD;
    case 'steerLeft':
      return pad.steer < -ANALOG_HELD;
    case 'steerRight':
      return pad.steer > ANALOG_HELD;
    default:
      return false;
  }
}

interface PlayerState {
  steerKb: number;
  throttleKb: number;
  brakeKb: number;
  /** speed (m/s) of the car for the ramp of the steering keys; null = unknown */
  speed: number | null;
  pad: PadState;
  latches: Record<LatchFlag, boolean>;
}

function emptyLatches(): Record<LatchFlag, boolean> {
  return { shiftUp: false, shiftDown: false, drsPressed: false, ersCycle: false, limiterToggle: false };
}

function emptyPad(): PadState {
  return { throttle: 0, brake: 0, steer: 0, held: new Set() };
}

function createPlayer(): PlayerState {
  return { steerKb: 0, throttleKb: 0, brakeKb: 0, speed: null, pad: emptyPad(), latches: emptyLatches() };
}

export type InputCoreSettings = Pick<Settings, 'keyBindings' | 'keyBindingsP2' | 'deadzone' | 'steeringSensitivity'>;

export class InputCore {
  private table: BindingTable;
  private splitScreen = false;
  private deadzone = 0;
  private sensitivity = 1;
  /** currently held key codes → the routes they were pressed with (keyup releases exactly those) */
  private readonly activeKeys = new Map<string, readonly InputAction[]>();
  private readonly players: [PlayerState, PlayerState] = [createPlayer(), createPlayer()];
  private queue: InputAction[] = [];
  /** previous held actions per pad index, for rising-edge detection */
  private padPrev = new Map<number, Set<KeyAction>>();
  /** menu-navigation presses from any pad (D-pad / A / B) and the previous held set per pad */
  private menuQueue: PadMenuInput[] = [];
  private menuPrev = new Map<number, Set<PadMenuInput>>();
  /** D-pad presses per player for an open MFD (left / right -1 / 1, down 0) and the previous left / right held set per pad */
  private stepQueue: { playerIndex: 0 | 1; step: -1 | 0 | 1 }[] = [];
  /** players whose D-pad down goes to the MFD instead of the pit limiter */
  private readonly padRows: [boolean, boolean] = [false, false];
  private stepPrev = new Map<number, Set<-1 | 1>>();
  /** triggers and stick directions past ANALOG_HELD per pad index, for the input mode's rising edges */
  private analogPrev = new Map<number, Set<KeyAction>>();
  private inputMode: InputMode = 'keyboard';
  /** this frame's touch reading; touch always drives player 0 */
  private touchSteer = 0;
  private touchHeld: ReadonlySet<KeyAction> = NO_FINGERS;
  /** Told of every change to the held keys, in order (the play recorder: src/app/record). 'again': held, but no press. */
  onKeys: ((what: 'down' | 'again' | 'up' | 'release' | 'reset', code?: string, keepKeyboard?: boolean) => void) | null = null;

  constructor(settings: InputCoreSettings) {
    this.table = buildBindingTable(settings);
    this.applyTuning(settings);
  }

  /** Rebuild bindings and tuning. Keys held right now keep the routes they were pressed with until released. */
  applySettings(settings: InputCoreSettings): void {
    this.table = buildBindingTable(settings);
    this.applyTuning(settings);
  }

  setSplitScreen(enabled: boolean): void {
    if (this.splitScreen === enabled) return;
    this.splitScreen = enabled;
    // Routing changed: held keys/latches belong to the old routing.
    this.reset();
  }

  isSplitScreen(): boolean {
    return this.splitScreen;
  }

  /** True when the code is bound under the current routing. */
  isBound(code: string): boolean {
    return resolveKey(this.table, code, this.splitScreen).length > 0;
  }

  /**
   * Key pressed. Repeats never re-trigger presses, but a repeat for a key we do not track (e.g. held through a
   * reset) re-registers it as held. Returns true when the key is bound.
   */
  keyDown(code: string, repeat = false): boolean {
    const routes = resolveKey(this.table, code, this.splitScreen);
    if (routes.length === 0) return false;
    if (this.activeKeys.has(code)) return true;
    this.activeKeys.set(code, routes);
    this.onKeys?.(repeat ? 'again' : 'down', code);
    if (!repeat) for (const r of routes) this.press(r.action, r.playerIndex);
    return true;
  }

  /** Key released. Returns true when the key was held or is bound. */
  keyUp(code: string): boolean {
    const wasHeld = this.activeKeys.delete(code);
    if (wasHeld) this.onKeys?.('up', code);
    return wasHeld || this.isBound(code);
  }

  /** Forget every held key (keyups may be lost, e.g. while capture is suspended). */
  releaseKeyboard(): void {
    this.activeKeys.clear();
    this.onKeys?.('release');
  }

  get mode(): InputMode {
    return this.inputMode;
  }

  /** A deliberate key, mouse or touch input seen by the browser adapter (pads are noted by pollPads). */
  noteDevice(mode: InputMode): void {
    this.inputMode = mode;
  }

  /**
   * Poll pads + advance keyboard smoothing. `pads` = navigator.getGamepads() or fakes. `touch` = the touch device's
   * reading for this frame (player 0 only).
   */
  update(dt: number, pads: readonly (GamepadLike | null | undefined)[] = [], touch?: TouchReading): void {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_UPDATE_DT) : 0;
    this.pollPads(pads);
    this.pollMenuButtons(pads);
    this.touchSteer = touch && Number.isFinite(touch.steer) ? clamp(touch.steer, -1, 1) : 0;
    this.touchHeld = touch?.held ?? NO_FINGERS;
    for (const action of touch?.presses ?? []) this.press(action, 0);
    for (const playerIndex of [0, 1] as const) {
      const p = this.players[playerIndex];
      p.steerKb = stepDigitalSteer(p.steerKb, this.steerKey(playerIndex), step, this.sensitivity, steerRampRate(p.speed));
      p.throttleKb = stepPedal(p.throttleKb, this.isDigitalHeld('throttle', playerIndex), step);
      p.brakeKb = stepPedal(p.brakeKb, this.isDigitalHeld('brake', playerIndex), step);
    }
  }

  /**
   * Speed (m/s) of a player's car: the steering keys turn the wheel out faster in a slow car and slower in a fast one
   * (steerRampRate). null / not finite = unknown (STEER_RAMP_RATE). Kept across reset().
   */
  setVehicleSpeed(playerIndex: 0 | 1, speed: number | null): void {
    this.players[playerIndex].speed = speed !== null && Number.isFinite(speed) ? Math.abs(speed) : null;
  }

  /** The keys and fingers that are down, the stick and the triggers as of the last update. */
  hands(playerIndex: 0 | 1): Hands {
    const held = (action: KeyAction): number => (this.isDigitalHeld(action, playerIndex) ? 1 : 0);
    return this.withAnalog(playerIndex, { steer: this.steerKey(playerIndex), throttle: held('throttle'), brake: held('brake') });
  }

  /** What the keys give, or the stick, a trigger or the steering finger where that is more. */
  private withAnalog(playerIndex: 0 | 1, keys: Hands): Hands {
    const { pad } = this.players[playerIndex];
    const touchSteer = playerIndex === 0 ? this.touchSteer : 0;
    const steer = Math.abs(pad.steer) > Math.abs(keys.steer) ? pad.steer : keys.steer;
    return {
      throttle: Math.max(keys.throttle, pad.throttle),
      brake: Math.max(keys.brake, pad.brake),
      steer: Math.abs(touchSteer) > Math.abs(steer) ? touchSteer : steer,
    };
  }

  /** Controls for a player; one-shot flags are returned true once per press, then cleared. */
  getControl(playerIndex: 0 | 1): ControlInput {
    const p = this.players[playerIndex];
    const latches = p.latches;
    const control: ControlInput = {
      ...this.withAnalog(playerIndex, { steer: p.steerKb, throttle: p.throttleKb, brake: p.brakeKb }),
      shiftUp: latches.shiftUp,
      shiftDown: latches.shiftDown,
      drsPressed: latches.drsPressed,
      ersCycle: latches.ersCycle,
      limiterToggle: latches.limiterToggle,
      overtakeHeld: this.isDigitalHeld('overtake', playerIndex) || p.pad.held.has('overtake'),
    };
    p.latches = emptyLatches();
    return control;
  }

  consumeActions(): InputAction[] {
    const out = this.queue;
    this.queue = [];
    return out;
  }

  /** Pad menu-navigation presses since the last call (any connected pad). */
  consumeMenuInputs(): PadMenuInput[] {
    const out = this.menuQueue;
    this.menuQueue = [];
    return out;
  }

  /** An open MFD takes the player's D-pad down (step 0 of consumePadSteps); otherwise it is the pit limiter. */
  setPadRows(playerIndex: 0 | 1, on: boolean): void {
    this.padRows[playerIndex] = on;
  }

  /** D-pad left/right presses (-1 / +1), and down (0) while setPadRows is on, per player since the last call; the player's pad only. */
  consumePadSteps(): { playerIndex: 0 | 1; step: -1 | 0 | 1 }[] {
    const out = this.stepQueue;
    this.stepQueue = [];
    return out;
  }

  isHeld(action: KeyAction, playerIndex: 0 | 1): boolean {
    if (this.isDigitalHeld(action, playerIndex)) return true;
    const pad = this.players[playerIndex].pad;
    return pad.held.has(action) || analogHeld(pad, action);
  }

  /**
   * Drop latches, queues, smoothing and pad history. `keepKeyboard`: keep the held keys (a pause: keyups are still
   * tracked meanwhile, and the OS stops auto-repeating a held key once another key is pressed, so a key held
   * through the pause would otherwise stay dead after resume).
   */
  reset(keepKeyboard = false): void {
    this.onKeys?.('reset', undefined, keepKeyboard);
    if (!keepKeyboard) this.activeKeys.clear();
    this.queue = [];
    this.stepQueue = [];
    this.stepPrev.clear();
    // Dropping the pad history makes still-held buttons count as "already down" on the next poll (no fake presses).
    this.padPrev.clear();
    this.analogPrev.clear();
    this.menuQueue = [];
    this.menuPrev.clear();
    this.touchSteer = 0;
    this.touchHeld = NO_FINGERS;
    for (const p of this.players) {
      p.steerKb = 0;
      p.throttleKb = 0;
      p.brakeKb = 0;
      p.pad = emptyPad();
      p.latches = emptyLatches();
    }
  }

  private applyTuning(settings: InputCoreSettings): void {
    this.deadzone = Number.isFinite(settings.deadzone) ? settings.deadzone : 0;
    this.sensitivity = Number.isFinite(settings.steeringSensitivity) ? settings.steeringSensitivity : 1;
  }

  private isKeyHeld(action: KeyAction, playerIndex: 0 | 1): boolean {
    for (const routes of this.activeKeys.values()) {
      for (const r of routes) if (r.action === action && r.playerIndex === playerIndex) return true;
    }
    return false;
  }

  /** A key or (player 0) a finger holds the action. */
  private isDigitalHeld(action: KeyAction, playerIndex: 0 | 1): boolean {
    return this.isKeyHeld(action, playerIndex) || (playerIndex === 0 && this.touchHeld.has(action));
  }

  /** The steering key that is down: -1 left, +1 right, 0 none or both. */
  private steerKey(playerIndex: 0 | 1): number {
    return digitalSteerTarget(this.isDigitalHeld('steerLeft', playerIndex), this.isDigitalHeld('steerRight', playerIndex));
  }

  private press(action: KeyAction, playerIndex: 0 | 1): void {
    const latch = LATCH_FOR_ACTION[action];
    if (latch) {
      this.players[playerIndex].latches[latch] = true;
      return;
    }
    if (!QUEUED_ACTIONS.has(action)) return;
    if (this.queue.length >= MAX_QUEUED_ACTIONS) this.queue.shift();
    this.queue.push({ action, playerIndex });
  }

  private pollMenuButtons(pads: readonly (GamepadLike | null | undefined)[]): void {
    const next = new Map<number, Set<PadMenuInput>>();
    pads.forEach((pad, i) => {
      if (!pad || pad.connected === false) return;
      const key = Number.isInteger(pad.index) ? pad.index : i;
      const prev = this.menuPrev.get(key);
      const held = new Set<PadMenuInput>();
      for (const [index, input] of PAD_MENU_BUTTONS) {
        if (!buttonPressed(pad, index)) continue;
        held.add(input);
        if (!prev || prev.has(input)) continue;
        this.inputMode = 'gamepad';
        if (this.menuQueue.length < MAX_QUEUED_ACTIONS) this.menuQueue.push(input);
      }
      next.set(key, held);
    });
    this.menuPrev = next;
  }

  private pollPads(pads: readonly (GamepadLike | null | undefined)[]): void {
    const nextPrev = new Map<number, Set<KeyAction>>();
    const nextStepPrev = new Map<number, Set<-1 | 1>>();
    const nextAnalogPrev = new Map<number, Set<KeyAction>>();
    for (const playerIndex of [0, 1] as const) {
      const merged = emptyPad();
      // two pads pressing the same action in one poll count once
      const pressed = new Set<KeyAction>();
      const stepped = new Set<-1 | 1>();
      for (const pad of padsForPlayer(pads, playerIndex, this.splitScreen)) {
        const reading = readPad(pad, this.deadzone, this.sensitivity);
        merged.throttle = Math.max(merged.throttle, reading.throttle);
        merged.brake = Math.max(merged.brake, reading.brake);
        if (Math.abs(reading.steer) > Math.abs(merged.steer)) merged.steer = reading.steer;
        const key = Number.isInteger(pad.index) ? pad.index : pads.indexOf(pad);
        const prev = this.padPrev.get(key);
        const held = new Set(reading.held);
        for (const action of held) {
          merged.held.add(action);
          // First sighting of a pad: buttons already down are not presses.
          if (!prev || prev.has(action)) continue;
          this.inputMode = 'gamepad';
          if (!pressed.has(action)) {
            pressed.add(action);
            if (action !== 'limiter' || !this.padRows[playerIndex]) this.press(action, playerIndex);
            else if (this.stepQueue.length < MAX_QUEUED_ACTIONS) this.stepQueue.push({ playerIndex, step: 0 });
          }
        }
        nextPrev.set(key, held);
        const prevSteps = this.stepPrev.get(key);
        const heldSteps = new Set(readPadSteps(pad));
        for (const step of heldSteps) {
          if (!prevSteps || prevSteps.has(step)) continue;
          this.inputMode = 'gamepad';
          if (!stepped.has(step) && this.stepQueue.length < MAX_QUEUED_ACTIONS) {
            stepped.add(step);
            this.stepQueue.push({ playerIndex, step });
          }
        }
        nextStepPrev.set(key, heldSteps);
        const prevAnalog = this.analogPrev.get(key);
        const analog = new Set<KeyAction>(ANALOG_ACTIONS.filter((a) => analogHeld(reading, a)));
        for (const action of analog) if (prevAnalog && !prevAnalog.has(action)) this.inputMode = 'gamepad';
        nextAnalogPrev.set(key, analog);
      }
      this.players[playerIndex].pad = merged;
    }
    this.padPrev = nextPrev;
    this.stepPrev = nextStepPrev;
    this.analogPrev = nextAnalogPrev;
  }
}
