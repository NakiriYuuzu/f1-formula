/**
 * Session results: full classification (race: laps, time / gap, best lap, stops, penalties, points; an elimination
 * race names its format and places its eliminated cars, 淘汰; timed
 * sessions: best lap & gap incl. simulated AI qualifying times), fastest lap, objective outcome, progress notes,
 * podium in the 3D background for races, and next steps (next session / replay / continue).
 */
import type { CarStatus, DriverDef, SessionResult, TeamDef, WorldState } from '../../../core/types';
import { formatGap, formatLapTime } from '../../../core/math';
import { loadChampionship } from '../../../meta/championship';
import type { SessionContext } from '../../../meta/context';
import type { ProgressOutcome } from '../../../meta/progression';
import { findLayout } from '../../../meta/options';
import { driverName, identColor } from '../../../meta/roster';
import { pointsForRow } from '../../../meta/season';
import { weekendRequest, requestFromConfig, type QualifyingEntry } from '../../../meta/sessionBuilder';
import { STORY_CHAPTERS } from '../../../meta/story';
import { FILM_ROUNDS } from '../../../data/filmSeason';
import { achievementDef } from '../../../meta/achievements';
import { outcomeText } from '../../../race/stewards';
import { h } from '../dom';
import { kindLabel, MODE_LABEL, STEP_LABEL, weatherLabel } from '../labels';
import { Screen, type Host, type StageRequest } from '../screen';
import { showroomCar } from '../showroom';
import type { ShowroomCar } from '../types';
import { button, heading, scrollRegion, teamChip } from '../widgets';
import { BriefingScreen } from './briefing';
import { ChampionshipScreen, seasonEndingScreen } from './championship';
import { MainMenuScreen } from './mainMenu';
import { StoryScreen } from './story';
import { StoryCardsScreen } from './storyCards';

export interface ResultsData {
  result: SessionResult;
  world: WorldState;
  ctx: SessionContext;
  onReplay: (() => void) | null;
  outcome: ProgressOutcome;
  /** qualifying classification incl. simulated AI times */
  qualifying: QualifyingEntry[] | null;
}

interface DisplayRow {
  position: string;
  driverId: string;
  teamId: string;
  carId: number;
  human: boolean;
  cells: string[];
  fastest: boolean;
}

const STATUS_TEXT: Partial<Record<CarStatus, string>> = { retired: '退賽' };

/** What race control did, in sentences: neutralisations, a finish without a green flag, and what the stewards looked at. */
export function controlLines(result: SessionResult, abbrOf: (driverId: string) => string, teamName = (id: string): string => id): string[] {
  const c = result.control;
  if (!c) return [];
  const out: string[] = [];
  const counts = [['安全車', c.sc], ['虛擬安全車', c.vsc], ['紅旗', c.red]] as const;
  const shown = counts.filter(([, n]) => n > 0).map(([label, n]) => `${label} ${n} 次`);
  if (shown.length > 0) out.push(`賽事管制：${shown.join('、')}`);
  const blame = Object.entries(c.blame ?? {}).map(([id, n]) => `${teamName(id)} ${n} 次`);
  if (blame.length > 0) out.push(`因碰撞造成的安全車或紅旗：${blame.join('、')}`);
  if (c.finish === 'safetyCar') out.push('比賽在安全車後結束，順位維持到方格旗');
  if (c.finish === 'redFlag') out.push('紅旗後不再重新起跑，以中止時的順位結束');
  const name = (carId: number): string => {
    const row = result.rows.find((r) => r.carId === carId);
    return row ? abbrOf(row.driverId) : `#${carId}`;
  };
  for (const s of c.stewards) out.push(`賽會・第 ${s.lap} 圈 ${s.cars.map(name).join(' 與 ')} 的碰撞：${outcomeText(s.off.map(name))}`);
  return out;
}

export class ResultsScreen extends Screen {
  readonly title: string;
  private readonly primaryBtn: HTMLButtonElement;
  private readonly podiumCars: ShowroomCar[];

