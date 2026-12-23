/**
 * Multi-function display (pit strategy): next tyre compound, the fuel for the next stop (endurance race), "Box 本圈" /
 * cancel, the pit wall in a race (plans A, B and C, a dummy box call, what to ask of the team-mate and what is asked of the
 * player), ERS mode buttons, current tyre summary and the estimated pit-stop time loss. Mouse and touch, plus keyboard
 * shortcuts while open (1–4 ERS mode, 5 next compound, 6 box / cancel, 7 fuel, 8 plan, 9 dummy call, 0 team-mate;
 * split-screen: P1 top-row digits, P2 numpad digits); on the player's gamepad D-pad down picks a row and left/right works
 * it (see padStep), the tyres to begin with.
 */
import type { BuiltTrack, CarEntry, ErsMode, PlanId, TeamOrderKind, TireCompound, WorldState } from '../../core/types';
import { planText } from '../../ai/plans';
import { COMPOUND_INFO } from '../../core/defaults';
import { clamp01 } from '../../core/math';
import { PIT_LOSS_FALLBACK, autoFuel, fuelTank, mateOrder, pitLossFactor } from '../../race/index';
import { freshestSet, setsLeft } from '../../race/tyreSets';
import { FUEL_CHOICES, fillLabel, fuelChoiceLabel, fuelChoiceTarget, type FuelChoice } from './endurance';
import { AttrSlot, ShowSlot, TextSlot, clickable, el } from './dom';
import { ALL_COMPOUNDS, ERS_LABEL, ERS_MODES, cycle, fin } from './labels';

/** Graining / blistering (0..1) of the worse axle from which the tyre line names it: about 1.5 % of its grip. */
const SURFACE_SHOWN = 0.25;

/** Sets of the picked compound in the garage, e.g. 車庫軟胎：新 1 套、用過 2 套（磨耗 12%）. */
export function garageText(car: CarEntry, compound: TireCompound): string {
  const label = COMPOUND_INFO[compound].label;
  const { fresh, used } = setsLeft(car, compound);
  if (fresh + used === 0) return `車庫已無${label}，沿用現有的一套`;
  const next = fresh === 0 ? `（下一套磨耗 ${Math.round((freshestSet(car, compound)?.wear ?? 0) * 100)}%）` : '';
  return `車庫${label}：新 ${fresh} 套、用過 ${used} 套${next}`;
}

/** What the player can ask of its team-mate, and what the wall (or a team-mate) asks of the player. */
const ASK_LABEL: Readonly<Record<TeamOrderKind, string>> = { letBy: '請他讓我過', holdUp: '請他壓住車陣', swapBack: '請他還位置' };
const ORDER_LABEL: Readonly<Record<TeamOrderKind, (mate: string) => string>> = {
  letBy: (mate) => `讓 ${mate} 通過`,
  holdUp: (mate) => `壓住後面的車，等 ${mate} 進站`,
  swapBack: (mate) => `把位置還給 ${mate}`,
};

/** Sensible next compound: weather crossover first, then the plan's next stop, otherwise a different dry compound. */
function suggestCompound(car: CarEntry, world: WorldState): TireCompound {
  const wet = fin(world.weather.wetness);
  if (wet > 0.6) return 'wet';
  if (wet > 0.25) return 'inter';
  const plan = car.race.plans.find((p) => p.id === car.race.plan);
  const mode = world.session.control?.mode;
  const planned = (mode === 'sc' || mode === 'vsc' ? plan?.chance : null) ?? plan?.stops[0]?.compound;
  if (planned) return planned;
  return car.phys.tire.compound === 'medium' ? 'hard' : 'medium';
}

export interface MfdActions {
  /** `fuel`: an endurance race's tank (kg) after the stop (undefined: the automatic fill) */
  requestPit(compound: TireCompound, fuel?: number): void;
  cancelPit(): void;
  setErsMode(mode: ErsMode): void;
  setPlan(id: PlanId): void;
  bluffPit(): void;
  orderMate(kind: TeamOrderKind): void;
}

