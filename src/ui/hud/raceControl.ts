/**
 * Race-control HUD: pure label / classification helpers (unit-tested), the top-centre status strip
 * (SC / VSC / red flag / formation lap / green flag) and the per-player flag pills (black-and-orange flag, blue flag,
 * minimum time, give-back countdown, safety-car duty, unserved time penalty, mandatory stop still open). Everything
 * reads world.session.control / car.flags defensively:
 * a world without them (old tests, fake worlds) behaves like 'green' with no flags.
 */
import type { CarEntry, CarFlagState, RaceControlMode, RaceControlState, RedFlagState, SafetyCarDuty, SafetyCarStage, WorldState } from '../../core/types';
import { AttrSlot, ShowSlot, TextSlot, el, svgEl } from './dom';
import { fin, formatSeconds } from './labels';
import { RULEBOOK, setLapLimit } from '../../data/rulebook';
import { LINE_GAP, lineLeader } from '../../race/safetyCar';
import { setLapsDue } from '../../race/tyreSets';

/** How long the green flag stays up after a neutralisation ends (s). */
export const GREEN_FLAG_SECONDS = 3;
/** VSC delta (s) from which the readout turns green; 0..this is amber, below 0 red. */
export const VSC_DELTA_OK = 0.3;

export type StripTone = 'yellow' | 'red' | 'green' | 'formation';

export interface StripSpec {
  tone: StripTone;
  title: string;
  sub: string;
}

const NEUTRAL: readonly RaceControlMode[] = ['sc', 'scEnding', 'vsc', 'vscEnding', 'red'];

export const isNeutralMode = (mode: RaceControlMode): boolean => NEUTRAL.includes(mode);

/** world.session.control or null when the world has none. */
export function controlOf(world: WorldState): RaceControlState | null {
  const c = (world.session as { control?: RaceControlState } | undefined)?.control;
  return c && typeof c === 'object' ? c : null;
}

export const modeOf = (world: WorldState): RaceControlMode => controlOf(world)?.mode ?? 'green';

/** Number of red flags so far (0 without control state). */
export function redCount(world: WorldState): number {
  const n = controlOf(world)?.counts?.red;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

/** car.flags with every field defaulted. */
export function flagsOf(car: CarEntry): CarFlagState {
  const f = (car as { flags?: Partial<CarFlagState> }).flags ?? {};
  const bo = f.blackOrange;
  return {
    shown: f.shown ?? 'none',
    delta: typeof f.delta === 'number' && Number.isFinite(f.delta) ? f.delta : null,
    giveBack: f.giveBack ?? null,
    duty: f.duty ?? null,
    blackOrange: bo && typeof bo.crossingsLeft === 'number' ? { crossingsLeft: Math.max(1, Math.round(fin(bo.crossingsLeft, 1))) } : null,
    mandatoryStop: f.mandatoryStop === true,
  };
}

export const BLACK_ORANGE_TEXT = '黑橘旗 — 車損危險，必須進站維修';
/** Deadline of the black-and-orange flag: the black flag comes at the crossingsLeft-th crossing of the line. */
export function blackOrangeDeadline(crossingsLeft: number): string {
  const n = Math.max(1, Math.round(fin(crossingsLeft, 1)));
  return n === 1 ? '過終點線前進站，否則黑旗' : `${n} 圈內進站，否則黑旗`;
}

/** Time penalties (s) not served yet (0 when none / not a race). */
export function unservedPenaltySec(car: CarEntry, world: WorldState): number {
  if (world.session?.kind !== 'race') return 0;
  const p = car.penalties as { timeSec?: number; servedSec?: number } | undefined;
  return Math.max(0, Math.round(fin(p?.timeSec ?? 0) - fin(p?.servedSec ?? 0)));
}

export const penaltyPillText = (sec: number): string => `待執行罰時 ${sec} 秒`;
export const PENALTY_PILL_EXTRA = '下次進站時執行，不進站則加到總時間';
export const MANDATORY_STOP_TEXT = '強制進站：尚未使用第二種乾地配方';

/**
 * Strip content for a mode; null = no strip (green). `reason` is control.reason (zh-TW, '' = none), `red` the stage of
 * a stopped race, `time` the world time its clock is read at and `stage` where the safety car procedure stands.
 */
export function stripSpec(mode: RaceControlMode, reason: string, red: RedFlagState | null = null, time = 0, stage: SafetyCarStage | null = null): StripSpec | null {
  const sub = typeof reason === 'string' ? reason : '';
  const left = red ? Math.max(0, red.until - time) : 0;
  switch (mode) {
    case 'sc':
      if (stage === 'lapped') return { tone: 'yellow', title: '安全車 — 被套圈的車可以超車', sub: '超過領先圈的車和安全車　安全車下一圈進站' };
      return { tone: 'yellow', title: stage === 'joining' ? '安全車出動' : '安全車', sub };
    case 'scEnding':
      return { tone: 'yellow', title: '安全車本圈進站', sub };
    case 'vsc':
      return { tone: 'yellow', title: '虛擬安全車', sub };
    case 'vscEnding':
      return { tone: 'yellow', title: '虛擬安全車即將結束', sub };
    case 'red':
      if (red?.stage === 'over') return { tone: 'red', title: '紅旗 — 比賽結束', sub: '剩餘圈數不足，以目前順位結束' };
      if (red?.stage === 'work') return { tone: 'red', title: `紅旗 — 重新起跑倒數 ${clockText(left * RULEBOOK.redFlag.clock.value.rate)}`, sub: '維修道內修車、換胎：請選好輪胎' };
      if (red) return { tone: 'red', title: '紅旗 — 比賽中止', sub: `減速開回維修道，不得超車　期限 ${clockText(left)}` };
      return { tone: 'red', title: '紅旗 — 比賽中止', sub };
    case 'formation':
      if (red) return { tone: 'formation', title: '重新起跑前的暖胎圈', sub };
      return { tone: 'formation', title: '暖胎圈', sub: '保持隊形，接近發車格時自動停車' };
    default:
      return null;
  }
}

/** m:ss, rounded up. */
function clockText(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds - 1e-6));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const GREEN_FLAG_SPEC: StripSpec = { tone: 'green', title: '綠旗', sub: '' };

