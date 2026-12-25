/**
 * One running session (race / qualifying / practice / time trial, single or split-screen): owns the WorldState,
 * the RaceScene, the HudLayer, the fixed-step accumulator, the flashback ring and the replay recorder.
 *
 * Per frame: controls per human (one-shots only in the first sub-step) → stepWorld sub-steps → drain events to
 * HUD + audio → input actions (pause, camera, flashback, MFD, Box, fullscreen, HUD) → RenderFrame → scene →
 * audio → HUD. When every human car has finished (or retired from) a race the rest of the field is fast-forwarded
 * off screen; past a simulated-time cap the remaining cars are classified at their projected finish. In a multiplayer
 * session (online, split-screen) a player whose car is out while others still race spectates (spectate.ts).
 */
import type {
  BuiltTrack,
  CameraMode,
  ControlInput,
  GameEvent,
  PlayerIndex,
  RacingLineMode,
  RenderFrame,
  SessionConfig,
  SessionResult,
  Settings,
  ViewSpec,
  WorldState,
} from '../core/types';
import { SIM_DT } from '../core/defaults';
import { smoothFrame } from '../supernova/motion';
import { clamp01 } from '../core/math';
import type { AudioEngine } from '../audio/index';
import type { InputAction, InputManager, PadMenuInput } from '../input/index';
import type { SessionContext } from '../meta/context';
import {
  bluffPit,
  buildRenderFrame,
  buildSessionResult,
  cancelPit,
  concludeRace,
  crashTime,
  createWorld,
  endSession,
  getPlayerCarId,
  isSessionOver,
  orderMate,
  playerCarIds,
  requestPit,
  retireCar,
  RETIRE_BY_CHOICE,
  setErsMode,
  setPlan,
  stepWorld,
} from '../race/index';
import { computeAIInput } from '../ai/index';
import { RaceScene, type RaceSceneOptions } from '../render/RaceScene';
import { CRASH_FLASHBACK_OFFER, HudLayer, OUT_BANNER_SECONDS, type HudCallbacks, type HudFrameInfo, type HudView } from '../ui/hud/index';
import { FixedStepClock, MAX_FRAME_DT, MAX_SUBSTEPS, ONLINE_MAX_BACKLOG, ONLINE_MAX_FRAME_DT, ONLINE_MAX_SUBSTEPS } from './clock';
import { substepInputs, withPendingOneShots } from './controls';
import { FlashbackBuffer, REWIND_SECONDS, flashbacksLeft, rewindableCrash } from './flashback';
import { ReplayRecorder, type ReplayClip } from './replay';
import { dashOf, sceneOptionsFor, type RaceView, type RaceViewStats } from './sceneCars';
import { Spectator } from './spectate';
import { buildViews, nextCamera } from './views';
import { HostSession } from '../net/host';
import { Unseen } from '../net/standIn';
import type { ClientSession } from '../net/client';
import type { NetTransport } from '../net/transport';
import type { Tape } from './record/tape';

/**
 * Seconds of simulation after every human car took the flag before the rest of the race is fast-forwarded; after a
 * crash-out that a flashback can still undo, CRASH_FLASHBACK_OFFER (time to decide; ends early once the buffer no
 * longer reaches back past the crash).
 */
const FINISH_GRACE = 6;
/** A flashback after a crash goes back this many seconds before the car broke / retired. */
const CRASH_REWIND_MARGIN = 3;
/**
 * Real-time budget (ms) per frame for fast-forwarding, and the most simulated seconds it may take before the
 * rest of the race is projected from each car's pace (keeps the wait after an early retirement short).
 */
const FAST_FORWARD_BUDGET_MS = 12;
const FAST_FORWARD_MAX_SIM = 400;
/** advanceTime test hook: simulation steps per input-smoothing update (≈ one 60 Hz frame). */
const MANUAL_CHUNK_STEPS = Math.max(1, Math.round(1 / 60 / SIM_DT));
/** Collision rumble: impulse (N·s) for full strength, duration (ms). */
const RUMBLE_FULL_IMPULSE = 6000;
const RUMBLE_MS = 200;
/** Cameras a spectating player cycles through: the driving ones plus the trackside TV camera. */
const SPECTATE_CAMERAS: readonly CameraMode[] = [...RaceScene.CAMERA_CYCLE, 'tv'];

export interface SessionDeps {
  readonly uiRoot: HTMLElement;
  readonly audio: AudioEngine;
  readonly input: InputManager;
  settings(): Settings;
  /** pause menu → leave to the menus */
  quit(): void;
  /** pause menu → settings overlay; the session calls hudSettingsClosed() when it closes */
  openSettings(): void;
  toggleFullscreen(): void;
  /** every human finished: the App covers the screen while the rest of the race is simulated */
  fastForwardStarted(): void;
  /** the play recorder (?record=1), told what happens; it changes nothing */
  readonly tape?: Tape;
}

/** Everything a replay needs after the session itself is gone. */
export interface ReplayPackage {
  clip: ReplayClip;
  track: BuiltTrack;
  scene: Omit<RaceSceneOptions, 'settings'>;
  focusCarId: number;
}