/** Rows the gamepad picks from, in the panel's order. */
type PadRow = 'tyre' | 'fuel' | 'plan' | 'bluff' | 'mate';

const PAD_ROWS: readonly PadRow[] = ['plan', 'tyre', 'fuel', 'bluff', 'mate'];
const PLAN_IDS: readonly PlanId[] = ['A', 'B', 'C'];

/** Snapshot of what the keyboard shortcuts need (no world references are kept between frames). */
interface MfdState {
  requested: boolean;
  boxAllowed: boolean;
  /** red flag: in the pit lane, the choice of tyres for the restart is open */
  refit: boolean;
  pitAllowed: boolean;
  nextCompound: TireCompound;
  /** an endurance race's tank (kg; 0 in any other race) */
  tank: number;
  /** the pit wall: the plans there are and the one it runs, a dummy call possible, what a press asks of the team-mate */
  plans: PlanId[];
  plan: PlanId;
  bluffAllowed: boolean;
  ask: TeamOrderKind | null;
}

export class MfdPanel {
  readonly el: HTMLElement;
  private readonly show: ShowSlot;
  private readonly pitRows: ShowSlot[] = [];
  private readonly cmpBadge: TextSlot;
  private readonly cmpBadgeKind: AttrSlot;
  private readonly cmpLabel: TextSlot;
  private readonly boxBtn: TextSlot;
  private readonly boxState: AttrSlot;
  private readonly ersBtns: AttrSlot[] = [];
  private readonly ersNote: ShowSlot;
  private readonly tyreInfo: TextSlot;
  private readonly garageInfo: TextSlot;
  private readonly lossInfo: TextSlot;
  private readonly fuelRow: ShowSlot;
  private readonly fuelLabel: TextSlot;
  private readonly fuelHint: ShowSlot;
  private readonly orderInfo: TextSlot;
  private readonly orderShow: ShowSlot;
  private readonly planRows: { show: ShowSlot; text: TextSlot; active: AttrSlot }[] = [];
  private readonly planShow: ShowSlot;
  private readonly bluffShow: ShowSlot;
  private readonly bluffBtn: TextSlot;
  private readonly bluffState: AttrSlot;
  private readonly mateShow: ShowSlot;
  private readonly mateName: TextSlot;
  private readonly mateBtn: TextSlot;
  private readonly mateState: AttrSlot;
  private readonly wallHint: ShowSlot;
  /** the row the gamepad works, marked once it has been used */
  private readonly rowMarks = {} as Record<PadRow, AttrSlot>;
  private row: PadRow = 'tyre';
  private open = false;
  /** player's explicit compound pick (null = follow suggestion / active request) */
  private picked: TireCompound | null = null;
  private suggestion: TireCompound = 'medium';
  /** stops made: a pick is for one stop */
  private stops: number | null = null;
  /** fuel for the next stop (endurance race) */
  private fuelPick: FuelChoice = null;
  private state: MfdState | null = null;

