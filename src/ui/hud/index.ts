/**
 * In-session HUD, pause menu, pit/MFD, notifications (owner: HUD agent). DOM/CSS (+ 2D canvas for minimap), zh-TW.
 * Exported signatures are a CONTRACT used by the App: keep them (you may add members / optional params).
 *
 * Reads WorldState only (never mutates it); every action goes through HudCallbacks. Layout: per-player views
 * (telemetry, timing + live delta, toasts, radio, MFD), timing tower + session/weather strip (top-left),
 * minimap (bottom-left; bottom-centre in split-screen), start lights, phase banners, pause menu (+ 操作說明 controls
 * panel), first-sessions key hints, replay bar, FPS.
 */
import './hud.css';
import type {
  BuiltTrack,
  CameraMode,
  CarEntry,
  ErsMode,
  GameEvent,
  PlanId,
  RacingLineMode,
  SessionPhase,
  Settings,
  TeamOrderKind,
  TireCompound,
  WorldState,
} from '../../core/types';
import { COMPOUND_INFO } from '../../core/defaults';
import { formatLapTime } from '../../core/math';
import { AttrSlot, ShowSlot, TextSlot, el, type ModeText } from './dom';
import { claimHintSession, controlsHelpPages, hintItems, HUD_HINT_SECONDS, rulesPage, spectateHintItems } from './controls';
import { ControlsHelp } from './controlsHelp';
import { buildGhostTrace } from './delta';
import type { LapTrace } from './delta';
import { Banner } from './feed';
import type { Tone } from './feed';
import {
  CAMERA_LABEL,
  CAMERA_ORDER,
  RACING_LINE_LABEL,
  RACING_LINE_ORDER,
  WEATHER_LABEL,
  fin,
  formatClock,
  NoticeGate,
  pauseKeyOutcome,
  pingLevel,
  pingText,
  safeColor,
  sessionLabel,
  type PingItem,
} from './labels';
import { Minimap } from './minimap';
import { NET_PANEL_KEY, NetPanel, netPanelRows, type NetDiagnostics } from './netPanel';
import { estimatePitLoss } from '../../race/index';
import { ELIMINATED_REASON, RETIRE_BY_CHOICE } from '../../race/index';
import { outcomeText } from '../../race/stewards';
import './elimination.css';
import './touch.css';
import { AT_RISK_BANNER, EliminationPanel, eliminatedCallout } from './elimination';
import { identColor } from '../../meta/roster';
import { PauseMenu } from './pauseMenu';
import type { MenuDirection, PauseItem } from './pauseMenu';
import { RaceControlStrip, sectorFlagLabel } from './raceControl';
import { ReplayBar } from './replayBar';
import type { PadMenuInput } from '../../input/gamepad';
import { TILT_PROBLEM_TEXT, type HudInput } from '../../input/index';
import type { EffectiveSteering, TouchPort } from '../../input/touch';
import type { HintItems } from './hintStrip';
import { StartLights } from './startLights';
import { TouchDeck } from './touchDeck';
import { touchContext, touchHelpSections, touchHintItems } from './touchLayout';
import { TimingTower } from './tower';
import { eliminationLabel, enduranceLabel, keyLabel } from '../menus/labels';
import { ViewHud } from './viewHud';
import { SessionStrip } from './weather';

export type { MenuDirection } from './pauseMenu';
export type { ReplayHandlers } from './replayBar';

export interface HudView {
  playerIndex: 0 | 1;
  carId: number;
  /** full screen, or left/right half in split-screen */
  region: 'full' | 'left' | 'right';
}

export interface HudCallbacks {
  resume(): void;
  /** omitted: the pause menu offers no restart (career / My Team) */
  restart?(): void;
  quit(): void;
  /** opens MenuSystem.openSettingsOverlay */
  openSettings(): void;
  /** `fuel`: an endurance race's tank (kg) after the stop (undefined: the automatic fill) */
  requestPit(carId: number, compound: TireCompound, fuel?: number): void;
  cancelPit(carId: number): void;
  setErsMode(carId: number, mode: ErsMode): void;
  /** the pit wall: another plan, a dummy box call, a request to the team-mate */
  setPlan(carId: number, id: PlanId): void;
  bluffPit(carId: number): void;
  orderMate(carId: number, kind: TeamOrderKind): void;
  setRacingLine(mode: RacingLineMode): void;
  setCamera(playerIndex: 0 | 1, mode: CameraMode): void;
  /** rewind (App handles snapshots); only offered when flashbacksLeft !== 0 */
  flashback(): void;
  /** practice / qualifying / time trial: end session now and go to results */
  endSession(): void;
  /** race: retire that player's car (every human car when omitted) */
  retire(playerIndex?: 0 | 1): void;
}

export interface HudFrameInfo {
  fps: number;
  /** current camera per view */
  cameras: CameraMode[];
  /** -1 = unlimited */
  flashbacksLeft: number;
  racingLine: RacingLineMode;
  /** replay playback active (HUD shows the replay bar instead of driving widgets) */
  replay: { time: number; duration: number; playing: boolean; speed: number } | null;
  /** online round trips: a guest's own link to the host, or the host's link to each connected guest */
  ping?: readonly PingItem[];
  /** online: the links' statistics for the diagnostics panel (asked for only while it is open) */
  net?: () => NetDiagnostics;
  /** input mode and steering scheme: the touch deck and the help / hint text follow it */
  input: HudInput;
}

/** Timed-session warnings (seconds remaining). */
const TIME_WARNINGS = [300, 60];
const FPS_REFRESH = 0.25;
/** Seconds between two refreshes of the open connection diagnostics panel. */
const NET_REFRESH = 0.5;
const RADIO_FALLBACK_COLOR = '#19d3c5';
/**
 * Seconds a crash-out offers the flashback: the 「按 R 回溯」 banner stays this long, and the runtime waits as long
 * before it fast-forwards the rest of the race (SessionRuntime.watchFinish).
 */
