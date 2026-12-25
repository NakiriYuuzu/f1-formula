/**
 * The championship's paddock: APXGP's floor and package, the safety cars counted against the player's team, the news of the
 * round, and the buttons that hand over an APXGP seat.
 */
import { FILM_GRID } from '../../../data/filmGrid';
import { FILM_ROUNDS } from '../../../data/filmSeason';
import { RULEBOOK } from '../../../data/rulebook';
import { championshipRoster, filmCar, handSeat, loadChampionship, objectiveState, playerDriver, roundNews, sanctions, saveChampionship, seatChange, spareDriver, type Championship } from '../../../meta/championship';
import { h } from '../dom';
import type { Host } from '../screen';
import { button, infoLine } from '../widgets';

/** The goal of the season, or how it turned out. */
export function goalText(save: Championship): string {
  const { objective, status } = objectiveState(save);
  return `賽季目標：${status === 'open' ? objective.goal : objective[status]}。`;
}

/** The state of the season's events for the player's team before the next round: label and value. */
export function paddockLines(save: Championship): [label: string, value: string][] {
  const round = save.results.length;
  const team = championshipRoster(save).teams.find((t) => t.driverIds.includes(playerDriver(save)));
  const { safetyCars, rounds } = RULEBOOK.season.sanction.value;
  const { floor } = filmCar(round);
  const { from } = RULEBOOK.season.combatFloor.value;
  const out: [string, string][] = [];
  if (team?.id === 'apxgp') {
    out.push(['底板', floor === 'combat' ? '戰鬥底板' : round + 1 < from ? '舊底板' : '舊底板（戰鬥底板停用中）']);
    if (round + 1 >= RULEBOOK.season.package.value.from) out.push(['升級套件', '已裝上']);
  }
  if (team) out.push(['碰撞造成的安全車或紅旗', `近 ${rounds} 站 ${sanctions(save.results).count(team.id)} 次（滿 ${safetyCars} 次受罰）`]);
  return out;
}

/** What the seat buttons say: for each of APXGP's drivers, who would take over. Empty when nothing can be changed now. */
export function seatChoices(save: Championship): { out: string; label: string }[] {
  if (!seatChange(save)) return [];
  const name = (id: string): string => FILM_GRID.drivers.find((d) => d.id === id)!.lastName;
  return save.seats.map((out) => ({
    out,
    label: save.substitute?.out === out ? `取消換人：${name(out)} 回到車上` : `${name(save.substitute?.in ?? spareDriver(save))} 接替 ${name(out)}`,
  }));
}

/** The buttons for them, and what a change costs; `changed` runs once it is saved, or when the season is no longer where it was. */
export function seatButtons(host: Host, save: Championship, changed: () => void): HTMLElement[] {
  const price = seatChange(save);
  const buttons = seatChoices(save).map(({ out, label }) =>
    button({
      label,
      onClick: () => {
        // onto the save as it is now, which another tab may have raced on with: only what the button says, at the price it says
        const now = loadChampionship();
        if (seatChange(now) === price && seatChoices(now).some((c) => c.label === label)) {
          handSeat(now, out);
          if (!saveChampionship(now)) {
            host.toast('瀏覽器無法儲存，不能換人', 'bad');
            return;
          }
        }
        changed();
      },
    }),
  );
  if (buttons.length === 0) return [];
  return [h('p', { class: 'nvm-note', text: price === 'late' ? '排位後還能換一位車手，那台車從最後面起跑。' : '排位開始前可以自由換人。' }), ...buttons];
}

/** All of it, for the championship page. */
export function paddock(host: Host, save: Championship, changed: () => void): HTMLElement[] {
  return [
    ...(save.results.length < FILM_ROUNDS.length ? roundNews(save.results.length, save.results).map((text) => h('p', { class: 'nvm-note', text })) : []),
    ...paddockLines(save).map(([label, value]) => infoLine(label, value)),
    ...seatButtons(host, save, changed),
  ];
}