/** Timing-tower header chip text for a mode ('' = none). */
export function modeChip(mode: RaceControlMode): string {
  switch (mode) {
    case 'sc':
    case 'scEnding':
      return 'SC';
    case 'vsc':
    case 'vscEnding':
      return 'VSC';
    case 'red':
      return '紅旗';
    case 'formation':
      return '暖胎圈';
    default:
      return '';
  }
}

export type DeltaClass = 'ok' | 'warn' | 'bad';

/** Minimum-time delta colour class: >= 0.3 ok, 0..0.3 warn, < 0 bad. */
export function deltaClass(delta: number): DeltaClass {
  if (!Number.isFinite(delta) || delta < 0) return 'bad';
  return delta >= VSC_DELTA_OK ? 'ok' : 'warn';
}

export function formatDelta(delta: number): string {
  const d = fin(delta);
  return `最短時間 ${d < 0 ? '-' : '+'}${Math.abs(d).toFixed(2)}`;
}

/** Whole seconds left, rounded up, never negative. */
export function countdownSeconds(timeLeft: number): number {
  return Math.max(0, Math.ceil(fin(timeLeft) - 1e-6));
}

export function giveBackText(abbr: string, timeLeft: number): string {
  return `請讓回位置給 ${abbr}（剩 ${countdownSeconds(timeLeft)} 秒）`;
}

export const BLUE_FLAG_TEXT = '藍旗 — 讓後方領先車通過';
export const QUEUE_TEXT = '跟隨安全車 — 禁止超車';
/** Queue pill while the safety-car limiter assist caps the throttle. */
export const QUEUE_LIMITED_TEXT = '安全車限速中 — 禁止超車';

/** Queue pill of a car the safety car procedure asks something else of: what, and what then. */
export const DUTY_TEXT: Readonly<Record<Exclude<SafetyCarDuty, 'queue'>, readonly [string, string]>> = {
  waved: ['安全車綠燈 — 請超過安全車', '不得超越其他車，繞一圈接到隊尾'],
  unlap: ['可以解套 — 超過領先圈的車和安全車', '再繞一圈接到隊尾'],
  restart: ['禁止超車 — 過終點線才開放', ''],
};

/** Queue pill of a car that lost its grid slot on the formation lap. */
export const PIT_START_TEXT = '維修道起跑 — 全場通過後放行';

