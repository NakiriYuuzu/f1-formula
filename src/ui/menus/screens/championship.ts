import { FILM_ROUNDS } from '../../../data/filmSeason';
import { championshipCalendar, championshipGrid, championshipSession, loadChampionship, objectiveState, resetChampionship } from '../../../meta/championship';
import { findLayout } from '../../../meta/options';
import { driverName, identColor } from '../../../meta/roster';
import { driverStandings, teamStandings } from '../../../meta/season';
import { weekendRequest } from '../../../meta/sessionBuilder';
import { h } from '../dom';
import { STEP_LABEL } from '../labels';
import { minimapCanvas } from '../minimap';
import { Screen, type Host } from '../screen';
import { button, cycler, heading, infoLine, panel, slider } from '../widgets';
import { BriefingScreen } from './briefing';
import { CalendarScreen } from './calendar';
import { StandingsScreen } from './standings';

export class ChampionshipScreen extends Screen {
  readonly title = '錦標賽';

  constructor(host: Host) {
    super(host, { layout: 'panel', className: 'nvm-briefing' });
    const save = loadChampionship();
    const round = save.results.length;
    const event = FILM_ROUNDS[round];
    const roster = championshipGrid();
    const driver = () => roster.drivers.find(d => d.id === save.driverId)!;
    const team = (id: string) => roster.teams.find(t => t.id === id)!;
    const fresh = !round && save.step === 'fp1';
    const goal = h('p', { class: 'nvm-note' });
    const showGoal = () => {
      const { objective, status } = objectiveState(save);
      goal.textContent = `賽季目標：${status === 'open' ? objective.goal : objective[status]}。`;
    };
    showGoal();
    const start = () => {
      const ctx = championshipSession(save);
      host.push(new BriefingScreen(host, weekendRequest(ctx.plan, ctx.step), ctx, false));
    };
    const standings = () => host.push(new StandingsScreen(host, this.title, save.results, roster, [save.driverId], driver().teamId));
    const calendar = () => host.push(new CalendarScreen(host, this.title, championshipCalendar, save.results, save.driverId));
    const reset = () => host.confirm('重新開始錦標賽？', '清除本季積分與節次進度，回到英國站。生涯與其他存檔不受影響。', () => {
      resetChampionship();
      host.replace(new ChampionshipScreen(host));
    }, '重新開始');
    const champion = !event ? driverStandings(save.results, [])[0]?.id : null;
    const winner = !event ? teamStandings(save.results, [])[0]?.id : null;
    const championDriver = roster.drivers.find(d => d.id === champion);
    const next = event ? panel(findLayout(event.id)?.displayName ?? event.id,
      h('div', { class: 'nvm-briefing__map' }, minimapCanvas(event.id, 420, 225, { lineWidth: 4 })),
      infoLine('距離', `${event.laps} 圈`),
      infoLine('參賽陣容', `${roster.teams.length} 隊・${roster.drivers.length} 車`)) : panel('賽季完成',
      infoLine('車手冠軍', championDriver ? driverName(championDriver) : '—'),
      infoLine('車隊冠軍', roster.teams.find(t => t.id === winner)?.name ?? '—'));
    this.el.append(h('div', { class: 'nvm-wide' },
      heading(this.title, event ? `第 ${round + 1} / ${FILM_ROUNDS.length} 站・${STEP_LABEL[save.step]}` : `${FILM_ROUNDS.length} 站已完賽`),
      h('div', { class: 'nvm-columns' }, h('div', { class: 'nvm-stack' }, next),
        h('div', { class: 'nvm-stack' }, panel(null,
          fresh ? cycler({ label: '選擇車手', value: save.driverId, onChange: id => { save.driverId = id; showGoal(); },
            options: roster.drivers.map(d => ({ value: d.id, label: `#${d.number} ${driverName(d)}・${team(d.teamId).shortName}`, swatch: identColor(team(d.teamId).livery) })) }).el
            : infoLine('車手', `#${driver().number} ${driverName(driver())}・${team(driver().teamId).name}`),
          event ? slider({ label: 'AI 難度', min: 0, max: 110, step: 1, value: save.aiDifficulty, format: String, onChange: v => { save.aiDifficulty = v; } }).el : null,
          goal,
          h('p', { class: 'nvm-note', text: '完整距離・動態天氣・每節結束自動儲存。練習可從暫停選單提前結束。' })),
        panel(null, h('div', { class: 'nvm-actions nvm-actions--column' },
          event ? button({ label: `${fresh ? '開始' : '繼續'}${STEP_LABEL[save.step]}`, variant: 'primary', onClick: start }) : null,
          button({ label: '賽季賽程', onClick: calendar }), button({ label: '積分榜', onClick: standings }),
          fresh ? null : button({ label: '重新開始錦標賽', variant: 'ghost', onClick: reset }),
          button({ label: '返回', back: true, onClick: () => host.pop() })))))));
  }
}
