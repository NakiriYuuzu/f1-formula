/**
 * Season calendar screen (Driver Career / My Team): all rounds with forecast and the player's results.
 */
import { isSprintRound, type CalendarRound, type RoundRecord, type SeasonSettings } from '../../../meta/season';
import { CALENDAR_2025, isSupernova2025 } from '../../../data/championship2025';
import { calendarList } from '../components/seasonTables';
import { h } from '../dom';
import { Screen, type Host } from '../screen';
import { button, heading, panel, scrollRegion } from '../widgets';

export class CalendarScreen extends Screen {
  readonly title: string;

  constructor(host: Host, title: string, calendar: readonly CalendarRound[], results: readonly RoundRecord[], playerId: string, settings?: Pick<SeasonSettings, 'sprintWeekends'>) {
    super(host, { layout: 'panel', className: 'nvm-calendar-screen' });
    this.title = title;
    const real = isSupernova2025() && calendar.length === CALENDAR_2025.length && calendar.every((r, i) => r.layoutId === CALENDAR_2025[i].id);
    const sprints = settings ? calendar.filter((_, i) => isSprintRound(settings, i, calendar)).length : 0;
    this.el.append(
      h(
        'div',
        { class: 'nvm-wide' },
        heading('賽季賽程', real ? `${title}・2025 年 ${calendar.length} 站・${sprints} 場衝刺賽` : title),
        panel(null, scrollRegion(calendarList(calendar, results, playerId, settings))),
        h('div', { class: 'nvm-actions nvm-actions--bar' }, button({ label: '返回', back: true, onClick: () => this.host.pop() })),
      ),
    );
  }
}
