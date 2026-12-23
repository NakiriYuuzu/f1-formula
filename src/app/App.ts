/**
 * App: the top-level state machine boot → menu → loading → session (running | paused) → results | replay → menu.
 *
 * Owns the single GameRenderer, the MenuSystem (+ 3D showroom / podium behind it), AudioEngine and InputManager,
 * and at most one SessionRuntime or ReplayRuntime. Runs the requestAnimationFrame loop (clamped dt, fixed-step
 * simulation inside the session), auto-pauses on tab hide / window blur / a phone turned to portrait (also when it
 * happened during loading),
 * resumes audio on user gestures, suspends driving input
 * while the settings overlay or a text field has focus, and exposes the test hooks window.render_game_to_text()
 * and window.advanceTime(ms).
 */
import type { DeviceForm, QualityLevel, SessionConfig, SessionResult, Settings, WorldState } from '../core/types';
import { SIM_DT } from '../core/defaults';
import { percentLevel } from '../core/graphics';
import { AudioEngine } from '../audio/index';
import { getLayout, hasLayout } from '../data/tracks/index';
import { InputManager, isTextEntryTarget } from '../input/index';
import type { SessionContext } from '../meta/context';
import { loadSettings } from '../meta/save';
import { buildQuickStart } from '../meta/sessionBuilder';
import { readRecord, writeRecord } from '../meta/storage';
import { GameRenderer } from '../render/GameRenderer';
import { RaceScene } from '../render/RaceScene';
import { sceneOptionsFor, type RaceView, type RaceViewFactory } from './sceneCars';
import { autoRecordKey, bootQuality, canvasMsaaOutlivesStep, guessQuality, lowerQuality, parseAutoRecord, readGpuName } from '../render/core/autoQuality';
import { resetQualityTuning, tuneQuality } from '../render/core/quality';
import { ShowroomScene } from '../render/ShowroomScene';
import { MenuSystem, type MenuCallbacks, type ShowroomCar } from '../ui/menus/index';
import { QUALITY_LABEL } from '../ui/menus/labels';
import { BackgroundTicker } from './backgroundTicker';
import { BenchPanel } from './bench/benchPanel';
import { runBench, type BenchHost } from './bench/benchRunner';
import { buildBenchSession } from './bench/benchSession';
import { BENCH_FRAME_MS, parseBench, type BenchParams, type BenchResult, type BenchScenario } from './bench/benchSpec';
import { FpsMeter, MAX_FRAME_DT, clampFrameDt } from './clock';
import { fullscreenApi, type DeviceWatcher } from './device';
import { reportError } from './errorOverlay';
import { parseQuickStart } from './quickStart';
import { ReplayRuntime, type ReplayDeps } from './ReplayRuntime';
import { createWorld, forceIncident } from '../race/index';
import { SessionRuntime, type FrameTiming, type SessionDeps, type SessionNet, type SessionOutcome } from './SessionRuntime';
import { OnlineController } from './online';
import { setOnlineHooks } from '../ui/menus/onlineHooks';
import { ClientSession } from '../net/client';
import { buildTextState, type AppScreen } from './textState';

declare global {
  interface Window {
    /** Test hook: concise JSON description of the current screen / session. */
    render_game_to_text?: () => string;
    /** Test hook: advance the running session deterministically by round(ms / SIM_DT) steps and render once. */
    advanceTime?: (ms: number) => void;
    /** Test hook: force a race-control incident in the running race (yellow flag, VSC, safety car, red flag). */
    debug_force_incident?: (kind: 'yellow' | 'vsc' | 'sc' | 'red') => boolean;
    /** Test hook: renderer statistics of the last rendered frame (performance measurement). */
    render_debug_info?: () => { fps: number; calls: number; triangles: number; geometries: number; textures: number; programs: number };
    /** Benchmark mode (?bench=1): the rows measured so far, final once `done` is true. */
    __benchResult?: BenchResult;
  }
}

/** Consecutive failing frames of a session / replay before it is abandoned. */
const MAX_ERROR_STREAK = 10;
const CLEAR_COLOR = 0x07090d;
const LOADING_TEXT = '載入賽道與賽車中…';
const FAST_FORWARD_TEXT = '其他車手衝線中，正在統計成績…';

/** Resolves once the current frame has been painted (or after a short timeout in a background tab). */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve();
    };
    requestAnimationFrame(() => window.setTimeout(finish, 0));
    window.setTimeout(finish, 150);
  });
}

/** Best effort: iOS has no lock, and the DOM typings dropped it. */
function lockLandscape(): Promise<void> | undefined {
  const orientation = (screen as { orientation?: { lock?: (o: string) => Promise<void> } }).orientation;
  return orientation?.lock?.('landscape');
}