/** Gap to the car ahead for the queue pill ('' when there is none to show). */
export function queueGapText(position: number, interval: number): string {
  if (!(position > 1) || !Number.isFinite(interval) || interval <= 0) return '';
  return `前車 ${formatSeconds(interval, 1)} 秒`;
}

/** Its place in the line: the leader has to stay within ten car lengths of the safety car (55.10). */
function lineText(car: CarEntry, world: WorldState): string {
  const sc = controlOf(world)?.safetyCar;
  if (sc?.stage !== 'out' || lineLeader(world) !== car) return queueGapText(fin(car.timing?.position, 1), fin(car.timing?.interval, -1));
  const gap = Math.hypot(sc.x - car.phys.x, sc.z - car.phys.z);
  return `安全車 ${Math.round(gap)} 公尺，保持在 ${Math.round(LINE_GAP * car.spec.length)} 公尺內`;
}

/** Per-sector flag level: 0 green, 1 yellow, 2 double yellow (anything else -> 0). */
export function sectorFlagLevels(control: RaceControlState | null): [number, number, number] {
  const f = control?.sectorFlags;
  const lv = (i: number): number => {
    const v = Array.isArray(f) ? f[i] : 0;
    return v === 1 || v === 2 ? v : 0;
  };
  return [lv(0), lv(1), lv(2)];
}

/** 「黃旗 S2」 / 「雙黃旗 S2」; '' for green. `sector` is 0-based. */
export function sectorFlagLabel(sector: number, level: number): string {
  if (level === 1) return `黃旗 S${sector + 1}`;
  if (level === 2) return `雙黃旗 S${sector + 1}`;
  return '';
}

// ───────────────────────────── DOM: status strip ─────────────────────────────

/** Top-centre race-control strip (root level, shared by every view). */
export class RaceControlStrip {
  readonly el: HTMLElement;
  private readonly show: ShowSlot;
  private readonly tone: AttrSlot;
  private readonly title: TextSlot;
  private readonly sub: TextSlot;
  private readonly subShow: ShowSlot;
  private readonly rootFlag: AttrSlot;
  private prev: RaceControlMode | null = null;
  private greenLeft = 0;

