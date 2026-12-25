/**
 * Pre-session briefing: track preview, conditions, distance / time limit, grid slot, objective and weekend
 * progress. Car setup is reachable here before every session; "start" builds and validates the SessionConfig.
 */
import type { SessionConfig } from '../../../core/types';
import { COMPOUND_INFO } from '../../../core/defaults';
import { planText } from '../../../ai/index';
import { FILM_ROUNDS } from '../../../data/filmSeason';
import { setLapLimit } from '../../../data/rulebook';
import { getLayout } from '../../../data/tracks/index';
import { createWorld } from '../../../race/index';
import { raceSets } from '../../../race/tyreSets';
import { formatLapTime } from '../../../core/math';
import { championshipSession, loadChampionship, roundNews } from '../../../meta/championship';
import type { SessionContext } from '../../../meta/context';
import { detectAssistPreset, findLayout, type WeekendStep } from '../../../meta/options';
import { loadOnlineSetup, loadSetup, recallStartTyres, requestTyreSlot } from '../../../meta/save';
import { buildSessionConfig, sprintQualifyingTyre, validateSessionConfig, weekendRequest, type PlayerChoice, type SessionRequest } from '../../../meta/sessionBuilder';
import { goalText, seatButtons } from '../components/paddock';
import { h } from '../dom';
import {
  difficultyLabel,
  eliminationLabel,
  enduranceLabel,
  kindLabel,
  KIND_LABEL,
  minutesLabel,
  MODE_LABEL,
  PRESET_LABEL,
  raceWeatherLabel,
  SAFETY_CAR_LABEL,
  STEP_LABEL,
  timeLabel,
  weatherLabel,
} from '../labels';
import { minimapCanvas } from '../minimap';
import { Screen, type Host } from '../screen';
import { button, heading, infoLine, panel } from '../widgets';
import { CarSetupScreen } from './carSetup';

/** Dry sets for the race from this grid position, e.g. 硬胎 2・中性胎 2・軟胎 1 新 2 舊. */
function setsLabel(config: SessionConfig, gridPosition: number): string {
  const sets = raceSets(config, gridPosition);
  return (['hard', 'medium', 'soft'] as const)
    .map((c) => {
      const own = sets.filter((set) => set.compound === c);
      const used = own.filter((set) => set.laps > 0).length;
      const fresh = own.length - used;
      return `${COMPOUND_INFO[c].label} ${used === 0 ? fresh : fresh === 0 ? `${used} 舊` : `${fresh} 新 ${used} 舊`}`;
    })
    .join('・');
}

/** The three pit plans each of the players can start the race on, a button each (none on rain tyres: the weather decides). */
export function planButtons(config: SessionConfig, choices: readonly PlayerChoice[]): HTMLElement[] {
  if (config.kind !== 'race') return [];
  // the grid as the race will build it: the same cars, tyres and plans
  const { cars } = createWorld(config, getLayout(config.layoutId));
  return choices.flatMap((choice) => {
    const plans = cars.find((c) => c.playerIndex === choice.playerIndex)?.race.plans ?? [];
    const buttons = plans.map((plan) => {
      const el = h(
        'button',
        {
          class: `nvm-pick nvm-pick--plan${plan.id === (choice.plan ?? 'A') ? ' is-selected' : ''}`,
          attrs: { type: 'button', 'data-sound': 'confirm' },
          on: {
            click: () => {
              choice.plan = plan.id;
              for (const b of buttons) b.classList.toggle('is-selected', b === el);
            },
          },
        },
        h('span', { class: 'nvm-pick__num', text: plan.id }),
        h('span', { class: 'nvm-pick__name', text: planText(plan) }),
        h('span', { class: 'nvm-pick__tag', text: plan.id === 'A' ? '最快' : plan.loss < 0.5 ? '差不多' : `慢 ${Math.round(plan.loss)} 秒` }),
      );
      return el;
    });
    return choices.length > 1 && buttons.length > 0 ? [h('p', { class: 'nvm-note', text: `P${choice.playerIndex + 1}` }), ...buttons] : buttons;
  });
}