export class App {
  private settings: Settings;
  private readonly gr: GameRenderer;
  private readonly createRaceView: (...args: Parameters<RaceViewFactory>) => Promise<RaceView>;
  /** races are drawn with WebGPU, as far as is known: which graphics settings the menus offer */
  private webgpu: boolean;
  private readonly menus: MenuSystem;
  private readonly audio: AudioEngine;
  private readonly input: InputManager;
  private readonly fps = new FpsMeter();
  private state: AppScreen = 'boot';
  private session: SessionRuntime | null = null;
  private replay: ReplayRuntime | null = null;
  private results: SessionOutcome | null = null;
  private showroom: ShowroomScene | null = null;
  private showroomFailed = false;
  private showroomCar: ShowroomCar | null = null;
  private podiumCars: ShowroomCar[] | null = null;
  private canvasCleared = false;
  private overlayOpen = false;
  private textFocus = false;
  /** the window lost focus (blur) and has not regained it */
  private windowBlurred = false;
  private loadToken = 0;
  private rafId = 0;
  private lastFrameAt: number | null = null;
  /** advanceTime() ran since the last animation frame: that frame must not add real time to the simulation */
  private manualStepped = false;
  /** the next animation frame starts fresh (after a blocking load) */
  private skipDt = false;
  /** online host with its page hidden: frames from a worker timer instead of animation frames (see backgroundTicker) */
  private readonly background = new BackgroundTicker(() => this.backgroundFrame());
  private errorStreak = 0;
  /** benchmark mode (?bench=1): the page runs the scenarios instead of the menus; no auto-pause, no animation loop */
  private readonly bench: BenchParams | null;
  private started = false;
  private destroyed = false;
  /** WebGL renderer string, the input of the automatic quality pick */
  private readonly gpu: string;
  /** the device form at boot: the automatic quality pick and its record are made for it */
  private readonly bootForm: DeviceForm;
  private readonly device: DeviceWatcher;
  private unsubscribeRotate: (() => void) | null = null;
  /** the tier automatic quality keeps (Settings.qualityAuto): a first pick for this GPU, stepped down when races run slow */
  private autoLevel: QualityLevel = 'high';

  private readonly sessionDeps: SessionDeps;
  private readonly replayDeps: ReplayDeps;
  /** online room (menus host / join through it; null hooks in tests) */
  private readonly online: OnlineController;
  /** the running online host session ends the weekend (its result is final) */
  private onlineFinal = true;