export interface SessionOutcome {
  result: SessionResult;
  world: WorldState;
  ctx: SessionContext;
  replay: ReplayPackage | null;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** How a frame's real time is used (SessionRuntime.frame). */
export interface FrameTiming {
  /** real time (s) for the simulation clock (online: a slow frame is caught up over the next frames); default `dt` */
  simDt?: number;
  /** the page is hidden (an online host kept running by a background timer): simulate and send, draw nothing */
  background?: boolean;
}

/** Online client with no control this step (pause menu open): coast. */
const COAST: ControlInput = {
  throttle: 0,
  brake: 0,
  steer: 0,
  shiftUp: false,
  shiftDown: false,
  drsPressed: false,
  ersCycle: false,
  limiterToggle: false,
  overtakeHeld: false,
};

/**
 * Online session (docs/plans/phase3-online.md §3): the host runs the world with the remote players' inputs (their
 * links → HostSession); a client shows its ClientSession's mirror world and predicted car. Either way: one local view,
 * no flashback / restart, the pause menu does not stop the world (only the host's pause does, for everyone).
 */
export type SessionNet =
  | {
      role: 'host';
      session: number;
      players: { playerIndex: PlayerIndex; name: string; transport: NetTransport }[];
    }
  | { role: 'client'; client: ClientSession };

export class SessionRuntime {
  world: WorldState;
  readonly track: BuiltTrack;
  readonly config: SessionConfig;
  readonly ctx: SessionContext;
  private readonly deps: SessionDeps;
  private readonly scene: RaceView;
  private hud: HudLayer;
  private readonly views: ViewSpec[];
  private readonly hudViews: HudView[];
  private readonly humans: number[];
  private readonly clock: FixedStepClock;
  private previousFrame?: RenderFrame;
  /** when the last frame began (ms), and the steps it still has to run */
  private frameAt = performance.now();
  private stepsLeft = 0;
  /** online: the player's car in the time a stop of this computer kept from him */
  private readonly unseen = new Unseen();
  private readonly flashbacks = new FlashbackBuffer();
  private readonly recorder = new ReplayRecorder();
  private pending: (ControlInput | null)[] = [null, null];
  private racingLine: RacingLineMode;
  private pausedFlag = false;
  /** human cars retired from the pause menu (final: no flashback) */
  private readonly quit = new Set<number>();
  private humansDoneAt: number | null = null;
  private fastForward = false;
  private fastForwardFrom = 0;
  private disposed = false;
  /** Test aid (URL `autopilot=1`): human cars are driven by the AI controller instead of player input. */
  autopilot = false;
  /** online: the host's link layer / the client's session (null offline) */
  readonly host: HostSession | null = null;
  readonly client: ClientSession | null = null;
  private readonly online: 'host' | 'client' | null;
  /** online host whose page is hidden: its own car is AI-driven meanwhile (see setAway) */
  private away = false;
  /** multiplayer (online, split-screen): per view, who it watches once its player's car is out (empty otherwise) */
  private readonly spectators: Spectator[];
  /** per view: the camera its player drove with, back once spectating ends */
  private readonly drivingCamera: (CameraMode | null)[] = [null, null];

  constructor(deps: SessionDeps, world: WorldState, ctx: SessionContext, track: BuiltTrack, scene: RaceView, net: SessionNet | null) {
    this.deps = deps;
    this.world = world;
    this.scene = scene;
    const config = world.config;
    this.config = config;
    this.ctx = ctx;
    this.track = track;
    this.online = net ? net.role : null;
    // online, a slow frame is caught up instead of dropped (see clock.ts): the host's world is everyone's clock (time
    // it dropped, it would skip a guest's inputs) and a guest's steps are its inputs (time it dropped, the host guesses)
    this.clock = this.online
      ? new FixedStepClock(SIM_DT, ONLINE_MAX_SUBSTEPS, { maxFrameDt: ONLINE_MAX_FRAME_DT, maxBacklog: ONLINE_MAX_BACKLOG })
      : new FixedStepClock(SIM_DT, MAX_SUBSTEPS);
    if (net?.role === 'client') {
      this.client = net.client;
      this.client.useClock({ now: () => performance.now(), owed: (sinceLastStep) => this.clock.owed(sinceLastStep) });
    }
    if (net?.role === 'host') {
      this.host = new HostSession(this.world, track, net.session, deps.tape?.links(net.players) ?? net.players, {
        playerLeft: (_pi, name) => (this.hud as HudLayer | undefined)?.notify(`${name} 已離線`, '改由 AI 代駕', 'warn', 4),
        now: () => performance.now(),
        owed: () => this.clock.owed((performance.now() - this.frameAt) / 1000) + this.stepsLeft * SIM_DT,
      });
    }
    this.scene.dash?.(dashOf(() => this.world, track.length));
    this.humans = playerCarIds(this.world);
    const settings = deps.settings();
    // online: only this computer's car gets a view (the host's other human cars are remote players)
    const local = net?.role === 'client' ? [net.client.carId] : net?.role === 'host' ? [getPlayerCarId(this.world, 0)] : this.humans;
    const { views, hudViews } = buildViews(local, settings.defaultCamera, 0);
    this.views = views;
    this.hudViews = hudViews;
    this.spectators = this.online || this.humans.length > 1 ? views.map((v) => new Spectator(v.carId)) : [];
    const p0 = config.players.find((p) => p.playerIndex === 0);
    this.racingLine = p0 ? p0.assists.racingLine : 'off';
    // split-screen: each half shows its own player's racing-line assist (the pause menu then sets both)
    if (this.hudViews.length > 1) {
      this.hudViews.forEach((v, i) => {
        const player = config.players.find((p) => p.playerIndex === v.playerIndex);
        if (player) this.scene.setRacingLine(player.assists.racingLine, i);
      });
    }
    this.hud = this.createHud(settings);
    deps.input.setSplitScreen(this.views.length > 1);
    deps.input.reset();
    deps.audio.stopSession();
    deps.tape?.begin(this, settings);
  }