  constructor(parent: HTMLElement) {
    this.el = el('div', 'nvh-rc nvh-hidden', parent);
    this.el.setAttribute('role', 'status');
    this.show = new ShowSlot(this.el);
    this.tone = new AttrSlot(this.el, 'data-tone');
    this.rootFlag = new AttrSlot(parent, 'data-rc');
    const icon = svgEl('svg', { viewBox: '0 0 24 24', class: 'nvh-rc-icon', 'aria-hidden': 'true' }, this.el);
    svgEl('path', { d: 'M5 21V3', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' }, icon);
    svgEl('path', { d: 'M5.5 4h13l-3 4.5 3 4.5h-13z', fill: 'currentColor' }, icon);
    const text = el('div', 'nvh-rc-text', this.el);
    this.title = new TextSlot(el('div', 'nvh-rc-title', text));
    const sub = el('div', 'nvh-rc-sub', text);
    this.sub = new TextSlot(sub);
    this.subShow = new ShowSlot(sub);
  }

  update(world: WorldState, dt: number): void {
    const control = controlOf(world);
    const mode = control?.mode ?? 'green';
    if (this.prev !== null && this.prev !== mode) {
      this.greenLeft = mode === 'green' && isNeutralMode(this.prev) ? GREEN_FLAG_SECONDS : 0;
    }
    this.prev = mode;
    let spec = stripSpec(mode, control?.reason ?? '', control?.red ?? null, world.time, control?.safetyCar?.stage);
    if (!spec && this.greenLeft > 0) {
      this.greenLeft -= Math.max(0, fin(dt));
      if (this.greenLeft > 0) spec = GREEN_FLAG_SPEC;
    }
    this.show.set(spec !== null);
    // lets CSS move the toasts below the strip
    this.rootFlag.set(spec !== null ? '1' : null);
    if (!spec) return;
    this.tone.set(spec.tone);
    this.title.set(spec.title);
    this.sub.set(spec.sub);
    this.subShow.set(spec.sub !== '');
  }
}

// ───────────────────────────── DOM: player flag pills ─────────────────────────────

interface Pill {
  show: ShowSlot;
  text: TextSlot;
  extra: TextSlot;
  cls: AttrSlot;
}

/**
 * Pills of one player view: black-and-orange flag, blue flag, give-back, minimum time, safety car duty, and the pit-stop duties
 * (an unserved time penalty, the mandatory stop still open).
 */
export class FlagStack {
  readonly el: HTMLElement;
  private readonly blackOrange: Pill;
  private readonly blue: Pill;
  private readonly delta: Pill;
  private readonly giveBack: Pill;
  private readonly queue: Pill;
  private readonly penalty: Pill;
  private readonly mandatory: Pill;

  constructor(parent: Element) {
    this.el = el('div', 'nvh-flags', parent);
    this.blackOrange = this.pill('blackorange');
    this.blue = this.pill('blue');
    this.giveBack = this.pill('giveback');
    this.delta = this.pill('delta');
    this.queue = this.pill('queue');
    this.penalty = this.pill('penalty');
    this.mandatory = this.pill('mandatory');
  }

  private pill(kind: string): Pill {
    const node = el('div', 'nvh-flagpill nvh-hidden', this.el);
    node.dataset.kind = kind;
    const text = el('span', 'nvh-flagpill-t', node);
    const extra = el('span', 'nvh-flagpill-x', node);
    return { show: new ShowSlot(node), text: new TextSlot(text), extra: new TextSlot(extra), cls: new AttrSlot(node, 'data-class') };
  }

  hide(): void {
    for (const p of [this.blackOrange, this.blue, this.delta, this.giveBack, this.queue, this.penalty, this.mandatory]) p.show.set(false);
  }

  update(car: CarEntry, world: WorldState): void {
    const flags = flagsOf(car);
    const active = car.status !== 'retired' && car.status !== 'finished';

    const bo = active ? flags.blackOrange : null;
    this.blackOrange.show.set(!!bo);
    if (bo) {
      this.blackOrange.text.set(BLACK_ORANGE_TEXT);
      this.blackOrange.extra.set(blackOrangeDeadline(bo.crossingsLeft));
    }

    const blue = active && flags.shown === 'blue';
    this.blue.show.set(blue);
    if (blue) {
      this.blue.text.set(BLUE_FLAG_TEXT);
      const { posts, seconds } = RULEBOOK.flags.blue.value;
      this.blue.extra.set(flags.bluePosts ? `已忽視 ${flags.bluePosts} / ${posts}，滿 ${posts} 次罰 ${seconds} 秒` : '');
    }

    const d = active ? flags.delta : null;
    this.delta.show.set(d !== null);
    if (d !== null) {
      this.delta.text.set(formatDelta(d));
      this.delta.cls.set(deltaClass(d));
    }

    const gb = active ? flags.giveBack : null;
    this.giveBack.show.set(gb !== null);
    if (gb) this.giveBack.text.set(giveBackText(world.cars[gb.carId]?.abbr ?? `#${gb.carId}`, gb.timeLeft));

    const duty = active ? flags.duty : null;
    // (online, a guest knows it from where its car stands at the start)
    const pitStart = active && (car.race?.pitStart === true || (car.pit?.phase === 'lane' && world.session.phase === 'lights'));
    this.queue.show.set(duty !== null || pitStart);
    if (pitStart) {
      this.queue.text.set(PIT_START_TEXT);
      this.queue.extra.set('');
    } else if (duty === 'queue') {
      this.queue.text.set(car.assists?.scLimiter === true ? QUEUE_LIMITED_TEXT : QUEUE_TEXT);
      this.queue.extra.set(lineText(car, world));
    } else if (duty) {
      this.queue.text.set(DUTY_TEXT[duty][0]);
      this.queue.extra.set(DUTY_TEXT[duty][1]);
    }

    const pen = active ? unservedPenaltySec(car, world) : 0;
    this.penalty.show.set(pen > 0);
    if (pen > 0) {
      this.penalty.text.set(penaltyPillText(pen));
      this.penalty.extra.set(PENALTY_PILL_EXTRA);
    }

    const mandatory = active && flags.mandatoryStop === true;
    this.mandatory.show.set(mandatory);
    if (mandatory) {
      this.mandatory.text.set(setLapsDue(world, car) ? `本套胎第 ${setLapLimit(world.config.layoutId)} 圈，本圈必須進站` : MANDATORY_STOP_TEXT);
    }
  }
}