export class BriefingScreen extends Screen {
  readonly title: string;
  private readonly request: SessionRequest;
  private readonly infoEl: HTMLElement;
  private readonly startBtn: HTMLButtonElement;
  /** the local players (online: the host only) and their pit plans */
  private readonly editable: readonly PlayerChoice[];
  private readonly plansEl = h('div', { class: 'nvm-stack' });
  private readonly plansPanel = panel('進站計畫', this.plansEl, h('p', { class: 'nvm-note', text: '比賽中可以在 MFD 換計畫。' }));

  constructor(
    host: Host,
    request: SessionRequest,
    private readonly ctx: SessionContext,
    private readonly fromResults: boolean,
  ) {
    super(host, { layout: 'panel', className: 'nvm-briefing' });
    this.request = structuredClone(request);
    // time trial: mode and session share one label (avoid '計時賽・計時賽')
    const modeLabel = ctx.returnTo === 'championship' ? '錦標賽' : ctx.returnTo === 'online' ? '線上多人' : MODE_LABEL[request.mode];
    const sessionLabel = kindLabel(request.kind, request.sprint, ctx.step);
    this.title = modeLabel === KIND_LABEL[request.kind] ? modeLabel : `${modeLabel}・${sessionLabel}`;
    const layout = findLayout(request.layoutId);
    this.infoEl = h('div', { class: 'nvm-briefing__info' });
    this.startBtn = button({ label: `開始${sessionLabel}`, variant: 'primary', onClick: () => this.start() });
    // online: the host sets up its own car only (the guests' setups come from their own computers)
    const online = ctx.returnTo === 'online';
    const editable = online ? this.request.players.filter((p) => p.playerIndex === 0) : this.request.players;
    this.editable = editable;
    recallStartTyres(this.request, online);
    const setupButtons = editable.map((p) =>
      button({
        label: editable.length > 1 ? `賽車設定（P${p.playerIndex + 1}）` : '賽車設定',
        onClick: () => {
          const weather = this.preview()?.weather ?? 'clear';
          this.host.push(new CarSetupScreen(this.host, p, this.request.layoutId, this.request.kind, weather, editable.length > 1 ? `P${p.playerIndex + 1}` : '', { online, ...(sprintQualifyingTyre(this.request) ? {} : { startTyre: requestTyreSlot(this.request) }) }));
        },
      }),
    );
    const save = ctx.returnTo === 'championship' ? loadChampionship() : null;
    const seats = save && request.kind === 'race' ? seatButtons(host, save, () => this.newSeats()) : [];
    const sessions: WeekendStep[] = [ctx.step ?? (request.sprint && request.kind === 'race' ? 'sprint' : request.kind), ...ctx.weekendQueue];
    this.el.append(
      h(
        'div',
        { class: 'nvm-wide' },
        heading(layout ? layout.displayName : request.layoutId, `${modeLabel}・節次簡報`),
        h(
          'div',
          { class: 'nvm-columns' },
          h(
            'div',
            { class: 'nvm-stack' },
            panel(null, h('div', { class: 'nvm-briefing__map' }, minimapCanvas(request.layoutId, 420, 260, { lineWidth: 4 }))),
            this.plansPanel,
            sessions.length > 1
              ? panel(
                  '週末流程',
                  h(
                    'div',
                    { class: 'nvm-steps' },
                    sessions.map((k, i) => h('span', { class: `nvm-steps__item${i === 0 ? ' is-current' : ''}`, text: STEP_LABEL[k] })),
                  ),
                )
              : null,
          ),
          h(
            'div',
            { class: 'nvm-stack' },
            panel(sessionLabel, this.infoEl),
            save ? panel('賽季', h('p', { class: 'nvm-note', text: goalText(save) }), roundNews(save.results.length, save.results).map((text) => h('p', { class: 'nvm-note', text })), seats) : null,
            panel(null, h('div', { class: 'nvm-actions nvm-actions--column' }, this.startBtn, setupButtons, button({ label: '返回', back: true, onClick: () => this.leave() }))),
          ),
        ),
      ),
    );
  }

