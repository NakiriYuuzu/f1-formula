/** The film's season: its nine rounds, and the 2023 world calendar they are taken from. */
import type { WeatherChange, WeatherKind } from '../core/types';

export interface GrandPrix {
  id: string;
  date: string;
  /** scheduled race distance */
  laps: number;
  sprint?: boolean;
}

const gp = (id: string, date: string, laps: number, sprint = false): GrandPrix => ({ id, date: `2023-${date}`, laps, ...(sprint ? { sprint } : {}) });

// Local race dates and scheduled laps, not the classified distance (Monza ran 51 of its 53). Imola was cancelled.
// https://www.formula1.com/en/results/2023/races
export const CALENDAR_2023: readonly GrandPrix[] = [
  gp('bahrain', '03-05', 57),
  gp('jeddah', '03-19', 50),
  gp('melbourne', '04-02', 58),
  gp('baku', '04-30', 51, true),
  gp('miami', '05-07', 57),
  gp('monaco', '05-28', 78),
  gp('barcelona', '06-04', 66),
  gp('montreal', '06-18', 70),
  gp('spielberg', '07-02', 71, true),
  gp('silverstone', '07-09', 52),
  gp('hungaroring', '07-23', 70),
  gp('spa', '07-30', 44, true),
  gp('zandvoort', '08-27', 72),
  gp('monza', '09-03', 53),
  gp('singapore', '09-17', 62),
  gp('suzuka', '09-24', 53),
  gp('lusail', '10-08', 57, true),
  gp('cota', '10-22', 56, true),
  gp('mexico-city', '10-29', 71),
  gp('interlagos', '11-05', 71, true),
  gp('las-vegas', '11-18', 50),
  gp('yas-marina', '11-26', 58),
];

/** A championship round: that circuit's race of 2023, with its local start and the weather it ran in. */
export interface FilmRound extends GrandPrix {
  start: string;
  /** at the start, all weekend */
  weather: WeatherKind;
  /** in the race, by share of its distance */
  changes: readonly WeatherChange[];
}

const round = (id: string, start: string, weather: WeatherKind, ...changes: [at: number, kind: WeatherKind][]): FilmRound => ({
  ...CALENDAR_2023.find((event) => event.id === id)!, start, weather, changes: changes.map(([at, kind]) => ({ at, kind })),
});

/**
 * The championship: the nine races APXGP has left, in the film's order (not the real one). Full weekends, no sprints.
 * Zandvoort had rain on the first lap and a downpour ten laps from the end, Spa a light shower on laps 17 to 20.
 */
export const FILM_ROUNDS: readonly FilmRound[] = [
  round('silverstone', '15:00', 'overcast'),
  round('hungaroring', '15:00', 'clear'),
  round('monza', '15:00', 'clear'),
  round('zandvoort', '15:00', 'overcast', [0.03, 'lightRain'], [0.1, 'overcast'], [0.84, 'heavyRain'], [0.9, 'lightRain']),
  round('suzuka', '14:00', 'clear'),
  round('mexico-city', '14:00', 'clear'),
  round('spa', '15:00', 'overcast', [0.38, 'lightRain'], [0.44, 'overcast']),
  round('las-vegas', '22:00', 'clear'),
  round('yas-marina', '17:00', 'clear'),
];

/** Circuits in the order the menus list them: the film's rounds, then the rest of the year. */
export const SEASON_CIRCUITS: readonly GrandPrix[] = [
  ...FILM_ROUNDS, ...CALENDAR_2023.filter((event) => !FILM_ROUNDS.some((film) => film.id === event.id)),
];

/** What a team needs from the nine races. `win`: one race win by either car. `title`: the player is drivers' champion. */
export interface SeasonObjective {
  kind: 'win' | 'title';
  goal: string;
  met: string;
  failed: string;
}
/** The film: APXGP is sold unless it wins one of the races left. */
export const APXGP_OBJECTIVE: SeasonObjective = {
  kind: 'win',
  goal: 'APXGP 任一輛車在九站中贏得一場正賽，否則車隊將遭出售',
  met: 'APXGP 贏得正賽，車隊保住了',
  failed: '九站都沒有獲勝，APXGP 遭到出售',
};
export const TITLE_OBJECTIVE: SeasonObjective = {
  kind: 'title',
  goal: '九站結束時成為車手冠軍',
  met: '你是本季車手冠軍',
  failed: '本季沒有拿下車手冠軍',
};