  /**
   * `keys`: which digit keys drive this MFD — 'all' (single view: top-row digits or numpad), 'digit' (split-screen
   * P1: top row only) or 'numpad' (split-screen P2: numpad only), so both players can work their own MFD at once.
   */
  constructor(
    parent: Element,
    private readonly actions: MfdActions,
    private readonly pitLoss: number,
    private readonly keys: 'all' | 'digit' | 'numpad' = 'all',
  ) {
    this.el = el('div', 'nvh-mfd nvh-panel', parent);
    this.show = new ShowSlot(this.el);
    this.show.set(false);
    const head = el('div', 'nvh-mfd-head', this.el);
    el('span', 'nvh-mfd-title', head, 'MFD · 進站策略');
    clickable('nvh-mfd-close', head, '關閉', () => this.toggle());

    const order = el('div', 'nvh-mfd-order', this.el);
    this.orderInfo = new TextSlot(order);
    this.orderShow = new ShowSlot(order);

    const plans = el('div', 'nvh-mfd-plans', this.el);
    this.planShow = new ShowSlot(plans);
    this.rowMarks.plan = new AttrSlot(plans, 'data-picked');
    for (const id of PLAN_IDS) {
      const b = clickable('nvh-mfd-plan', plans, '', () => this.pickPlan(id));
      el('b', '', b, id);
      this.planRows.push({ show: new ShowSlot(b), text: new TextSlot(el('span', '', b)), active: new AttrSlot(b, 'data-active') });
    }

    const cmpRow = el('div', 'nvh-mfd-row', this.el);
    this.pitRows.push(new ShowSlot(cmpRow));
    this.rowMarks.tyre = new AttrSlot(cmpRow, 'data-picked');
    el('span', 'nvh-mfd-k', cmpRow, '下次輪胎');
    const cmp = el('div', 'nvh-mfd-cmp', cmpRow);
    clickable('nvh-arrow', cmp, '‹', () => this.stepCompound(-1));
    const badge = el('span', 'nvh-tyre-badge nvh-tyre-badge-sm', cmp);
    this.cmpBadge = new TextSlot(badge);
    this.cmpBadgeKind = new AttrSlot(badge, 'data-compound');
    this.cmpLabel = new TextSlot(el('span', 'nvh-mfd-cmp-label', cmp));
    clickable('nvh-arrow', cmp, '›', () => this.stepCompound(1));

    const fuelRow = el('div', 'nvh-mfd-row', this.el);
    this.fuelRow = new ShowSlot(fuelRow);
    this.rowMarks.fuel = new AttrSlot(fuelRow, 'data-picked');
    el('span', 'nvh-mfd-k', fuelRow, '加油');
    const fuel = el('div', 'nvh-mfd-cmp', fuelRow);
    clickable('nvh-arrow', fuel, '‹', () => this.stepFuel(-1));
    this.fuelLabel = new TextSlot(el('span', 'nvh-mfd-cmp-label', fuel));
    clickable('nvh-arrow', fuel, '›', () => this.stepFuel(1));

    const boxRow = el('div', 'nvh-mfd-row', this.el);
    this.pitRows.push(new ShowSlot(boxRow));
    el('span', 'nvh-mfd-k', boxRow, '進站');
    const box = clickable('nvh-btn', boxRow, '', () => this.toggleBox());
    this.boxBtn = new TextSlot(box);
    this.boxState = new AttrSlot(box, 'data-state');

    const bluffRow = el('div', 'nvh-mfd-row', this.el);
    this.bluffShow = new ShowSlot(bluffRow);
    this.rowMarks.bluff = new AttrSlot(bluffRow, 'data-picked');
    el('span', 'nvh-mfd-k', bluffRow, '假進站');
    const bluff = clickable('nvh-btn nvh-btn-2', bluffRow, '', () => this.toggleBluff());
    this.bluffBtn = new TextSlot(bluff);
    this.bluffState = new AttrSlot(bluff, 'data-state');

    const mateRow = el('div', 'nvh-mfd-row', this.el);
    this.mateShow = new ShowSlot(mateRow);
    this.rowMarks.mate = new AttrSlot(mateRow, 'data-picked');
    this.mateName = new TextSlot(el('span', 'nvh-mfd-k', mateRow));
    const mate = clickable('nvh-btn nvh-btn-2', mateRow, '', () => this.askMate());
    this.mateBtn = new TextSlot(mate);
    this.mateState = new AttrSlot(mate, 'data-state');

    const ersRow = el('div', 'nvh-mfd-row', this.el);
    const ersK = el('span', 'nvh-mfd-k', ersRow, 'ERS 模式');
    this.ersNote = new ShowSlot(el('span', 'nvh-mfd-note', ersK, '（輔助中）'));
    const btns = el('div', 'nvh-ers-btns', ersRow);
    for (const mode of ERS_MODES) {
      const b = clickable('nvh-ers-btn', btns, ERS_LABEL[mode], () => this.actions.setErsMode(mode));
      this.ersBtns.push(new AttrSlot(b, 'data-active'));
    }

    const info = el('div', 'nvh-mfd-info', this.el);
    this.tyreInfo = new TextSlot(el('div', '', info));
    this.garageInfo = new TextSlot(el('div', '', info));
    const loss = el('div', '', info);
    this.pitRows.push(new ShowSlot(loss));
    this.lossInfo = new TextSlot(loss);
    const hint = el('div', 'nvh-mfd-hint', this.el, `[${keys === 'numpad' ? '數字鍵盤 ' : ''}1–4] ERS 模式　[5] 換胎配方　[6] Box / 取消　[手把 十字鍵 ↓] 選項目　[←→] 調整`);
    // the MFD's buttons are tappable: on touch the key row (and its margin) goes
    hint.dataset.showFor = 'keyboard gamepad';
    this.fuelHint = new ShowSlot(el('span', '', hint, '　[7] 加油'));
    this.wallHint = new ShowSlot(el('span', '', hint, '　[8] 計畫　[9] 假進站　[0] 隊友'));
    this.fuelRow.set(false);
    this.fuelHint.set(false);
    for (const s of [this.orderShow, this.planShow, this.bluffShow, this.mateShow, this.wallHint]) s.set(false);
  }