  // ───────────────────────────── per frame ─────────────────────────────

  /**
   * One rendered frame of real time `dt` (already clamped by the App). `menuInputs` = pad pause-menu navigation;
   * `timing` = the real time for the simulation clock and whether to draw (see FrameTiming).
   */
  frame(dt: number, fps: number, actions: readonly InputAction[], menuInputs: readonly PadMenuInput[] = [], timing: FrameTiming = {}): void {
    if (this.disposed) return;
    if (this.fastForward) {
      this.runFastForward();
      return;
    }
    this.frameAt = performance.now();
    const { tape } = this.deps;
    tape?.frameStart(timing.simDt ?? dt, timing.background === true);
    // a guest's pause menu does not stop the race (that player just coasts); the host's stops it for everyone
    if (!this.pausedFlag || this.online === 'client') {
      const waiting = this.clock.pending;
      const steps = this.clock.advance(timing.simDt ?? dt);
      tape?.clock(waiting, steps, this.clock.pending);
      if (this.online) this.unseen.frame(timing.simDt ?? dt, steps + Math.floor(this.clock.pending / SIM_DT), this.deps.input.hands(0));
      const controls = this.pausedFlag ? [null, null] : this.readControls();
      if (steps > 0) this.simulate(steps, controls, !timing.background);
      else this.holdOneShots(controls);
    }
    this.dispatchEvents();
    for (const a of actions) {
      if (this.disposed || this.fastForward) return;
      this.handleAction(a);
    }
    for (const m of menuInputs) {
      if (this.disposed || this.fastForward || !this.pausedFlag) break;
      this.handleMenuInput(m);
    }
    if (this.disposed) return;
    if (!this.pausedFlag) this.readSpectateKeys();
    if (!timing.background) this.present(this.pausedFlag ? 0 : dt, fps);
    this.watchFinish();
    tape?.frameEnd(this.clock.pending);
  }

  /** Test hook: advance exactly `steps` simulation steps now (no real-time accumulation) and render once. */
  advanceManual(steps: number, fps: number, actions: readonly InputAction[]): void {
    if (this.disposed) return;
    if (this.fastForward) {
      this.runFastForward();
      return;
    }
    const n = Math.max(0, Math.floor(Number.isFinite(steps) ? steps : 0));
    if (!this.pausedFlag && n > 0) {
      // n steps stand for n·SIM_DT of play: advance input smoothing alongside, one ~1/60 s chunk at a time
      // (the App already ran input.update for the first chunk; one-shots still reach only the first step)
      for (let done = 0; done < n; ) {
        const k = Math.min(MANUAL_CHUNK_STEPS, n - done);
        if (done > 0) this.deps.input.update(k * SIM_DT);
        this.simulate(k, this.readControls());
        done += k;
      }
      this.clock.reset();
    }
    this.dispatchEvents();
    for (const a of actions) {
      if (this.disposed || this.fastForward) return;
      this.handleAction(a);
    }
    if (!this.pausedFlag) this.readSpectateKeys();
    this.present(this.pausedFlag ? 0 : Math.min(MAX_FRAME_DT, n * SIM_DT), fps);
    this.watchFinish();
  }

  // ───────────────────────────── state ─────────────────────────────

  get paused(): boolean {
    return this.pausedFlag;
  }

  get fastForwarding(): boolean {
    return this.fastForward;
  }

  /** Car the (first) view shows: the player's own, or the one they watch while spectating. */
  get viewCarId(): number {
    return this.views[0]?.carId ?? 0;
  }

  /** This computer's (player 1's) own car, whichever car the view shows. */
  get ownCarId(): number {
    return this.spectators[0]?.ownCarId ?? this.viewCarId;
  }

  /** split-screen: player 2's own car (second view), whichever car that view shows; else null */
  get secondOwnCarId(): number | null {
    return this.spectators[1]?.ownCarId ?? this.views[1]?.carId ?? null;
  }