export const CRASH_FLASHBACK_OFFER = 15;
/**
 * Seconds the 退賽 / 賽車報廢 / 取消資格 banner stays without a flashback offer; in a multiplayer race the view then
 * switches to spectating (SessionRuntime).
 */
export const OUT_BANNER_SECONDS = 6;
/** Keys that close the 操作說明 panel directly (unless bound to 暫停, see handleBack). */
const HELP_CLOSE_KEYS: ReadonlySet<string> = new Set(['Escape', 'Backspace', 'Enter', 'NumpadEnter', 'Space']);

const positionKey = (c: CarEntry): number =>
  Number.isFinite(c.timing.position) && c.timing.position > 0 ? c.timing.position : 1e6;
const byPosition = (a: CarEntry, b: CarEntry): number => positionKey(a) - positionKey(b) || a.id - b.id;

/** A banner line with the flashback hint after it, per input mode (the plain line when there is no hint). */
const withHint = (text: string, hint: ModeText | null): string | ModeText =>
  hint ? { keys: `${text}${hint.keys}`, touch: `${text}${hint.touch ?? ''}` } : text;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export class HudLayer {
  private readonly rootEl: HTMLElement;
  private readonly views: ViewHud[] = [];
  private readonly viewByCar = new Map<number, ViewHud>();
  private readonly split: boolean;
  private readonly tower: TimingTower;
  private readonly towerShow: ShowSlot;
  private readonly elimination: EliminationPanel;
  private readonly minimap: Minimap;
  private readonly minimapShow: ShowSlot;
  private readonly strip: SessionStrip;
  private readonly lights: StartLights;
  private readonly control: RaceControlStrip;
  private readonly banner: Banner;
  private readonly pause: PauseMenu;
  private readonly help: ControlsHelp;
  private readonly replayBar: ReplayBar;
  /** on-screen touch controls (outside split screen, when the App hands over a touch port) */
  private readonly deck: TouchDeck | null;
  /** the 「tilt unusable」 toast was shown (once per session) */
  private tiltToasted = false;
  private readonly notices = new NoticeGate();
  private readonly fpsText: TextSlot;
  private readonly fpsShow: ShowSlot;
  /** online only: round trip(s) beside the FPS counter */
  private readonly ping: { text: TextSlot; show: ShowSlot; level: AttrSlot } | null = null;
  /** online only: connection diagnostics under the ping (NET_PANEL_KEY) */
  private readonly netPanel: NetPanel | null = null;
  private netOpen = false;
  private netAccum = 0;
  private readonly replayAttr: AttrSlot;
  private settings: Settings;
  private lastInfo: HudFrameInfo | null = null;
  private readonly order: CarEntry[] = [];
  private readonly overallBest: (number | null)[] = [null, null, null];
  private ghost: LapTrace | null = null;
  private ghostResolved = false;
  private lastPhase: SessionPhase | null = null;
  private lastTimeRemaining: number | null = null;
  private fpsAccum = FPS_REFRESH;
  private paused = false;
  private hidden = false;
  private destroyed = false;
  private replayActive = false;
  /** the first-sessions hint strip was considered for this session (once per HUD) */
  private hintsClaimed = false;
  /** view indices with an open MFD, most recently opened last (keyboard shortcuts go there) */
  private mfdOrder: number[] = [];
  private racingLine: RacingLineMode = 'off';
  private readonly cameraSel: (CameraMode | null)[] = [null, null];

  constructor(
    root: HTMLElement,
    private readonly track: BuiltTrack,
    views: HudView[],
    settings: Settings,
    private readonly cb: HudCallbacks,
    /** online session role: no restart; a client cannot end the session for everyone */
    private readonly online: 'host' | 'client' | null = null,
    /** the touch device: the deck is built from it outside split screen */
    touch?: TouchPort,
  ) {
    this.settings = settings;
    this.split = views.length > 1;
    this.rootEl = el('div', 'nvh-root', root);
    if (this.split) this.rootEl.dataset.split = '1';
    this.replayAttr = new AttrSlot(this.rootEl, 'data-replay');

    const pitLoss = estimatePitLoss(track);
    for (const v of views) {
      const vh = new ViewHud(this.rootEl, { playerIndex: v.playerIndex, carId: v.carId, region: v.region }, track, pitLoss, {
        requestPit: (carId, compound, fuel) => this.cb.requestPit(carId, compound, fuel),
        cancelPit: (carId) => this.cb.cancelPit(carId),
        setErsMode: (carId, mode) => this.cb.setErsMode(carId, mode),
        setPlan: (carId, id) => this.cb.setPlan(carId, id),
        bluffPit: (carId) => this.cb.bluffPit(carId),
        orderMate: (carId, kind) => this.cb.orderMate(carId, kind),
      });
      this.views.push(vh);
      if (!this.viewByCar.has(v.carId)) this.viewByCar.set(v.carId, vh);
    }

    const topLeft = el('div', 'nvh-tl', this.rootEl);
    const bottomLeft = el('div', 'nvh-bl', this.rootEl);
    this.strip = new SessionStrip(this.split ? bottomLeft : topLeft, track);
    this.strip.el.classList.add('nvh-panel');
    this.elimination = new EliminationPanel(topLeft);
    this.tower = new TimingTower(topLeft);
    // the column ends above the minimap: a long field then shows a window of rows (pickTowerRows)
    this.tower.setLimit(bottomLeft);
    this.towerShow = new ShowSlot(this.tower.el);
    this.minimap = new Minimap(bottomLeft, track);
    this.minimapShow = new ShowSlot(this.minimap.el);

    this.lights = new StartLights(this.rootEl);
    this.control = new RaceControlStrip(this.rootEl);
    this.banner = new Banner(this.rootEl);
    this.banner.el.classList.add('nvh-gbanner');
    const topCentre = el('div', 'nvh-topc', this.rootEl);
    const fps = el('div', 'nvh-fps', topCentre);
    this.fpsText = new TextSlot(fps);
    this.fpsShow = new ShowSlot(fps);
    if (online) {
      const ping = el('div', 'nvh-ping', topCentre);
      this.ping = { text: new TextSlot(ping), show: new ShowSlot(ping), level: new AttrSlot(ping, 'data-level') };
      this.netPanel = new NetPanel(topCentre);
    }
    this.replayBar = new ReplayBar(this.rootEl);
    this.pause = new PauseMenu(this.rootEl, () => this.cb.resume());
    this.help = new ControlsHelp(this.rootEl, () => this.closeHelp());
    this.deck = touch && !this.split ? new TouchDeck(this.rootEl, touch) : null;

    window.addEventListener('keydown', this.onKeyDown);
    this.applySettings(settings);
  }

  /** Per rendered frame. Must be cheap: only touch the DOM when a displayed value changes. */
  update(world: WorldState, dt: number, info: HudFrameInfo): void {
    if (this.destroyed) return;
    const step = Math.min(0.25, Math.max(0, fin(dt)));
    this.lastInfo = info;
    this.syncFromInfo(info);

    this.fpsAccum += step;
    if (this.settings.showFps && this.fpsAccum >= FPS_REFRESH) {
      this.fpsAccum = 0;
      this.fpsText.set(`${Math.max(0, Math.round(fin(info.fps)))} FPS`);
    }
    if (this.ping) {
      const items = info.ping ?? [];
      this.ping.show.set(items.length > 0);
      this.ping.text.set(pingText(items));
      this.ping.level.set(pingLevel(items));
    }
    if (this.netPanel && this.netOpen && info.net) {
      this.netAccum += step;
      if (this.netAccum >= NET_REFRESH) {
        this.netAccum = 0;
        this.netPanel.render(netPanelRows(info.net(), info.fps));
      }
    }

    const replay = info.replay ?? null;
    this.replayActive = replay !== null;
    this.replayAttr.set(replay ? '1' : null);
    this.replayBar.update(replay);
    this.banner.update(step);
    for (const v of this.views) v.tickFeeds(step);
    this.notices.tick(step);
    if (!replay) this.updateSession(world, step);
    if (this.pause.isVisible()) this.pause.refresh();
    if (this.deck) this.syncDeck(this.deck, world, info);
  }

  /** Notifications/radio/banners for events drained this frame. */
  handleEvents(events: GameEvent[], world: WorldState): void {
    if (this.destroyed) return;
    for (const ev of events) this.routeEvent(ev, world);
  }

  setPaused(paused: boolean, world: WorldState): void {
    if (this.destroyed) return;
    if (!paused) {
      this.paused = false;
      this.help.close();
      this.pause.close();
      return;
    }
    if (this.paused && this.pause.isVisible()) {
      // Already paused (e.g. returning from the settings overlay): just show the menu again.
      if (!this.help.isOpen()) this.pause.suspend(false);
      return;
    }
    this.paused = true;
    const s = world.session;
    const sub = [sessionLabel(s.kind, world.config?.sprint), this.track.displayName].filter(Boolean).join(' · ');
    this.pause.open(this.buildPauseItems(world), sub);
  }

  /** Toggle the pit-strategy / multi-function display for a player. */
  toggleMfd(playerIndex: 0 | 1): void {
    if (this.destroyed) return;
    const idx = this.views.findIndex((v) => v.view.playerIndex === playerIndex);
    // (spectating: the watched car is not the player's to command)
    if (idx < 0 || this.views[idx].watching) return;
    const mfd = this.views[idx].mfd;
    mfd.toggle();
    this.mfdOrder = this.mfdOrder.filter((i) => i !== idx);
    if (mfd.isOpen()) this.mfdOrder.push(idx);
  }

  /**
   * Spectating: the player's view shows car `carId` (null = back to the player's own car) — the cluster, timing and
   * 觀戰中 card follow it, the tower and minimap mark it.
   */
  watchCar(playerIndex: 0 | 1, carId: number | null): void {
    if (this.destroyed) return;
    const v = this.views.find((x) => x.view.playerIndex === playerIndex);
    if (!v) return;
    v.watch(carId, spectateHintItems(this.settings, playerIndex, this.split));
    const watched = this.views.filter((x) => x.watching).map((x) => x.shownCarId);
    this.tower.setWatched(watched);
    this.minimap.setWatched(watched);
  }

  /** Gamepad D-pad down picks the next row of a player's open MFD now (otherwise it is the pit limiter's). */
  mfdTakesRows(playerIndex: 0 | 1): boolean {
    return !this.destroyed && (this.views.find((x) => x.view.playerIndex === playerIndex)?.mfd.takesRows() ?? false);
  }

  /** Gamepad D-pad for a player's open MFD: down (0) the next row, left / right works it (the compound first). True when consumed. */
  stepMfd(playerIndex: 0 | 1, step: 1 | 0 | -1): boolean {
    if (this.destroyed) return false;
    const v = this.views.find((x) => x.view.playerIndex === playerIndex);
    return v ? v.mfd.padStep(step) : false;
  }

  /** The ERS-cycle key does nothing while the ERS assist is on: say so (rate-limited per player). */
  notifyErsAssist(playerIndex: 0 | 1): void {
    if (this.destroyed || !this.notices.fire(playerIndex)) return;
    const v = this.views.find((x) => x.view.playerIndex === playerIndex);
    if (v) v.toast('ERS 輔助開啟中', '模式自動切換', 'info', 2.4);
  }

  /** Gamepad in a replay (A play/pause, D-pad seek / speed). True when consumed. */
  handleReplayPad(input: PadMenuInput): boolean {
    if (this.destroyed || !this.replayActive || this.hidden) return false;
    return this.replayBar.handlePad(input);
  }

  toggleVisible(): void {
    if (this.destroyed) return;
    this.hidden = !this.hidden;
    this.rootEl.toggleAttribute('data-hud-hidden', this.hidden);
  }

  /** Replay bar callbacks (App provides): play/pause, seek (0..1), speed, exit. */
  setReplayHandlers(h: { toggle(): void; seek(t: number): void; speed(x: number): void; camera(): void; exit(): void } | null): void {
    if (this.destroyed) return;
    this.replayBar.setHandlers(h);
  }

  applySettings(settings: Settings): void {
    if (this.destroyed) return;
    this.settings = settings;
    this.fpsShow.set(settings.showFps);
    this.minimapShow.set(settings.hud.minimap);
    if (!settings.hud.radio) for (const v of this.views) v.radio.clear();
    this.pause.setResumeKeys((settings.keyBindings.pause ?? []).map(keyLabel));
    this.help.setBackKeys((settings.keyBindings.pause ?? []).map(keyLabel));
    for (const v of this.views) {
      if (v.hints.isShowing()) v.hints.setItems(this.hintsFor(v));
      if (v.watching) v.watch(v.shownCarId, spectateHintItems(settings, v.view.playerIndex, this.split));
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('keydown', this.onKeyDown);
    this.deck?.destroy();
    this.minimap.destroy();
    this.rootEl.remove();
    this.views.length = 0;
    this.viewByCar.clear();
    this.order.length = 0;
    this.mfdOrder = [];
  }

  // ───────────── additional public API ─────────────

  /** Compound the player's MFD would fit (for a pit-request key press outside the MFD); null if no such view. */
  getMfdCompound(playerIndex: 0 | 1): TireCompound | null {
    const v = this.views.find((x) => x.view.playerIndex === playerIndex);
    return v ? v.mfd.selectedCompound() : null;
  }

  /** Fuel the player's MFD would put in (kg in the tank after the stop; undefined: the automatic fill), as getMfdCompound. */
  getMfdFuel(playerIndex: 0 | 1): number | undefined {
    return this.views.find((x) => x.view.playerIndex === playerIndex)?.mfd.selectedFuel();
  }

  isMfdOpen(playerIndex: 0 | 1): boolean {
    return this.views.some((v) => v.view.playerIndex === playerIndex && v.mfd.isOpen());
  }

  /** Gamepad navigation of the pause menu / 操作說明 panel (no-op unless one is open). */
  navigateMenu(dir: MenuDirection): void {
    if (this.destroyed) return;
    if (this.help.isOpen()) this.help.navigate(dir);
    else this.pause.navigate(dir);
  }

  /** Gamepad confirm in the pause menu (no-op unless it is open); closes the 操作說明 panel when that is open. */
  activateMenu(): void {
    if (this.destroyed) return;
    if (this.help.isOpen()) this.closeHelp();
    else this.pause.activate();
  }

  /**
   * Back (pause key / gamepad B) while paused: closes the 操作說明 panel or a pause confirm dialog and returns true —
   * the App must then stay paused instead of resuming. False when nothing HUD-side was closed.
   */
  handleBack(): boolean {
    if (this.destroyed) return false;
    if (this.help.isOpen()) {
      this.closeHelp();
      return true;
    }
    return this.pause.closeConfirm();
  }

  /** The pause key / pad B: 'pause' when running, otherwise 'stay' (the 操作說明 panel just closed) or 'resume'. */
  onPauseKey(paused: boolean): 'pause' | 'resume' | 'stay' {
    return pauseKeyOutcome(paused, () => this.handleBack());
  }

  /** Call when the settings overlay opened from the pause menu closes: the pause menu takes input again. */
  onSettingsClosed(): void {
    if (!this.destroyed && this.paused) this.pause.suspend(false);
  }

  /** Switch the timing tower between interval and gap-to-leader. */
  toggleTowerMode(): void {
    if (!this.destroyed) this.tower.toggleMode();
  }

  // ───────────── internals ─────────────

  private openHelp(rules = false): void {
    this.pause.suspend(true);
    const pages = controlsHelpPages(this.settings, this.split);
    // a touch player opens on the 觸控 page; keyboard and pad players keep today's pages
    const steering = this.lastInfo?.input.mode === 'touch' ? this.touchSteering() : null;
    if (steering) {
      pages.unshift({
        id: 'touch',
        title: '觸控',
        sections: touchHelpSections(steering),
        note: '轉向方式（拖曳／體感／按鈕）可在「設定」切換。ERS 模式、進站計畫、假進站與隊友請求都在 MFD 中點選。',
      });
    }
    pages.push(rulesPage());
    this.help.open(pages, rules ? pages.length - 1 : 0);
    // the full list is on screen now: the first-sessions strip has done its job
    for (const v of this.views) v.hints.dismiss();
  }

  /** The steering scheme the deck shows, or null when this HUD has no deck. */
  private touchSteering(): EffectiveSteering | null {
    return this.deck ? (this.lastInfo?.input.steering ?? 'drag') : null;
  }

  /** The first-sessions strip for a view: its keys, plus the deck's rows when there is a deck. */
  private hintsFor(v: ViewHud): HintItems {
    const steering = this.touchSteering();
    return { keys: hintItems(this.settings, v.view.playerIndex, this.split), touch: steering ? touchHintItems(steering) : undefined };
  }

  private syncDeck(deck: TouchDeck, world: WorldState, info: HudFrameInfo): void {
    const v = this.views[0];
    deck.sync(
      touchContext({
        input: info.input,
        paused: this.paused,
        replay: this.replayActive,
        watching: v?.watching ?? false,
        car: v ? (world.cars[v.view.carId] ?? null) : null,
        world,
        flashbacksLeft: fin(info.flashbacksLeft, 0),
        online: this.online !== null,
      }),
    );
    const problem = info.input.tiltProblem;
    if (problem && !this.tiltToasted && info.input.mode === 'touch') {
      this.tiltToasted = true;
      this.toastAll('體感轉向無法使用，改用拖曳', TILT_PROBLEM_TEXT[problem], 'warn', 5);
    }
  }

  private closeHelp(): void {
    if (!this.help.isOpen()) return;
    this.help.close();
    if (this.paused) this.pause.suspend(false);
  }

  /** Session start (lights out / timed-session start): essential-keys strip for the first HUD_HINT_SESSIONS sessions. */
  private startHints(): void {
    if (this.hintsClaimed || this.replayActive) return;
    this.hintsClaimed = true;
    if (!claimHintSession()) return;
    for (const v of this.views) v.hints.start(this.hintsFor(v), HUD_HINT_SECONDS);
  }

  private syncFromInfo(info: HudFrameInfo): void {
    if (RACING_LINE_ORDER.includes(info.racingLine)) this.racingLine = info.racingLine;
    const cams = Array.isArray(info.cameras) ? info.cameras : [];
    for (let i = 0; i < this.views.length; i++) {
      const cam = cams[i];
      if (cam && CAMERA_ORDER.includes(cam)) this.cameraSel[this.views[i].view.playerIndex] = cam;
    }
  }

  private updateSession(world: WorldState, dt: number): void {
    const order = this.order;
    order.length = 0;
    for (const c of world.cars) order.push(c);
    order.sort(byPosition);
    for (let i = 0; i < 3; i++) {
      // world bests also hold the simulated AI benchmark in solo qualifying (purple must beat it)
      const wb = world.race.bestSectors?.[i];
      let best: number | null = wb != null && Number.isFinite(wb) && wb > 0 ? wb : null;
      for (const c of world.cars) {
        const v = c.timing.bestSectors?.[i];
        if (v != null && Number.isFinite(v) && v > 0 && (best === null || v < best)) best = v;
      }
      this.overallBest[i] = best;
    }
    if (!this.ghostResolved) {
      this.ghostResolved = true;
      this.ghost = world.config.kind === 'timeTrial' ? buildGhostTrace(this.track, world.config.ghost) : null;
    }

    const frame = {
      order,
      overallBestSectors: this.overallBest,
      ghost: this.ghost,
      units: this.settings.units,
      telemetry: this.settings.hud.telemetry,
    };
    for (const v of this.views) v.update(world, dt, frame);

    const towerVisible = this.settings.hud.tower && !this.split && world.cars.length > 1;
    this.towerShow.set(towerVisible);
    if (towerVisible) this.tower.update(world, order, dt);
    const elim = this.elimination.update(world, [...this.viewByCar.keys()]);
    if (elim?.mine && elim.urgent && elim.carId !== null) {
      this.viewByCar.get(elim.carId)?.banner.show('elimRisk', AT_RISK_BANNER.title, AT_RISK_BANNER.sub, 'bad', 2.5);
    }
    if (this.settings.hud.minimap) this.minimap.update(world, dt);
    this.strip.update(world, dt);
    this.lights.update(world, dt);
    this.control.update(world, dt);
    this.watchPhase(world);
    this.watchTimeRemaining(world);
  }

  private watchPhase(world: WorldState): void {
    const s = world.session;
    if (this.lastPhase === null) {
      this.lastPhase = s.phase;
      this.introBanner(world);
      return;
    }
    if (s.phase === this.lastPhase) return;
    const prev = this.lastPhase;
    this.lastPhase = s.phase;
    switch (s.phase) {
      case 'running':
        if (s.kind !== 'race' && (prev === 'pre' || prev === 'lights') && !this.banner.isShowing('intro')) {
          this.banner.show('start', `${sessionLabel(s.kind, world.config?.sprint)}開始`, this.track.displayName, 'good', 2.6);
        }
        break;
      case 'chequered':
        this.showChequered(world);
        break;
      case 'finished':
        this.banner.show('finished', '節次結束', '', 'info', 3);
        break;
      default:
        break;
    }
  }

  private introBanner(world: WorldState): void {
    const s = world.session;
    const parts = [this.track.displayName];
    const format = world.config.raceFormat;
    if (format?.kind === 'elimination') parts.push(eliminationLabel(format.interval));
    else if (format?.kind === 'endurance') parts.push(enduranceLabel(format.duration / 60));
    else if (s.kind === 'race') parts.push(`${Math.max(1, Math.round(fin(s.totalLaps, 1)))} 圈`);
    else if (world.config.timeLimit != null && world.config.timeLimit > 0) parts.push(`限時 ${formatClock(world.config.timeLimit)}`);
    parts.push(WEATHER_LABEL[world.weather.kind] ?? '');
    this.banner.show('intro', sessionLabel(s.kind, world.config?.sprint), parts.filter(Boolean).join(' · '), 'info', 3.4);
    const objective = world.config.objective;
    if (objective && objective.text) this.toastAll('本節目標', objective.text, 'info', 6);
  }

  private showChequered(world: WorldState): void {
    const sub = world.session.kind === 'race' ? '完成本圈後即完賽' : '時間到，完成目前單圈';
    this.banner.show('chequered', '方格旗', sub, 'flag', 3.6);
  }

  private watchTimeRemaining(world: WorldState): void {
    const s = world.session;
    const tr = s.timeRemaining;
    const prev = this.lastTimeRemaining;
    if (tr != null && Number.isFinite(tr) && prev != null && s.phase === 'running' && s.kind !== 'race') {
      for (const th of TIME_WARNINGS) {
        if (prev > th && tr <= th) this.toastAll(`剩餘 ${th / 60} 分鐘`, '', 'warn');
      }
    }
    this.lastTimeRemaining = tr != null && Number.isFinite(tr) ? tr : null;
  }

  /** A notice on every view (online: players leaving, the host pausing). */
  notify(title: string, sub: string, tone: Tone = 'info', duration?: number): void {
    if (!this.destroyed) this.toastAll(title, sub, tone, duration);
  }

  /** Flashback feedback: rewound (sub = how far / how many left) or refused (sub = reason). */
  notifyFlashback(ok: boolean, sub: string): void {
    if (this.destroyed) return;
    if (ok) {
      // the banners, team radio and start lights of the rewound seconds are gone with them (e.g. 退賽 after a crash, a
      // red-flag restart that was on the lights)
      this.banner.clear();
      this.lights.reset();
      for (const v of this.views) {
        v.banner.clear();
        v.radio.clear();
      }
      this.toastAll('回溯', sub, 'info', 2.2);
    } else this.toastAll('無法回溯', sub, 'bad', 2.2);
  }

  private toastAll(title: string, sub: string, tone: Tone, duration?: number): void {
    for (const v of this.views) v.toast(title, sub, tone, duration);
  }

  private routeEvent(ev: GameEvent, world: WorldState): void {
    const abbr = (id: number | null): string => (id === null ? '' : (world.cars[id]?.abbr ?? `#${id}`));
    switch (ev.type) {
      case 'lightsOut':
        this.lights.lightsOut();
        break;
      case 'sessionStart':
        this.startHints();
        break;
      case 'lapComplete': {
        const v = this.viewByCar.get(ev.carId);
        const time = formatLapTime(ev.time);
        if (v) {
          if (!ev.valid) v.toast('單圈無效', `${time} 不列入計時`, 'bad');
          else if (ev.overallBest) v.toast('全場最快圈', time, 'purple');
          else if (ev.personalBest) v.toast('個人最佳圈', time, 'good');
        } else if (ev.valid && ev.overallBest && world.session.kind !== 'timeTrial') {
          this.toastAll('全場最快圈', `${abbr(ev.carId)}　${time}`, 'purple');
        }
        break;
      }
      case 'finalLap':
        this.banner.show('finalLap', '最後一圈', '', 'info', 2.8);
        break;
      case 'chequered':
        this.showChequered(world);
        break;
      case 'carFinished': {
        const v = this.viewByCar.get(ev.carId);
        // disqualified at the flag (tyre rule): the 'disqualified' banner stays
        if (world.cars[ev.carId]?.penalties?.disqualified === true) break;
        if (v) {
          const raceLike = world.session.kind === 'race';
          v.banner.show('finish', raceLike ? `完賽　第 ${ev.position} 名` : '節次完成', raceLike ? '衝過方格旗！' : '', 'flag', 4.5);
        } else if (ev.position === 1 && world.session.kind === 'race') {
          this.toastAll(`${abbr(ev.carId)} 率先衝線`, '贏得本場比賽', 'flag');
        }
        break;
      }
      case 'sessionEnd':
        this.banner.show('finished', '節次結束', '', 'info', 3);
        break;
      case 'trackLimits': {
        const v = this.viewByCar.get(ev.carId);
        if (!v) break;
        const n = Math.max(0, Math.round(ev.warnings));
        if (n <= 3) v.toast(`賽道界線警告 ${n}/3`, '本圈成績不予計算', 'warn');
        else v.toast(`賽道界線違規（第 ${n} 次）`, '本圈成績不予計算', 'bad');
        break;
      }
      case 'penalty': {
        const v = this.viewByCar.get(ev.carId);
        if (v) v.toast(`+${Math.round(fin(ev.seconds))} 秒罰時`, ev.reason, 'bad', 4.5);
        break;
      }
      case 'damage': {
        const v = this.viewByCar.get(ev.carId);
        if (v) v.damage(ev.part, ev.level);
        break;
      }
      case 'drsEnabled':
        this.toastAll('DRS 已開放', '偵測點落後前車 1 秒內即可使用', 'good');
        break;
      case 'overtake': {
        const mine = this.viewByCar.get(ev.carId);
        if (mine) mine.toast(`超越 ${abbr(ev.passedCarId)}`, `升至第 ${ev.position} 名`, 'good', 2.6);
        const passed = this.viewByCar.get(ev.passedCarId);
        if (passed) passed.toast(`遭 ${abbr(ev.carId)} 超越`, `降至第 ${ev.position + 1} 名`, 'warn', 2.6);
        break;
      }
      case 'pitRequested': {
        const v = this.viewByCar.get(ev.carId);
        if (v) v.toast('Box 本圈', `換上${COMPOUND_INFO[ev.compound]?.label ?? ''}`, 'info');
        break;
      }
      case 'pitEntry': {
        const v = this.viewByCar.get(ev.carId);
        const manual = world.cars[ev.carId]?.assists.pitAssist === false;
        if (v) v.toast('進入維修道', manual ? '限速線前開啟限速器' : '限速器將於限速線啟動', 'info', 2.6);
        break;
      }
      case 'pitStop': {
        const v = this.viewByCar.get(ev.carId);
        if (v) v.toast(`停站 ${Math.max(0, fin(ev.duration)).toFixed(1)} 秒`, `換上${COMPOUND_INFO[ev.compound]?.label ?? ''}`, 'good');
        break;
      }
      case 'pitExit': {
        const v = this.viewByCar.get(ev.carId);
        if (v) v.toast('駛出維修道', '', 'info', 2.4);
        break;
      }
      case 'weatherChange': {
        const wet = ev.kind === 'lightRain' || ev.kind === 'heavyRain';
        this.toastAll(`天氣變化：${WEATHER_LABEL[ev.kind] ?? ''}`, wet ? '路面轉濕，注意抓地力' : '路面逐漸轉乾', 'warn', 4.5);
        break;
      }
      case 'radio': {
        if (!this.settings.hud.radio) break;
        if (ev.carId === null) {
          for (const v of this.views) v.radio.push(ev.text, RADIO_FALLBACK_COLOR);
        } else {
          const v = this.viewByCar.get(ev.carId);
          const livery = world.cars[ev.carId]?.livery;
          if (v) v.radio.push(ev.text, safeColor(livery && identColor(livery), RADIO_FALLBACK_COLOR));
        }
        break;
      }
      case 'raceControl':
        // the status strip (polled from session.control) shows it; radio lines arrive as 'radio' events
        break;
      case 'sectorFlag': {
        // while the race is neutralised the race-control strip already says what is going on
        if (world.session.control.mode !== 'green') break;
        const sector = Math.max(0, Math.round(fin(ev.sector)));
        if (ev.flag === 'clear') this.toastAll(`S${sector + 1} 黃旗解除`, '', 'good', 2.2);
        else this.toastAll(sectorFlagLabel(sector, ev.flag === 'doubleYellow' ? 2 : 1), '禁止超車，準備隨時減速或停車', 'warn', 3.2);
        break;
      }
      case 'incident': {
        const v = this.viewByCar.get(ev.carId);
        if (ev.carId >= 0) this.minimap.addIncident(ev.carId, world.time);
        if (v) this.toastAll('你的賽車發生事故', ev.reason, 'bad', 3.6);
        else if (world.session.control.mode === 'green') this.toastAll(ev.carId >= 0 ? `事故：${abbr(ev.carId)}` : '賽道上有碎片', ev.reason, 'warn', 3.6);
        break;
      }
      case 'blueFlag': {
        const v = this.viewByCar.get(ev.carId);
        if (v) v.toast('藍旗', `讓 ${abbr(ev.forCarId)} 通過`, 'info', 2.8);
        break;
      }
      case 'controlWarning': {
        const v = this.viewByCar.get(ev.carId);
        if (v) v.toast('賽事管制警告', ev.reason, 'bad', 4);
        break;
      }
      case 'stewards': {
        const pair = ev.cars.map(abbr).join(' 與 ');
        if (ev.stage === 'open') this.toastAll('賽會審查', `${pair} 的碰撞`, 'info', 3.6);
        else this.toastAll('賽會決定', `${pair}：${outcomeText(ev.off.map(abbr))}`, 'info', 4.5);
        break;
      }
      case 'eliminated': {
        const v = this.viewByCar.get(ev.carId);
        const c = eliminatedCallout(abbr(ev.carId), ev.position, v !== undefined);
        if (v) v.banner.show('retired', c.title, c.sub, 'bad', OUT_BANNER_SECONDS);
        else this.toastAll(c.title, c.sub, 'info', 3);
        break;
      }
      case 'retired': {
        // a disqualification / an elimination has its own banner / toast
        if (world.cars[ev.carId]?.penalties?.disqualified === true || ev.reason === ELIMINATED_REASON) break;
        const v = this.viewByCar.get(ev.carId);
        const hint = this.flashbackHint(ev.reason);
        if (v) v.banner.show('retired', '退賽', withHint(ev.reason, hint), 'bad', hint ? CRASH_FLASHBACK_OFFER : OUT_BANNER_SECONDS);
        else this.toastAll(`${abbr(ev.carId)} 退賽`, ev.reason, 'info', 3);
        break;
      }
      case 'terminalDamage': {
        const v = this.viewByCar.get(ev.carId);
        const hint = this.flashbackHint('');
        if (v) v.banner.show('terminal', '賽車報廢', withHint('懸吊斷裂，無法繼續比賽', hint), 'bad', hint ? CRASH_FLASHBACK_OFFER : OUT_BANNER_SECONDS);
        break;
      }
      case 'blackOrangeFlag': {
        const v = this.viewByCar.get(ev.carId);
        if (v) v.banner.show('blackorange', '黑橘旗', '車損危險：本圈進站維修，否則黑旗取消資格', 'bad', 4.5);
        break;
      }
      case 'disqualified': {
        const v = this.viewByCar.get(ev.carId);
        if (v) v.banner.show('dsq', '取消資格', ev.reason, 'bad', OUT_BANNER_SECONDS);
        else this.toastAll(`${abbr(ev.carId)} 取消資格`, ev.reason, 'info', 3.5);
        break;
      }
      case 'penaltyServed': {
        const v = this.viewByCar.get(ev.carId);
        if (v) v.toast(`已服完 ${Math.round(fin(ev.seconds))} 秒罰時`, '維修人員開始作業', 'info', 2.4);
        break;
      }
      default:
        break;
    }
  }

  /**
   * 「・按 R 回溯」 (on touch 「・點「回溯」」, the deck's button) after a crash while a flashback is possible; null
   * otherwise, and never for a retirement the player chose.
   */
  private flashbackHint(reason: string): ModeText | null {
    if (this.online || reason === RETIRE_BY_CHOICE || fin(this.lastInfo?.flashbacksLeft ?? 0, 0) === 0) return null;
    const key = (this.settings.keyBindings.flashback ?? [])[0];
    return { keys: key ? `・按 ${keyLabel(key)} 回溯` : '・可從暫停選單回溯', touch: '・點「回溯」' };
  }

  private buildPauseItems(world: WorldState): PauseItem[] {
    const s = world.session;
    const items: PauseItem[] = [{ kind: 'action', id: 'resume', label: '繼續', run: () => this.cb.resume() }];
    const restart = this.cb.restart;
    if (!this.online && restart) {
      items.push({
        kind: 'action',
        id: 'restart',
        label: '重新開始',
        confirm: { title: '重新開始？', text: '本節進度會清除，從頭開始這一節。', ok: '重新開始' },
        run: () => restart(),
      });
    }
    const flashbacksLeft = (): number => fin(this.lastInfo?.flashbacksLeft ?? world.config.rules.flashbacks, 0);
    if (flashbacksLeft() !== 0 && s.phase !== 'finished') {
      items.push({
        kind: 'action',
        id: 'flashback',
        label: () => {
          const n = flashbacksLeft();
          return n < 0 ? '回溯（無限次）' : `回溯（剩餘 ${n} 次）`;
        },
        run: () => {
          if (flashbacksLeft() !== 0) this.cb.flashback();
        },
      });
    }
    items.push({
      kind: 'action',
      id: 'settings',
      label: '設定',
      run: () => {
        this.pause.suspend(true);
        this.cb.openSettings();
      },
    });
    items.push({ kind: 'action', id: 'controls', label: '操作說明', run: () => this.openHelp() });
    items.push({ kind: 'action', id: 'rules', label: '比賽規則', run: () => this.openHelp(true) });
    const cameraOptions = CAMERA_ORDER.map((m) => ({ value: m, label: CAMERA_LABEL[m] }));
    for (const v of this.views) {
      const pi = v.view.playerIndex;
      items.push({
        kind: 'cycle',
        id: `camera${pi}`,
        label: this.split ? `P${pi + 1} 鏡頭` : '鏡頭',
        options: cameraOptions,
        get: () => this.cameraSel[pi] ?? this.settings.defaultCamera,
        set: (value) => {
          const mode = CAMERA_ORDER.find((m) => m === value);
          if (!mode) return;
          this.cameraSel[pi] = mode;
          this.cb.setCamera(pi, mode);
        },
      });
    }
    items.push({
      kind: 'cycle',
      id: 'racingLine',
      label: '行車線',
      options: RACING_LINE_ORDER.map((m) => ({ value: m, label: RACING_LINE_LABEL[m] })),
      get: () => this.racingLine,
      set: (value) => {
        const mode = RACING_LINE_ORDER.find((m) => m === value);
        if (!mode) return;
        this.racingLine = mode;
        this.cb.setRacingLine(mode);
      },
    });
    if (this.netPanel) {
      // (F3 is Mission Control on a Mac keyboard: the menu always works)
      items.push({
        kind: 'cycle',
        id: 'netPanel',
        label: `連線診斷（${NET_PANEL_KEY}）`,
        options: [
          { value: 'off', label: '關閉' },
          { value: 'on', label: '顯示' },
        ],
        get: () => (this.netOpen ? 'on' : 'off'),
        set: (value) => this.setNetOpen(value === 'on'),
      });
    }
    if (s.kind === 'race') {
      // split-screen: one retire item per player still racing, so one player never retires the other
      for (const v of this.views) {
        const car = world.cars[v.view.carId];
        if (car === undefined || car.status === 'finished' || car.status === 'retired') continue;
        const pi = v.view.playerIndex;
        const who = this.split ? `P${pi + 1} ` : '';
        items.push({
          kind: 'action',
          id: `retire${pi}`,
          label: `${who}退賽`,
          confirm: {
            title: this.split ? `P${pi + 1} 退賽？` : '退賽？',
            text: this.split ? `P${pi + 1} 的賽車會停止比賽，成績記為退賽。` : '你的賽車會停止比賽，成績記為退賽。',
            ok: `${who}退賽`,
          },
          run: () => this.cb.retire(pi),
        });
      }
    } else if (this.online !== 'client') {
      items.push({
        kind: 'action',
        id: 'endSession',
        label: '結束節次',
        confirm: { title: '結束節次？', text: '節次會立刻結束，並以目前成績前往結果畫面。', ok: '結束節次' },
        run: () => this.cb.endSession(),
      });
    }
    items.push({
      kind: 'action',
      id: 'quit',
      label: this.online ? '離開房間' : '離開至選單',
      confirm: {
        title: this.online ? '離開房間？' : '離開至選單？',
        text:
          this.online === 'host'
            ? '房間會關閉，所有玩家都會回到選單。'
            : this.online
              ? '你會離開這個房間並回到選單，比賽由其他玩家繼續。'
              : '本節進度不會保留，回到主選單。',
        ok: this.online ? '離開房間' : '離開至選單',
      },
      run: () => this.cb.quit(),
    });
    return items;
  }

  /** Show / hide the connection diagnostics panel (online: NET_PANEL_KEY or the pause menu). */
  private setNetOpen(open: boolean): void {
    if (!this.netPanel) return;
    this.netOpen = open;
    this.netPanel.el.classList.toggle('nvh-hidden', !open);
    // the first rows at the next frame
    this.netAccum = NET_REFRESH;
  }

  /** Keys bound to 暫停 (P1; P2 cannot bind it): the App turns them into its pause toggle. */
  private isPauseKey(code: string): boolean {
    return (this.settings.keyBindings.pause ?? []).includes(code);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (this.destroyed || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (isEditableTarget(e.target)) return;
    if (this.netPanel && e.code === NET_PANEL_KEY) {
      // (the browser's own F3 is find-next)
      e.preventDefault();
      if (!e.repeat) this.setNetOpen(!this.netOpen);
      return;
    }
    if (this.help.isOpen()) {
      if (this.help.handleKey(e.code)) e.preventDefault();
      else if (!e.repeat && HELP_CLOSE_KEYS.has(e.code) && !this.isPauseKey(e.code)) {
        // pause-bound keys (Esc / P) reach the App as 'pause', which closes the panel through handleBack()
        e.preventDefault();
        this.closeHelp();
      }
      return;
    }
    if (this.pause.isOpen()) {
      if (this.pause.handleKey(e)) e.preventDefault();
      return;
    }
    // Paused behind another overlay (settings): never steal its keys.
    if (this.paused) return;
    if (this.replayActive) {
      if (!this.hidden && this.replayBar.handleKey(e)) e.preventDefault();
      return;
    }
    // most recently opened first; split-screen MFDs only take their own player's digit keys (P1 row, P2 numpad)
    for (let i = this.mfdOrder.length - 1; i >= 0; i--) {
      const v = this.views[this.mfdOrder[i]];
      if (v && v.mfd.isOpen() && v.mfd.handleKey(e.code)) {
        e.preventDefault();
        return;
      }
    }
  };
}