  constructor(
    host: Host,
    private readonly d: ResultsData,
  ) {
    const race = d.result.kind === 'race';
    super(host, { layout: race ? 'showroom' : 'panel', className: `nvm-results${race ? ' nvm-results--race' : ''}` });
    const { result, world, ctx, outcome } = d;
    const format = result.kind === 'race' ? world.config.raceFormat?.kind : undefined;
    this.title = `${format === 'elimination' ? '淘汰賽' : format === 'endurance' ? '耐力賽' : kindLabel(result.kind, result.sprint, ctx.step)}成績`;
    const layout = findLayout(result.layoutId);
    this.podiumCars = race ? this.buildPodium() : [];

    const nextKind = ctx.weekendQueue[0];
    const nextBtn = nextKind ? button({ label: `下一節：${STEP_LABEL[nextKind]}`, variant: 'primary', onClick: () => this.goNext() }) : null;
    const continueBtn = button({ label: '繼續', variant: nextBtn ? 'ghost' : 'primary', onClick: () => this.continue() });
    const replayBtn = d.onReplay ? button({ label: '觀看重播', onClick: () => d.onReplay?.() }) : null;
    this.primaryBtn = nextBtn ?? continueBtn;

    const banner =
      outcome.objectiveMet !== null
        ? h(
            'div',
            { class: `nvm-banner ${outcome.objectiveMet ? 'is-good' : 'is-bad'}` },
            h('b', { text: outcome.objectiveMet ? '目標達成' : '目標未達成' }),
            h('span', { text: world.config.objective ? world.config.objective.text : '' }),
          )
        : null;
    const notes = [...outcome.notes, ...outcome.newAchievements.map((id) => `成就解鎖：${achievementDef(id).title}`)];
    const fastest = this.fastestLine();
    this.el.append(
      h(
        'div',
        { class: race ? 'nvm-results__col' : 'nvm-wide' },
        heading(this.title, `${ctx.returnTo === 'championship' ? '錦標賽' : ctx.returnTo === 'online' ? '線上多人' : MODE_LABEL[result.mode]}・${layout ? layout.displayName : result.layoutId}・${weatherLabel(result.weather)}`),
        banner,
        notes.length > 0 ? h('ul', { class: 'nvm-notes' }, notes.map((n) => h('li', { text: n }))) : null,
        scrollRegion(this.table()),
        fastest ? h('p', { class: 'nvm-results__fastest', text: fastest }) : null,
        controlLines(result, (id) => this.driver(id)?.abbr ?? id, (id) => this.team(id)?.shortName ?? id).map((text) => h('p', { class: 'nvm-results__control', text })),
        h('div', { class: 'nvm-actions nvm-actions--bar' }, nextBtn, replayBtn, continueBtn),
      ),
    );
  }

  override stage(): StageRequest {
    return this.podiumCars.length > 0 ? { kind: 'podium', cars: this.podiumCars } : { kind: 'none' };
  }

  override initialFocus(): HTMLElement {
    return this.primaryBtn;
  }

  override onBack(): boolean {
    this.continue();
    return true;
  }

  // ───────────────────────────── data ─────────────────────────────

  private driver(id: string): DriverDef | undefined {
    return this.d.world.config.drivers.find((x) => x.id === id);
  }

  private team(id: string): TeamDef | undefined {
    return this.d.world.config.teams.find((t) => t.id === id);
  }

  private carColor(carId: number, teamId: string): string {
    const car = carId >= 0 ? this.d.world.cars[carId] : undefined;
    const team = this.team(teamId);
    return car ? identColor(car.livery) : team ? identColor(team.livery) : '#888888';
  }

  private buildPodium(): ShowroomCar[] {
    return [...this.d.result.rows]
      .filter((r) => (r.status !== 'retired' || r.eliminated) && r.disqualified !== true && r.position >= 1)
      .sort((a, b) => a.position - b.position)
      .slice(0, 3)
      .map((r) => {
        const car = r.carId >= 0 ? this.d.world.cars[r.carId] : undefined;
        const team = this.team(r.teamId);
        const base = showroomCar(team, this.driver(r.driverId));
        return car ? { ...base, livery: { ...car.livery }, number: car.number } : base;
      });
  }

  private rows(): DisplayRow[] {
    const { result, qualifying } = this.d;
    if (result.kind === 'race') {
      return [...result.rows]
        .sort((a, b) => a.position - b.position)
        .map((r) => {
          const timeText = r.position === 1 && r.time !== null && r.status !== 'retired' ? formatLapTime(r.time) : r.gapText || STATUS_TEXT[r.status] || '—';
          const pts = pointsForRow(r, result.sprint === true);
          return {
            position: r.disqualified ? 'DSQ' : r.status === 'retired' && !r.eliminated ? 'DNF' : String(r.position),
            driverId: r.driverId,
            teamId: r.teamId,
            carId: r.carId,
            human: r.playerIndex >= 0,
            fastest: r.fastestLap,
            cells: [
              String(r.lapsCompleted),
              timeText,
              formatLapTime(r.bestLap),
              String(r.pitStops),
              r.penaltySec > 0 ? `+${r.penaltySec} 秒` : '—',
              pts > 0 ? String(pts) : '—',
            ],
          };
        });
    }
    const entries =
      qualifying ??
      [...result.rows]
        .sort((a, b) => a.position - b.position)
        .map<QualifyingEntry>((r) => ({
          driverId: r.driverId,
          teamId: r.teamId,
          time: r.time ?? r.bestLap,
          carId: r.carId,
          playerIndex: r.playerIndex,
          simulated: false,
        }));
    const best = entries.find((e) => e.time !== null)?.time ?? null;
    const fastestId = best !== null ? entries.find((e) => e.time === best)?.driverId : undefined;
    return entries.map((e, i) => {
      const row = result.rows.find((r) => r.driverId === e.driverId);
      return {
        position: String(i + 1),
        driverId: e.driverId,
        teamId: e.teamId,
        carId: e.carId,
        human: e.playerIndex >= 0,
        fastest: e.driverId === fastestId,
        cells: [
          e.time !== null ? formatLapTime(e.time) : '無有效圈',
          e.time === null || best === null || i === 0 ? '—' : formatGap(e.time - best),
          row ? String(row.lapsCompleted) : '—',
        ],
      };
    });
  }