  /** Per view: the car its player watches while spectating (null = their own). */
  get watching(): (number | null)[] {
    return this.views.map((_, i) => this.spectators[i]?.watching ?? null);
  }

  isOver(): boolean {
    if (this.disposed) return false;
    if (this.client) return this.client.result !== null;
    return isSessionOver(this.world);
  }

  /** A notice on the HUD (online: players leaving, the host pausing). */
  notify(title: string, sub: string, tone: 'info' | 'warn' | 'bad' | 'good' = 'info'): void {
    if (!this.disposed) this.hud.notify(title, sub, tone, 4);
  }

  /** Online role of this session (null offline). */
  get onlineRole(): 'host' | 'client' | null {
    return this.online;
  }

  setPaused(paused: boolean): void {
    if (this.disposed || this.fastForward || paused === this.pausedFlag) return;
    this.deps.tape?.did('setPaused', paused);
    this.pausedFlag = paused;
    if (this.online !== 'client') this.clock.reset();
    this.previousFrame = undefined;
    this.pending = [null, null];
    // keys physically held stay held: keyups are tracked during the pause (blur / hidden tab reset them on their own)
    this.deps.input.reset(true);
    if (this.online !== 'client') this.deps.audio.setPaused(paused);
    this.hud.setPaused(paused, this.world);
    // the host's pause menu stops the race for everyone
    this.host?.setPaused(paused);
  }

  /** The page is hidden: the App runs no frames until it is shown and then skips that time (not caught up). */
  pageHidden(): void {
    this.previousFrame = undefined;
    this.client?.skipTime();
  }

  /**
   * Online host: its page is hidden (true) / shown again (false). The race goes on for everyone (the App keeps it
   * running on a background timer); meanwhile the host's own car is driven by the AI controller, as a guest's car is
   * once its inputs stop, and the session sounds fade out.
   */
  setAway(away: boolean): void {
    if (this.disposed || this.online !== 'host' || away === this.away) return;
    this.away = away;
    this.deps.audio.setPaused(away || this.pausedFlag || this.fastForward);
    if (!away) this.hud.notify('已回到比賽', '離開畫面期間由 AI 代駕', 'info', 3);
  }

  /** Settings overlay (opened from the pause menu) closed: the pause menu takes input again. */
  hudSettingsClosed(): void {
    if (!this.disposed) this.hud.onSettingsClosed();
  }

  applySettings(settings: Settings): void {
    if (this.disposed) return;
    this.hud.applySettings(settings);
    this.scene.applySettings?.(settings);
  }

  /** Whether the refresh of the screen at `at` (ms) gets a picture. One without gets no frame at all, the next one takes its time. */
  due(at: number): boolean {
    return this.fastForward || (this.scene.due?.(at) ?? true);
  }

  /** How the race view keeps up, where it can tell. */
  viewStats(): RaceViewStats | undefined {
    return this.scene.stats?.();
  }

  /** Why a flashback is not possible right now (zh-TW), or null when it is. */
  private flashbackBlock(): string | null {
    const w = this.world;
    if (this.online) return '線上模式無法回溯';
    if (w.config.rules.flashbacks === 0) return '本節不提供回溯';
    if (w.session.phase === 'finished') return '節次已結束';
    // a retirement chosen from the pause menu is final (rewinding would put the car back in the race); a crash is not
    if (this.humans.some((id) => w.cars[id]?.status === 'retired' && this.quit.has(id))) return '退賽後無法回溯';
    // so is an elimination: it is the race's verdict, not a crash
    if (this.humans.some((id) => w.session.elimination?.out.includes(id))) return '淘汰後無法回溯';
    // every human car crashed out longer ago than the buffer reaches: rewinding would not bring one back
    if (this.humans.length > 0 && this.humans.every((id) => w.cars[id]?.status === 'retired') && this.rewindableCrash() === null) {
      return '撞車已超過可回溯的時間';
    }
    if (flashbacksLeft(w.config.rules, w.flashbacksUsed) === 0) return '回溯次數已用完';
    return null;
  }

  /** Earliest crash (car broke / retired) of a human car the flashback buffer still reaches back past, else null. */
  private rewindableCrash(): number | null {
    return rewindableCrash(
      this.humans.map((id) => crashTime(this.world, id)),
      this.flashbacks.oldestTime,
    );
  }