  isOpen(): boolean {
    return this.open;
  }

  toggle(): void {
    this.open = !this.open;
    this.show.set(this.open);
    if (!this.open) this.unpick();
  }

  close(): void {
    this.open = false;
    this.show.set(false);
    this.unpick();
  }

  /** Compound used for a pit request right now (explicit pick, active request or suggestion). */
  selectedCompound(): TireCompound {
    if (this.state?.requested) return this.state.nextCompound;
    return this.picked ?? this.suggestion;
  }

  /** Fuel (kg in the tank after the stop) for a pit request right now: undefined for the automatic fill or outside an endurance race. */
  selectedFuel(): number | undefined {
    const tank = this.state?.tank ?? 0;
    return tank > 0 ? fuelChoiceTarget(this.fuelPick, tank) : undefined;
  }

  /** Per frame: keep the shortcut state fresh; DOM is refreshed only while open. */
  sync(car: CarEntry, world: WorldState, track: BuiltTrack): void {
    const pit = car.pit;
    const active = car.status !== 'finished' && car.status !== 'retired';
    const pitAllowed = world.session.kind !== 'timeTrial';
    const red = world.session.control?.red?.stage;
    this.suggestion = suggestCompound(car, world);
    if (pit.stops !== this.stops) {
      this.stops = pit.stops;
      this.picked = null;
    }
    this.state = {
      requested: pit.requested,
      boxAllowed: pitAllowed && active && pit.phase === 'none',
      refit: active && pit.phase === 'lane' && (red === 'return' || red === 'work'),
      pitAllowed,
      nextCompound: pit.nextCompound,
      tank: world.session.endurance ? fuelTank(car.spec, track) : 0,
      plans: car.race.plans.map((p) => p.id),
      plan: car.race.plan,
      bluffAllowed: false,
      ask: null,
    };
    if (!this.open) return;

    for (const row of this.pitRows) row.set(pitAllowed);
    this.syncWall(car, world, track, this.state);
    const tank = this.state.tank;
    this.fuelRow.set(tank > 0);
    this.fuelHint.set(tank > 0);
    if (tank > 0) {
      // (the automatic fill as it stands now: decided when the car stops)
      const target = this.selectedFuel() ?? autoFuel(world, track, car);
      this.fuelLabel.set(`${fuelChoiceLabel(this.fuelPick)} · ${fillLabel(target, car.phys.fuelKg, tank)}`);
    }
    const compound = this.selectedCompound();
    const info = COMPOUND_INFO[compound] ?? COMPOUND_INFO.medium;
    this.cmpBadge.set(info.letter);
    this.cmpBadgeKind.set(compound);
    this.cmpLabel.set(info.label);
    if (!this.state.boxAllowed) {
      this.boxBtn.set(this.state.refit ? '重新起跑時換上' : pit.phase !== 'none' ? '維修道中' : '無法進站');
      this.boxState.set('disabled');
    } else if (pit.requested) {
      this.boxBtn.set('取消進站');
      this.boxState.set('cancel');
    } else {
      this.boxBtn.set('Box 本圈');
      this.boxState.set('request');
    }
    for (let i = 0; i < ERS_MODES.length; i++) this.ersBtns[i].set(car.phys.ers.mode === ERS_MODES[i] ? '1' : null);
    this.ersNote.set(car.assists.ersAssist);
    const tyre = car.phys.tire;
    const cur = COMPOUND_INFO[tyre.compound]?.label ?? '';
    const wear = Math.round(clamp01(fin(tyre.wear)) * 100);
    const torn = Math.max(...tyre.graining) > SURFACE_SHOWN ? ' · 顆粒化' : '';
    const blistered = Math.max(...tyre.blistering) > SURFACE_SHOWN ? ' · 起泡' : '';
    this.tyreInfo.set(`目前輪胎：${cur} · ${Math.max(0, Math.round(fin(tyre.laps)))} 圈 · 磨耗 ${wear}%${torn}${blistered}`);
    this.garageInfo.set(car.race.sets ? garageText(car, compound) : '');
    const control = world.session.control?.mode ?? 'green';
    const loss = fin(this.pitLoss, PIT_LOSS_FALLBACK) * pitLossFactor(control);
    this.lossInfo.set(`${control === 'green' ? '' : '現在'}預估進站損失 ≈ ${loss.toFixed(1)} 秒`);
  }

