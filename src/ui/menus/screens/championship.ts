import { CALENDAR_2025 } from '../../../data/championship2025';
import { championshipCalendar, championshipGrid, championshipSession, loadChampionship, resetChampionship } from '../../../meta/championship';
import { findLayout } from '../../../meta/options';
import { driverName, identColor } from '../../../meta/roster';
import { driverStandings, standingsRecords, teamStandings } from '../../../meta/season';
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
  readonly title = '2025 錦標賽';

  constructor(host: Host) {
    super(host, { layout: 'panel', className: 'nvm-briefing' });
    const save = loadChampionship();
    const round = save.results.length;
    const event = CALENDAR_2025[round];
    const circuit = event ?? CALENDAR_2025[round - 1];
    const roster = championshipGrid(circuit.id);
    const records = standingsRecords({ ...save, calendar: championshipCalendar });
    const driver = () => roster.drivers.find(d => d.id === save.driverId)!;
    const team = (id: string) => roster.teams.find(t => t.id === id)!;
    const fresh = !round && save.step === 'fp1';
    const start = () => {
      const ctx = championshipSession(save);
      host.push(new BriefingScreen(host, weekendRequest(ctx.plan, ctx.step), ctx, false));
    };
    const standings = () => host.push(new StandingsScreen(host, this.title, records, roster, [save.driverId], driver().teamId, round));
    const calendar = () => host.push(new CalendarScreen(host, this.title, championshipCalendar, save.results, save.driverId, { sprintWeekends: true }));
    const reset = () => host.confirm('重新開始錦標賽？', '清除本季積分與節次進度，回到澳洲站。生涯與其他存檔不受影響。', () => {
      resetChampionship();
      host.replace(new ChampionshipScreen(host));
    }, '重新開始');
    const champion = !event ? driverStandings(records, [])[0]?.id : null;
    const winner = !event ? teamStandings(records, [])[0]?.id : null;
    const championDriver = champion && [...roster.drivers, ...championshipGrid('melbourne').drivers].find(d => d.id === champion);
    const next = event ? panel(findLayout(event.id)?.displayName ?? event.id,
      h('div', { class: 'nvm-briefing__map' }, minimapCanvas(event.id, 420, 225, { lineWidth: 4 })),
      infoLine('正賽日期', event.date), infoLine('距離', `${event.laps} 圈${event.sprintLaps ? `・衝刺賽 ${event.sprintLaps} 圈` : ''}`),
      infoLine('參賽陣容', '10 隊・20 車・依分站更新')) : panel('賽季完成',
      infoLine('車手冠軍', championDriver ? driverName(championDriver) : '—'),
      infoLine('車隊冠軍', roster.teams.find(t => t.id === winner)?.name ?? '—'));
    this.el.append(h('div', { class: 'nvm-wide' },
      heading(this.title, event ? `第 ${round + 1} / 24 站・${STEP_LABEL[save.step]}` : '24 站大獎賽・6 場衝刺賽'),
      h('div', { class: 'nvm-columns' }, h('div', { class: 'nvm-stack' }, next),
        h('div', { class: 'nvm-stack' }, panel(null,
          fresh ? cycler({ label: '選擇車手', value: save.driverId, onChange: id => { save.driverId = id; },
            options: roster.drivers.map(d => ({ value: d.id, label: `#${d.number} ${driverName(d)}・${team(d.teamId).shortName}`, swatch: identColor(team(d.teamId).livery) })),
            description: '跟隨車手轉隊。若選 Doohan，伊莫拉站起改駕 Colapinto 的賽車，積分分開計算。' }).el
            : infoLine('車手', `#${driver().number} ${driverName(driver())}・${team(driver().teamId).name}`),
          event ? slider({ label: 'AI 難度', min: 0, max: 110, step: 1, value: save.aiDifficulty, format: String, onChange: v => { save.aiDifficulty = v; } }).el : null,
          h('p', { class: 'nvm-note', text: '完整距離・動態天氣・每節結束自動儲存。練習可從暫停選單提前結束。' })),
        panel(null, h('div', { class: 'nvm-actions nvm-actions--column' },
          event ? button({ label: `${fresh ? '開始' : '繼續'}${STEP_LABEL[save.step]}`, variant: 'primary', onClick: start }) : null,
          button({ label: '賽季賽程', onClick: calendar }), button({ label: '積分榜', onClick: standings }),
          fresh ? null : button({ label: '重新開始錦標賽', variant: 'ghost', onClick: reset }),
          button({ label: '返回', back: true, onClick: () => host.pop() })))))));
  }
}