  /** Rewind ~5 s with HUD / sound feedback. Returns false when not allowed / nothing stored. */
  flashback(): boolean {
    if (this.disposed || this.fastForward) return false;
    const w = this.world;
    const blocked = this.flashbackBlock();
    // after a crash (broken car / retired) rewind to just before it, not only the usual few seconds (a crash longer
    // ago than the buffer reaches stays: in split screen the other player rewinds the usual few seconds)
    const crash = this.rewindableCrash();
    const seconds = crash === null ? REWIND_SECONDS : Math.max(REWIND_SECONDS, w.time - crash + CRASH_REWIND_MARGIN);
    const restored = blocked ? null : this.flashbacks.rewind(w.time, seconds);
    if (!restored) {
      this.hud.notifyFlashback(false, blocked ?? '沒有可回溯的紀錄');
      this.deps.audio.ui('error');
      return false;
    }
    this.deps.tape?.did('flashback');
    restored.events = [];
    restored.flashbacksUsed = w.flashbacksUsed + 1;
    w.events.length = 0;
    this.world = restored;
    this.recorder.truncateAfter(restored.time);
    this.previousFrame = undefined;
    this.clock.reset();
    this.pending = [null, null];
    this.humansDoneAt = null;
    this.deps.input.reset();
    const left = flashbacksLeft(restored.config.rules, restored.flashbacksUsed);
    const back = Math.round(Math.max(0, w.time - restored.time));
    this.hud.notifyFlashback(true, left < 0 ? `倒帶 ${back} 秒` : `倒帶 ${back} 秒・剩餘 ${left} 次`);
    this.deps.audio.ui('back');
    return true;
  }

  /** Career / My Team sessions count as played: no restart there (nor online). */
  private get restartable(): boolean {
    return !this.online && this.ctx.returnTo !== 'career' && this.ctx.returnTo !== 'myTeam';
  }

  /** Same config from the start: new world, fresh HUD, empty flashback / replay buffers. */
  restart(): void {
    if (this.disposed || !this.restartable) return;
    this.deps.tape?.did('restart');
    const settings = this.deps.settings();
    this.world = createWorld(this.config, this.track);
    this.previousFrame = undefined;
    this.hud.destroy();
    this.hud = this.createHud(settings);
    this.flashbacks.clear();
    this.recorder.clear();
    this.quit.clear();
    this.spectators.forEach((s, i) => {
      if (s.watching !== null) this.showCar(i, null);
      s.reset();
    });
    this.clock.reset();
    this.pending = [null, null];
    this.humansDoneAt = null;
    this.fastForward = false;
    this.pausedFlag = false;
    this.deps.audio.stopSession();
    this.deps.audio.setPaused(false);
    this.deps.input.reset();
  }