  override initialFocus(): HTMLElement {
    return this.startBtn;
  }

  override onEnter(): void {
    // as saved by now: player 2 goes on with player 1's setup, also with one just changed, until it has its own
    const { layoutId } = this.request;
    for (const p of this.editable) p.setup = this.ctx.returnTo === 'online' ? loadOnlineSetup(layoutId) : loadSetup(layoutId, p.playerIndex);
    this.renderInfo();
  }

  override onBack(): boolean {
    if (!this.fromResults) return false;
    this.leave();
    return true;
  }

  /** An APXGP seat was handed over: the same page for the new line-up. Raced on in another tab: where the season is by now. */
  private newSeats(): void {
    const save = loadChampionship();
    if (save.results.length !== this.ctx.round || save.step !== this.ctx.step) return this.host.goHome('championship');
    const ctx = championshipSession(save);
    this.host.replace(new BriefingScreen(this.host, weekendRequest(ctx.plan, ctx.step), ctx, this.fromResults));
  }

  private leave(): void {
    if (!this.fromResults) {
      this.host.pop();
      return;
    }
    this.host.confirm('離開這個週末？', this.ctx.returnTo === 'championship' ? '已儲存進度，下次可從這一節繼續。' : '尚未進行的節次將會取消，生涯進度不會推進。', () => this.host.goHome(this.ctx.returnTo), '離開');
  }

  private preview(): SessionConfig | null {
    try {
      return buildSessionConfig(this.request);
    } catch {
      return null;
    }
  }

