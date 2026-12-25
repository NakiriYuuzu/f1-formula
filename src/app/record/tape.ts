/**
 * The play recorder (?record=1): writes a session down as it is played, for tools/bench/record to drive it again or to
 * lay two sides of an online race over each other. SessionRuntime, the input and the online links tell it what happens;
 * it changes nothing. It must not cause the stutter it looks for: rows go into memory that never grows and are handed on
 * once a second (Keeper), what is slow happens elsewhere (page.ts, keep.worker.ts).
 */
import { SIM_DT } from '../../core/defaults';
import type { CameraMode, CarEntry, ControlInput, GameEvent, PlayerIndex, RenderFrame, Settings, ViewSpec } from '../../core/types';
import type { InputCore } from '../../input/core';
import { decodeOwnState, PROTOCOL_VERSION, type OwnState } from '../../net/protocol';
import type { NetChannel, NetPayload, NetTransport } from '../../net/transport';
import type { HudCallbacks } from '../../ui/hud/index';
import { ONE_SHOT_KEYS } from '../controls';
import type { SessionRuntime } from '../SessionRuntime';
import { FIX_FLAGS, FRAME_FLAGS, LATE, MESSAGES, Rows, TABLES, type Chunk } from './format';
import { nameless } from './nameless';

/** Where a recording goes: the page packs and saves it, a test holds on to it. */
export interface Keeper {
  open(name: string, header: object): void;
  chunk(chunk: Chunk): void;
  /** the session is over */
  close(): void;
}

const CAMERAS: readonly CameraMode[] = ['chase', 'chaseFar', 'tcam', 'cockpit', 'nose', 'tv'];
/** Rows are handed on about this often (ms). */
const HAND_ON = 1000;
/** … or when this many notes wait. */
const MOST_NOTES = 256;
/** Steps between two states of the car that a replay can start from. */
const STATE_EVERY = 60;
/** Events that say nothing the rows do not, or only something to read. */
const PASSED_OVER: ReadonlySet<GameEvent['type']> = new Set(['shift', 'sector', 'drsAvailable', 'drsOpen', 'radio']);
/** What a player tells the race through the HUD; the rest of its callbacks shows in the rows. */
const ORDERS = ['requestPit', 'cancelPit', 'setErsMode', 'setPlan', 'bluffPit', 'orderMate', 'endSession', 'retire'] as const satisfies readonly (keyof HudCallbacks)[];
/** Below this speed (m/s) a body has no slip worth the name. */
const ROLLING = 1;

interface Pose {
  /** the camera's place in the world, column by column */
  matrixWorld: { elements: ArrayLike<number> };
}

export class Tape {
  private session: SessionRuntime | null = null;
  private readonly rows = new Rows(() => this.handOn());
  private readonly notes = new Array<string>(MOST_NOTES).fill('');
  private noted = 0;
  private handedOnAt = 0;
  private frames = 0;
  private steps = 0;
  private marks = 0;
  private stateAt = 0;
  private inFrame = false;
  private control = '';
  /** online: the first other player's car (-1: none) */
  private rival = -1;
  /** online: the running order as this side knows it, by car */
  private places: number[] = [];
  /** ms spent on messages since the last picture */
  private mail = 0;
  /** when the page had last read all that had come in, and whether it is asking for that again (letter) */
  private readAt = 0;
  private asking = false;
  private keyAt = NaN;
  private readonly frame = { at: 0, sim: 0, work: 0, mail: 0, steps: 0, lost: 0, waits: 0, shown: 0, x: 0, z: 0, yaw: 0, rivalX: 0, rivalZ: 0, camera: 0, turn: 0, tilt: 0, lean: 0, flags: 0 };
  private guests: { peer: PlayerIndex; carId: number; guessed: number; held: number; ghost: number }[] = [];
  /** online: the links, by the seat at their other end */
  private readonly wires: Partial<Record<PlayerIndex, NetTransport>> = {};

  /** `about`: what the page knows of itself, for the header. */
  constructor(
    private readonly keeper: Keeper,
    private readonly about: Record<string, unknown> = {},
    private readonly now: () => number = () => performance.now(),
  ) {}

  get running(): boolean {
    return this.session !== null;
  }

  // ───────────────────────────── a session ─────────────────────────────