  /** Final classification + the recorded replay (call once the session is over). */
  finish(): SessionOutcome {
    const result = this.client?.result?.result ?? buildSessionResult(this.world);
    const clip = this.recorder.length >= 2 ? this.recorder.toClip() : null;
    return {
      result,
      world: this.world,
      ctx: this.ctx,
      replay: clip ? { clip, track: this.track, scene: { ...sceneOptionsFor(this.world), racingLine: 'off' }, focusCarId: this.ownCarId } : null,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.deps.tape?.end();
    this.disposed = true;
    this.host?.dispose();
    this.client?.dispose();
    this.hud.destroy();
    this.scene.dispose();
    this.deps.audio.stopSession();
    this.deps.input.setSplitScreen(false);
    this.deps.input.reset();
  }

  // ───────────────────────────── internals ─────────────────────────────

  private createHud(settings: Settings): HudLayer {
    const cb: HudCallbacks = {
      resume: () => this.setPaused(false),
      restart: this.restartable ? () => this.restart() : undefined,
      quit: () => this.deps.quit(),
      openSettings: () => this.deps.openSettings(),
      requestPit: (carId, compound, fuel) => (this.client ? this.client.requestPit(compound, fuel) : requestPit(this.world, carId, compound, fuel)),
      cancelPit: (carId) => (this.client ? this.client.cancelPit() : cancelPit(this.world, carId)),
      setErsMode: (carId, mode) => (this.client ? this.client.setErsMode(mode) : setErsMode(this.world, carId, mode)),
      setPlan: (carId, id) => (this.client ? this.client.setPlan(id) : setPlan(this.world, carId, id)),
      bluffPit: (carId) => (this.client ? this.client.bluffPit() : bluffPit(this.world, this.track, carId)),
      orderMate: (carId, kind) => (this.client ? this.client.orderMate(kind) : orderMate(this.world, this.track, carId, kind)),
      setRacingLine: (mode) => {
        this.racingLine = mode;
        this.scene.setRacingLine(mode);
      },
      setCamera: (playerIndex, mode) => this.setCamera(playerIndex, mode),
      flashback: () => {
        if (this.flashback()) this.setPaused(false);
      },
      endSession: () => {
        if (!this.client) endSession(this.world);
        this.setPaused(false);
      },
      // only the chosen player retires; the race runs on (watchFinish fast-forwards once every human is out)
      retire: (playerIndex) => {
        if (this.client) {
          this.client.retire();
          this.setPaused(false);
          return;
        }
        // online host: its own car only (the others are remote players)
        const own = this.online ? [getPlayerCarId(this.world, 0)] : this.humans;
        for (const id of own) {
          const car = this.world.cars[id];
          if (!car || (playerIndex !== undefined && car.playerIndex !== playerIndex)) continue;
          if (car.status !== 'finished' && car.status !== 'retired') {
            retireCar(this.world, id, RETIRE_BY_CHOICE);
            this.quit.add(id);
          }
        }
        this.setPaused(false);
      },
    };
    return new HudLayer(this.deps.uiRoot, this.track, this.hudViews, settings, this.deps.tape?.hud(cb) ?? cb, this.online, this.deps.input.touch);
  }

  private viewIndexOf(playerIndex: 0 | 1): number {
    return this.hudViews.findIndex((v) => v.playerIndex === playerIndex);
  }

  private setCamera(playerIndex: 0 | 1, mode: CameraMode): void {
    const view = this.views[this.viewIndexOf(playerIndex)];
    if (view) view.camera = mode;
  }

  /** Current controls of every human player, indexed by playerIndex (null = no such player). */
  private readControls(): (ControlInput | null)[] {
    const out: (ControlInput | null)[] = [null, null];
    // the D-pad works that player's open MFD: down the next row, left/right its value (spectating: switches car)
    for (const s of this.deps.input.consumePadSteps()) {
      const spectator = this.spectators[this.viewIndexOf(s.playerIndex)];
      if (spectator?.isOut(this.world)) {
        if (s.step !== 0) spectator.step(s.step);
      } else this.hud.stepMfd(s.playerIndex, s.step);
    }
    for (const pi of [0, 1] as const) this.deps.input.setPadRows(pi, this.hud.mfdTakesRows(pi));
    for (const v of this.hudViews) {
      if (!this.humans.includes(v.carId)) continue;
      const pi = v.playerIndex;
      const raw = this.deps.input.getControl(pi);
      const car = this.client ? this.client.car : this.world.cars[getPlayerCarId(this.world, pi)];
      this.deps.input.setVehicleSpeed(pi, car?.phys.speed ?? null);
      // the ERS assist picks the mode itself, so the key does nothing: tell the player
      if (raw.ersCycle && car?.assists.ersAssist) this.hud.notifyErsAssist(pi);
      out[pi] = withPendingOneShots(raw, this.pending[pi] ?? null);
    }
    return out;
  }

  /** A frame that ran no sub-step: keep its one-shot presses for the next step. */
  private holdOneShots(controls: readonly (ControlInput | null)[]): void {
    this.pending = controls.map((c) => (c ? { ...c } : null));
  }

  private simulate(steps: number, controls: readonly (ControlInput | null)[], interpolate = false): void {
    this.previousFrame = undefined;
    const { first, rest } = substepInputs(controls);
    const client = this.client;
    if (client) {
      // a client predicts its own car only; the host runs the world
      for (let k = 0; k < steps; k++) {
        const car = client.car;
        const own = (k === 0 ? first : rest)[0] ?? null;
        const input = this.autopilot && car ? computeAIInput(this.world, car, this.track, SIM_DT) : this.unseen.drive(this.world, car, this.track, own);
        if (interpolate && k === steps - 1) this.previousFrame = client.renderFrame(0);
        client.step(input ?? COAST);
        this.deps.tape?.step(client.car, input);
      }
      this.pending = [null, null];
      return;
    }
    for (let k = 0; k < steps; k++) {
      this.stepsLeft = steps - 1 - k;
      const local = this.autopilot ? this.autopilotInputs() : k === 0 ? first : rest;
      let inputs = local;
      if (this.host) {
        // the remote players' inputs for this step (one-shots fire once) beside the host's own
        inputs = [local[0] ?? null, null, null, null];
        this.host.fillInputs(inputs);
        if (this.autopilot) for (const id of this.humans) this.autopilotFor(id, inputs, true);
        else if (this.away) this.autopilotFor(getPlayerCarId(this.world, 0), inputs, false);
        else inputs[0] = this.unseen.drive(this.world, this.world.cars[this.ownCarId], this.track, inputs[0] ?? null);
      }
      if (interpolate && k === steps - 1) this.previousFrame = buildRenderFrame(this.world, this.track);
      stepWorld(this.world, this.track, inputs, SIM_DT);
      this.afterStep();
      this.host?.afterStep();
      this.deps.tape?.step(this.world.cars[this.ownCarId], inputs[0]);
    }
    this.pending = [null, null];
  }

  /** AI-computed controls for every human car (autopilot test aid), indexed by playerIndex. */
  private autopilotInputs(): (ControlInput | null)[] {
    const out: (ControlInput | null)[] = [null, null, null, null];
    for (const id of this.humans) this.autopilotFor(id, out, false);
    return out;
  }

  /** `out[playerIndex]` = the AI controller's input for human car `id` (only where none is set, if `fillOnly`). */
  private autopilotFor(id: number, out: (ControlInput | null)[], fillOnly: boolean): void {
    const car = this.world.cars[id];
    if (!car || car.playerIndex < 0) return;
    if (fillOnly && out[car.playerIndex]) return;
    out[car.playerIndex] = computeAIInput(this.world, car, this.track, SIM_DT);
  }

  private afterStep(): void {
    const w = this.world;
    // copies of the world are only kept where the player may go back to one (flashbackBlock)
    if (!this.online && w.config.rules.flashbacks !== 0 && w.session.phase !== 'finished') this.flashbacks.record(w);
    this.recorder.maybeRecord(w.time, () => buildRenderFrame(w, this.track));
  }

  private dispatchEvents(): void {
    const w = this.world;
    let events: GameEvent[];
    if (this.client) {
      // what the host reports (local prediction events are dropped by the client session)
      w.events.length = 0;
      events = this.client.takeEvents();
    } else {
      events = w.events.splice(0, w.events.length);
      this.host?.forwardEvents(events);
    }
    if (events.length === 0) return;
    this.deps.tape?.events(events);
    this.hud.handleEvents(events, w);
    // online: sound and rumble are for this computer's car only (the others are remote players)
    this.deps.audio.handleEvents(events, this.online ? [this.ownCarId] : this.humans);
    for (const ev of events) {
      if (ev.type !== 'collision') continue;
      if (this.online) {
        if (ev.carId === this.ownCarId) this.deps.input.rumble(0, clamp01(ev.impulse / RUMBLE_FULL_IMPULSE), RUMBLE_MS);
        continue;
      }
      const pi = w.cars[ev.carId]?.playerIndex;
      if (pi === 0 || pi === 1) this.deps.input.rumble(pi, clamp01(ev.impulse / RUMBLE_FULL_IMPULSE), RUMBLE_MS);
    }
  }

  private handleAction(a: InputAction): void {
    const pi = a.playerIndex;
    switch (a.action) {
      case 'pause': {
        // with the 操作說明 panel open the pause key closes it and the race stays paused
        const outcome = this.hud.onPauseKey(this.pausedFlag);
        if (outcome !== 'stay') this.setPaused(outcome === 'pause');
        return;
      }
      case 'fullscreen':
        this.deps.toggleFullscreen();
        return;
      default:
        break;
    }
    if (this.pausedFlag) return;
    switch (a.action) {
      case 'camera': {
        const i = this.viewIndexOf(pi);
        const view = this.views[i];
        if (view) view.camera = nextCamera(this.isWatching(i) ? SPECTATE_CAMERAS : RaceScene.CAMERA_CYCLE, view.camera);
        break;
      }
      case 'flashback':
        this.flashback();
        break;
      case 'mfd':
        this.hud.toggleMfd(pi);
        break;
      case 'pitRequest':
        this.togglePit(pi);
        break;
      case 'hud':
        this.hud.toggleVisible();
        break;
      default:
        break;
    }
  }

  /** Gamepad in the pause menu: D-pad moves / changes values, A confirms, B resumes (menu callbacks may dispose us). */
  private handleMenuInput(m: PadMenuInput): void {
    if (m === 'back') {
      if (this.hud.onPauseKey(true) === 'resume') this.setPaused(false);
    } else if (m === 'confirm') this.hud.activateMenu();
    else if (m !== 'tabPrev' && m !== 'tabNext') this.hud.navigateMenu(m);
  }

  private togglePit(playerIndex: 0 | 1): void {
    const w = this.world;
    const carId = this.client ? this.client.carId : getPlayerCarId(w, playerIndex);
    const car = w.cars[carId];
    if (!car) return;
    const compound = this.hud.getMfdCompound(playerIndex) ?? car.pit.nextCompound;
    const fuel = this.hud.getMfdFuel(playerIndex);
    if (this.client) {
      if (car.pit.requested) {
        if (car.pit.phase === 'none') this.client.cancelPit();
      } else this.client.requestPit(compound, fuel);
      return;
    }
    if (car.pit.requested) {
      if (car.pit.phase === 'none') {
        this.deps.tape?.did('cancelPit', carId);
        cancelPit(w, carId);
      }
      return;
    }
    this.deps.tape?.did('requestPit', carId, compound, fuel);
    requestPit(w, carId, compound, fuel);
  }

  private present(dt: number, fps: number): void {
    const w = this.world;
    this.updateSpectating();
    for (let i = 0; i < this.views.length; i++) {
      const view = this.views[i] as ViewSpec;
      const pi = this.hudViews[i]?.playerIndex ?? 0;
      view.lookBack = !this.pausedFlag && this.deps.input.isHeld('lookBack', pi);
    }
    const frame = this.client ? this.client.renderFrame(dt) : buildRenderFrame(w, this.track);
    if (this.previousFrame) smoothFrame(this.previousFrame, frame, clamp01(this.clock.pending / SIM_DT));
    this.scene.render(frame, this.views, dt);
    this.deps.tape?.picture(frame, this.views[0], this.scene.getCamera?.(0));
    // the listening view: P1's, unless P1 spectates while P2 still drives (P2's on-board sound stays P2's camera's)
    const li = this.views.length > 1 && this.isWatching(0) && !this.isWatching(1) ? 1 : 0;
    const v0 = this.views[li];
    if (!this.pausedFlag && v0) {
      // split-screen: P2's car is a co-listener so its own engine never fades out with distance from P1's camera
      // and shares the ambience / on-board mix (wind, surface, interior engine) with P1
      const second = this.views[1 - li];
      const others = second ? [second.carId] : [];
      this.deps.audio.update(frame, v0.carId, v0.camera, this.scene.getCameraPosition(li), dt, others, second ? { carId: second.carId, camera: second.camera } : undefined);
      this.deps.audio.followRace(w, v0.carId);
    }
    const info: HudFrameInfo = {
      fps,
      cameras: this.views.map((v) => v.camera),
      // 0 hides the pause-menu item whenever a flashback is not possible (finished, retired, used up)
      flashbacksLeft: this.flashbackBlock() ? 0 : flashbacksLeft(w.config.rules, w.flashbacksUsed),
      racingLine: this.racingLine,
      replay: null,
      input: this.deps.input.hudInput(),
      ...(this.host ? { ping: this.host.pings().map((p) => ({ name: p.name, ms: p.ms })) } : {}),
      ...(this.client ? { ping: [{ name: null, ms: this.client.ping }] } : {}),
      ...(this.host ? { net: () => ({ role: 'host' as const, links: (this.host as HostSession).linkStats() }) } : {}),
      ...(this.client ? { net: () => ({ role: 'guest' as const, link: (this.client as ClientSession).linkStats() }) } : {}),
    };
    this.hud.update(w, dt, info);
  }

  /** Spectating players: the steer keys switch car (a key going down = one step). */
  private readSpectateKeys(): void {
    this.spectators.forEach((s, i) => {
      const pi = this.hudViews[i]?.playerIndex ?? 0;
      s.keys(this.deps.input.isHeld('steerLeft', pi), this.deps.input.isHeld('steerRight', pi));
    });
  }

  /**
   * Multiplayer: a view whose player's car is out follows another car once the 退賽 banner has had its time (or at the
   * first switch press), and its own car again whenever that races on (a split-screen flashback).
   */
  private updateSpectating(): void {
    this.spectators.forEach((s, i) => {
      if (s.update(this.world, this.spectateDelay(s.ownCarId))) this.showCar(i, s.watching);
    });
  }

  /** View `i` shows car `watching` (null = its player's own car; the driving camera comes back). */
  private showCar(i: number, watching: number | null): void {
    const view = this.views[i];
    const own = this.spectators[i]?.ownCarId;
    if (!view || own === undefined) return;
    if (view.carId === own) this.drivingCamera[i] = view.camera;
    else if (watching === null) view.camera = this.drivingCamera[i] ?? view.camera;
    view.carId = watching ?? own;
    this.hud.watchCar(this.hudViews[i]?.playerIndex ?? 0, watching);
    // a guest's one view: the others are shown as the host had them while it spectates
    this.client?.setSpectating(watching !== null);
  }

  private isWatching(i: number): boolean {
    return (this.spectators[i]?.watching ?? null) !== null;
  }

  /** Seconds car `carId`'s 退賽 banner stays (as the HUD shows it): longer while a flashback can undo the crash. */
  private spectateDelay(carId: number): number {
    const car = this.world.cars[carId];
    if (!car || car.status !== 'retired' || car.penalties?.disqualified === true) return OUT_BANNER_SECONDS;
    return !this.online && !this.quit.has(carId) && this.flashbackBlock() === null ? CRASH_FLASHBACK_OFFER : OUT_BANNER_SECONDS;
  }

  /** Race / practice / qualifying: once every human car is done, fast-forward the rest of the field after a short grace. */
  private watchFinish(): void {
    const w = this.world;
    // a client's session ends with the host's result
    if (this.client) return;
    const allDone =
      w.session.kind !== 'timeTrial' &&
      w.session.phase !== 'finished' &&
      this.humans.length > 0 &&
      this.humans.every((id) => {
        const st = w.cars[id]?.status;
        return st === 'finished' || st === 'retired';
      });
    if (!allDone) {
      this.humansDoneAt = null;
      return;
    }
    if (this.humansDoneAt === null) this.humansDoneAt = w.time;
    const grace = this.rewindableCrash() !== null && this.flashbackBlock() === null ? CRASH_FLASHBACK_OFFER : FINISH_GRACE;
    if (this.pausedFlag || w.time - this.humansDoneAt < grace) return;
    this.fastForward = true;
    this.fastForwardFrom = w.time;
    this.deps.audio.setPaused(true);
    this.deps.fastForwardStarted();
  }

  private runFastForward(): void {
    const w = this.world;
    const start = now();
    while (!isSessionOver(w) && now() - start < FAST_FORWARD_BUDGET_MS) {
      for (let k = 0; k < 60 && !isSessionOver(w); k++) {
        // finished human cars do their cool-down lap on the AI controller (coasting would leave the road)
        stepWorld(w, this.track, this.autopilotInputs(), SIM_DT);
        this.recorder.maybeRecord(w.time, () => buildRenderFrame(w, this.track));
      }
      w.events.length = 0;
      if (w.time - this.fastForwardFrom > FAST_FORWARD_MAX_SIM) {
        if (w.session.kind === 'race') concludeRace(w, this.track);
        else endSession(w);
      }
    }
    w.events.length = 0;
  }
}