  /** Throws if WebGL 2 is unavailable (GameRenderer). */
  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement, device: DeviceWatcher, raceView?: RaceViewFactory) {
    this.bench = parseBench(window.location.search);
    this.device = device;
    this.gpu = readGpuName();
    this.bootForm = device.form;
    this.settings = loadSettings();
    // the benchmark never reads the player's quality and never saves what it sets
    if (this.bench) {
      // the context's canvas MSAA follows the first tier listed unless the URL forces it
      this.settings = { ...this.settings, quality: this.bench.qualities[0] ?? 'low', graphics: { scale: percentLevel(this.bench.scale) } };
      if (this.bench.antialias === false) this.settings.graphics.antialias = 'off';
    } else if (this.settings.qualityAuto === true) {
      this.autoLevel = this.pickAutoLevel();
      this.settings = { ...this.settings, quality: this.autoLevel };
    }
    this.gr = new GameRenderer(canvas, this.settings);
    // the benchmark measures the WebGL tiers
    const preferred = this.bench ? undefined : raceView;
    this.webgpu = preferred !== undefined;
    void preferred?.available?.then((yes) => (this.webgpu = yes));
    // after the frame: the step re-applies the settings, which must not happen in the middle of a draw
    const starved = (canvasSamples: number) => (): void => queueMicrotask(() => this.stepAutoQuality(canvasSamples));
    this.createRaceView = async (track, options) => {
      const view = await preferred?.(track, { ...options, onStarved: starved(0) });
      this.webgpu = Boolean(view);
      return view ?? new RaceScene(this.gr, track, options);
    };
    this.gr.onStarved = starved(this.gr.canvasSamples);
    this.audio = new AudioEngine(this.settings);
    this.input = new InputManager(this.settings);
    const getSettings = (): Settings => this.settings;
    const toggleFullscreen = (): void => this.toggleFullscreen();
    this.sessionDeps = {
      uiRoot,
      audio: this.audio,
      input: this.input,
      settings: getSettings,
      quit: () => this.quitSession(),
      openSettings: () => this.openSettingsOverlay(),
      toggleFullscreen,
      fastForwardStarted: () => this.menus.showLoading(FAST_FORWARD_TEXT, false),
    };
    this.replayDeps = { uiRoot, audio: this.audio, settings: getSettings, toggleFullscreen, hudInput: () => this.input.hudInput() };
    const callbacks: MenuCallbacks = {
      startSession: (config, ctx) => this.startSession(config, ctx),
      applySettings: (s) => this.applySettings(s),
      showroom: (car) => this.setShowroom(car),
      podium: (cars) => this.setPodium(cars),
      uiSound: (kind) => {
        void this.audio.resume();
        this.audio.ui(kind);
      },
      toggleFullscreen,
      resultsClosed: () => this.resultsClosed(),
      requestTilt: () => this.input.requestTilt(),
      tiltStatus: () => this.input.tiltStatus,
      graphics: () => {
        const { width, height } = this.gr.renderer.domElement;
        return { webgpu: this.webgpu, frame: this.session ? { fps: this.fps.fps, ...(this.session.viewStats() ?? { width, height, building: false }) } : undefined };
      },
    };
    this.menus = new MenuSystem(uiRoot, this.settings, callbacks);
    this.online = new OnlineController({
      start: (session, config, final) => this.startClientSession(session, config, final),
      closed: (reason) => this.onlineClosed(reason),
    });
    setOnlineHooks(this.online);
  }

  /** Attach listeners, expose test hooks, show the title (or a URL quick start) and start the frame loop. */
  start(): void {
    if (this.started || this.destroyed) return;
    this.started = true;
    this.input.attach(window, { initialMode: this.device.form === 'desktop' ? 'keyboard' : 'touch' });
    for (const type of ['pointerdown', 'keydown', 'touchstart'] as const) {
      window.addEventListener(type, this.onGesture, { capture: true, passive: true });
    }
    // `click` carries user activation on touch and `pointerdown` does not: the iOS motion prompt needs a click
    window.addEventListener('click', this.onTiltClick, { capture: true });
    this.unsubscribeRotate = this.device.onRotate((blocked) => {
      if (blocked) this.autoPause();
    });
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('focus', this.onWindowFocus);
    // closing / reloading the page leaves an online room at once (the others need not wait for the link to time out)
    window.addEventListener('pagehide', this.onPageHide);
    document.addEventListener('focusin', this.onFocusIn);
    document.addEventListener('focusout', this.onFocusOut);
    window.render_game_to_text = () => this.renderGameToText();
    window.advanceTime = (ms: number) => this.advanceTime(ms);
    window.debug_force_incident = (kind) => {
      const s = this.session;
      return s ? forceIncident(s.world, s.track, kind) : false;
    };
    window.render_debug_info = () => {
      const info = this.gr.renderer.info;
      return {
        fps: this.fps.fps,
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        programs: info.programs?.length ?? 0,
      };
    };

    if (this.bench) {
      this.startBench(this.bench);
      return;
    }
    const quick = parseQuickStart(window.location.search, hasLayout);
    let quickStarted = false;
    if (quick) {
      try {
        const { config, ctx } = buildQuickStart(quick);
        this.startSession(config, ctx);
        quickStarted = true;
      } catch (err) {
        reportError(err, '快速開始');
      }
    }
    if (!quickStarted) {
      this.setState('menu');
      this.menus.showMain();
    }
    this.rafId = requestAnimationFrame(this.loop);
  }

  /** Tear everything down (listeners, session, scenes, audio, renderer). */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.rafId);
    this.background.stop();
    this.loadToken++;
    for (const type of ['pointerdown', 'keydown', 'touchstart'] as const) {
      window.removeEventListener(type, this.onGesture, { capture: true });
    }
    window.removeEventListener('click', this.onTiltClick, { capture: true });
    this.unsubscribeRotate?.();
    this.unsubscribeRotate = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('focus', this.onWindowFocus);
    window.removeEventListener('pagehide', this.onPageHide);
    document.removeEventListener('focusin', this.onFocusIn);
    document.removeEventListener('focusout', this.onFocusOut);
    delete window.render_game_to_text;
    delete window.advanceTime;
    delete window.render_debug_info;
    delete window.debug_force_incident;
    this.disposeActive();
    this.online.leave();
    setOnlineHooks(null);
    this.showroom?.dispose();
    this.showroom = null;
    this.menus.destroy();
    this.input.detach();
    this.audio.dispose();
    this.gr.dispose();
  }

  // ───────────────────────────── frame loop ─────────────────────────────

  private readonly loop = (t: number): void => {
    if (this.destroyed) return;
    this.rafId = requestAnimationFrame(this.loop);
    const raw = this.lastFrameAt === null ? 0 : (t - this.lastFrameAt) / 1000;
    this.lastFrameAt = t;
    this.fps.tick(raw);
    let dt = clampFrameDt(raw);
    // the simulation clock gets the frame's real time (an online session catches up a slow frame, offline drops it)
    let simDt = raw;
    if (this.manualStepped || this.skipDt) {
      this.manualStepped = false;
      this.skipDt = false;
      dt = 0;
      simDt = 0;
    }
    this.tick(dt, null, { simDt });
  };

  /** A worker-timer frame while the online host's page is hidden: the race runs on for everyone, nothing is drawn. */
  private backgroundFrame(): void {
    if (this.destroyed || !this.syncAway()) return;
    const t = performance.now();
    let raw = this.lastFrameAt === null ? 0 : (t - this.lastFrameAt) / 1000;
    this.lastFrameAt = t;
    if (this.skipDt) {
      // (a session that finished loading while hidden starts fresh, as on an animation frame)
      this.skipDt = false;
      raw = 0;
    }
    this.tick(clampFrameDt(raw), null, { simDt: raw, background: true });
  }

  /**
   * The online host's page hidden ⇄ shown: its car on the AI and the background timer on, or both off. Returns whether
   * the host is away now.
   */
  private syncAway(): boolean {
    const s = this.state === 'session' ? this.session : null;
    const away = !this.destroyed && s !== null && s.onlineRole === 'host' && document.visibilityState === 'hidden';
    s?.setAway(away);
    if (away) this.background.start();
    else this.background.stop();
    return away;
  }

  /**
   * One frame: real-time (`manualSteps` null) or a test-hook step of exactly `manualSteps` simulation steps.
   * `timing`: the simulation clock's real time and whether to draw (SessionRuntime.frame).
   */
  private tick(dt: number, manualSteps: number | null, timing: FrameTiming = {}): void {
    try {
      this.online.room()?.tick();
      this.input.update(dt);
      const actions = this.input.consumeActions();
      const menuInputs = this.input.consumeMenuInputs();
      // menus own the pad while open (title / menus / results / settings overlay); otherwise the session gets it.
      // Read once: a pad press that closes the settings overlay must not reach the pause menu in the same frame.
      const menusOpen = this.menus.isOpen();
      if (menusOpen) for (const m of menuInputs) this.menus.navigate(m);
      switch (this.state) {
        case 'session': {
          const s = this.session;
          if (!s) break;
          // menus open above the session (settings overlay, fast-forward card): driving actions are void
          const acts = menusOpen ? [] : actions;
          this.feedVehicleSpeeds(s);
          if (manualSteps === null) s.frame(dt, this.fps.fps, acts, menusOpen ? [] : menuInputs, timing);
          else s.advanceManual(manualSteps, this.fps.fps, acts);
          if (this.session === s && s.isOver()) this.finishSession();
          break;
        }
        case 'replay':
          this.replay?.frame(dt, this.fps.fps, actions, menuInputs);
          break;
        default:
          this.renderBackdrop(dt);
          break;
      }
      this.errorStreak = 0;
    } catch (err) {
      reportError(err, '主迴圈');
      this.errorStreak++;
      if (this.errorStreak >= MAX_ERROR_STREAK && (this.session || this.replay)) this.abortActive();
    }
  }

  /** Speed-sensitive steering: tell the input layer how fast each human car goes (when InputManager supports it). */
  private feedVehicleSpeeds(s: SessionRuntime): void {
    const setSpeed: unknown = Reflect.get(this.input, 'setVehicleSpeed');
    if (typeof setSpeed !== 'function') return;
    // online: this computer's player is input 0 (a guest's car may be any seat)
    if (s.onlineRole) {
      const car = s.world.cars[s.ownCarId];
      if (car) Reflect.apply(setSpeed, this.input, [0, car.phys.speed]);
      return;
    }
    for (const car of s.world.cars) {
      if (car.playerIndex === 0 || car.playerIndex === 1) Reflect.apply(setSpeed, this.input, [car.playerIndex, car.phys.speed]);
    }
  }

  /** Menus / results / loading: the showroom or podium behind transparent menu screens, else a cleared canvas. */
  private renderBackdrop(dt: number): void {
    if (this.state !== 'loading' && (this.podiumCars || this.showroomCar)) {
      const room = this.ensureShowroom();
      if (room) {
        room.render(dt);
        this.canvasCleared = false;
        return;
      }
    }
    if (this.canvasCleared || this.gr.isContextLost()) return;
    const r = this.gr.renderer;
    r.setScissorTest(false);
    r.setViewport(0, 0, this.gr.width, this.gr.height);
    r.setClearColor(CLEAR_COLOR, 1);
    r.clear(true, true, false);
    this.canvasCleared = true;
  }

  private advanceTime(ms: number): void {
    if (this.destroyed) return;
    const msSafe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
    const steps = Math.round(msSafe / (SIM_DT * 1000));
    this.manualStepped = true;
    const dt = Math.min(MAX_FRAME_DT, msSafe / 1000);
    if (this.state === 'session') this.tick(dt, steps);
    else this.tick(dt, null);
  }

  // ───────────────────────────── benchmark ─────────────────────────────

  /** ?bench=1: run the scenarios on this page and show the result (see app/bench). */
  private startBench(p: BenchParams): void {
    this.started = true;
    const panel = new BenchPanel(document.body, p, () => void run(), () => window.__benchResult ?? null);
    const host: BenchHost = {
      gr: this.gr,
      setQuality: (level, tune) => {
        resetQualityTuning();
        tuneQuality(level, tune);
        this.applySettings({ ...this.settings, quality: level });
      },
      load: (scenario) => this.benchLoad(scenario),
      runUp: (seconds) => this.advanceTime(seconds * 1000),
      frame: () => this.advanceTime(BENCH_FRAME_MS),
      phase: () => this.session?.world.session.phase ?? 'none',
      unload: () => this.disposeActive(),
    };
    const run = async (): Promise<void> => {
      try {
        const result = await runBench(host, p, {
          progress: (m) => panel.setStatus(m),
          row: (r) => {
            window.__benchResult = r;
            panel.update(r, false);
          },
        });
        window.__benchResult = result;
        panel.update(result, true);
        if (p.hold) panel.hide();
      } catch (err) {
        reportError(err, '效能測試');
        panel.setStatus(`測試中斷：${err instanceof Error ? err.message : String(err)}`);
      }
    };
    if (p.autorun || p.hold) void run();
  }

  private async benchLoad(sc: BenchScenario): Promise<void> {
    const { config, ctx } = buildBenchSession(sc);
    this.startSession(config, ctx);
    const deadline = performance.now() + 60000;
    while (!(this.state === 'session' && this.session)) {
      if (this.state === 'menu' || performance.now() > deadline) throw new Error(`session ${sc.id} did not start`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  // ───────────────────────────── sessions ─────────────────────────────

  private startSession(config: SessionConfig, ctx: SessionContext): void {
    if (this.destroyed) return;
    // an online host's weekend session: every guest gets the same config, the host session takes their links
    const room = this.online.room();
    let net: SessionNet | null = null;
    if (room?.hostLobby && ctx.returnTo === 'online') {
      const session = room.nextSession();
      const players = room.hostLobby.sessionPlayers();
      // the guests' setups as they left them (also changed between the weekend's sessions)
      room.hostLobby.applyGuestCars(config);
      this.onlineFinal = ctx.weekendQueue.length === 0;
      room.hostLobby.startSession(session, config, this.onlineFinal);
      net = { role: 'host', session, players };
    }
    this.beginLoad(config, ctx, net);
  }

  /** Guest: the host started a session — leave whatever is shown (results, lobby) and join it. */
  private startClientSession(session: number, config: SessionConfig, final: boolean): void {
    const room = this.online.room();
    const lobby = room?.guestLobby;
    if (this.destroyed || !room || !lobby || lobby.playerIndex === null) return;
    const playerIndex = lobby.playerIndex;
    // the host runs the weekend: a guest's results only lead back to the lobby, the next session arrives from the host
    const ctx: SessionContext = { returnTo: 'online', weekendQueue: [], round: null, storyId: null };
    let runtime: SessionRuntime | null = null;
    // the session's link handler takes over at once: the host's first (complete) mirror and events must not be missed
    let client: ClientSession;
    try {
      const track = getLayout(config.layoutId);
      client = new ClientSession(config, track, session, playerIndex, lobby.link, {
        other: (m) => lobby.handle(m),
        hostLost: () => {
          // the room is gone with its host: one notice, not a second one when the matchmaking link closes too
          this.online.leave();
          this.onlineClosed('房主已離線，連線中斷');
        },
        playerLeft: (_pi, name) => runtime?.notify(`${name} 已離線`, '改由 AI 代駕'),
        paused: (p) => runtime?.notify(p ? '房主已暫停比賽' : '比賽繼續', '', p ? 'warn' : 'info'),
      });
    } catch (err) {
      reportError(err, '線上節次');
      return;
    }
    this.beginLoad(
      config,
      ctx,
      { role: 'client', client },
      (s) => {
        runtime = s;
      },
    );
  }

  private beginLoad(
    config: SessionConfig,
    ctx: SessionContext,
    net: SessionNet | null,
    created?: (s: SessionRuntime) => void,
  ): void {
    const token = ++this.loadToken;
    this.disposeActive();
    this.results = null;
    this.setState('loading');
    this.menus.showLoading(LOADING_TEXT);
    void this.loadSession(config, ctx, token, net, created);
  }

  private async loadSession(
    config: SessionConfig,
    ctx: SessionContext,
    token: number,
    net: SessionNet | null,
    created?: (s: SessionRuntime) => void,
  ): Promise<void> {
    await afterPaint();
    if (token !== this.loadToken || this.destroyed) return;
    let session: SessionRuntime;
    let scene: RaceView | undefined;
    try {
      const track = getLayout(config.layoutId);
      const world = net?.role === 'client' ? net.client.world : createWorld(config, track);
      scene = await this.createRaceView(track, { ...sceneOptionsFor(world), settings: this.settings });
      if (token !== this.loadToken || this.destroyed) {
        scene.dispose();
        if (net?.role === 'client') net.client.dispose();
        return;
      }
      session = new SessionRuntime(this.sessionDeps, world, ctx, track, scene, net);
      created?.(session);
      session.autopilot = this.bench !== null || new URLSearchParams(window.location.search).get('autopilot') === '1';
    } catch (err) {
      scene?.dispose();
      if (net?.role === 'client') net.client.dispose();
      if (token !== this.loadToken || this.destroyed) return;
      reportError(err, '載入節次');
      // an online guest's link goes back to the lobby
      this.online.room()?.guestLobby?.attach();
      this.setState('menu');
      this.menus.showHome(ctx.returnTo);
      this.menus.toast('無法載入節次，已返回選單', 'bad');
      return;
    }
    this.session = session;
    this.errorStreak = 0;
    this.skipDt = true;
    this.setState('session');
    this.menus.hide();
    // the tab was hidden / the window lost focus / the phone turned to portrait while loading: start paused like a
    // running session would be (online the race runs for everyone regardless)
    if (!this.bench && !session.onlineRole && (document.visibilityState === 'hidden' || this.windowBlurred || this.device.rotate)) session.setPaused(true);
    this.syncAway();
  }

  private finishSession(): void {
    const s = this.session;
    if (!s) return;
    this.session = null;
    this.releaseOverlay();
    let outcome: SessionOutcome | null = null;
    try {
      outcome = s.finish();
    } catch (err) {
      reportError(err, '節次成績');
    }
    const role = s.onlineRole;
    if (role === 'host' && outcome) s.host?.sendResult(outcome.result, this.onlineFinal);
    s.dispose();
    // online: back to the lobby's message handling (the host resets ready flags after the weekend)
    const room = this.online.room();
    if (role === 'host') room?.hostLobby?.attach(this.onlineFinal);
    if (role === 'client' && room?.guestLobby) {
      room.guestLobby.attach();
      if (outcome) outcome = { ...outcome, result: localizeResult(outcome.result, outcome.world, room.guestLobby.playerIndex ?? 0) };
    }
    if (!outcome) {
      this.setState('menu');
      this.menus.showHome(s.ctx.returnTo);
      return;
    }
    this.results = outcome;
    this.setState('results');
    this.showResults();
  }

  private showResults(): void {
    const r = this.results;
    if (!r) {
      this.setState('menu');
      this.menus.showMain();
      return;
    }
    this.menus.showResults(r.result, r.world, r.ctx, r.replay ? () => this.startReplay() : null);
  }

  /** Results dismissed (繼續 / end weekend): the finished session's data must no longer be reported. */
  private resultsClosed(): void {
    if (this.state !== 'results') return;
    this.results = null;
    this.setState('menu');
  }

  private quitSession(): void {
    const s = this.session;
    if (!s) return;
    this.session = null;
    this.releaseOverlay();
    // leaving an online session leaves the room (the host's room closes for everyone)
    const online = s.onlineRole !== null;
    s.dispose();
    if (online) {
      this.online.leave();
      this.results = null;
      this.setState('menu');
      this.menus.showHome('main');
      return;
    }
    this.results = null;
    this.setState('menu');
    this.menus.showHome(s.ctx.returnTo);
  }

  private openSettingsOverlay(): void {
    if (!this.session) return;
    this.overlayOpen = true;
    this.syncCapture();
    this.menus.openSettingsOverlay(() => {
      this.overlayOpen = false;
      this.syncCapture();
      this.session?.hudSettingsClosed();
    });
  }

  private async startReplay(): Promise<void> {
    const r = this.results;
    if (!r || !r.replay) {
      this.showResults();
      return;
    }
    const token = ++this.loadToken;
    this.setState('loading');
    this.menus.showLoading('載入重播中…', false);
    try {
      const scene = await this.createRaceView(r.replay.track, { ...r.replay.scene, settings: this.settings });
      if (token !== this.loadToken || this.destroyed) {
        scene.dispose();
        return;
      }
      this.replay = new ReplayRuntime(this.replayDeps, r.replay, r.world, scene, () => this.exitReplay());
      this.menus.hide();
    } catch (err) {
      if (token !== this.loadToken || this.destroyed) return;
      reportError(err, '重播');
      this.replay = null;
      this.setState('results');
      this.showResults();
      return;
    }
    this.skipDt = true;
    this.setState('replay');
  }

  private exitReplay(): void {
    const rp = this.replay;
    this.replay = null;
    rp?.dispose();
    this.setState('results');
    this.showResults();
  }

  /** Repeatedly failing session / replay: drop it and return to the menus. */
  private abortActive(): void {
    const home = this.session?.ctx.returnTo ?? 'main';
    try {
      this.disposeActive();
    } catch (err) {
      reportError(err, '釋放節次');
    }
    this.session = null;
    this.replay = null;
    this.results = null;
    this.errorStreak = 0;
    this.setState('menu');
    this.menus.showHome(home);
    this.menus.toast('節次發生錯誤，已返回選單', 'bad');
  }

  private disposeActive(): void {
    const s = this.session;
    const rp = this.replay;
    this.session = null;
    this.replay = null;
    this.releaseOverlay();
    s?.dispose();
    rp?.dispose();
  }

  /**
   * The session's settings overlay goes away with it (menus drop its close callback when they show another
   * screen): driving input capture must not stay suspended.
   */
  private releaseOverlay(): void {
    if (!this.overlayOpen) return;
    this.overlayOpen = false;
    this.syncCapture();
  }

  // ───────────────────────────── menus backdrop ─────────────────────────────

  private setShowroom(car: ShowroomCar | null): void {
    this.showroomCar = car;
    if (car) this.ensureShowroom()?.setCar(car);
  }

  private setPodium(cars: ShowroomCar[] | null): void {
    this.podiumCars = cars && cars.length > 0 ? cars : null;
    if (this.podiumCars) this.ensureShowroom()?.setPodium(this.podiumCars);
    else this.showroom?.setPodium(null);
  }

  private ensureShowroom(): ShowroomScene | null {
    if (this.showroom || this.showroomFailed) return this.showroom;
    try {
      this.showroom = new ShowroomScene(this.gr);
    } catch (err) {
      this.showroomFailed = true;
      reportError(err, '展示場景');
      return null;
    }
    // the scene starts with a default car: show what the menus asked for
    const car = this.showroomCar;
    if (car) this.showroom.setCar(car);
    if (this.podiumCars) this.showroom.setPodium(this.podiumCars);
    return this.showroom;
  }

  // ───────────────────────────── settings / platform ─────────────────────────────

  /** The recorded pick for this GPU, else the guess (and record it). `fresh`: the player just turned automatic quality on, so start from the guess again. */
  private pickAutoLevel(fresh = false): QualityLevel {
    const record = parseAutoRecord(readRecord('autoQuality'));
    const key = autoRecordKey(this.gpu, this.bootForm);
    const level = fresh ? guessQuality(this.gpu, this.bootForm) : bootQuality(record, this.gpu, this.bootForm);
    if (record === null || record.gpu !== key || record.level !== level) writeRecord('autoQuality', { gpu: key, level });
    return level;
  }

  /**
   * The race stays too slow at the lowest resolution: one tier down, kept for the next start. Only while the game owns
   * the tier. `canvasSamples`: MSAA of the canvas it is drawn on, which only a reload can change (none with WebGPU).
   */
  private stepAutoQuality(canvasSamples: number): void {
    if (this.bench || this.settings.qualityAuto !== true) return;
    const lower = lowerQuality(this.autoLevel);
    if (lower === null) return;
    this.autoLevel = lower;
    writeRecord('autoQuality', { gpu: autoRecordKey(this.gpu, this.bootForm), level: lower });
    this.menus.updateSettings({ ...this.settings, quality: lower });
    this.gr.resetAdaptiveResolution();
    const msaa = canvasMsaaOutlivesStep(lower, canvasSamples) ? '；重新整理頁面後會再關閉畫面邊緣的抗鋸齒' : '';
    this.session?.notify('已自動調降畫質', `畫質：${QUALITY_LABEL[lower]}（設定中可關閉自動畫質）${msaa}`, 'warn');
  }

  private applySettings(settings: Settings): void {
    // automatic quality: the tier shown in the menus is the one in use (turned on, or defaults restored, while it was
    // somewhere else: the menus get it back and apply it from there)
    if (!this.bench && settings.qualityAuto === true) {
      if (this.settings.qualityAuto !== true) this.autoLevel = this.pickAutoLevel(true);
      if (settings.quality !== this.autoLevel) {
        this.menus.updateSettings({ ...settings, quality: this.autoLevel });
        return;
      }
    }
    this.settings = settings;
    this.gr.applySettings(settings);
    this.audio.applySettings(settings);
    this.input.applySettings(settings);
    this.session?.applySettings(settings);
    this.replay?.applySettings(settings);
  }

  private toggleFullscreen(): void {
    const fs = fullscreenApi(document);
    if (!fs) return;
    try {
      if (fs.active()) {
        void fs.exit().catch(() => undefined);
      } else {
        // the orientation lock needs fullscreen first, and only some browsers have it (Android Chrome does)
        void fs
          .enter()
          .then(() => (this.device.form === 'phone' ? lockLandscape() : undefined))
          .catch(() => undefined);
      }
    } catch {
      // fullscreen refused synchronously (iframe / policy): ignore
    }
  }

  private setState(next: AppScreen): void {
    this.state = next;
    document.body.dataset.appState = next;
    this.audio.setMusicScene(next);
  }

  private syncCapture(): void {
    this.input.setCaptureSuspended(this.overlayOpen || this.textFocus);
  }

  private readonly onGesture = (): void => {
    void this.audio.resume();
  };

  /** The first click after boot while tilt steering waits on the iOS permission (the title screen's tap) asks for it. */
  private readonly onTiltClick = (): void => {
    if (this.settings.touchSteering !== 'tilt' || this.input.tiltStatus !== 'needs-permission') return;
    window.removeEventListener('click', this.onTiltClick, { capture: true });
    void this.input.requestTilt();
  };

  /** Online room gone (host left, link lost): drop an online session or the lobby and say why. */
  private onlineClosed(reason: string): void {
    if (this.destroyed) return;
    const s = this.session;
    const inOnline = (s !== null && s.onlineRole !== null) || this.menus.isOpen();
    if (s && s.onlineRole !== null) {
      this.session = null;
      this.releaseOverlay();
      s.dispose();
      this.results = null;
      this.setState('menu');
      this.menus.showHome('main');
    } else if (this.state === 'loading') {
      this.loadToken++;
      this.setState('menu');
      this.menus.showHome('main');
    } else if (this.state === 'menu' || this.state === 'results') {
      // the lobby (or a guest's results): back to the online screen
      this.results = null;
      this.setState('menu');
      this.menus.showHome('online');
    }
    if (inOnline) this.menus.toast(reason, 'bad');
  }

  /** Tab hidden, window blurred or phone turned to portrait: pause the running session / replay (an online race runs on for everyone). */
  private autoPause(): void {
    if (this.bench) return;
    if (this.state === 'session' && this.session && !this.session.fastForwarding && !this.session.onlineRole) this.session.setPaused(true);
    else if (this.state === 'replay') this.replay?.pause();
  }

  private readonly onVisibility = (): void => {
    this.audio.setMusicHidden(document.hidden);
    if (document.visibilityState === 'hidden') {
      this.autoPause();
      this.session?.pageHidden();
    } else {
      // back: the hidden time is not a slow frame to catch up (the online host's ran on the background timer)
      this.skipDt = true;
    }
    this.syncAway();
  };

  private readonly onWindowBlur = (): void => {
    this.windowBlurred = true;
    this.autoPause();
  };

  private readonly onWindowFocus = (): void => {
    this.windowBlurred = false;
  };

  private readonly onPageHide = (): void => {
    this.online.leave();
  };

  private readonly onFocusIn = (e: FocusEvent): void => {
    this.textFocus = isTextEntryTarget(e.target);
    this.syncCapture();
  };

  private readonly onFocusOut = (e: FocusEvent): void => {
    this.textFocus = isTextEntryTarget(e.relatedTarget);
    this.syncCapture();
  };

  // ───────────────────────────── test hooks ─────────────────────────────

  private renderGameToText(): string {
    const s = this.session;
    const r = this.results;
    let world = s ? s.world : (r?.world ?? null);
    let track = s ? s.track : (r?.replay?.track ?? null);
    if (world && !track) {
      try {
        track = getLayout(world.config.layoutId);
      } catch {
        world = null;
      }
    }
    const viewCarId = s ? s.ownCarId : (r?.world.cars.find((c) => c.playerIndex === 0)?.id ?? 0);
    const player2CarId = s ? s.secondOwnCarId : (r?.world.cars.find((c) => c.playerIndex === 1)?.id ?? null);
    return JSON.stringify(
      buildTextState({
        screen: this.state,
        menuOpen: this.menus.isOpen(),
        paused: s ? s.paused : false,
        world,
        track,
        viewCarId,
        player2CarId,
        watching: s ? s.watching : [],
        replay: this.replay ? this.replay.info : null,
      }),
    );
  }
}

/**
 * A guest's view of the classification: its own row becomes player 0 (results highlighting, stats), the host's row
 * takes the guest's index (the mirror world's cars alike).
 */
function localizeResult(result: SessionResult, world: WorldState, mine: number): SessionResult {
  if (mine === 0) return result;
  const swap = <T extends number>(pi: T): T => (pi === mine ? 0 : pi === 0 ? mine : pi) as T;
  for (const c of world.cars) if (c.playerIndex >= 0) c.playerIndex = swap(c.playerIndex);
  return { ...result, rows: result.rows.map((r) => (r.playerIndex >= 0 ? { ...r, playerIndex: swap(r.playerIndex) } : r)) };
}