  begin(session: SessionRuntime, settings: Settings): void {
    this.end();
    const { config, onlineRole, world, ownCarId } = session;
    const side = onlineRole === 'client' ? 'guest' : (onlineRole ?? 'alone');
    this.frames = this.steps = this.marks = this.stateAt = this.mail = 0;
    this.control = '';
    // (a session that ends in the middle of a picture leaves it open)
    this.inFrame = false;
    this.rival = side === 'alone' ? -1 : world.cars.findIndex((c) => c.playerIndex >= 0 && c.id !== ownCarId);
    this.places = world.cars.map(() => 0);
    this.guests = (session.host?.connectedPlayers ?? []).map((peer) => ({ peer, carId: world.cars.findIndex((c) => c.playerIndex === peer), guessed: 0, held: 0, ghost: 0 })).filter((g) => g.carId >= 0);
    const started = new Date();
    const stamp = new Date(started.getTime() - started.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    this.handedOnAt = this.readAt = this.now();
    this.keeper.open(`f1-${side === 'alone' ? 'drive' : `online-${side}`}-${stamp}.f1rec`, {
      id: Math.floor(Math.random() * 2 ** 48).toString(36),
      side,
      wall: started.getTime(),
      at: this.handedOnAt,
      ...this.about,
      protocol: PROTOCOL_VERSION,
      step: SIM_DT,
      session: { number: session.host?.session ?? session.client?.session ?? 0, seat: session.client?.playerIndex ?? 0, carId: ownCarId, trackLength: session.track.length },
      config: nameless(config),
      settings: relevant(settings),
      cameras: CAMERAS,
      tables: TABLES,
    });
    this.session = session;
    if (side === 'alone') return;
    // once: WebRTC's own round trip, and whether the link goes over a relay
    for (const [peer, wire] of Object.entries(this.wires)) wire.stats?.().then((stats) => this.note('link', { peer: Number(peer), ...stats }), () => undefined);
  }

  end(): void {
    if (!this.session) return;
    this.note('end');
    this.handOn();
    this.session = null;
    this.keeper.close();
  }

  /** The player: here it felt wrong. Returns how many marks there are. */
  mark(): number {
    if (this.session) this.note('mark', { n: ++this.marks });
    return this.marks;
  }

  /** What has been written so far goes to the keeper now. */
  handOn(): void {
    if (!this.session) return;
    this.handedOnAt = this.now();
    this.keeper.chunk({ ...this.rows.take(), notes: this.notes.slice(0, this.noted) });
    this.noted = 0;
  }

  /** Now and then only: it makes a string. */
  note(e: string, more: Record<string, unknown> = {}, t = this.now()): void {
    if (!this.session) return;
    if (this.noted === MOST_NOTES) this.handOn();
    this.notes[this.noted++] = JSON.stringify({ e, f: this.frames, s: this.steps, t, ...(this.inFrame ? { in: 1 } : {}), ...more });
  }

  // ───────────────────────────── what the player does ─────────────────────────────

  /** When the key event that is being handled was made (its timeStamp). */
  keyed(timeStamp: number): void {
    this.keyAt = timeStamp;
  }

  readonly keys: NonNullable<InputCore['onKeys']> = (what, code, keep) => {
    const now = this.now();
    this.note(what, code === undefined ? { keep } : { code, made: Number.isFinite(this.keyAt) ? this.keyAt : now }, now);
    this.keyAt = NaN;
  };

  /** Something the session was told to do. */
  did(what: string, ...args: unknown[]): void {
    this.note('did', { what, args });
  }

  hud(callbacks: HudCallbacks): HudCallbacks {
    const told = ORDERS.map((name) => [name, (...args: unknown[]) => {
      this.did(name, ...args);
      (callbacks[name] as (...args: unknown[]) => void)(...args);
    }]);
    return { ...callbacks, ...Object.fromEntries(told) };
  }

  settings(settings: Settings): void {
    this.note('settings', { settings: relevant(settings) });
  }

  // ───────────────────────────── a picture ─────────────────────────────

  frameStart(sim: number, hidden: boolean): void {
    if (!this.session) return;
    this.inFrame = true;
    const f = this.frame;
    f.at = this.now();
    f.sim = sim;
    f.mail = this.mail;
    this.mail = f.steps = f.lost = 0;
    f.flags = hidden ? FRAME_FLAGS.hidden : 0;
  }

  /** The clock of the simulation took this picture's time in: `before`, `after`: seconds waiting in it. */
  clock(before: number, steps: number, after: number): void {
    this.frame.lost = Math.max(0, before + this.frame.sim - steps * SIM_DT - after);
  }

  step(car: CarEntry | undefined, input: ControlInput | null | undefined): void {
    if (!this.session || !car) return;
    const { phys: p } = car;
    let taps = input?.overtakeHeld ? 1 << ONE_SHOT_KEYS.length : 0;
    if (input) for (let i = 0; i < ONE_SHOT_KEYS.length; i++) if (input[ONE_SHOT_KEYS[i]!]) taps |= 1 << i;
    this.rows.put('step', {
      steer: input?.steer ?? 0, throttle: input?.throttle ?? 0, brake: input?.brake ?? 0, taps, wheel: p.steerAngle, yawRate: p.yawRate,
      slip: p.speed > ROLLING ? Math.atan2(p.vLat, p.vLong) : 0, speed: p.speed, x: p.x, z: p.z, yaw: p.yaw,
    });
    this.steps++;
    this.frame.steps++;
    for (const g of this.guests) {
      const { netGuess, netHold, netGhost } = this.session.world.cars[g.carId]!.race;
      if (netGuess) g.guessed++;
      if (netHold) g.held++;
      if (netGhost) g.ghost++;
    }
  }

  picture(frame: RenderFrame, view: ViewSpec | undefined, camera: Pose | null | undefined): void {
    if (!this.session || !view) return;
    const f = this.frame, own = this.session.ownCarId;
    f.shown = frame.time;
    for (const c of frame.cars) {
      if (c.carId === own) {
        f.x = c.x;
        f.z = c.z;
        f.yaw = c.yaw;
      } else if (c.carId === this.rival) {
        f.rivalX = c.x;
        f.rivalZ = c.z;
      }
    }
    f.camera = CAMERAS.indexOf(view.camera);
    if (view.lookBack) f.flags |= FRAME_FLAGS.looksBack;
    if (view.carId !== own) f.flags |= FRAME_FLAGS.watches;
    if (!camera) return;
    // (a camera looks along its -z)
    const e = camera.matrixWorld.elements;
    f.turn = Math.atan2(-e[8]!, -e[10]!);
    f.tilt = Math.asin(Math.max(-1, Math.min(1, -e[9]!)));
    f.lean = Math.asin(Math.max(-1, Math.min(1, -e[1]!)));
  }

  /** `waits`: seconds left in the clock of the simulation. */
  frameEnd(waits: number): void {
    const { session, frame: f } = this;
    if (!session) return;
    if (session.paused) f.flags |= FRAME_FLAGS.paused;
    f.waits = waits;
    const { world, host } = session, { phase, control: { mode, sectorFlags } } = world.session;
    const control = `${phase} ${mode} ${sectorFlags.join('')}`;
    if (control !== this.control) {
      this.control = control;
      this.note('control', { phase, mode, sectorFlags });
    }
    if (session.onlineRole) this.order(world.cars);
    else if (f.steps > 0 && this.steps - this.stateAt >= STATE_EVERY) {
      this.stateAt = this.steps;
      this.note('state', { phys: world.cars[session.ownCarId]!.phys });
    }
    for (const g of this.guests) {
      const { x, z } = world.cars[g.carId]!.phys;
      this.rows.put('guest', { frame: this.frames, peer: g.peer, delay: host!.inputDelayOf(g.peer), played: Math.max(-1, host!.playedRecordOf(g.peer)), guessed: g.guessed, held: g.held, ghost: g.ghost, again: host!.replayed, x, z, queued: waiting(this.wires[g.peer]) });
      g.guessed = g.held = g.ghost = 0;
    }
    if (f.at - this.handedOnAt >= HAND_ON) {
      const view = session.viewStats();
      if (view) this.note('view', { ...view });
      this.handOn();
    }
    this.inFrame = false;
    const now = this.now();
    f.work = now - f.at;
    this.rows.put('frame', f);
    this.frames++;
  }

  // ───────────────────────────── the race ─────────────────────────────

  private order(cars: readonly CarEntry[]): void {
    let changed = false;
    for (let i = 0; i < cars.length; i++) {
      const { position } = cars[i]!.timing;
      if (this.places[i] === position) continue;
      this.places[i] = position;
      changed = true;
    }
    if (changed) this.note('order', { places: this.places });
  }

  /** What happened in the race: on the host as it happens, on a guest as it is told. Without the texts: they can name somebody. */
  events(events: readonly GameEvent[]): void {
    for (const e of events) if (!PASSED_OVER.has(e.type)) this.note('event', { ...e, reason: undefined, text: undefined });
  }

  /** Online guest: its own car was put back to the host's state and driven on again; dx, dz: from there to where it was. */
  corrected(own: OwnState, again: number, dx: number, dz: number, jumped: boolean): void {
    if (!this.session) return;
    const flags = (jumped ? FIX_FLAGS.jumped : 0) | (this.session.world.session.control.mode === 'green' ? 0 : FIX_FLAGS.neutral);
    this.rows.put('fix', { at: this.now(), step: this.steps, seq: own.seq, ack: own.ack ?? -1, time: own.time, again, dx, dz, flags });
  }

  /**
   * A letter of the page to itself is back. True: it is late, the next one shall go out at once. (It may have been written before
   * the messages that waited with it. The next one was not: when that is back, they have been read.) `hidden`: a browser
   * slows down the timers of such a page, being late says nothing there.
   */
  letter(hidden = false): boolean {
    const now = this.now(), late = now - this.readAt > LATE;
    this.asking = late && !this.asking;
    if (this.asking) return true;
    if (late && !hidden && this.session) this.rows.put('busy', { from: this.readAt, to: now });
    this.readAt = now;
    return false;
  }

  links<T extends { playerIndex: PlayerIndex; transport: NetTransport }>(players: T[]): T[] {
    return players.map((p) => ({ ...p, transport: this.link(p.transport, p.playerIndex) }));
  }

  /** The link to the side in seat `peer` (the host's is 0), with everything that passes over it written down. */
  link(link: NetTransport, peer: PlayerIndex): NetTransport {
    const tape = this;
    this.wires[peer] = link;
    return {
      get open() { return link.open; },
      send(channel, data) {
        tape.message(peer, 1, channel, data, waiting(link));
        link.send(channel, data);
      },
      buffered: (channel) => link.buffered(channel),
      ...(link.stats ? { stats: () => link.stats!() } : {}),
      get onMessage() { return link.onMessage; },
      set onMessage(fn) {
        link.onMessage = fn && ((channel, data) => {
          tape.message(peer, 0, channel, data, 0);
          const from = tape.now();
          fn(channel, data);
          tape.mail += tape.now() - from;
        });
      },
      get onClose() { return link.onClose; },
      set onClose(fn) { link.onClose = fn; },
      close: () => link.close(),
    };
  }

  /** Never what a message of the reliable channel says, only of which kind it is: names travel in those. */
  private message(peer: number, out: 0 | 1, channel: NetChannel, data: NetPayload, queued: number): void {
    if (!this.session) return;
    const at = this.now();
    const row = { at, step: this.steps, peer, out, kind: 0, bytes: 0, seq: 0, time: 0, queued };
    if (typeof data === 'string') {
      const kind = /"t":"(\w+)"/.exec(data.slice(0, 32))?.[1] ?? '';
      row.kind = Math.max(MESSAGES.indexOf(kind as (typeof MESSAGES)[number]), 0) || MESSAGES.indexOf('other');
      row.bytes = data.length;
      if (kind === 'pause') this.note('hostPauses', { on: data.includes('"paused":true') }, at);
    } else if (channel === 'state' && data.byteLength > 8) {
      const view = new DataView(data);
      row.kind = view.getUint8(0);
      row.bytes = data.byteLength;
      if (row.kind === 1) row.seq = view.getUint16(2);
      else if (row.kind >= 4) row.time = view.getFloat64(1);
      else {
        row.seq = view.getUint16(2);
        row.time = view.getFloat64(8);
        const own = row.kind === 3 ? decodeOwnState(data) : null;
        if (own) this.rows.put('told', { at, peer, out, seq: own.seq, ack: own.ack ?? -1, time: own.time, x: own.phys.x, z: own.phys.z, yaw: own.phys.yaw, speed: own.phys.speed });
      }
    }
    this.rows.put('message', row);
  }
}

/** Bytes that have not left yet, as the host counts them before it sends another snapshot. */
const waiting = (link: NetTransport | undefined): number => (link ? link.buffered('state') + link.buffered('reliable') : 0);

/** The settings that change how the car answers or how the picture moves. */
function relevant(s: Settings): Partial<Settings> {
  const { keyBindings, keyBindingsP2, steeringSensitivity, deadzone, touchSteering, defaultCamera, fov, cameraShake, reduceMotion, quality, graphics } = s;
  return { keyBindings, keyBindingsP2, steeringSensitivity, deadzone, touchSteering, defaultCamera, fov, cameraShake, reduceMotion, quality, graphics };
}