  /** The pit wall's rows (races only). */
  private syncWall(car: CarEntry, world: WorldState, track: BuiltTrack, st: MfdState): void {
    const race = world.session.kind === 'race';
    const r = car.race;
    this.planShow.set(race && r.plans.length > 0);
    this.planRows.forEach((row, i) => {
      const plan = r.plans.find((p) => p.id === PLAN_IDS[i]);
      row.show.set(plan !== undefined);
      if (plan) row.text.set(planText(plan, car.pit.stops > 0, 1));
      row.active.set(r.plan === PLAN_IDS[i] ? '1' : null);
    });
    st.bluffAllowed = race && st.boxAllowed && !st.requested && world.session.phase === 'running';
    this.bluffShow.set(race);
    this.bluffBtn.set(r.bluff ? '叫維修人員回來' : '假裝要進站');
    this.bluffState.set(!st.bluffAllowed ? 'disabled' : r.bluff ? 'cancel' : null);

    const mate = race ? world.cars.find((o) => o !== car && o.teamId === car.teamId) : undefined;
    const asked = mate?.race.teamOrder?.from === 'player' ? mate.race.teamOrder.kind : null;
    st.ask = mate ? (asked ?? mateOrder(world, track, car.id)) : null;
    this.mateShow.set(mate !== undefined);
    if (mate) this.mateName.set(`隊友 ${mate.abbr}`);
    this.mateBtn.set(asked ? '收回請求' : st.ask ? ASK_LABEL[st.ask] : '現在幫不上忙');
    this.mateState.set(asked ? 'cancel' : st.ask ? null : 'disabled');

    const order = r.teamOrder;
    const by = order && world.cars[order.mate];
    this.orderShow.set(!!by);
    if (order && by) this.orderInfo.set(`${order.from === 'player' ? `${by.abbr} 請你` : '車隊請你'}${ORDER_LABEL[order.kind](by.abbr)}，由你決定`);
    this.wallHint.set(race);
    if (!this.padRows().includes(this.row)) this.unpick();
  }

