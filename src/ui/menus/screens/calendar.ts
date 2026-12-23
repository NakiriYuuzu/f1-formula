/**
 * Season calendar screen (championship / Driver Career / My Team): all rounds with forecast and the player's results; the
 * championship adds its goal and the news of each round.
 */
import { isSprintRound, type CalendarRound, type RoundRecord, type SeasonSettings } from '../../../meta/season';
import { CALENDAR_2023 } from '../../../data/filmSeason';
import { calendarList } from '../components/seasonTables';
import { h } from '../dom';
import { Screen, type Host } from '../screen';
import { button, heading, panel, scrollRegion } from '../widgets';

export class CalendarScreen extends Screen {
  readonly title: string;

  constructor(host: Host, title: string, calendar: readonly CalendarRound[], results: readonly RoundRecord[], playerId: string, settings?: Pick<SeasonSettings, 'sprintWeekends'>, season?: { goal: string; news: (round: number) => readonly string[] }) {
    super(host, { layout: 'panel', className: 'nvm-calendar-screen' });
    this.title = title;
    const real = calendar.length === CALENDAR_2023.length && calendar.every((r, i) => r.layoutId === CALENDAR_2023[i].id);
    const sprints = settings ? calendar.filter((_, i) => isSprintRound(settings, i, calendar)).length : 0;
    this.el.append(
      h(
        'div',
        { class: 'nvm-wide' },
        heading('賽季賽程', real ? `${title}・${calendar.length} 站・${sprints} 場衝刺賽` : title),
        season ? h('p', { class: 'nvm-note', text: season.goal }) : null,
        panel(null, scrollRegion(calendarList(calendar, results, playerId, settings, season?.news))),
        h('div', { class: 'nvm-actions nvm-actions--bar' }, button({ label: '返回', back: true, onClick: () => this.host.pop() })),
      ),
    );
  }
}