  private renderInfo(): void {
    const config = this.preview();
    if (!config) {
      this.infoEl.replaceChildren(h('p', { class: 'nvm-empty', text: '賽道資料尚未載入，無法開始節次。' }));
      this.startBtn.disabled = true;
      this.plansPanel.hidden = true;
      return;
    }
    this.startBtn.disabled = false;
    const plans = planButtons(config, this.editable);
    this.plansEl.replaceChildren(...plans);
    this.plansPanel.hidden = plans.length === 0;
    const lines: HTMLElement[] = [];
    lines.push(infoLine('天氣', this.request.weather === 'dynamic' ? `動態天氣（起始：${weatherLabel(config.weather)}）` : raceWeatherLabel(config.weather, config.forecast)));
    const start = this.ctx.returnTo === 'championship' && config.kind === 'race' ? FILM_ROUNDS[this.ctx.round ?? 0].start : null;
    lines.push(infoLine('時段', start ? `${timeLabel(config.timeOfDay)}・當地 ${start} 起跑` : timeLabel(config.timeOfDay)));
    if (config.raceFormat?.kind === 'elimination') lines.push(infoLine('比賽形式', `${eliminationLabel(config.raceFormat.interval)}（安全車期間倒數暫停）`));
    else if (config.raceFormat?.kind === 'endurance') lines.push(infoLine('比賽形式', `${enduranceLabel(config.raceFormat.duration / 60)}（時間到後領先者跑完該圈即結束・進站加油）`));
    else if (config.kind === 'race') lines.push(infoLine('比賽長度', config.sprint ? `${config.laps} 圈（衝刺賽，無強制進站）` : `${config.laps} 圈`));
    else if (config.kind === 'qualifying' && config.timeLimit !== null) {
      lines.push(infoLine('排位形式', `${minutesLabel(config.timeLimit)}・最多 ${config.qualifyingLaps} 個計時圈`));
    } else if (config.timeLimit !== null) lines.push(infoLine('時間', minutesLabel(config.timeLimit)));
    else lines.push(infoLine('時間', '不限時間'));
    if (config.kind === 'race' || config.kind === 'qualifying') {
      lines.push(infoLine('AI 難度', `${config.aiDifficulty}（${difficultyLabel(config.aiDifficulty)}）`));
    }
    if (config.kind === 'race') lines.push(infoLine('參賽車輛', `${config.grid.length} 台`));
    if (config.rules.mandatoryPitStop) lines.push(infoLine('用胎規定', '未用過半雨胎或全雨胎時，至少兩種乾地配方'));
    if (config.kind === 'race' && !config.raceFormat && Number.isFinite(setLapLimit(config.layoutId))) lines.push(infoLine('單套圈數', `每套胎最多 ${setLapLimit(config.layoutId)} 圈`));
    for (const p of config.players) {
      const slot = config.grid.findIndex((g) => g.driverId === p.driverId);
      const entry = config.grid[slot];
      const who = config.players.length > 1 ? `P${p.playerIndex + 1} ` : '';
      const driver = config.drivers.find((d) => d.id === p.driverId);
      lines.push(infoLine(`${who}車手`, driver ? `${driver.firstName} ${driver.lastName}・#${driver.number}` : p.driverId));
      if (config.kind === 'race' && slot >= 0) lines.push(infoLine(`${who}發車位置`, entry?.qualified ? `P${slot + 1}（排位第 ${entry.qualified}）` : `P${slot + 1}`));
      if (entry) lines.push(infoLine(`${who}${sprintQualifyingTyre(this.request) ? '指定起步輪胎' : '起步輪胎'}`, COMPOUND_INFO[entry.startCompound].label));
      if (config.kind === 'race' && slot >= 0) lines.push(infoLine(`${who}輪胎套數`, setsLabel(config, slot + 1)));
      lines.push(infoLine(`${who}駕駛輔助`, PRESET_LABEL[detectAssistPreset(p.assists)]));
    }
    if (config.kind === 'timeTrial') lines.push(infoLine('幽靈車', config.ghost ? `個人最佳 ${formatLapTime(config.ghost.lapTime)}` : '無'));
    if (config.kind === 'race') {
      const rc = [`安全車 ${SAFETY_CAR_LABEL[config.rules.safetyCar ?? 'off']}`];
      if (config.rules.redFlags === true) rc.push('紅旗');
      if (config.rules.formationLap === true) rc.push('暖胎圈');
      lines.push(infoLine('賽事管制', rc.join('・')));
      lines.push(infoLine('空氣動力尾流', config.rules.aeroWake === false ? '關閉' : '擬真'));
    }
    if (config.rules.flashbacks !== 0) lines.push(infoLine('回溯', config.rules.flashbacks < 0 ? '無限次' : `${config.rules.flashbacks} 次`));
    const objective = config.objective
      ? h('div', { class: 'nvm-objective' }, h('span', { class: 'nvm-objective__k', text: '目標' }), h('span', { class: 'nvm-objective__v', text: config.objective.text }))
      : null;
    this.infoEl.replaceChildren(...lines, ...(objective ? [objective] : []));
  }

  private start(): void {
    let config: SessionConfig;
    try {
      config = buildSessionConfig(this.request);
    } catch (err) {
      console.error('[menus] buildSessionConfig failed', err);
      this.host.sound('error');
      this.host.toast('賽道資料尚未載入，無法開始節次', 'bad');
      return;
    }
    const problems = validateSessionConfig(config);
    if (problems.length > 0) {
      console.error('[menus] invalid session config', problems);
      this.host.sound('error');
      this.host.toast('節次設定無效，請返回重新選擇', 'bad');
      return;
    }
    const plan = this.ctx.plan
      ? {
          ...this.ctx.plan,
          request: {
            ...this.ctx.plan.request,
            players: this.ctx.plan.request.players.map((p) => {
              const mine = this.request.players.find((x) => x.playerIndex === p.playerIndex);
              return mine ? { ...p, setup: { ...mine.setup } } : p;
            }),
          },
        }
      : undefined;
    this.host.startSession(config, { ...this.ctx, ...(plan ? { plan } : {}) });
  }
}