  /** Keyboard shortcuts while open. Returns true when the key was consumed. */
  handleKey(code: string): boolean {
    if (!this.open) return false;
    const digit = /^(Digit|Numpad)([0-9])$/.exec(code);
    if (!digit) return false;
    if ((this.keys === 'digit' && digit[1] !== 'Digit') || (this.keys === 'numpad' && digit[1] !== 'Numpad')) return false;
    const n = Number(digit[2]);
    if (n === 7 && !(this.state && this.state.tank > 0)) return false;
    if (n === 8) this.stepPlan(1);
    else if (n === 9) this.toggleBluff();
    else if (n === 0) this.askMate();
    else if (n <= 4) this.actions.setErsMode(ERS_MODES[n - 1]);
    else if (n === 5) this.stepCompound(1);
    else if (n === 6) this.toggleBox();
    else this.stepFuel(1);
    return true;
  }

  /** D-pad down picks the next row, on the road with no stop called (then it is the pit limiter's again). */
  takesRows(): boolean {
    return this.open && this.state !== null && this.state.boxAllowed && !this.state.requested;
  }

  /** Gamepad while open: D-pad down (0) picks the next row, left / right (-1 / 1) works it. Returns true when consumed. */
  padStep(step: 1 | 0 | -1): boolean {
    if (!this.open) return false;
    if (step === 0) {
      const rows = this.padRows();
      this.row = rows[(rows.indexOf(this.row) + 1) % rows.length];
      for (const r of PAD_ROWS) this.rowMarks[r].set(r === this.row ? '1' : null);
    } else if (this.row === 'tyre') this.stepCompound(step);
    else if (this.row === 'fuel') this.stepFuel(step);
    else if (this.row === 'plan') this.stepPlan(step);
    else if (this.row === 'bluff') this.toggleBluff();
    else this.askMate();
    return true;
  }

  private padRows(): PadRow[] {
    const st = this.state;
    return PAD_ROWS.filter((r) => r === 'tyre' || (r === 'fuel' ? st && st.tank > 0 : r === 'plan' ? st && st.plans.length > 0 : r === 'bluff' ? st?.bluffAllowed : st?.ask));
  }

  private unpick(): void {
    this.row = 'tyre';
    for (const r of PAD_ROWS) this.rowMarks[r].set(null);
  }

  private stepPlan(step: 1 | -1): void {
    const st = this.state;
    if (!st || st.plans.length === 0) return;
    this.pickPlan(cycle(st.plans, st.plan, step));
  }

  /** The next compound follows the plan again. */
  private pickPlan(id: PlanId): void {
    this.picked = null;
    this.actions.setPlan(id);
  }

  private toggleBluff(): void {
    if (this.state?.bluffAllowed) this.actions.bluffPit();
  }

  private askMate(): void {
    if (this.state?.ask) this.actions.orderMate(this.state.ask);
  }

  private stepCompound(step: 1 | -1): void {
    const st = this.state;
    if (!st?.pitAllowed) return;
    const next = cycle(ALL_COMPOUNDS, this.selectedCompound(), step);
    this.picked = next;
    if ((st.requested && st.boxAllowed) || st.refit) {
      this.actions.requestPit(next, this.selectedFuel());
      st.nextCompound = next;
    }
  }

  private stepFuel(step: 1 | -1): void {
    const st = this.state;
    if (!st?.pitAllowed || !(st.tank > 0)) return;
    this.fuelPick = cycle(FUEL_CHOICES, this.fuelPick, step);
    if (st.requested && st.boxAllowed) this.actions.requestPit(st.nextCompound, this.selectedFuel());
  }

  private toggleBox(): void {
    const st = this.state;
    if (!st?.boxAllowed) return;
    if (st.requested) {
      this.actions.cancelPit();
      st.requested = false;
    } else {
      const compound = this.picked ?? this.suggestion;
      this.actions.requestPit(compound, this.selectedFuel());
      st.requested = true;
      st.nextCompound = compound;
    }
  }
}
