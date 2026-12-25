import { FILM_ROUNDS } from '../../../data/filmSeason';
import { calendarNews, championshipCalendar, championshipRoster, championshipSession, loadChampionship, playerDriver, resetChampionship, saveChampionship, seasonEnding, type Championship } from '../../../meta/championship';
import { findLayout } from '../../../meta/options';
import { driverName, identColor } from '../../../meta/roster';
import { driverStandings, teamStandings } from '../../../meta/season';
import { weekendRequest } from '../../../meta/sessionBuilder';
import { goalText, paddock } from '../components/paddock';
import { h } from '../dom';
import { raceWeatherLabel, STEP_LABEL } from '../labels';
import { minimapCanvas } from '../minimap';
import { Screen, type Host } from '../screen';
import { button, cycler, heading, infoLine, panel, slider } from '../widgets';
import { BriefingScreen } from './briefing';
import { CalendarScreen } from './calendar';
import { StandingsScreen } from './standings';
import { StoryCardsScreen } from './storyCards';

/** What became of the season, shown once it is over. */
export function seasonEndingScreen(host: Host, save: Championship): Screen {
  const { heading: title, cards } = seasonEnding(save);
  return new StoryCardsScreen(host, title, cards, 'outro', () => host.pop(), '錦標賽');
}

const same = (a: Championship, b: Championship | null) => JSON.stringify(a) === JSON.stringify(b);

export class ChampionshipScreen extends Screen {
  readonly title = '錦標賽';
  /** the save as this page shows it */
  private save: Championship | null = null;

  constructor(host: Host) {
    super(host, { layout: 'panel', className: 'nvm-briefing' });
  }

  /** Built from the save, and anew once that has changed: a seat handed over in the briefing, a session in another tab. */
  override onEnter(): void {
    const { host } = this;
    const save = loadChampionship();
    if (same(save, this.save)) return;
    this.save = save;
    const round = save.results.length;
    const event = FILM_ROUNDS[round];
    const roster = championshipRoster(save);
    const driver = () => roster.drivers.find(d => d.id === playerDriver(save))!;
    const isFresh = ({ results, step }: Championship) => !results.length && step === 'fp1';
    const fresh = isFresh(save);
    const goal = h('p', { class: 'nvm-note' });
    const team = (id: string) => roster.teams.find(t => t.id === id)!;
    const events = panel('車隊動態');
    const again = () => host.replace(new ChampionshipScreen(host));
    // a choice goes onto the save as it is now: another tab may have raced on, and then this page is built anew
    const choose = (choice: (now: Championship) => void) => {
      const now = loadChampionship();
      const known = same(now, save);
      choice(now);
      saveChampionship(now);
      if (known) Object.assign(save, now);
      else again();
    };
    const showTeam = () => {
      goal.textContent = goalText(save);
      events.replaceChildren(events.firstChild!, ...paddock(host, save, again));
    };
    showTeam();
    const start = () => {
      if (!same(loadChampionship(), save)) return again();
      const ctx = championshipSession(save);
      host.push(new BriefingScreen(host, weekendRequest(ctx.plan, ctx.step), ctx, false));
    };
    const standings = () => host.push(new StandingsScreen(host, this.title, save.results, roster, [save.driverId], driver().teamId));
    const calendar = () => host.push(new CalendarScreen(host, this.title, championshipCalendar, save.results, save.driverId, undefined,
      { goal: goalText(save), news: i => calendarNews(i, save.results) }));
    const reset = () => host.confirm('重新開始錦標賽？', '清除本季積分與節次進度，回到英國站。生涯與其他存檔不受影響。', () => {
      if (same(loadChampionship(), save)) resetChampionship();
      again();
    }, '重新開始');
    const champion = !event ? driverStandings(save.results, [])[0]?.id : null;
    const winner = !event ? teamStandings(save.results, [])[0]?.id : null;
    const championDriver = roster.drivers.find(d => d.id === champion);
    const next = event ? panel(findLayout(event.id)?.displayName ?? event.id,
      h('div', { class: 'nvm-briefing__map' }, minimapCanvas(event.id, 420, 225, { lineWidth: 4 })),
      infoLine('正賽', `${event.laps} 圈・當地 ${event.start} 起跑`),
      infoLine('天氣', raceWeatherLabel(event.weather, event.changes)),
      infoLine('參賽陣容', `${roster.teams.length} 隊・${roster.teams.length * 2} 車`)) : panel('賽季完成',
      infoLine('車手冠軍', championDriver ? driverName(championDriver) : '—'),
      infoLine('車隊冠軍', roster.teams.find(t => t.id === winner)?.name ?? '—'));
    this.el.replaceChildren(h('div', { class: 'nvm-wide' },
      heading(this.title, event ? `第 ${round + 1} / ${FILM_ROUNDS.length} 站・${STEP_LABEL[save.step]}` : `${FILM_ROUNDS.length} 站已完賽`),
      h('div', { class: 'nvm-columns' }, h('div', { class: 'nvm-stack' }, next),
        h('div', { class: 'nvm-stack' }, panel(null,
          fresh ? cycler({ label: '選擇車手', value: save.driverId, onChange: id => { choose(now => { if (isFresh(now)) now.driverId = id; }); showTeam(); },
            options: roster.drivers.map(d => ({ value: d.id, label: `#${d.number} ${driverName(d)}・${team(d.teamId).shortName}`, swatch: identColor(team(d.teamId).livery) })) }).el
            : infoLine('車手', `#${driver().number} ${driverName(driver())}・${team(driver().teamId).name}`),
          event ? slider({ label: 'AI 難度', min: 0, max: 110, step: 1, value: save.aiDifficulty, format: String, onChange: v => choose(now => { now.aiDifficulty = v; }) }).el : null,
          goal,
          h('p', { class: 'nvm-note', text: '完整距離・每節結束自動儲存。練習可從暫停選單提前結束。' })),
        event ? events : null,
        panel(null, h('div', { class: 'nvm-actions nvm-actions--column' },
          event ? button({ label: `${fresh ? '開始' : '繼續'}${STEP_LABEL[save.step]}`, variant: 'primary', onClick: start })
            : button({ label: '賽季結局', variant: 'primary', onClick: () => host.push(seasonEndingScreen(host, save)) }),
          button({ label: '賽季賽程', onClick: calendar }), button({ label: '積分榜', onClick: standings }),
          fresh ? null : button({ label: '重新開始錦標賽', variant: 'ghost', onClick: reset }),
          button({ label: '返回', back: true, onClick: () => host.pop() })))))));
  }
}