  private table(): HTMLElement {
    const race = this.d.result.kind === 'race';
    const head = race ? ['名次', '車手', '車隊', '圈數', '時間／差距', '最快圈', '進站', '罰秒', '積分'] : ['名次', '車手', '車隊', '最快圈', '差距', '圈數'];
    return h(
      'table',
      { class: 'nvm-table nvm-table--results' },
      h('thead', null, h('tr', null, head.map((t) => h('th', { text: t })))),
      h(
        'tbody',
        null,
        this.rows().map((r) => {
          const dr = this.driver(r.driverId);
          const team = this.team(r.teamId);
          const fastestCol = race ? 2 : 0;
          return h(
            'tr',
            { class: r.human ? 'is-me' : '' },
            h('td', { class: 'nvm-table__pos', text: r.position }),
            h('td', null, dr ? driverName(dr) : r.driverId, dr ? h('small', { text: ` ${dr.abbr}` }) : null),
            h('td', null, teamChip(this.carColor(r.carId, r.teamId)), team ? team.shortName : '—'),
            r.cells.map((c, i) => h('td', { class: i === fastestCol && r.fastest ? 'is-fastest' : '', text: c })),
          );
        }),
      ),
    );
  }

  private fastestLine(): string | null {
    const fl = this.d.result.fastestLap;
    if (!fl) return null;
    const row = this.d.result.rows.find((r) => r.carId === fl.carId);
    const dr = row ? this.driver(row.driverId) : undefined;
    const point = this.d.result.kind === 'race' && !this.d.result.sprint ? '・前 10 名完賽加 1 分' : '';
    return `最快圈：${dr ? driverName(dr) : '—'}　${formatLapTime(fl.time)}（第 ${fl.lap} 圈）${point}`;
  }

  // ───────────────────────────── navigation ─────────────────────────────

  private goNext(): void {
    const { ctx, world } = this.d;
    const [next, ...rest] = ctx.weekendQueue;
    if (!next) return;
    const plan = ctx.plan ?? { request: requestFromConfig(world.config), qualifyingOrder: null };
    const request = weekendRequest(plan, next);
    request.players = request.players.map((p) => {
      const slot = world.config.players.find((s) => s.playerIndex === p.playerIndex);
      return slot ? { ...p, setup: { ...slot.setup } } : p;
    });
    const nextCtx: SessionContext = { ...ctx, step: next, weekendQueue: rest, plan };
    this.host.reset([new BriefingScreen(this.host, request, nextCtx, true)]);
  }

  private continue(): void {
    const { ctx } = this.d;
    if (ctx.weekendQueue.length > 0 && ctx.returnTo !== 'championship') {
      this.host.confirm('結束這個週末？', '尚未進行的節次將會取消，生涯進度不會推進。', () => this.leave(), '結束週末');
      return;
    }
    this.leave();
  }

  private leave(): void {
    this.host.resultsClosed();
    const { ctx, outcome } = this.d;
    const chapter = ctx.storyId ? STORY_CHAPTERS.find((c) => c.id === ctx.storyId) : undefined;
    if (chapter && ctx.weekendQueue.length === 0) {
      const cards = outcome.objectiveMet ? chapter.outroSuccess : chapter.outroFail;
      const host = this.host;
      host.reset([
        new MainMenuScreen(host),
        new StoryScreen(host),
        new StoryCardsScreen(host, `第 ${chapter.number} 章　${chapter.title}`, cards, 'outro', () => host.pop()),
      ]);
      return;
    }
    if (ctx.returnTo === 'championship' && ctx.weekendQueue.length === 0) {
      const save = loadChampionship();
      if (save.results.length === FILM_ROUNDS.length) {
        const host = this.host;
        host.reset([new MainMenuScreen(host), new ChampionshipScreen(host), seasonEndingScreen(host, save)]);
        return;
      }
    }
    this.host.goHome(ctx.returnTo);
  }
}
